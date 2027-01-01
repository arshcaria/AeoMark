#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backup;
mod document;
#[cfg(windows)]
mod maximize_button;

use document::{Document, SaveError};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{webview::PageLoadEvent, AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::StateFlags;

const MARKDOWN_EXTENSIONS: &[&str] = &["md", "markdown", "mdown", "mkd", "txt"];

#[tauri::command(async)]
fn read_document(path: PathBuf) -> Result<Document, String> {
    document::read(&path)
}

#[tauri::command(async)]
fn write_document(
    path: PathBuf,
    text: String,
    encoding: String,
    expected: Option<String>,
) -> Result<String, SaveError> {
    document::write(&path, &text, &encoding, expected.as_deref())
}

/// Hash of the file as it is on disk now, or `None` if it cannot be read.
#[tauri::command(async)]
fn disk_fingerprint(path: PathBuf) -> Option<String> {
    document::fingerprint_of(&path)
}

/// See `document::stamp_of`.
#[tauri::command(async)]
fn disk_stamp(path: PathBuf) -> Option<String> {
    document::stamp_of(&path)
}

/// Files passed on the command line (double-click / "Open with") that the page
/// has not opened yet.
#[derive(Default)]
struct Waiting(Mutex<Vec<PathBuf>>);

impl Waiting {
    fn add(&self, arguments: impl Iterator<Item = PathBuf>, directory: &Path) {
        let files = arguments.map(|p| directory.join(p)).filter(|p| p.is_file());
        self.0.lock().unwrap().extend(files.map(|p| std::path::absolute(&p).unwrap_or(p)));
    }
}

#[tauri::command]
fn take_files(waiting: State<Waiting>) -> Vec<PathBuf> {
    std::mem::take(&mut waiting.0.lock().unwrap())
}

/// Used by scripts/install.ps1 to bring back the tabs after an update.
#[tauri::command]
fn reopen_requested() -> bool {
    std::env::args_os().any(|a| a == "--reopen")
}

#[tauri::command(async)]
fn pick_open(window: WebviewWindow, all_files: String) -> Option<PathBuf> {
    window
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("Markdown", MARKDOWN_EXTENSIONS)
        .add_filter(&all_files, &["*"])
        .blocking_pick_file()
        .and_then(|f| f.into_path().ok())
}

#[tauri::command(async)]
fn pick_save(window: WebviewWindow, suggested: String, all_files: String) -> Option<PathBuf> {
    let suggested = Path::new(&suggested);
    let mut dialog = window
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("Markdown", MARKDOWN_EXTENSIONS)
        .add_filter(&all_files, &["*"]);
    if let Some(name) = suggested.file_name() {
        dialog = dialog.set_file_name(name.to_string_lossy());
    }
    if let Some(dir) = suggested.parent().filter(|d| d.is_dir()) {
        dialog = dialog.set_directory(dir);
    }
    dialog.blocking_save_file().and_then(|f| f.into_path().ok())
}

/// Opens a link from the document in the default browser or mail client.
/// Documents are untrusted, so anything that could launch a program is refused.
#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    if !["http://", "https://", "mailto:"].iter().any(|s| lower.starts_with(s)) {
        return Err(format!("@link|{url}"));
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// Shows a file in the file manager.
#[tauri::command(async)]
fn reveal(app: AppHandle, path: PathBuf) -> Result<(), String> {
    app.opener().reveal_item_in_dir(path).map_err(|e| e.to_string())
}

fn main() {
    let waiting = Waiting::default();
    waiting.add(std::env::args_os().skip(1).map(PathBuf::from), &std::env::current_dir().unwrap_or_default());

    let mut builder = tauri::Builder::default();
    // Tests must not send their files to a window that the user has open.
    if std::env::var_os("AEOMARK_SEPARATE").is_none() {
        // Has to be the first plugin. Files opened later become tabs.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, arguments, directory| {
            app.state::<Waiting>().add(arguments.into_iter().skip(1).map(PathBuf::from), Path::new(&directory));
            let _ = app.emit("files-waiting", ());
            if let Some(window) = app.get_webview_window("main") {
                if window.is_minimized().unwrap_or(false) {
                    let _ = window.unminimize();
                }
                let _ = window.set_focus();
            }
        }));
    }
    builder
        .manage(waiting)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .build(),
        )
        .setup(|app| {
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                maximize_button::attach(&window);
            }
            Ok(())
        })
        // The window starts hidden so that it never flashes white in dark mode.
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Finished {
                let window = webview.window();
                let _ = window.show();
                let _ = window.set_focus();
            }
        })
        .invoke_handler(tauri::generate_handler![
            read_document,
            write_document,
            disk_fingerprint,
            disk_stamp,
            take_files,
            reopen_requested,
            pick_open,
            pick_save,
            reveal,
            open_external,
            backup::write_backup,
            backup::remove_backup,
            backup::read_backups
        ])
        .run(tauri::generate_context!())
        .expect("failed to start AeoMark");
}
