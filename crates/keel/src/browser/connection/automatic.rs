//! Cold start only the chosen, signed macOS app. The scheme asks Oya to verify our
//! running process independently. It is never a credential or a provider setting.
use super::{Connection, Installation, detection};
use std::time::{Duration, Instant};

pub(super) const SCHEME: &str = "OyaKeel";
const PORT: u16 = 47321;
const STARTUP: Duration = Duration::from_secs(12);
const POLL: Duration = Duration::from_millis(250);
const TIMEOUT: &str = "Oya Browser didn’t respond. Open it and check that local agent access is enabled, then try again.";

/// A warm browser needs no activation. A cold one gets one launch and a bounded readiness wait.
fn ready<T>(
    mut probe: impl FnMut() -> Option<T>,
    launch: impl FnOnce() -> Result<(), String>,
    mut wait: impl FnMut() -> bool,
) -> Result<T, String> {
    if let Some(pid) = probe() {
        return Ok(pid);
    }
    launch()?;
    while wait() {
        if let Some(pid) = probe() {
            return Ok(pid);
        }
    }
    Err(TIMEOUT.into())
}

/// The caller owns the blocking thread. No tab or page operation is part of this retry.
pub(super) fn discover(
    app: &Installation,
    hints: &[serde_json::Value],
    active: impl Fn() -> bool,
) -> Result<Connection, String> {
    start(
        app,
        hints,
        active,
        detection::listener,
        detection::launch_signed,
    )
}

fn start(
    app: &Installation,
    hints: &[serde_json::Value],
    active: impl Fn() -> bool,
    listener: impl Fn(u16, &Installation) -> Result<u32, String>,
    launch: impl Fn(&Installation, &dyn Fn() -> bool) -> Result<(), String>,
) -> Result<Connection, String> {
    let deadline = Instant::now() + STARTUP;
    let running = || active() && Instant::now() < deadline;
    ready(
        || {
            for value in hints {
                if !running() {
                    return None;
                }
                if let Ok(c) = super::candidate_with(value, app, &listener) {
                    return Some(Ok(c));
                }
            }
            if !running() {
                return None;
            }
            listener(PORT, app)
                .ok()
                .map(|pid| verified(app, pid, detection::verify_pid))
        },
        || launch(app, &running),
        || running() && pause(deadline),
    )?
}

/// Only pin a PID after macOS verifies the live code, including for a warm start.
fn verified(
    app: &Installation,
    pid: u32,
    verify: impl FnOnce(u32) -> Result<(), String>,
) -> Result<Connection, String> {
    verify(pid)?;
    Ok(Connection {
        url: format!("http://127.0.0.1:{PORT}/mcp")
            .parse()
            .expect("fixed loopback URL"),
        authorization: SCHEME.into(),
        process: pid,
        installation: app.clone(),
    })
}

fn pause(deadline: Instant) -> bool {
    if deadline.saturating_duration_since(Instant::now()) < POLL {
        return false;
    }
    std::thread::sleep(POLL);
    Instant::now() < deadline
}

#[cfg(test)]
mod tests {
    use super::*;
    const PID: u32 = 701;

    #[test]
    fn warm_listener_needs_no_launch_or_poll() {
        assert_eq!(ready(|| Some(PID), || panic!(), || panic!()), Ok(PID));
    }

    #[test]
    fn cold_start_launches_once_and_only_polls_readiness() {
        let mut probes = [None, None, Some(PID)].into_iter();
        let mut launches = 0;
        assert_eq!(
            ready(
                || probes.next().unwrap(),
                || {
                    launches += 1;
                    Ok(())
                },
                || true
            ),
            Ok(PID)
        );
        assert_eq!(launches, 1);
    }

    #[test]
    fn deadline_and_launch_denial_are_terminal() {
        assert_eq!(
            ready::<u32>(|| None, || Ok(()), || false),
            Err(TIMEOUT.into())
        );
        assert_eq!(
            ready::<u32>(|| None, || Err("denied".into()), || panic!()),
            Err("denied".into())
        );
    }

    #[test]
    fn only_verified_oya_can_receive_the_signed_client_scheme() {
        let app = super::super::tests::installation();
        assert!(verified(&app, PID, |_| Err("wrong signature".into())).is_err());
        let direct = verified(&app, PID, |_| Ok(())).unwrap();
        assert_eq!(direct.url.as_str(), "http://127.0.0.1:47321/mcp");
        assert_eq!(direct.authorization, "OyaKeel");
        assert_eq!(direct.process, PID);
    }
}

#[cfg(test)]
#[test]
fn a_cancelled_discovery_cannot_launch_the_app() {
    let app = super::tests::installation();
    assert!(discover(&app, &[], || false).is_err());
}

#[cfg(test)]
#[test]
fn a_cold_custom_listener_preserves_its_configured_bearer() {
    use std::cell::Cell;
    let launched = Cell::new(false);
    let app = super::tests::installation();
    let hint = serde_json::json!({"url":"http://127.0.0.1:51123/mcp","headers":{"Authorization":"Bearer fixture"}});
    let found = start(
        &app,
        &[hint],
        || true,
        |port, _| {
            if launched.get() && port == 51123 {
                Ok(777)
            } else {
                Err("not ready".into())
            }
        },
        |_, _| {
            launched.set(true);
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(found.authorization, "Bearer fixture");
    assert_eq!(found.process, 777);
}
