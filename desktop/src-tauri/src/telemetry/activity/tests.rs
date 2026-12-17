//! The activity opt-in must never be inferred from another reporting switch.
use super::*;

fn owner(dir: &std::path::Path) -> Activity {
    Activity {
        state: Arc::default(),
        store: Arc::new(Store(Some(dir.join("desktop-activity.json")))),
    }
}

#[test]
fn an_upgrade_or_corrupt_record_defaults_off() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(
        dir.path().join("telemetry.json"),
        r#"{"usage":true,"crashes":true}"#,
    )
    .unwrap();
    let a = owner(dir.path());
    assert!(a.store.read().is_none());
    std::fs::write(dir.path().join("desktop-activity.json"), "{").unwrap();
    assert!(a.store.read().is_none());
    assert_eq!(a.generation(), 0);
}

#[test]
fn revocation_cancels_the_inflight_future_and_erases_disk_state() {
    let dir = tempfile::tempdir().unwrap();
    let a = owner(dir.path());
    a.restore().unwrap();
    let book = Book::new(0).unwrap();
    a.store.save(&book).unwrap();
    let before = book.batch(0);
    assert_eq!(a.store.read().unwrap().batch(0), before);
    let (ready, started) = std::sync::mpsc::channel();
    let worker = tauri::async_runtime::spawn(async move {
        ready.send(()).unwrap();
        std::future::pending::<()>().await;
    });
    started.recv().unwrap();
    let live = Live {
        generation: 1,
        book,
        running: 1,
        last: Instant::now(),
        worker: Some(worker),
    };
    a.lock().live = Some(live);
    a.choose(false).unwrap();
    assert_eq!(a.generation(), 0);
    assert!(a.lock().active(1).is_none());
    assert!(a.store.read().is_none());
    assert!(
        started
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap_err()
            == std::sync::mpsc::RecvTimeoutError::Disconnected
    );
    assert_ne!(
        Book::new(0).unwrap().batch(0).1["install_id"],
        before.1["install_id"]
    );
}

#[test]
fn an_unsaved_opt_in_does_not_enroll() {
    let a = Activity {
        state: Arc::default(),
        store: Arc::new(Store(None)),
    };
    assert!(a.choose(true).is_err());
    assert_eq!(a.generation(), 0);
}

#[test]
fn another_process_cannot_restore_a_revoked_preference() {
    let dir = tempfile::tempdir().unwrap();
    let primary = owner(dir.path());
    let secondary = owner(dir.path());
    primary.restore().unwrap();
    primary.store.save(&Book::new(0).unwrap()).unwrap();
    assert!(secondary.restore().is_err());
    assert!(secondary.choose(true).is_err());
    primary.choose(false).unwrap();
    assert!(secondary.restore().is_err());
    primary.shutdown();
    secondary.restore().unwrap();
    assert_eq!(secondary.generation(), 0);
    secondary.shutdown();
    assert!(primary.store.read().is_none());
}

#[test]
fn only_the_main_webview_can_read_and_change_consent() {
    let main: serde_json::Value =
        serde_json::from_str(include_str!("../../../capabilities/default.json")).unwrap();
    assert_eq!(main["webviews"], serde_json::json!(["main"]));
    for cmd in ["activity_status", "activity_set"] {
        let permission = format!("allow-{}", cmd.replace('_', "-"));
        assert!(include_str!("../../../build.rs").contains(&format!("\"{cmd}\"")));
        assert!(
            main["permissions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item == &permission)
        );
        assert!(!include_str!("../../../capabilities/preview.json").contains(&permission));
    }
}
