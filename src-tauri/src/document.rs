//! Reading and writing text files without ever changing bytes the user did not edit.

use encoding_rs::GB18030;
use serde::Serialize;
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

const MAX_SIZE: u64 = 64 * 1024 * 1024;
const BOM_UTF8: &[u8] = &[0xEF, 0xBB, 0xBF];
const BOM_UTF16LE: &[u8] = &[0xFF, 0xFE];
const BOM_UTF16BE: &[u8] = &[0xFE, 0xFF];

#[derive(Serialize, Debug)]
pub struct Document {
    pub path: PathBuf,
    /// Decoded text with its original line endings.
    pub text: String,
    pub encoding: &'static str,
    /// Identifies the bytes on disk, to notice changes made by other programs.
    pub fingerprint: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", content = "message", rename_all = "camelCase")]
pub enum SaveError {
    /// The file on disk is no longer the one that was opened.
    Conflict,
    Failed(String),
}

fn fingerprint(bytes: &[u8]) -> String {
    let mut h = DefaultHasher::new();
    bytes.hash(&mut h);
    format!("{:x}-{:016x}", bytes.len(), h.finish())
}

pub fn fingerprint_of(path: &Path) -> Option<String> {
    fs::read(path).ok().map(|b| fingerprint(&b))
}

/// Cheap to get, and different after every change. Empty when the file is gone,
/// `None` when that cannot be told, as on a drive that is not connected.
pub fn stamp_of(path: &Path) -> Option<String> {
    match fs::metadata(path) {
        Ok(data) => {
            let time = data.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
            Some(format!("{}-{}", time.as_nanos(), data.len()))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            path.ancestors().last()?.try_exists().ok()?.then(String::new)
        }
        Err(_) => None,
    }
}

fn decode(bytes: &[u8]) -> Option<(String, &'static str)> {
    if let Some(rest) = bytes.strip_prefix(BOM_UTF8) {
        return String::from_utf8(rest.to_vec()).ok().map(|t| (t, "UTF-8 BOM"));
    }
    for (bom, name, read) in [
        (BOM_UTF16LE, "UTF-16 LE", u16::from_le_bytes as fn([u8; 2]) -> u16),
        (BOM_UTF16BE, "UTF-16 BE", u16::from_be_bytes),
    ] {
        if let Some(rest) = bytes.strip_prefix(bom) {
            if rest.len() % 2 != 0 {
                return None;
            }
            let units: Vec<u16> = rest.chunks_exact(2).map(|c| read([c[0], c[1]])).collect();
            return String::from_utf16(&units).ok().map(|t| (t, name));
        }
    }
    if bytes.contains(&0) {
        return None;
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return Some((text.to_owned(), "UTF-8"));
    }
    let text = GB18030.decode_without_bom_handling_and_without_replacement(bytes)?;
    Some((text.into_owned(), "GB18030"))
}

fn encode(text: &str, encoding: &str) -> Option<Vec<u8>> {
    Some(match encoding {
        "UTF-8" => text.as_bytes().to_vec(),
        "UTF-8 BOM" => [BOM_UTF8, text.as_bytes()].concat(),
        "UTF-16 LE" => {
            let mut out = BOM_UTF16LE.to_vec();
            out.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
            out
        }
        "UTF-16 BE" => {
            let mut out = BOM_UTF16BE.to_vec();
            out.extend(text.encode_utf16().flat_map(u16::to_be_bytes));
            out
        }
        "GB18030" => {
            let (bytes, _, had_errors) = GB18030.encode(text);
            if had_errors {
                return None;
            }
            bytes.into_owned()
        }
        _ => return None,
    })
}

/// Errors that start with "@" are codes, which src/i18n.ts translates.
pub fn read(path: &Path) -> Result<Document, String> {
    let describe = |e: io::Error| match e.kind() {
        io::ErrorKind::NotFound => "@not-found".to_string(),
        io::ErrorKind::PermissionDenied => "@no-read-access".to_string(),
        _ => e.to_string(),
    };
    let meta = fs::metadata(path).map_err(describe)?;
    if !meta.is_file() {
        return Err("@not-a-file".into());
    }
    if meta.len() > MAX_SIZE {
        return Err("@too-large".into());
    }
    let bytes = fs::read(path).map_err(describe)?;
    let (text, encoding) =
        decode(&bytes).ok_or("@not-text")?;
    // Saving must be able to reproduce the original exactly.
    if encode(&text, encoding).as_deref() != Some(&bytes[..]) {
        return Err("@lossy".into());
    }
    Ok(Document {
        path: path.to_path_buf(),
        text,
        encoding,
        fingerprint: fingerprint(&bytes),
    })
}

pub fn write(
    path: &Path,
    text: &str,
    encoding: &str,
    expected: Option<&str>,
) -> Result<String, SaveError> {
    let fail = |e: io::Error| {
        SaveError::Failed(match e.kind() {
            io::ErrorKind::PermissionDenied => "@no-write-access".into(),
            io::ErrorKind::NotFound => "@no-folder".into(),
            _ => e.to_string(),
        })
    };
    let bytes = encode(text, encoding)
        .ok_or_else(|| SaveError::Failed(format!("@encoding|{encoding}")))?;

    // Write through symlinks instead of replacing them.
    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let exists = target.exists();
    if let Some(expected) = expected.filter(|_| exists) {
        match fs::read(&target) {
            Ok(current) if fingerprint(&current) == expected => {}
            Ok(_) => return Err(SaveError::Conflict),
            Err(e) => return Err(fail(e)),
        }
    }
    if exists && fs::metadata(&target).map_err(fail)?.permissions().readonly() {
        return Err(SaveError::Failed("@read-only".into()));
    }

    // A complete copy is on disk before the original is touched.
    let temp = temp_path(&target);
    let written = (|| {
        let mut f = fs::File::create(&temp)?;
        f.write_all(&bytes)?;
        f.sync_all()
    })();
    if let Err(e) = written {
        let _ = fs::remove_file(&temp);
        return Err(fail(e));
    }
    if exists {
        if replace(&target, &temp).is_err() {
            // Some network shares cannot swap files. Write in place, and keep
            // the complete temporary copy if that is interrupted.
            if let Err(e) = write_in_place(&target, &bytes) {
                return Err(SaveError::Failed(format!(
                    "@copy-kept|{e}|{}",
                    temp.display()
                )));
            }
            let _ = fs::remove_file(&temp);
        }
    } else if let Err(e) = fs::rename(&temp, &target) {
        let _ = fs::remove_file(&temp);
        return Err(fail(e));
    }
    Ok(fingerprint(&bytes))
}

fn temp_path(target: &Path) -> PathBuf {
    let name = target.file_name().unwrap_or_default().to_string_lossy();
    target.with_file_name(format!(".{name}.{}.aeomark-tmp", std::process::id()))
}

fn write_in_place(target: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut f = fs::OpenOptions::new().write(true).truncate(true).open(target)?;
    f.write_all(bytes)?;
    f.sync_all()
}

/// Swaps in the new content while keeping the creation time, permissions and
/// other attributes of the original file.
#[cfg(windows)]
fn replace(target: &Path, temp: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{ReplaceFileW, REPLACEFILE_IGNORE_MERGE_ERRORS};
    let wide = |p: &Path| p.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<u16>>();
    let (target, temp) = (wide(target), wide(temp));
    let ok = unsafe {
        ReplaceFileW(
            target.as_ptr(),
            temp.as_ptr(),
            std::ptr::null(),
            REPLACEFILE_IGNORE_MERGE_ERRORS,
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn replace(target: &Path, temp: &Path) -> io::Result<()> {
    fs::set_permissions(temp, fs::metadata(target)?.permissions())?;
    fs::rename(temp, target)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(bytes: &[u8]) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("笔记 a.md");
        fs::write(&path, bytes).unwrap();
        (dir, path)
    }

    #[test]
    fn round_trips_every_supported_encoding() {
        let text = "# 标题\r\n\r\ntext\nmixed\r\n没有结尾换行 😀";
        for enc in ["UTF-8", "UTF-8 BOM", "UTF-16 LE", "UTF-16 BE", "GB18030"] {
            let original = encode(text, enc).unwrap();
            let (_dir, path) = file(&original);
            let doc = read(&path).unwrap();
            assert_eq!((doc.text.as_str(), doc.encoding), (text, enc));
            write(&path, &doc.text, doc.encoding, Some(&doc.fingerprint)).unwrap();
            assert_eq!(fs::read(&path).unwrap(), original, "{enc}");
        }
    }

    #[test]
    fn refuses_binary_files() {
        let (_dir, path) = file(&[0x89, b'P', b'N', b'G', 0, 0, 1]);
        assert!(read(&path).is_err());
    }

    #[test]
    fn empty_file_opens() {
        let (_dir, path) = file(b"");
        assert_eq!(read(&path).unwrap().text, "");
    }

    #[test]
    fn detects_changes_made_by_other_programs() {
        let (_dir, path) = file(b"one");
        let doc = read(&path).unwrap();
        fs::write(&path, "two").unwrap();
        let result = write(&path, "mine", "UTF-8", Some(&doc.fingerprint));
        assert_eq!(result, Err(SaveError::Conflict));
        assert_eq!(fs::read(&path).unwrap(), b"two");
        write(&path, "mine", "UTF-8", None).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"mine");
    }

    #[test]
    fn stamps_tell_changed_and_gone_files() {
        let (_dir, path) = file(b"one");
        let before = stamp_of(&path).unwrap();
        assert_eq!(stamp_of(&path).unwrap(), before);
        fs::write(&path, "three").unwrap();
        let after = stamp_of(&path).unwrap();
        assert!(!after.is_empty() && after != before);
        fs::remove_file(&path).unwrap();
        assert_eq!(stamp_of(&path), Some(String::new()));
        #[cfg(windows)]
        if let Some(drive) = ('D'..='Z').map(|c| format!("{c}:\\")).find(|d| !Path::new(d).exists()) {
            assert_eq!(stamp_of(&Path::new(&drive).join("a.md")), None);
        }
    }

    #[test]
    fn leaves_no_temporary_files_and_returns_the_new_fingerprint() {
        let (dir, path) = file(b"one");
        let print = write(&path, "two", "UTF-8", None).unwrap();
        assert_eq!(fingerprint_of(&path), Some(print));
        let fresh = dir.path().join("new.md");
        write(&fresh, "x", "UTF-8", None).unwrap();
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn read_only_file_is_left_alone() {
        let (_dir, path) = file(b"one");
        let mut perms = fs::metadata(&path).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&path, perms.clone()).unwrap();
        assert!(matches!(write(&path, "two", "UTF-8", None), Err(SaveError::Failed(_))));
        assert_eq!(fs::read(&path).unwrap(), b"one");
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        fs::set_permissions(&path, perms).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn keeps_the_creation_time() {
        let (_dir, path) = file(b"one");
        let created = fs::metadata(&path).unwrap().created().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(50));
        write(&path, "two", "UTF-8", None).unwrap();
        assert_eq!(fs::metadata(&path).unwrap().created().unwrap(), created);
    }
}
