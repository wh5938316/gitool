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

use std::collections::BTreeSet;
use std::sync::{Mutex, OnceLock, PoisonError};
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
/// The folder `selftest_snapshot` saves pictures in. Without it no picture is taken.
const SHOTS_ENV: &str = "GITOOL_SELFTEST_SHOTS";
/// How long a snapshot may take before it counts as failed.
const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(20);
/// `<start>+<length>` in milliseconds: the window is hidden that long after launch and for
/// that long, then shown again. A window that is not drawn, as a sleeping display leaves it,
/// without touching the display: to see what a self-test does without animation frames.
const BLACKOUT_ENV: &str = "GITOOL_SELFTEST_BLACKOUT";

/// Whether this launch is a self-test.
pub fn active() -> bool {
    std::env::var_os(MODE_ENV).is_some()
}

/// Where the window was put, for the report.
static PLACEMENT: OnceLock<serde_json::Value> = OnceLock::new();

/// The paths of the files served with the workers' policy (worker_policy.rs) so far: the
/// report says how many, and which of the workers the page started were among them.
static STAMPED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Notes that the file at `path` was served with the workers' policy. Self-test only.
pub fn note_stamped(path: &str) {
    if !active() {
        return;
    }
    STAMPED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(path.to_owned());
}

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

/// Self-test only: keeps every content security policy violation the page sees, from before
/// its document is parsed (selftest-csp.js). A plugin's initialization script is a WebKit
/// user script, which the page's own policy does not apply to.
pub fn policy_watch<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("selftest-policy-watch")
        .initialization_script(include_str!("selftest-csp.js"))
        .build()
}

/// Receives the page's result, records it and quits the app.
///
/// The report's `policy` (the page's count of policy violations, src/bench/policy.ts) gets
/// how this very call reached the app and the policy the page was served with; the runner
/// judges all of it (`findReport` in bench/launch.mjs).
#[tauri::command]
pub fn selftest_report(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
    report: serde_json::Value,
) {
    let mut report = report;
    if let Some(fields) = report.as_object_mut() {
        fields.insert("display".into(), display_report(&app));
        let policy = fields
            .entry("policy")
            .or_insert_with(|| serde_json::json!({}));
        if let Some(policy) = policy.as_object_mut() {
            policy.insert("ipc".into(), transport(&request).into());
            policy.insert("header".into(), served_policy(&app).into());
            let stamped = STAMPED
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clone();
            add_worker_policy(policy, &stamped);
        }
    }
    println!("{RESULT_MARKER} {report}");
    // 1: a check failed; 4: void (the window was not drawn, nothing judged; 3 is the timeout).
    let code = if report.get("error").is_some() {
        1
    } else if report.get("void").is_some() {
        4
    } else {
        0
    };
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
    app.exit(code);
}

/// Adds to a report's `policy` what the app served with the workers' policy: the policy and
/// how many files got it (`workerPolicy`), and for each worker the page says it started
/// (`workers`, by the path of its script) whether its script was one of them (`stamped`).
/// The runner judges both (`policyProblem` in bench/launch.mjs).
fn add_worker_policy(
    policy: &mut serde_json::Map<String, serde_json::Value>,
    stamped: &BTreeSet<String>,
) {
    policy.insert(
        "workerPolicy".into(),
        serde_json::json!({ "text": crate::worker_policy::POLICY, "files": stamped.len() }),
    );
    let workers = policy
        .get_mut("workers")
        .and_then(serde_json::Value::as_array_mut);
    for worker in workers.into_iter().flatten() {
        if let Some(fields) = worker.as_object_mut() {
            let served = fields
                .get("path")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|path| stamped.contains(path));
            fields.insert("stamped".into(), served.into());
        }
    }
}

