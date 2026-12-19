//! Journal windows are an optional view. The file, live cursors and delivery records stay intact.
use super::*;
use serde_json::{Value, json};

fn record(seq: usize, event: &str, data: Value) -> Record {
    Record {
        seq,
        event: event.into(),
        data: serde_json::value::to_raw_value(&data).unwrap(),
    }
}

fn transcript(event: &str, count: usize) -> Record {
    let mut frames = vec![json!({"op":"session","id":"learned"})];
    for i in 0..count {
        frames.extend([
            json!({"op":"open","prompt":"continue"}),
            json!({"op":"text","append":i.to_string()}),
            json!({"op":"close"}),
        ]);
    }
    record(1, event, json!({"frames":frames}))
}

fn window(records: &[Record], before: Option<&str>) -> Page {
    read(records, 0, Some(MAX_TURNS), before).unwrap().unwrap()
}

#[test]
fn full_and_resumed_journals_keep_the_original_stream() {
    assert!(read(&[], 0, None, None).unwrap().is_none());
    assert!(read(&[], 8, Some(MAX_TURNS), None).unwrap().is_none());
    assert!(window(&[], None).before.is_none());
}

#[test]
fn a_page_counts_openings_in_both_transcript_formats_and_expands_from_the_same_boundary() {
    for event in ["snapshot", "append"] {
        let records = [transcript(event, 75), record(2, "idle", Value::Null)];
        let mut before = None;
        for expected in [45, 15] {
            let result = window(&records, before.as_deref());
            assert_eq!(result.end, before.as_ref().map(|_| records.len()));
            assert_eq!(
                result.session.as_deref(),
                (event == "append").then_some("learned")
            );
            let first = result.initial.into_iter().next().unwrap();
            assert_eq!(first.seq, 1);
            let value: Value = serde_json::from_str(first.data.get()).unwrap();
            assert_eq!(value["frames"][1]["append"], expected.to_string());
            assert_eq!(
                value["frames"].as_array().unwrap().len(),
                (75 - expected) * 3
            );
            before = result.before;
        }
        let full = window(&records, before.as_deref());
        assert!(full.before.is_none() && full.initial.is_empty());
        assert_eq!(full.start, 0);
    }
}

#[test]
fn an_oversized_newest_turn_keeps_its_facts_and_open_request() {
    let records = [
        record(1, "accepted", json!({"id":"first"})),
        record(2, "turn", json!([{"op":"session","id":"prior"}])),
        record(3, "idle", Value::Null),
        record(4, "accepted", json!({"id":"live"})),
        record(
            5,
            "turn",
            json!([{"op":"open"},{"op":"text","append":"大".repeat(PAGE_BYTES)}]),
        ),
        record(6, "fact", json!({"kind":"gate"})),
        record(7, "request", json!({"id":"approve"})),
    ];
    let result = window(&records, None);
    assert_eq!(result.start, 3);
    assert!(result.initial.is_empty() && result.end.is_none());
    assert_eq!(result.session.as_deref(), Some("prior"));
    assert_eq!(window(&records, result.before.as_deref()).start, 0);
}

#[test]
fn an_older_large_tool_result_cannot_crowd_out_the_latest_reply() {
    let records = [record(
        1,
        "snapshot",
        json!({"frames":[
            {"op":"open"},{"op":"result","output":"t".repeat(PAGE_BYTES)},
            {"op":"open"},{"op":"text","append":"latest"}
        ]}),
    )];
    let result = window(&records, None);
    let data = result.initial.into_iter().next().unwrap().data;
    assert!(data.get().contains("latest") && !data.get().contains("result"));
    assert_eq!(window(&records, result.before.as_deref()).start, 0);
}

#[test]
fn bad_history_positions_do_not_skip_unrelated_records() {
    let records = [transcript("snapshot", 1), record(2, "idle", Value::Null)];
    for cursor in ["oops", "10:0", "0:9", "1:0"] {
        assert!(matches!(
            read(&records, 0, Some(1), Some(cursor)),
            Err((StatusCode::BAD_REQUEST, _))
        ));
    }
}

