//! PageMage backend.

pub mod commands;
pub mod error;
pub mod fileio;
pub mod fonts;
pub mod pdf;
pub mod recovery;
pub mod vault;

use tauri::{Emitter, Manager};

/// Extracts document paths from a process argument list.
pub fn document_args<I: IntoIterator<Item = String>>(args: I) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter(|a| {
            let l = a.to_ascii_lowercase();
            l.ends_with(".pdf") || l.ends_with(".docx")
        })
        .collect()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial = document_args(std::env::args());
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // A second launch forwards its files to this instance.
            let files = document_args(argv);
            if !files.is_empty() {
                let _ = app.emit("open-files", files);
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(commands::PendingFiles(std::sync::Mutex::new(initial)))
        .invoke_handler(tauri::generate_handler![
            commands::read_file,
            commands::write_file,
            commands::take_pending_files,
            commands::pdf_redact,
            commands::pdf_decrypt,
            commands::pdf_encrypt,
            commands::pdf_is_encrypted,
            commands::system_font,
            commands::vault_load,
            commands::vault_save,
            commands::recovery_save,
            commands::recovery_list,
            commands::recovery_load,
            commands::recovery_clear,
        ])
        .run(tauri::generate_context!())
        .expect("error while running PageMage");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_document_args() {
        let args = vec![
            "PageMage.exe".to_string(),
            "C:\\a.PDF".into(),
            "--flag".into(),
            "C:\\b.docx".into(),
            "C:\\c.txt".into(),
        ];
        assert_eq!(
            document_args(args),
            vec!["C:\\a.PDF".to_string(), "C:\\b.docx".into()]
        );
    }
}
