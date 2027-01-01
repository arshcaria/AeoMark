//! Changes that were not saved, kept in the data folder of AeoMark until they are.

use crate::document::{self, SaveError};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

fn folder(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("backup"))
}

/// Ids become file names, so they must not lead anywhere else.
fn file(folder: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err(format!("bad backup id: {id}"));
    }
    Ok(folder.join(format!("{id}.json")))
}

fn write(folder: &Path, id: &str, content: &str) -> Result<(), String> {
    let path = file(folder, id)?;
    fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    // Replaces the previous backup only once the new one is complete.
    document::write(&path, content, "UTF-8", None).map(|_| ()).map_err(|e| match e {
        SaveError::Conflict => "conflict".into(),
        SaveError::Failed(message) => message,
    })
}

fn remove(folder: &Path, id: &str) -> Result<(), String> {
    match fs::remove_file(file(folder, id)?) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// Oldest first. Files that cannot be read stay where they are.
fn read(folder: &Path) -> Vec<(String, String)> {
    let Ok(entries) = fs::read_dir(folder) else { return Vec::new() };
    let mut found: Vec<_> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension()? != "json" {
                return None;
            }
            let id = path.file_stem()?.to_str()?.to_owned();
            file(folder, &id).ok()?;
            Some((entry.metadata().ok()?.modified().ok()?, id, fs::read_to_string(&path).ok()?))
        })
        .collect();
    found.sort();
    found.into_iter().map(|(_, id, content)| (id, content)).collect()
}

#[tauri::command(async)]
pub fn write_backup(app: AppHandle, id: String, content: String) -> Result<(), String> {
    write(&folder(&app)?, &id, &content)
}

#[tauri::command(async)]
pub fn remove_backup(app: AppHandle, id: String) -> Result<(), String> {
    remove(&folder(&app)?, &id)
}

#[tauri::command(async)]
pub fn read_backups(app: AppHandle) -> Result<Vec<(String, String)>, String> {
    Ok(read(&folder(&app)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_replaces_and_removes() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("backup");
        assert!(read(&folder).is_empty());
        write(&folder, "a-1", "one").unwrap();
        write(&folder, "a-1", "二").unwrap();
        fs::write(folder.join(".b.json.1.aeomark-tmp"), "half").unwrap();
        assert_eq!(read(&folder), [("a-1".to_string(), "二".to_string())]);
        remove(&folder, "a-1").unwrap();
        remove(&folder, "a-1").unwrap();
        assert!(read(&folder).is_empty());
    }

    #[test]
    fn ids_cannot_leave_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        for id in ["", "..", "../x", "a\\b", "C:x", "a.b"] {
            assert!(write(dir.path(), id, "x").is_err());
            assert!(remove(dir.path(), id).is_err());
        }
    }
}