#[test]
fn heavy_tool_and_raw_records_are_deferred_without_losing_the_newest_answer_or_controls() {
    let huge = "a".repeat(64 * 1024);
    let records = [
        record(1, "accepted", json!({"id":"latest"})),
        record(
            2,
            "turn",
            json!([{"op":"open","prompt":"read"}, {"op":"call","id":"one","input":huge}]),
        ),
        record(
            3,
            "turn",
            json!([{"op":"result","id":"one","output":huge,"state":"ok"},
            {"op":"result","output":huge},{"op":"result","output":huge},{"op":"result","output":huge}]),
        ),
        record(
            4,
            "turn",
            json!([{"op":"raw","lines":[huge]}, {"op":"text","append":"complete answer"}]),
        ),
        record(5, "request", json!({"id":"pending"})),
    ];
    let page = window(&records, None);
    assert!(page.details);
    assert_eq!(page.initial.len(), records.len());
    let bytes = serde_json::to_string(&page.initial).unwrap();
    assert!(
        bytes.len() < PAGE_BYTES && bytes.contains("complete answer") && bytes.contains("pending")
    );
    let full = window(&records, page.before.as_deref());
    assert_eq!(full.start, 0);
    assert!(full.initial.is_empty() && !full.details);
    assert!(records[2].data.get().contains(&huge));
}

#[test]
fn the_original_failure_and_checks_accompany_an_overlapping_snapshot_without_receipts_or_output() {
    let rows = [
        record(1, "accepted", json!({"id":"old"})),
        record(
            2,
            "turn",
            json!([{"op":"open","prompt":"continue"},{"op":"text","append":"old response"},
            {"op":"failure","message":"failed check"},{"op":"close","reason":"failed"}]),
        ),
        record(3, "fact", json!({"kind":"turn.gate","status":"failed"})),
        record(4, "idle", Value::Null),
        record(
            5,
            "snapshot",
            json!({"frames":[{"op":"open","prompt":"continue"},{"op":"close","reason":"done"}]}),
        ),
    ];
    let page = read(&rows, 0, Some(1), None).unwrap().unwrap();
    assert_eq!(page.start, 4);
    let prior = serde_json::to_string(&page.context).unwrap();
    assert!(prior.contains("failed check") && prior.contains("turn.gate"));
    assert!(!prior.contains("old response") && !prior.contains("accepted"));
}

#[test]
fn partial_snapshot_aligns_repeated_prompts_before_selecting_metadata() {
    let rows = [
        record(1, "accepted", json!({"id":"one"})),
        record(
            2,
            "turn",
            json!([{"op":"open","prompt":"continue"},{"op":"text","append":"error"},{"op":"close","reason":"failed"}]),
        ),
        record(3, "idle", Value::Null),
        record(4, "accepted", json!({"id":"two"})),
        record(
            5,
            "turn",
            json!([{"op":"open","prompt":"continue"},{"op":"text","append":"success"},{"op":"close","reason":"done"}]),
        ),
        record(6, "fact", json!({"kind":"turn.gate","status":"passed"})),
        record(7, "idle", Value::Null),
        record(
            8,
            "snapshot",
            json!({"frames":[{"op":"open","prompt":"continue"},{"op":"close","reason":"done"},
           {"op":"open","prompt":"continue"},{"op":"close","reason":"done"}]}),
        ),
    ];
    let result = read(&rows, 0, Some(1), None).unwrap().unwrap();
    let prior = serde_json::to_string(&result.context).unwrap();
    assert!(prior.contains("passed") && !prior.contains("failed"));
}

#[test]
fn unrelated_large_prompts_and_oversized_gate_logs_are_never_replayed_as_context() {
    let rows = [
        record(1, "accepted", json!({"id":"one"})),
        record(
            2,
            "turn",
            json!([{"op":"open","prompt":"x".repeat(PAGE_BYTES)}]),
        ),
        record(3, "idle", Value::Null),
        record(4, "accepted", json!({"id":"two"})),
        record(5, "turn", json!([{"op":"open","prompt":"second"}])),
        record(
            6,
            "fact",
            json!({"kind":"turn.gate","log":"large".repeat(PAGE_BYTES)}),
        ),
        record(7, "idle", Value::Null),
        record(
            8,
            "snapshot",
            json!({"frames":[{"op":"open","prompt":"second"},{"op":"close","reason":"done"}]}),
        ),
    ];
    let result = read(&rows, 0, Some(1), None).unwrap().unwrap();
    assert!(result.context.is_empty());
    assert!(result.before.is_some());
}

#[test]
fn a_trimmed_snapshot_cannot_replace_the_session_learned_in_a_live_turn() {
    let mut snapshot = transcript("snapshot", MAX_TURNS + 1);
    snapshot.seq = 4;
    let records = [
        record(1, "accepted", json!({"id":"previous"})),
        record(2, "turn", json!([{"op":"session","id":"real-destination"}])),
        record(3, "idle", Value::Null),
        snapshot,
    ];
    assert_eq!(
        window(&records, None).session.as_deref(),
        Some("real-destination")
    );
}
