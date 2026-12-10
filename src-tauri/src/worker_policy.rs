//! The content security policy of everything the app serves its web view other than the page
//! itself, which in effect is the workers' policy.
//!
//! Tauri sends the page's policy (`app.security.csp` in tauri.conf.json) with HTML files only
//! (`get_asset` in its manager). A worker loaded from an address runs under the policy of its own
//! script's response, not the page's, so without this the highlighting and Markdown workers would
//! run under none (seen 2026-12-09: with this switched off for one `ping`, the control worker could
//! `eval`, run `new Function` and fetch its own script). A policy on a response that is neither a
//! document nor a worker (a stylesheet, a picture, a script the page loads) has no effect, so every
//! response without one gets this one: which files can become a worker then does not hang on the
//! MIME type Tauri guesses for them. A response that has a policy already is the page's and is left
//! exactly as Tauri made it.
//!
//! The only hook Tauri has for the headers of what it serves is a web view's
//! `on_web_resource_request` (the configuration's `app.security.headers` is a fixed list
//! without this header), so the window is built here instead of from the configuration
//! (`claim_windows`, `create_windows`). Every web view must be built through
//! `create_windows`: Tauri registers its `tauri:` protocol, and the hook with it, per web view.

use std::borrow::Cow;

use tauri::http::header::CONTENT_SECURITY_POLICY;
use tauri::http::{HeaderValue, Response};
use tauri::utils::config::WindowConfig;

/// The workers' policy: the app's own scripts (and the language grammars and themes they load
/// on demand, from the same place) and compiling WebAssembly, which the highlighter does;
/// nothing else, no connection either (the workers fetch nothing: their WebAssembly is inlined
/// in their scripts). Never wider than the page's own policy, directive by directive; written
/// only here, `tests/csp.test.ts` reads it from this line.
pub const POLICY: &str = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'";

/// Gives `response` the workers' policy unless it carries a policy already (the page's, which
/// Tauri sets on HTML). Says whether it did.
pub fn stamp(response: &mut Response<Cow<'static, [u8]>>) -> bool {
    if response.headers().contains_key(CONTENT_SECURITY_POLICY) {
        return false;
    }
    response
        .headers_mut()
        .insert(CONTENT_SECURITY_POLICY, HeaderValue::from_static(POLICY));
    true
}

/// The windows Tauri would create from `config` by itself, marked for it not to: they are
/// left to `create_windows`, as they stand now (after `selftest::adjust_config`).
pub fn claim_windows(config: &mut tauri::Config) -> Vec<WindowConfig> {
    config
        .app
        .windows
        .iter_mut()
        .filter(|window| window.create)
        .map(|window| {
            window.create = false;
            window.clone()
        })
        .collect()
}

/// Builds `windows` as Tauri would have, in order (it builds them just before the app's
/// `setup` runs, which is where this is called), with every response Tauri serves them passed
/// through `stamp`; `stamped` hears the path of each response that got the policy.
pub fn create_windows(
    app: &tauri::App,
    windows: &[WindowConfig],
    stamped: fn(&str),
) -> tauri::Result<()> {
    for window in windows {
        tauri::WebviewWindowBuilder::from_config(app.handle(), window)?
            .on_web_resource_request(move |request, response| {
                if stamp(response) {
                    stamped(request.uri().path());
                }
            })
            .build()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn response(content_type: &str, policy: Option<&str>) -> Response<Cow<'static, [u8]>> {
        let mut builder = Response::builder().header("Content-Type", content_type);
        if let Some(policy) = policy {
            builder = builder.header("Content-Security-Policy", policy);
        }
        builder.body(Cow::Borrowed(&b""[..])).unwrap()
    }

    #[test]
    fn a_script_without_a_policy_gets_the_workers_one() {
        let mut script = response("text/javascript", None);
        assert!(stamp(&mut script));
        assert_eq!(
            script
                .headers()
                .get_all(CONTENT_SECURITY_POLICY)
                .iter()
                .count(),
            1
        );
        assert_eq!(script.headers()[CONTENT_SECURITY_POLICY], POLICY);
    }

    #[test]
    fn whatever_else_has_no_policy_gets_it_too() {
        for kind in [
            "text/css",
            "image/svg+xml",
            "application/wasm",
            "text/plain",
        ] {
            let mut other = response(kind, None);
            assert!(stamp(&mut other), "{kind}");
            assert_eq!(other.headers()[CONTENT_SECURITY_POLICY], POLICY, "{kind}");
        }
    }

    #[test]
    fn the_page_keeps_the_policy_tauri_gave_it_byte_for_byte() {
        let page_policy = "default-src 'none'; script-src 'self' 'sha256-AAA='";
        let mut page = response("text/html", Some(page_policy));
        assert!(!stamp(&mut page));
        let all: Vec<_> = page
            .headers()
            .get_all(CONTENT_SECURITY_POLICY)
            .iter()
            .collect();
        assert_eq!(all, [page_policy]);
    }

    #[test]
    fn claimed_windows_are_left_to_the_app_as_they_were_configured() {
        let mut config: tauri::Config = serde_json::from_value(serde_json::json!({
            "identifier": "dev.test.claim",
            "app": { "windows": [
                { "label": "main", "title": "one", "width": 1280, "height": 800 },
                { "label": "later", "create": false }
            ] }
        }))
        .unwrap();
        let claimed = claim_windows(&mut config);
        assert_eq!(
            claimed.iter().map(|w| w.label.as_str()).collect::<Vec<_>>(),
            ["main"]
        );
        assert_eq!(claimed[0].title, "one");
        assert!((claimed[0].width - 1280.0).abs() < f64::EPSILON);
        assert!(config.app.windows.iter().all(|window| !window.create));
    }
}
