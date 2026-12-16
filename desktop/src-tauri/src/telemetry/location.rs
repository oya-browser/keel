//! Keep verifiable positions in the shipped JavaScript without exempting any stack text from redaction.

use serde::Deserialize;
use serde_json::{Value, json};

// Allow single-line minified chunks while bounding untrusted coordinates and filenames.
const MAX_POSITION: u32 = 16 * 1024 * 1024;
const MAX_ASSET_BYTES: usize = 128;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Location {
    asset: String,
    line: u32,
    column: u32,
}

/// Require a plain JavaScript basename before looking up the exact embedded asset key.
fn javascript(asset: &str) -> bool {
    asset.len() <= MAX_ASSET_BYTES
        && asset.strip_suffix(".js").is_some_and(|name| {
            name.split('.').all(|part| {
                !part.is_empty()
                    && part
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            })
        })
}

/// Invalid metadata must never prevent delivery of the original redacted error.
pub(super) fn attach(
    scope: &mut sentry::Scope,
    raw: Option<Value>,
    bundled: impl FnOnce(&str) -> bool,
) {
    let Some(Location {
        asset,
        line,
        column,
    }) = raw.and_then(|v| serde_json::from_value(v).ok())
    else {
        return;
    };
    if [line, column]
        .into_iter()
        .all(|n| (1..=MAX_POSITION).contains(&n))
        && javascript(&asset)
        && bundled(&format!("/assets/{asset}"))
    {
        scope.set_extra(
            "bundle_location",
            json!({ "asset": asset, "line": line, "column": column }),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::telemetry::{redact, reports_crashes, scrub};
    use sentry::protocol::Event;

    const SCRIPT: &str = "index-abc12345.js";

    fn event(raw: Option<Value>) -> Event<'static> {
        let mut scope = sentry::Scope::default();
        scope.set_extra(
            "stack",
            redact("fn@tauri://localhost/assets/index-abc12345.js:1:654321").into(),
        );
        attach(&mut scope, raw, |key| key == "/assets/index-abc12345.js");
        let error = Event {
            message: Some("TypeError: null is not an object (evaluating 'private.value')".into()),
            ..Default::default()
        };
        scrub(scope.apply_to_event(error).unwrap()).unwrap()
    }

    #[test]
    fn minified_coordinates_survive_without_exposing_the_expression_or_stack_url() {
        let location = json!({"asset": SCRIPT, "line": 1, "column": 654321});
        let report = event(Some(location.clone()));
        assert_eq!(report.extra["bundle_location"], location);
        assert_eq!(report.extra["stack"], "<x>");
        assert_eq!(
            report.message.unwrap(),
            "TypeError: null is not an object (evaluating <x>"
        );
    }

    #[test]
    fn invalid_locations_leave_the_redacted_error_intact() {
        for raw in [
            None,
            Some(json!("invalid")),
            Some(json!({"asset": "unknown.js", "line": 1, "column": 2})),
            Some(json!({"asset": SCRIPT, "line": 1, "column": 2, "url": "private"})),
            Some(json!({"asset": SCRIPT, "line": 0, "column": 1})),
            Some(json!({"asset": SCRIPT, "line": 1, "column": -1})),
            Some(json!({"asset": SCRIPT, "line": "1", "column": 1})),
            Some(json!({"asset": SCRIPT, "line": 1, "column": MAX_POSITION + 1})),
        ] {
            let report = event(raw);
            assert!(!report.extra.contains_key("bundle_location"));
            assert!(report.message.unwrap().ends_with("<x>"));
        }
    }

    #[test]
    fn paths_and_non_scripts_never_reach_the_asset_lookup() {
        for asset in [
            "../secret.js",
            "a/b.js",
            "a\\b.js",
            "index.js?q=.js",
            "a.css",
            ".js",
        ] {
            let raw = json!({"asset": asset, "line": 1, "column": 1});
            attach(&mut sentry::Scope::default(), Some(raw), |_| {
                panic!("looked up {asset}")
            });
        }
    }

    #[test]
    fn crash_reporting_requires_both_consent_and_configuration() {
        assert!(!reports_crashes(false, Some("configured")));
        assert!(!reports_crashes(true, None));
        assert!(!reports_crashes(true, Some(" ")));
        assert!(reports_crashes(true, Some("configured")));
    }

    #[cfg(not(dev))]
    #[test]
    fn packaged_javascript_uses_the_expected_embedded_keys() {
        let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        assert!(
            context
                .assets()
                .iter()
                .any(|(key, _)| { key.strip_prefix("/assets/").is_some_and(javascript) })
        );
    }
}
