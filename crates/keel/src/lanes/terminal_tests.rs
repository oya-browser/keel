//! A phone can restore a terminal only if the desktop still owns that exact session.
use super::*;

fn request(agent: &str) -> Request {
    Request {
        lane: format!("lane-{agent}"),
        provider: agent.into(),
        session: "a6bf9eb8-0a27-41a3-8842-0a4cb077df00".into(),
        known: true,
        wt: Some("feature".into()),
    }
}

fn lane(r: &Request) -> Lane {
    Lane {
        id: r.lane.clone(),
        agent: r.provider.clone(),
        interface: "terminal".into(),
        known: true,
        session: Some(r.session.clone()),
        wt: r.wt.clone(),
        isolated: true,
        ..Lane::default()
    }
}

#[test]
fn only_one_exact_local_agent_terminal_can_open() {
    for agent in ["claude", "codex"] {
        let r = request(agent);
        assert!(r.matches(&[lane(&r)]));
        assert!(!r.matches(&[
            lane(&r),
            Lane {
                id: "other".into(),
                ..lane(&r)
            }
        ]));
        for changed in [
            Lane {
                agent: "other".into(),
                ..lane(&r)
            },
            Lane {
                session: None,
                ..lane(&r)
            },
            Lane {
                known: false,
                ..lane(&r)
            },
            Lane {
                elsewhere: true,
                ..lane(&r)
            },
            Lane {
                wt: None,
                ..lane(&r)
            },
            Lane {
                interface: "chat".into(),
                ..lane(&r)
            },
        ] {
            assert!(!r.matches(&[changed]));
        }
    }
    let other = request("shell");
    assert!(!other.matches(&[lane(&other)]));
}

#[test]
fn missing_history_and_ambiguous_new_sessions_never_fall_back_to_a_fresh_cli() {
    let mut r = request("claude");
    assert_eq!(r.resumable(true, true, false), Ok(()));
    assert_eq!(r.resumable(true, false, false), Err(UNCERTAIN));
    assert_eq!(r.resumable(true, true, true), Err(BUSY));
    r.known = false;
    assert_eq!(r.resumable(false, false, false), Ok(()));
    assert_eq!(r.resumable(false, true, false), Err(UNCERTAIN));
    assert_eq!(r.resumable(true, false, false), Err(UNCERTAIN));
}

#[test]
fn task_membership_cannot_be_used_to_recover_another_lanes_session() {
    let temp = tempfile::tempdir().unwrap();
    let root = Utf8Path::from_path(temp.path()).unwrap();
    let mut r = request("codex");
    r.wt = None;
    assert!(!r.owner(root, root).unwrap());
    tasks::register(
        root,
        tasks::Source {
            lane: r.lane.clone(),
            provider: r.provider.clone(),
            session: r.session.clone(),
            checkout: root.to_string(),
            wt: None,
        },
    )
    .unwrap();
    assert!(r.owner(root, root).unwrap());
    r.lane = "other".into();
    assert!(r.owner(root, root).is_err());
}

#[test]
fn overlapping_taps_share_one_attempt_and_a_new_attempt_can_follow_an_exit() {
    let r = request("claude");
    let first = opening(&r);
    assert!(Arc::ptr_eq(&first, &opening(&r)));
    assert!(!Arc::ptr_eq(&first, &opening(&request("codex"))));
    let previous = Arc::downgrade(&first);
    drop(first);
    assert!(previous.upgrade().is_none());
    assert!(opening(&r).get().is_none());
}

#[test]
fn an_open_request_cannot_supply_input_or_takeover() {
    for field in ["takeover", "command", "raw", "text"] {
        let mut input = json!(request("codex"));
        input[field] = json!("no");
        assert!(serde_json::from_value::<Request>(input).is_err());
    }
}
