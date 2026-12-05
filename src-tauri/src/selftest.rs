//! Self-test mode: launched with `GITOOL_SELFTEST=<check>`, the app runs that check in
//! the real window, prints the result as one JSON line and quits. This is how the diff
//! benchmark is run from a script, and how a build is proven to start at all.
//!
//! The window has to be drawn (a covered window gets no animation frames), but it must not
//! get in the way of whoever is working at the machine. On a Mac with its built-in display
//! and another one, it goes onto the built-in display (`GITOOL_SELFTEST_DISPLAY` picks
//! another), stays on top there, and the app is never activated, so the app in front keeps
//! the keyboard. With a single display it comes to the front and takes focus, as it always
//! did.

use std::sync::OnceLock;
use std::time::Duration;

use serde::Serialize;
use tauri::Manager;

/// Names the check to run. Absent in a normal launch.
const MODE_ENV: &str = "GITOOL_SELFTEST";
/// Optional JSON object with the check's parameters.
const ARGS_ENV: &str = "GITOOL_SELFTEST_ARGS";
/// Optional file to write the result to, in addition to stdout.
const OUT_ENV: &str = "GITOOL_SELFTEST_OUT";
/// A self-test that has not reported within this time counts as failed.
const TIMEOUT: Duration = Duration::from_secs(900);
/// Printed before the result so a script can find the line.
const RESULT_MARKER: &str = "GITOOL_SELFTEST_RESULT";
/// Which display the window goes on: `builtin` (the default), `external` (the first other
/// display; for comparing the two), or `current`: wherever macOS puts it, in front and
/// with focus, as before there was a choice.
const DISPLAY_ENV: &str = "GITOOL_SELFTEST_DISPLAY";

/// Whether this launch is a self-test.
pub fn active() -> bool {
    std::env::var_os(MODE_ENV).is_some()
}

/// Where the window was put, for the report.
static PLACEMENT: OnceLock<serde_json::Value> = OnceLock::new();

#[derive(Serialize)]
pub struct SelftestConfig {
    mode: String,
    args: serde_json::Value,
}

/// What the page should check, or `None` in a normal launch.
#[tauri::command]
pub fn selftest_config() -> Result<Option<SelftestConfig>, String> {
    let Ok(mode) = std::env::var(MODE_ENV) else {
        return Ok(None);
    };
    let args = match std::env::var(ARGS_ENV) {
        Ok(text) => serde_json::from_str(&text)
            .map_err(|error| format!("{ARGS_ENV} is not valid JSON: {error}"))?,
        Err(_) => serde_json::Value::Null,
    };
    Ok(Some(SelftestConfig { mode, args }))
}

/// Receives the page's result, records it and quits the app.
#[tauri::command]
pub fn selftest_report(app: tauri::AppHandle, report: serde_json::Value) {
    let mut report = report;
    if let Some(fields) = report.as_object_mut() {
        fields.insert("display".into(), display_report(&app));
    }
    println!("{RESULT_MARKER} {report}");
    let failed = report.get("error").is_some();
    // The throwaway database a self-test gets when it names none (see `data_dir`).
    if std::env::var_os(gitool_core::store::DATA_DIR_ENV).is_none()
        && let Some(dir) = data_dir()
    {
        let _ = std::fs::remove_dir_all(dir);
    }
    if let Ok(path) = std::env::var(OUT_ENV)
        && let Err(error) = std::fs::write(&path, format!("{report:#}\n"))
    {
        eprintln!("could not write the self-test result to {path}: {error}");
    }
    app.exit(i32::from(failed));
}

/// Prints a line from the page on stderr. A self-test has no console anyone can see, so
/// this is how its progress and its errors become visible to the script running it.
#[tauri::command]
pub fn selftest_log(message: String) {
    eprintln!("[page] {message}");
}

