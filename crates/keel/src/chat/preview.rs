//! Phone-only projection for unusually large turns and the context needed to merge snapshots.
//! The durable journal and non-preview readers always retain the original records.
use super::recent::{PAGE_BYTES, Page, RECORD_OVERHEAD};
#[path = "overlap.rs"]
mod overlap;
use super::{Error, Record, Value, internal, json};

const OUTPUT_NOTICE: &str = "Load full details to see this output.";

fn projected(record: &Record, value: Value) -> Result<Record, Error> {
    Ok(Record {
        seq: record.seq,
        event: record.event.clone(),
        data: serde_json::value::to_raw_value(&value).map_err(internal)?,
    })
}

fn size(record: &Record) -> usize {
    record.data.get().len() + RECORD_OVERHEAD
}

// Keep call IDs, outcomes, written files, all user and answer text, and control events intact.
// A details request reads the untouched original, including the provider's own cut count.
fn trim(frame: &mut Value) -> bool {
    match frame["op"].as_str() {
        Some("result") if frame["output"].as_str().is_some_and(|s| !s.is_empty()) => {
            frame["output"] = json!(OUTPUT_NOTICE);
        }
        Some("call") if !frame["input"].is_null() => frame["input"] = Value::Null,
        Some("raw") => frame["lines"] = json!([]),
        _ => return false,
    }
    true
}

fn preview(record: &Record, changed: &mut bool) -> Result<Record, Error> {
    if record.event == "raw" {
        *changed = true;
        return projected(record, Value::Null);
    }
    if !matches!(record.event.as_str(), "turn" | "snapshot" | "append") {
        return Ok(record.clone());
    }
    let mut data: Value = serde_json::from_str(record.data.get()).map_err(internal)?;
    let frames = if record.event == "turn" {
        &mut data
    } else {
        &mut data["frames"]
    };
    if let Some(ops) = frames.as_array_mut() {
        for frame in ops {
            *changed |= trim(frame);
        }
    }
    projected(record, data)
}

// A transcript can overlap accepted turns just outside the window. Give the desktop reducer
// their endings and facts without exposing them as new turns, requests or delivery receipts.
// One empty step is enough to distinguish an agent failure from a pre-launch refusal.
fn metadata(records: &[Record]) -> Result<Vec<Record>, Error> {
    let mut prior = Vec::new();
    let mut stepped = false;
    for record in records {
        match record.event.as_str() {
            "accepted" => stepped = false,
            "idle" | "fact" => prior.push(record.clone()),
            "turn" => {
                let mut frames: Vec<Value> =
                    serde_json::from_str(record.data.get()).map_err(internal)?;
                frames.retain_mut(|frame| match frame["op"].as_str() {
                    Some("open" | "close" | "usage" | "failure" | "wrote") => true,
                    Some("text" | "call") if !stepped => {
                        stepped = true;
                        *frame = json!({"op":"text","turn":frame["turn"],"kind":"say","step":"prior","append":""});
                        true
                    }
                    _ => false,
                });
                if !frames.is_empty() {
                    prior.push(projected(record, Value::Array(frames))?);
                }
            }
            _ => {}
        }
    }
    Ok(prior)
}

/// Prepare the smallest faithful first response. Full details and older history are opt-in.
/// Only the initial captured slice is projected, so subsequent live output is always lossless.
pub(super) fn prepare(records: &[Record], page: &mut Page) -> Result<(), Error> {
    let tail = &records[page.start + page.initial.len()..];
    let selected = page.initial.iter().chain(tail);
    if page.start > 0
        && let Some(snapshot) = records[page.start..]
            .iter()
            .find(|r| matches!(r.event.as_str(), "snapshot" | "append"))
    {
        page.context = overlap::context(&records[..page.start], snapshot, page.frame)?;
    }
    if page.end.is_some()
        || selected
            .clone()
            .chain(&page.context)
            .map(size)
            .sum::<usize>()
            <= PAGE_BYTES
    {
        return Ok(());
    }
    let mut changed = false;
    let preview = selected
        .map(|record| preview(record, &mut changed))
        .collect::<Result<Vec<_>, _>>()?;
    if changed {
        page.details = true;
        page.before.get_or_insert_with(|| "0:0".into());
        page.initial = preview;
    }
    Ok(())
}