/// Which way a call from the page came: `custom-protocol` when it was Tauri's fetch to the
/// `ipc:` protocol, which sends the invoke key as a header, or `post-message`, Tauri's
/// fallback when that fetch fails (blocked by the page's `connect-src`, say), which sends the
/// key in the message body and only the headers the page itself gave. The fallback, once
/// taken, is kept for the rest of the page's life, so the last call shows how all went.
fn transport(request: &tauri::ipc::Request<'_>) -> &'static str {
    if request.headers().contains_key("Tauri-Invoke-Key") {
        "custom-protocol"
    } else {
        "post-message"
    }
}

/// The content security policy the app serves the page with (Tauri sets it as a header on
/// HTML only), with the script hashes Tauri adds counted rather than listed; `None` when
/// the page gets none.
fn served_policy(app: &tauri::AppHandle) -> Option<String> {
    let asset = app.asset_resolver().get("index.html".into())?;
    asset.csp_header().map(summarize_policy)
}

/// `header` with each directive's `'sha256-…'` sources (one per script file of the build)
/// replaced by their count.
fn summarize_policy(header: &str) -> String {
    header
        .split(';')
        .map(str::trim)
        .filter(|directive| !directive.is_empty())
        .map(|directive| {
            let (hashes, rest): (Vec<&str>, Vec<&str>) = directive
                .split_whitespace()
                .partition(|source| source.starts_with("'sha256-"));
            let mut said = rest.join(" ");
            if !hashes.is_empty() {
                said.push_str(&format!(" +{} script hashes", hashes.len()));
            }
            said
        })
        .collect::<Vec<_>>()
        .join("; ")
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

/// Self-test only: saves a PNG of the window's own web view as `name` in the folder
/// `GITOOL_SELFTEST_SHOTS` names, and says how large it is. Only the app's own page is
/// drawn into it (WebKit's snapshot of the web view), never the screen, so it needs no
/// Screen Recording permission and shows nothing of other windows.
#[tauri::command]
pub async fn selftest_snapshot(
    app: tauri::AppHandle,
    name: String,
    width: f64,
    height: f64,
) -> Result<serde_json::Value, String> {
    if !active() {
        return Err("snapshots are taken in self-test mode only".into());
    }
    let dir = std::env::var_os(SHOTS_ENV).ok_or_else(|| format!("{SHOTS_ENV} is not set"))?;
    // A plain file name: the page chooses the name, never the folder.
    let plain = !name.is_empty()
        && name.ends_with(".png")
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !name.starts_with('.');
    if !plain {
        return Err(format!("{name:?} is not a plain .png file name"));
    }
    let path = std::path::PathBuf::from(dir).join(&name);
    let window = app
        .get_webview_window("main")
        .ok_or("there is no main window")?;
    let (done, outcome) = std::sync::mpsc::channel();
    let target = path.clone();
    window
        .with_webview(move |webview| snapshot::take(&webview, [width, height], target, done))
        .map_err(|error| error.to_string())?;
    // The picture comes back on the main thread when WebKit has drawn it; wait off the
    // runtime's threads so nothing else stalls meanwhile.
    let (width, height) =
        tauri::async_runtime::spawn_blocking(move || outcome.recv_timeout(SNAPSHOT_TIMEOUT))
            .await
            .map_err(|error| format!("background task failed: {error}"))?
            .map_err(|_| format!("no snapshot within {SNAPSHOT_TIMEOUT:?}"))??;
    Ok(serde_json::json!({ "file": name, "width": width, "height": height }))
}

/// WebKit's snapshot of the web view, saved as PNG. The only unsafe code in the app (see
/// src-tauri/Cargo.toml): the raw web view handle wry gives out, and two WebKit and AppKit
/// methods objc2 marks unsafe.
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod snapshot {
    use std::path::{Path, PathBuf};
    use std::sync::mpsc::Sender;

    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError, NSPoint, NSRect, NSSize};
    use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};

    /// Pixels across and down, or why there is no picture.
    pub type Outcome = Result<(isize, isize), String>;

    /// Asks the web view for a picture of the page's viewport (`size`, in CSS pixels from its
    /// top left: the view itself reaches under the title bar, where the page is not drawn);
    /// `done` gets the outcome. Runs on the main thread (`with_webview` calls it there), and so
    /// does WebKit's answer, later.
    pub fn take(
        webview: &tauri::webview::PlatformWebview,
        size: [f64; 2],
        path: PathBuf,
        done: Sender<Outcome>,
    ) {
        let Some(webview) = webview.downcast_ref::<tauri_runtime_wry::Webview>() else {
            let _ = done.send(Err("the web view is not a wry one".into()));
            return;
        };
        // SAFETY: wry hands out the window's live WKWebView, and this runs on the main
        // thread, where it may be used.
        let Some(view) = (unsafe { webview.inner().cast::<WKWebView>().as_ref() }) else {
            let _ = done.send(Err("the web view handle is null".into()));
            return;
        };
        let Some(mtm) = MainThreadMarker::new() else {
            let _ = done.send(Err("not on the main thread".into()));
            return;
        };
        let answer = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
            // SAFETY: WebKit passes either a picture or an error, each valid for the call.
            let outcome = match unsafe { (image.as_ref(), error.as_ref()) } {
                (Some(image), _) => save(image, &path),
                (None, Some(error)) => Err(format!("WebKit: {}", error.localizedDescription())),
                (None, None) => Err("WebKit returned no picture".into()),
            };
            let _ = done.send(outcome);
        });
        // SAFETY: a fresh configuration, used on the main thread; the rect lies inside the
        // view's bounds; the block lives as long as WebKit holds it (it copies it).
        unsafe {
            let configuration = WKSnapshotConfiguration::new(mtm);
            configuration.setRect(NSRect::new(
                NSPoint::new(0.0, 0.0),
                NSSize::new(size[0], size[1]),
            ));
            view.takeSnapshotWithConfiguration_completionHandler(Some(&configuration), &answer);
        }
    }

    fn save(image: &NSImage, path: &Path) -> Outcome {
        let tiff = image
            .TIFFRepresentation()
            .ok_or("the picture has no bitmap")?;
        let bitmap =
            NSBitmapImageRep::imageRepWithData(&tiff).ok_or("the bitmap cannot be read")?;
        // SAFETY: an empty dictionary is a valid set of properties.
        let png = unsafe {
            bitmap.representationUsingType_properties(
                NSBitmapImageFileType::PNG,
                &NSDictionary::new(),
            )
        }
        .ok_or("the bitmap cannot be written as PNG")?;
        std::fs::write(path, png.to_vec())
            .map_err(|error| format!("cannot write {}: {error}", path.display()))?;
        Ok((bitmap.pixelsWide(), bitmap.pixelsHigh()))
    }
}

