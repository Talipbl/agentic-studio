use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use tauri::{Manager, RunEvent};

struct BackendProcess(Mutex<Option<Child>>);

fn project_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("src-tauri klasörünün bir üst dizini olmalı")
        .to_path_buf()
}

fn start_backend() -> std::io::Result<Child> {
    let root = project_root();
    let tsx_cli = root
        .join("node_modules")
        .join("tsx")
        .join("dist")
        .join("cli.mjs");
    let entry = root.join("server").join("src").join("index.ts");

    Command::new("node")
        .arg(tsx_cli)
        .arg(entry)
        .current_dir(&root)
        .env("MAR_HOST", "127.0.0.1")
        .env("MAR_PORT", "47821")
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()
}

fn stop_backend(state: &BackendProcess) {
    if let Ok(mut guard) = state.0.lock() {
        if let Some(child) = guard.as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
        *guard = None;
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let child = start_backend().map_err(|error| {
                format!("Node arka uç başlatılamadı: {error}")
            })?;
            app.manage(BackendProcess(Mutex::new(Some(child))));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Tauri uygulaması başlatılamadı")
        .run(|app, event| {
            if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
                if let Some(state) = app.try_state::<BackendProcess>() {
                    stop_backend(&state);
                }
            }
        });
}