/// Answers after `ms` milliseconds (at most the self-test's own time limit; at once in a
/// normal launch). A window that is not drawn (the screen locked) has its timers slowed
/// to about one a minute, while its round trips to the backend are not slowed: a
/// self-test that must keep time whatever the screen does waits here.
#[tauri::command]
pub async fn selftest_wait(ms: u64) {
    if !active() {
        return;
    }
    let wait = Duration::from_millis(ms).min(TIMEOUT);
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(wait)).await;
}

/// In self-test mode, the database lives in a fresh temporary directory unless
/// `GITOOL_DATA_DIR` names one, so that no self-test ever reads or writes a real one.
pub fn data_dir() -> Option<std::path::PathBuf> {
    std::env::var_os(MODE_ENV)?;
    let dir = std::env::temp_dir().join(format!("gitool-selftest-{}", std::process::id()));
    Some(dir)
}

/// Self-test only: the window is created hidden and without focus, so that `prepare` can
/// put it on the right display before it is shown. A normal launch is left alone.
pub fn adjust_config(config: &mut tauri::Config) {
    if !active() {
        return;
    }
    for window in &mut config.app.windows {
        window.visible = false;
        window.focus = false;
    }
}

/// In self-test mode: shows the window where it is drawn without getting in anyone's way
/// (see the module comment), keeps it on top so that nothing on its display covers it,
/// and makes sure the process ends even if the page never reports.
pub fn prepare(app: &tauri::App) {
    if !active() {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let placement = place(&window);
        let _ = PLACEMENT.set(placement);
    }
    std::thread::spawn(|| {
        std::thread::sleep(TIMEOUT);
        eprintln!("GITOOL_SELFTEST_TIMEOUT no report within {TIMEOUT:?}");
        std::process::exit(3);
    });
}

/// Puts the window on the chosen display and shows it. Returns what was done, for the report.
fn place(window: &tauri::WebviewWindow) -> serde_json::Value {
    let wanted = std::env::var(DISPLAY_ENV).unwrap_or_default();
    let wanted = match wanted.as_str() {
        "" | "builtin" => "builtin",
        "external" | "current" => wanted.as_str(),
        other => {
            eprintln!("{DISPLAY_ENV}={other:?} is not builtin, external or current; using builtin");
            "builtin"
        }
    };
    let screens = screens::list();
    let target = match wanted {
        // With a single display there is nowhere else to go, so it is used as before.
        _ if screens.len() < 2 => None,
        "builtin" => screens.iter().find(|screen| screen.builtin),
        "external" => screens.iter().find(|screen| !screen.builtin),
        _ => None,
    };
    let _ = window.set_always_on_top(true);
    let Some(screen) = target else {
        let _ = window.show();
        let _ = window.set_focus();
        let reason = match wanted {
            "current" => "asked for the current display",
            _ if screens.len() < 2 => "only one display",
            _ => "no such display",
        };
        return serde_json::json!({ "placement": "current", "reason": reason, "activated": true });
    };
    // Centred in the part of the display the menu bar and Dock leave free, at the size the
    // window already has (the benchmark measures at 1280x768).
    let scale = window.scale_factor().unwrap_or(1.0);
    let size = window
        .outer_size()
        .map(|size| size.to_logical::<f64>(scale))
        .unwrap_or(tauri::LogicalSize::new(1280.0, 800.0));
    let [x, y, width, height] = screen.visible;
    let left = x + ((width - size.width) / 2.0).max(0.0);
    let top = y + ((height - size.height) / 2.0).max(0.0);
    let _ = window.set_position(tauri::LogicalPosition::new(left, top));
    // Shown without `set_focus`, which would activate the app; the app is not activated at
    // launch either (see `run`), so the app in front keeps the keyboard.
    let _ = window.show();
    serde_json::json!({ "placement": wanted, "activated": false })
}