#[cfg(not(target_os = "macos"))]
mod snapshot {
    pub type Outcome = Result<(isize, isize), String>;

    pub fn take(
        _webview: &tauri::webview::PlatformWebview,
        _size: [f64; 2],
        _path: std::path::PathBuf,
        done: std::sync::mpsc::Sender<Outcome>,
    ) {
        let _ = done.send(Err("snapshots are only implemented on macOS".into()));
    }
}

/// Names the helper (`gitool-helper`, by an absolute path) a self-test's machines are reached
/// with: one of this build, which the runner built.
const HELPER_ENV: &str = "GITOOL_SELFTEST_HELPER";
/// The machines the runner set up, as JSON: `{"home": <folder>, "machines": {<target>:
/// <data folder> | null}}`, every folder a temporary one; `null`: no helper there.
const MACHINES_ENV: &str = "GITOOL_SELFTEST_MACHINES";

#[derive(serde::Deserialize)]
struct SetUpMachines {
    home: std::path::PathBuf,
    machines: std::collections::BTreeMap<String, Option<std::path::PathBuf>>,
}

/// In a self-test whose runner set up machines (`GITOOL_SELFTEST_HELPER`): what reaches them,
/// helpers started as tests start them. `None` otherwise, a normal launch always.
pub fn helper_connector() -> Option<Result<gitool_core::remote::links::HelperConnector, String>> {
    use gitool_core::remote::links::{HelperConnector, HelperPlace};
    if !active() {
        return None;
    }
    let program = std::env::var_os(HELPER_ENV)?;
    let set_up = std::env::var(MACHINES_ENV)
        .map_err(|_| format!("{MACHINES_ENV} is not set"))
        .and_then(|text| {
            serde_json::from_str::<SetUpMachines>(&text)
                .map_err(|error| format!("{MACHINES_ENV}: {error}"))
        });
    Some(set_up.and_then(|set_up| {
        let machines = set_up
            .machines
            .into_iter()
            .map(|(target, data)| {
                let place = data.map_or(HelperPlace::Missing, HelperPlace::Data);
                (target, place)
            })
            .collect();
        HelperConnector::new(
            std::path::Path::new(&program),
            &set_up.home,
            &std::env::temp_dir(),
            std::env::var_os("PATH").unwrap_or_default(),
            machines,
        )
    }))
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
        let blackout = blackout();
        // A blackout from the start: the window is first shown when it ends, after the page
        // has started in a window nobody can see.
        let from_start = blackout.is_some_and(|(start, _)| start.is_zero());
        let placement = place(&window, !from_start);
        let _ = PLACEMENT.set(placement);
        if let Some((start, length)) = blackout {
            std::thread::spawn(move || {
                if !from_start {
                    std::thread::sleep(start);
                    eprintln!("[selftest] window hidden ({BLACKOUT_ENV})");
                    let _ = window.hide();
                }
                std::thread::sleep(length);
                // Shown again as `place` shows it: without activating the app.
                let _ = window.show();
                eprintln!("[selftest] window shown again");
            });
        }
    }
    std::thread::spawn(|| {
        std::thread::sleep(TIMEOUT);
        eprintln!("GITOOL_SELFTEST_TIMEOUT no report within {TIMEOUT:?}");
        std::process::exit(3);
    });
}

