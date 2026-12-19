//! Match transcript openings in their original order before dropping the invisible prefix.
//! Otherwise an old failed "continue" can make a later successful "continue" appear failed.
use super::{Error, PAGE_BYTES, Record, internal, metadata, size};
use serde::Deserialize;
use serde_json::value::RawValue;
use std::collections::HashMap;

const CONTEXT_BYTES: usize = PAGE_BYTES / 4;

#[derive(Deserialize)]
struct Frame<'a> {
    #[serde(borrow)]
    op: &'a str,
    #[serde(borrow)]
    prompt: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct Transcript<'a> {
    #[serde(borrow)]
    frames: Vec<Frame<'a>>,
}

fn prompt(group: &[Record]) -> Option<&str> {
    group
        .iter()
        .filter(|r| r.event == "turn" && r.data.get().contains("\"open\""))
        .find_map(|r| {
            let frames: Vec<Frame> = serde_json::from_str(r.data.get()).ok()?;
            frames
                .into_iter()
                .find(|f| f.op == "open")?
                .prompt
                .map(RawValue::get)
        })
}

// Borrow prompt keys from the journal and index occurrences once, including those before
// the cut. No tool output or previous transcript payload is copied into the index.
fn accepted(records: &[Record]) -> Vec<&[Record]> {
    let mut groups = Vec::new();
    let mut start = None;
    for (index, r) in records.iter().enumerate() {
        if matches!(r.event.as_str(), "accepted" | "append" | "snapshot") {
            if let Some(from) = start {
                groups.push(&records[from..index]);
            }
            start = (r.event == "accepted").then_some(index);
        }
    }
    if let Some(from) = start {
        groups.push(&records[from..]);
    }
    groups
}

/// Use only the visible matches for the page. Keep groups whole within a separate cap so a
/// huge earlier prompt or gate log cannot turn this compact context into another full replay.
pub(super) fn context(
    prior: &[Record],
    snapshot: &Record,
    skip: usize,
) -> Result<Vec<Record>, Error> {
    let transcript: Transcript = serde_json::from_str(snapshot.data.get()).map_err(internal)?;
    let groups = accepted(prior);
    let mut positions = HashMap::<&str, Vec<usize>>::new();
    for (i, group) in groups.iter().enumerate() {
        if let Some(key) = prompt(group) {
            positions.entry(key).or_default().push(i);
        }
    }
    let opens = transcript
        .frames
        .iter()
        .filter(|frame| frame.op == "open")
        .count();
    let mut next = if snapshot.event == "append" {
        groups.len().saturating_sub(opens)
    } else {
        0
    };
    let mut context = Vec::new();
    let mut remaining = CONTEXT_BYTES;
    for (i, frame) in transcript.frames.iter().enumerate() {
        if frame.op != "open" {
            continue;
        }
        let Some(indices) = frame.prompt.and_then(|p| positions.get(p.get())) else {
            continue;
        };
        let Some(&index) = indices.get(indices.partition_point(|n| *n < next)) else {
            continue;
        };
        next = index + 1;
        if i < skip {
            continue;
        }
        let group = metadata(groups[index])?;
        let bytes = group.iter().map(size).sum::<usize>();
        if bytes > remaining {
            break;
        }
        remaining -= bytes;
        context.extend(group);
    }
    Ok(context)
}
