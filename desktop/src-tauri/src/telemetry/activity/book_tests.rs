//! Exercise the wire contract on a deterministic wall clock without sending real reports.
use super::*;

#[test]
fn coalesced_runs_cross_midnight_alongside_visible_runs_without_double_counting() {
    let mut book = Book::new(0).unwrap();
    book.checkpoint(DAY_MS * 2 + 5, 20, 2, &[(1, 7), (2, 5)]);
    let (_, body) = book.batch(DAY_MS * 3);
    assert_eq!(body["reports"][0]["runtime_ms"], 37);
    assert_eq!(body["reports"][1]["runtime_ms"], 15);
}

#[test]
fn sends_only_presence_until_a_full_utc_day_closes() {
    let mut book = Book::new(42).unwrap();
    book.count(43, 15, true, Some(std::path::Path::new("/private/repo")));
    let (n, body) = book.batch(DAY_MS);
    assert_eq!(n, 0);
    assert_eq!(body.as_object().unwrap().len(), 7);
    assert_eq!(body["report_source"], "desktop-opt-in");
    assert!(body["license_id"].is_null());
    assert_eq!(body["reports"], serde_json::json!([]));
    assert_eq!(body["schema_version"], 3);
    book.checkpoint(DAY_MS, 0, 0, &[]);
    let (_, body) = book.batch(DAY_MS * 2);
    assert_eq!(
        body["reports"][0],
        serde_json::json!({"day":"1970-01-02","steps":0,"runtime_ms":0,"project_ids":[]})
    );
}

#[test]
fn splits_monotonic_concurrent_time_and_excludes_the_partial_day() {
    let mut book = Book::new(1).unwrap();
    book.checkpoint(DAY_MS + 15, 30, 2, &[]);
    book.checkpoint(DAY_MS * 2 + 5, 20, 3, &[]);
    let (_, body) = book.batch(DAY_MS * 3);
    assert_eq!(body["reports"][0]["runtime_ms"], 75);
    assert_eq!(body["reports"][1]["runtime_ms"], 15);
}

#[test]
fn project_overflow_is_unknown_and_paths_and_keys_never_appear_on_the_wire() {
    let mut book = Book::new(0).unwrap();
    for n in 0..=PROJECTS {
        let path = std::path::PathBuf::from(format!("/private/work/{n}"));
        book.count(DAY_MS, 1, true, Some(&path));
    }
    let (_, body) = book.batch(DAY_MS * 2);
    assert!(body["reports"][0]["project_ids"].is_null());
    assert!(!body.to_string().contains("private"));
    assert!(body.get("key").is_none());
}

#[test]
fn offline_days_are_missing_and_immutable_batches_survive_restarts_and_rollback() {
    let mut book = Book::new(0).unwrap();
    for n in 1..=10 {
        book.count(n * DAY_MS, 1, true, Some(std::path::Path::new("/private")));
    }
    let first = book.batch(DAY_MS * 11);
    assert_eq!(first.0, 7);
    assert!(!first.1.to_string().contains("/private"));
    let mut saved: Book = serde_json::from_slice(&serde_json::to_vec(&book).unwrap()).unwrap();
    saved.count(DAY_MS, 500, false, None);
    assert_eq!(saved.batch(DAY_MS * 11), first);
    saved.acknowledge(&first.1);
    saved.acknowledge(&first.1);
    assert_eq!(saved.batch(DAY_MS * 11).0, 3);
    saved.checkpoint(DAY_MS * 101, 0, 0, &[]);
    assert_eq!(saved.batch(DAY_MS * 101).0, 0);
    assert_eq!(saved.batch(DAY_MS * 102).0, 1);
}

#[test]
fn overlapping_runs_entirely_today_survive_a_sealed_yesterday() {
    let mut book = Book::new(0).unwrap();
    book.checkpoint(DAY_MS * 2, 0, 0, &[]);
    book.checkpoint(DAY_MS * 2 + 1000, 0, 0, &[(2, 2000)]);
    let (_, body) = book.batch(DAY_MS * 3);
    assert_eq!(body["reports"][0]["runtime_ms"], 2000);
}
