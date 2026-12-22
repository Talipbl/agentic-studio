use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, RunEvent};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const BACKEND_HOST: &str = "127.0.0.1";
const BACKEND_PORT: u16 = 47821;
const BACKEND_READY_TIMEOUT: Duration = Duration::from_secs(30);

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

struct BackendProcess(Mutex<Option<Child>>);

fn project_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("src-tauri klasörünün bir üst dizini olmalı")
        .to_path_buf()
}

fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        path
    }
}

fn runtime_has_backend(root: &Path) -> bool {
    root.join("server").join("src").join("index.ts").exists()
}

fn packaged_runtime_root(app: &AppHandle) -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Ok(resource_dir) = app.path().resource_dir() {
        let resource_dir = strip_verbatim_prefix(resource_dir);
        candidates.push(resource_dir.join("runtime"));
        candidates.push(resource_dir);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let dir = strip_verbatim_prefix(dir.to_path_buf());
            candidates.push(dir.join("runtime"));
            candidates.push(dir.join("resources").join("runtime"));
        }
    }

    for candidate in &candidates {
        if runtime_has_backend(candidate) {
            return Ok(candidate.clone());
        }
    }

    Err(format!(
        "Paketlenmiş arka uç bulunamadı. Denenen yollar: {}",
        candidates
            .iter()
            .map(|path| path.display().to_string())
            .collect::<Vec<_>>()
            .join(", ")
    ))
}

fn runtime_root(app: &AppHandle) -> Result<PathBuf, String> {
    if cfg!(debug_assertions) {
        Ok(project_root())
    } else {
        packaged_runtime_root(app)
    }
}

fn node_binary(root: &Path) -> PathBuf {
    let bundled = if cfg!(windows) {
        root.join("node").join("node.exe")
    } else {
        root.join("node").join("node")
    };
    if bundled.exists() {
        bundled
    } else {
        PathBuf::from("node")
    }
}

fn backend_addr() -> SocketAddr {
    SocketAddr::from(([127, 0, 0, 1], BACKEND_PORT))
}

fn backend_is_listening() -> bool {
    TcpStream::connect_timeout(&backend_addr(), Duration::from_millis(200)).is_ok()
}

fn start_backend(app: &AppHandle) -> Result<Child, String> {
    let root = runtime_root(app)?;
    let tsx_cli = root
        .join("node_modules")
        .join("tsx")
        .join("dist")
        .join("cli.mjs");
    let entry = root.join("server").join("src").join("index.ts");

    if !tsx_cli.exists() {
        return Err(if cfg!(debug_assertions) {
            "Node bağımlılıkları bulunamadı. Proje klasöründe `npm install` çalıştırın.".into()
        } else {
            format!(
                "Paketlenmiş Node bağımlılıkları bulunamadı: {}",
                tsx_cli.display()
            )
        });
    }
    if !entry.exists() {
        return Err(format!(
            "Arka uç giriş dosyası bulunamadı: {}",
            entry.display()
        ));
    }

    let mut command = Command::new(node_binary(&root));
    command
        .arg(&tsx_cli)
        .arg(&entry)
        .current_dir(&root)
        .env("MAR_HOST", BACKEND_HOST)
        .env("MAR_PORT", BACKEND_PORT.to_string())
        .env("MAR_RUNTIME_ROOT", &root)
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());

    #[cfg(all(windows, not(debug_assertions)))]
    command.creation_flags(CREATE_NO_WINDOW);

    command.spawn().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            "Node.js bulunamadı. Node.js kurulu olduğundan ve PATH içinde yer aldığından emin olun."
                .into()
        } else {
            format!("Node arka uç başlatılamadı: {error}")
        }
    })
}

fn wait_for_backend(child: &mut Child) -> Result<(), String> {
    let started = Instant::now();
    while started.elapsed() < BACKEND_READY_TIMEOUT {
        if backend_is_listening() {
            return Ok(());
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                return Err(format!(
                    "Arka uç beklenmeden kapandı ({status}). 47821 portunun boş olduğundan emin olun."
                ));
            }
            Ok(None) => thread::sleep(Duration::from_millis(150)),
            Err(error) => return Err(format!("Arka uç durumu okunamadı: {error}")),
        }
    }
    Err("Arka uç 30 saniye içinde hazır olmadı.".into())
}

fn stop_backend(state: &BackendProcess) {
    if let Ok(mut guard) = state.0.lock() {
        if let Some(child) = guard.as_mut() {
            #[cfg(windows)]
            {
                let pid = child.id().to_string();
                let _ = Command::new("taskkill")
                    .args(["/PID", &pid, "/T", "/F"])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
            #[cfg(not(windows))]
            {
                let _ = child.kill();
            }
            let _ = child.wait();
        }
        *guard = None;
    }
}

fn launch_backend(app: &AppHandle) -> Result<Option<Child>, String> {
    if backend_is_listening() {
        return Err(
            "47821 portu kullanımda. Açık bir arka uç veya başka bir uygulama varsa kapatıp yeniden deneyin."
                .into(),
        );
    }

    let mut child = start_backend(app)?;
    if let Err(error) = wait_for_backend(&mut child) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    Ok(Some(child))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let child = launch_backend(app.handle())?;
            app.manage(BackendProcess(Mutex::new(child)));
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
