//! Select a suffix of the journal without rewriting receipts, journal offsets or the file.
//! Expanding a window replays it through the same reducer: transcript snapshots can overlap
//! earlier turns, including repeated prompts, and simply concatenating them duplicates answers.
use super::{Error, RawValue, Record, StatusCode, internal};
use serde::{Deserialize, Serialize};

pub(super) const MAX_TURNS: usize = 30;
pub(super) const PAGE_BYTES: usize = 192 * 1024;
pub(super) const RECORD_OVERHEAD: usize = 64;

/// A partial first snapshot is sent in place of its original. Subsequent records are streamed
/// in the usual bounded batches. A history expansion ends at the captured high-water mark.
pub(super) struct Page {
    pub start: usize,
    pub frame: usize,
    pub initial: Vec<Record>,
    pub context: Vec<Record>,
    pub details: bool,
    pub before: Option<String>,
    pub session: Option<String>,
    pub end: Option<usize>,
}

#[derive(Deserialize, Serialize)]
struct Transcript<'a> {
    #[serde(borrow)]
    frames: Vec<&'a RawValue>,
}

#[derive(Deserialize)]
struct Tag<'a> {
    #[serde(borrow)]
    op: &'a str,
}

fn invalid() -> Error {
    (StatusCode::BAD_REQUEST, "Invalid history position".into())
}

// The cursor names the record index and, within a transcript, the first included frame.
// It remains stable as the agent appends records during a read.
fn position(records: &[Record], before: Option<&str>) -> Result<(usize, usize), Error> {
    let Some(token) = before else {
        return Ok((records.len(), 0));
    };
    let (index, frame) = token.split_once(':').ok_or_else(invalid)?;
    let index: usize = index.parse().map_err(|_| invalid())?;
    let frame = frame.parse().map_err(|_| invalid())?;
    let record = records.get(index).ok_or_else(invalid)?;
    if !matches!(record.event.as_str(), "snapshot" | "append")
        && (record.event != "accepted" || frame != 0)
    {
        return Err(invalid());
    }
    Ok((index, frame))
}

struct Budget {
    turns: usize,
    bytes: usize,
    empty: bool,
}

impl Budget {
    // Always keep one whole turn, even for an unusually long answer. Splitting a tool call
    // from its result or an active request from its resolution changes what the phone can do.
    fn take(&mut self, bytes: usize) -> bool {
        if self.turns == 0 || (!self.empty && bytes > self.bytes) {
            return false;
        }
        self.turns -= 1;
        self.bytes = self.bytes.saturating_sub(bytes);
        self.empty = false;
        true
    }
}

fn group(record: &Record) -> bool {
    matches!(record.event.as_str(), "accepted" | "snapshot" | "append")
}

fn last_session(frames: &[&RawValue]) -> Option<String> {
    frames.iter().rev().find_map(|op| {
        if !op.get().contains("\"session\"") {
            return None;
        }
        let data: serde_json::Value = serde_json::from_str(op.get()).ok()?;
        (data["op"] == "session").then(|| data["id"].as_str().map(str::to_owned))?
    })
}

/// Keep the session learned in an earlier turn, even when the listing has yet to learn it.
fn session_before(records: &[Record]) -> Option<String> {
    records.iter().rev().find_map(|r| {
        if !r.data.get().contains("\"session\"") {
            return None;
        }
        match r.event.as_str() {
            "turn" => last_session(&serde_json::from_str::<Vec<&RawValue>>(r.data.get()).ok()?),
            "append" => last_session(
                &serde_json::from_str::<Transcript>(r.data.get())
                    .ok()?
                    .frames,
            ),
            _ => None,
        }
    })
}

/// Count real openings inside a single transcript, never matching by prompt text. A missing
/// opener is a continuation, so it travels with the preceding group.
fn suffix(frames: &[&RawValue], mut bytes: usize, budget: &mut Budget) -> Result<usize, Error> {
    let mut from = frames.len();
    for (index, op) in frames.iter().enumerate().rev() {
        bytes += op.get().len() + 1;
        if serde_json::from_str::<Tag>(op.get()).map_err(internal)?.op == "open" {
            if !budget.take(bytes) {
                return Ok(from);
            }
            bytes = 0;
            from = index;
        }
    }
    Ok(0)
}

/// Select complete accepted turns and individual openings in multi-turn transcript records.
/// A reconnect always gets the original stream after its cursor, even with a stale recent flag.
pub(super) fn read(
    records: &[Record],
    after: usize,
    recent: Option<usize>,
    before: Option<&str>,
) -> Result<Option<Page>, Error> {
    let Some(limit) = recent.filter(|n| *n > 0 && after == 0) else {
        return if before.is_some() {
            Err(invalid())
        } else {
            Ok(None)
        };
    };
    let mut page = select(records, limit, before)?;
    super::preview::prepare(records, &mut page)?;
    Ok(Some(page))
}

fn select(records: &[Record], limit: usize, before: Option<&str>) -> Result<Page, Error> {
    let (mut end, mut frame) = position(records, before)?;
    let mut budget = Budget {
        turns: limit.min(MAX_TURNS),
        bytes: PAGE_BYTES,
        empty: true,
    };
    while (end > 0 || frame > 0) && budget.turns > 0 {
        let start = if frame > 0 {
            end
        } else {
            let Some(start) = records[..end].iter().rposition(group) else {
                end = 0;
                break;
            };
            start
        };
        let record = &records[start];
        let extra = records[start..end]
            .iter()
            .skip(1)
            .map(|r| r.data.get().len() + RECORD_OVERHEAD)
            .sum::<usize>();
        if record.event == "accepted" {
            if !budget.take(extra + record.data.get().len() + RECORD_OVERHEAD) {
                break;
            }
        } else {
            let mut data: Transcript = serde_json::from_str(record.data.get()).map_err(internal)?;
            let stop = if frame == 0 { data.frames.len() } else { frame };
            let prefix = data.frames.get(..stop).ok_or_else(invalid)?;
            let from = suffix(prefix, extra + RECORD_OVERHEAD, &mut budget)?;
            if from == data.frames.len() && from != 0 {
                break;
            }
            if from > 0 {
                // Match the full replay. Only append (and live turn) frames can teach
                // the phone a session ID. A snapshot is a display-only replacement.
                let session = if record.event == "append" {
                    last_session(&data.frames[..from])
                } else {
                    None
                };
                data.frames.drain(..from);
                let first = Record {
                    seq: record.seq,
                    event: record.event.clone(),
                    data: serde_json::value::to_raw_value(&data).map_err(internal)?,
                };
                let mut result = page(records, start, from, Some(first), before);
                result.session = session.or(result.session);
                return Ok(result);
            }
        }
        end = start;
        frame = 0;
    }
    Ok(page(records, end, frame, None, before))
}

fn page(
    records: &[Record],
    start: usize,
    frame: usize,
    first: Option<Record>,
    before: Option<&str>,
) -> Page {
    Page {
        start,
        frame,
        initial: first.into_iter().collect(),
        context: Vec::new(),
        details: false,
        before: (start > 0 || frame > 0).then(|| format!("{start}:{frame}")),
        session: session_before(&records[..start]),
        end: before.map(|_| records.len()),
    }
}

#[cfg(test)]
#[path = "recent_tests.rs"]
mod tests;
