#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::{Arc, Mutex};
use tauri::{Manager, Url, WebviewUrl, WebviewWindowBuilder};

/// Video tools (zoom to fill, crop, pan, picture sliders) injected into every page.
const INJECT_JS: &str = include_str!("inject.js");

/// Tracker hosts blocked at the network level (see blocklist.txt).
#[allow(dead_code)]
const BLOCKLIST: &str = include_str!("blocklist.txt");

/// Special host used by inject.js to talk to this program. A navigation to
/// https://streamfill.invalid/<command> is caught below and never leaves the PC.
const CMD_HOST: &str = "streamfill.invalid";

/// Sites that may open inside this window (the site and all its subdomains).
/// Everything else opens in your normal browser. To add a site, add its domain here
/// and add a tile in src/index.html.
const ALLOWED: &[&str] = &[
    // YouTube, including Google sign-in
    "youtube.com",
    "google.com",
    // Amazon Prime Video, including Amazon sign-in
    "primevideo.com",
    "amazon.com",
    "amazon.in",
    "amazon.co.uk",
    "amazon.de",
    "amazon.co.jp",
    "amazon.ca",
    "amazon.com.au",
    // Crunchyroll
    "crunchyroll.com",
    // Netflix
    "netflix.com",
    // Disney+
    "disneyplus.com",
    "disney.com",
    "hotstar.com",
];

fn host_allowed(host: &str) -> bool {
    ALLOWED
        .iter()
        .any(|d| host == *d || host.ends_with(&format!(".{d}")))
}

/// WebView2 start-up options: wry's defaults plus DNS-level blocking of the tracker list.
#[cfg(windows)]
fn browser_args() -> String {
    let rules: Vec<String> = BLOCKLIST
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .flat_map(|d| [format!("MAP {d} ~NOTFOUND"), format!("MAP *.{d} ~NOTFOUND")])
        .collect();
    format!(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --host-resolver-rules=\"{}\"",
        rules.join(", ")
    )
}

/// Runs a command sent from the page (Home button, full screen).
fn run_command(app: &tauri::AppHandle, home: &Arc<Mutex<Option<Url>>>, cmd: &str) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    match cmd {
        "home" => {
            let target = home
                .lock()
                .unwrap()
                .as_ref()
                .map(|u| u.to_string())
                .unwrap_or_else(|| "http://tauri.localhost/".to_string());
            if let Ok(js) = serde_json::to_string(&target) {
                let _ = win.eval(format!("window.location.replace({js})"));
            }
        }
        "fullscreen" => {
            let on = win.is_fullscreen().unwrap_or(false);
            let _ = win.set_fullscreen(!on);
        }
        _ => {}
    }
}

/// Decides whether the window may navigate to `url`.
fn handle_navigation(app: &tauri::AppHandle, home: &Arc<Mutex<Option<Url>>>, url: &Url) -> bool {
    if matches!(
        url.scheme(),
        "about" | "blob" | "data" | "javascript" | "tauri" | "asset" | "ipc"
    ) {
        return true;
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();

    // The app's own home screen. Remember its address so the Home button can return to it.
    let is_dev_server = cfg!(debug_assertions) && (host == "127.0.0.1" || host == "localhost");
    if host == "tauri.localhost" || is_dev_server {        *home.lock().unwrap() = Some(url.clone());
        return true;
    }
    // Commands from inject.js.
    if host == CMD_HOST {
        let cmd = url.path().trim_matches('/').to_string();
        let app = app.clone();
        let home = home.clone();
        std::thread::spawn(move || run_command(&app, &home, &cmd));
        return false;
    }
    if host_allowed(&host) {
        return true;
    }
    // Not a streaming site: open it in the default browser instead.
    let _ = open::that(url.as_str());
    false
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            let home: Arc<Mutex<Option<Url>>> = Arc::new(Mutex::new(None));

            let builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("StreamFill")
                    .inner_size(1280.0, 800.0)
                    .min_inner_size(640.0, 400.0)
                    .initialization_script(INJECT_JS)
                    .on_navigation(move |url| handle_navigation(&handle, &home, url));

            #[cfg(windows)]
            let builder = builder.additional_browser_args(&browser_args());

            builder.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running StreamFill");
}