/// When to hide the window and for how long (`BLACKOUT_ENV`), if asked to.
fn blackout() -> Option<(Duration, Duration)> {
    let text = std::env::var(BLACKOUT_ENV).ok()?;
    let parsed = text.split_once('+').and_then(|(start, length)| {
        Some((start.trim().parse().ok()?, length.trim().parse().ok()?))
    });
    if parsed.is_none() {
        eprintln!("{BLACKOUT_ENV}={text:?} is not <start ms>+<length ms>; ignored");
    }
    parsed.map(|(start, length)| (Duration::from_millis(start), Duration::from_millis(length)))
}

/// Puts the window on the chosen display and shows it (unless `show` is false: see
/// `BLACKOUT_ENV`). Returns what was done, for the report.
fn place(window: &tauri::WebviewWindow, show: bool) -> serde_json::Value {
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
        if show {
            let _ = window.show();
            let _ = window.set_focus();
        }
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
    if show {
        let _ = window.show();
    }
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

#[cfg(test)]
mod tests {
    use super::{add_worker_policy, summarize_policy};
    use std::collections::BTreeSet;

    #[test]
    fn each_worker_is_marked_by_whether_its_script_got_the_workers_policy() {
        let mut policy = serde_json::json!({
            "violations": 0,
            "workers": [
                { "name": "highlight", "path": "/assets/highlight-worker-A.js" },
                { "name": "message", "path": "/assets/message-worker-B.js" },
                { "name": "odd" }
            ]
        });
        let stamped: BTreeSet<String> = ["/assets/highlight-worker-A.js", "/assets/index-C.js"]
            .into_iter()
            .map(str::to_owned)
            .collect();
        add_worker_policy(policy.as_object_mut().unwrap(), &stamped);
        assert_eq!(
            policy["workerPolicy"],
            serde_json::json!({ "text": crate::worker_policy::POLICY, "files": 2 })
        );
        let marks: Vec<_> = policy["workers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|worker| worker["stamped"].clone())
            .collect();
        assert_eq!(marks, [true, false, false]);
    }

    #[test]
    fn a_served_policy_counts_its_script_hashes_and_keeps_everything_else() {
        let header = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' 'sha256-AAA=' \
                      'sha256-BBB='; img-src 'self' data:;";
        assert_eq!(
            summarize_policy(header),
            "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' +2 script hashes; \
             img-src 'self' data:"
        );
    }
}