/// The display the window is on when the result is reported: name, scale factor, size,
/// and whether it is the built-in one, so that numbers can be told apart by display.
fn display_report(app: &tauri::AppHandle) -> serde_json::Value {
    let mut report = PLACEMENT
        .get()
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    let Some(window) = app.get_webview_window("main") else {
        return report;
    };
    if let (Some(fields), Ok(Some(monitor))) = (report.as_object_mut(), window.current_monitor()) {
        let scale = monitor.scale_factor();
        let size = monitor.size().to_logical::<f64>(scale);
        let origin = monitor.position().to_logical::<f64>(scale);
        let screens = screens::list();
        let screen = screens
            .iter()
            .find(|screen| screen.bounds[0] == origin.x && screen.bounds[1] == origin.y);
        let name = screen.map_or_else(
            || monitor.name().cloned(),
            |screen| Some(screen.name.clone()),
        );
        // Whether the whole window lies in the part of the display the menu bar and Dock
        // leave free.
        let window_scale = window.scale_factor().unwrap_or(scale);
        let inside = match (screen, window.outer_position(), window.outer_size()) {
            (Some(screen), Ok(position), Ok(size)) => {
                let position = position.to_logical::<f64>(window_scale);
                let size = size.to_logical::<f64>(window_scale);
                let [x, y, width, height] = screen.visible;
                Some(
                    position.x >= x
                        && position.y >= y
                        && position.x + size.width <= x + width
                        && position.y + size.height <= y + height,
                )
            }
            _ => None,
        };
        let builtin = screen.map(|screen| screen.builtin);
        fields.insert("windowInside".into(), inside.into());
        fields.insert("name".into(), name.into());
        fields.insert("scaleFactor".into(), scale.into());
        fields.insert(
            "size".into(),
            format!("{}x{}", size.width, size.height).into(),
        );
        fields.insert(
            "pixels".into(),
            format!("{}x{}", monitor.size().width, monitor.size().height).into(),
        );
        fields.insert("builtin".into(), builtin.into());
    }
    report
}

/// The Mac's displays, from AppKit and CoreGraphics. Built-in is CoreGraphics' answer, not
/// a guess from the name (which is localized).
#[cfg(target_os = "macos")]
mod screens {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSScreen;
    use objc2_core_graphics::{CGDisplayBounds, CGDisplayIsBuiltin, CGMainDisplayID};
    use objc2_foundation::{NSNumber, NSString};

    pub struct Screen {
        /// As System Settings shows it (localized).
        pub name: String,
        pub builtin: bool,
        /// Left, top, width, height in points, where windows are placed: the origin is the
        /// main display's top-left corner and y grows downwards.
        pub bounds: [f64; 4],
        /// The part the menu bar and the Dock leave free, in the same coordinates.
        pub visible: [f64; 4],
    }

    /// Empty off the main thread, where AppKit cannot be asked.
    pub fn list() -> Vec<Screen> {
        let Some(mtm) = MainThreadMarker::new() else {
            return Vec::new();
        };
        let main_height = CGDisplayBounds(CGMainDisplayID()).size.height;
        let number_key = NSString::from_str("NSScreenNumber");
        NSScreen::screens(mtm)
            .iter()
            .filter_map(|screen| {
                let id = screen
                    .deviceDescription()
                    .objectForKey(&number_key)?
                    .downcast::<NSNumber>()
                    .ok()?
                    .unsignedIntValue();
                let bounds = CGDisplayBounds(id);
                // AppKit's frames start at the bottom left with y growing upwards.
                let visible = screen.visibleFrame();
                Some(Screen {
                    name: screen.localizedName().to_string(),
                    builtin: CGDisplayIsBuiltin(id),
                    bounds: [
                        bounds.origin.x,
                        bounds.origin.y,
                        bounds.size.width,
                        bounds.size.height,
                    ],
                    visible: [
                        visible.origin.x,
                        main_height - (visible.origin.y + visible.size.height),
                        visible.size.width,
                        visible.size.height,
                    ],
                })
            })
            .collect()
    }
}

#[cfg(not(target_os = "macos"))]
mod screens {
    pub struct Screen {
        pub name: String,
        pub builtin: bool,
        pub bounds: [f64; 4],
        pub visible: [f64; 4],
    }

    pub fn list() -> Vec<Screen> {
        Vec::new()
    }
}
