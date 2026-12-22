//! OpenCode 2's records, turned into the shape OpenCode 1 wrote, so one decoder draws both.
//!
//! Measured on 2.6.6. The stream renamed a call's id and its errors; the database is new tables
//! (`session_v2`, `session_message`, `session_part`) beside the old ones, where a message has a
//! sequence number and its parts have ordinals. The first start of version 2 copies every older
//! session into them under the same id, with the parts inside the message instead of as rows, so
//! a session found here is read here whichever version wrote it.

use rusqlite::{Connection, params};
use serde_json::{Value, json};

use super::{Child, MAX_PART_BYTES, MAX_READ_BYTES};

/// A cursor is a message's sequence number above this many bits of place within the message.
const PLACE_BITS: u32 = 16;
/// The place of a message's own ending, after every part it can have.
const LAST_PLACE: u64 = (1 << PLACE_BITS) - 1;
/// Where a message's parts start: after its opening.
const FIRST_PART: u64 = 2;

/// What OpenCode 2 calls the tools OpenCode 1 named differently. The rest kept their names.
pub fn known_as(tool: &str) -> &str {
    match tool {
        "shell" => "bash",
        "patch" => "apply_patch",
        "subagent" => "task",
        same => same,
    }
}

/// A line of `opencode run --format json` from either version, in version 1's shape.
pub fn normal(mut line: Value) -> Value {
    if line["error"]["type"].is_string() {
        line["error"] = error(&line["error"]);
    }
    let part = &mut line["part"];
    if part["type"] == "tool" && part["callID"].is_null() && part["id"].is_string() {
        part["callID"] = part["id"].clone();
    }
    line
}

/// Version 2's `{type, message, status}` as version 1's `{name, data}`.
fn error(e: &Value) -> Value {
    let kind = e["type"].as_str().unwrap_or("UnknownError");
    let name = match kind {
        "aborted" => "MessageAbortedError",
        "provider.auth" => "ProviderAuthError",
        other => other,
    };
    json!({"name": name, "data": {"message": e["message"], "statusCode": e["status"]}})
}

/// Whether version 2 holds this session. A database without its tables holds none.
pub(super) fn has(c: &Connection, session: &str) -> bool {
    c.query_row("SELECT 1 FROM session_v2 WHERE id = ?1", [session], |_| {
        Ok(())
    })
    .is_ok()
}

struct Message {
    id: String,
    kind: String,
    seq: u64,
    updated: i64,
    data: Value,
}

/// The settled records of `session` past `from`, as version 1's lines, and the next cursor.
/// Nothing after one still being written is read, unless the person has since moved on.
pub(super) fn parts(
    c: &Connection,
    session: &str,
    from: u64,
    max: u64,
) -> Option<(Vec<String>, u64)> {
    let answered = answered(c, session);
    let (mut lines, mut next, mut bytes) = (Vec::new(), from, 0usize);
    for m in messages(c, session, from >> PLACE_BITS, max)? {
        let at = |place: u64| (m.seq << PLACE_BITS) | place;
        let superseded = answered.is_some_and(|seq| m.seq < seq);
        let mut found = Vec::new();
        let mut whole = true;
        if m.kind == "user" {
            found.push((at(1), user(&m)));
        } else {
            (found, whole) = replied(c, session, &m, superseded)?;
            for (place, _) in &mut found {
                *place = at(*place);
            }
        }
        for (place, line) in found.into_iter().filter(|(place, _)| *place > from) {
            if bytes > MAX_READ_BYTES || lines.len() as u64 >= max {
                return Some((lines, next));
            }
            bytes += line.len();
            lines.push(line);
            next = place;
        }
        if !whole {
            break;
        }
    }
    Some((lines, next))
}

fn messages(c: &Connection, session: &str, seq: u64, max: u64) -> Option<Vec<Message>> {
    let mut q = c
        .prepare(
            "SELECT id, type, seq, time_updated, data FROM session_message \
             WHERE session_id = ?1 AND seq >= ?2 AND type IN ('user', 'assistant') \
             ORDER BY seq LIMIT ?3",
        )
        .ok()?;
    let found = q
        .query_map(params![session, seq as i64, max as i64], |r| {
            Ok(Message {
                id: r.get(0)?,
                kind: r.get(1)?,
                seq: r.get::<_, i64>(2)? as u64,
                updated: r.get(3)?,
                data: serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or(Value::Null),
            })
        })
        .ok()?;
    Some(found.filter_map(Result::ok).collect())
}

/// The newest thing the person said that OpenCode has begun to answer; see `super::last_user`.
fn answered(c: &Connection, session: &str) -> Option<u64> {
    c.query_row(
        "SELECT max(u.seq) FROM session_message u WHERE u.session_id = ?1 AND u.type = 'user' \
         AND EXISTS (SELECT 1 FROM session_message a WHERE a.session_id = ?1 \
                     AND a.seq > u.seq AND a.type = 'assistant')",
        [session],
        |r| r.get::<_, Option<i64>>(0),
    )
    .ok()
    .flatten()
    .map(|seq| seq as u64)
}

fn user(m: &Message) -> String {
    let ms = m.data["time"]["created"].as_i64().unwrap_or(m.updated);
    json!({
        "type": "user",
        "id": m.id,
        "text": m.data["text"],
        "at": crate::iso(ms.div_euclid(1000), ms.rem_euclid(1000) as u32),
    })
    .to_string()
}

/// One reply's lines with their places, and whether the reply is all there.
fn replied(
    c: &Connection,
    session: &str,
    m: &Message,
    superseded: bool,
) -> Option<(Vec<(u64, String)>, bool)> {
    let done = superseded || m.data["time"]["completed"].is_number() || m.data["error"].is_object();
    let spoken = done || m.data["time"]["streamed"].is_number();
    let mut rows = part_rows(c, session, &m.id)?;
    if rows.is_empty() {
        rows = m.data["content"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
            .map(|(i, part)| (i as i64, m.updated, Some(part.to_string())))
            .collect();
    }
    let mut lines = Vec::new();
    for (ordinal, updated, data) in rows {
        let place = (FIRST_PART + ordinal as u64).min(LAST_PLACE - 1);
        let id = format!("{}:{ordinal}", m.id);
        let Some(data) = data else {
            let stub = json!({"type": "oversized", "sessionID": session, "part": {"id": id}});
            lines.push((place, stub.to_string()));
            continue;
        };
        let part: Value = serde_json::from_str(&data).unwrap_or(Value::Null);
        let answered = matches!(
            part["state"]["status"].as_str(),
            Some("completed" | "error")
        );
        let settled = match part["type"].as_str() {
            Some("tool") => done || answered,
            _ => spoken,
        };
        if !settled {
            return Some((lines, false));
        }
        let (kind, shaped) = match part["type"].as_str() {
            Some("tool") => ("tool_use", tool(&part, answered)),
            Some("text") => ("text", json!({"type": "text", "text": part["text"]})),
            Some("reasoning") => (
                "reasoning",
                json!({"type": "reasoning", "text": part["text"]}),
            ),
            _ => continue,
        };
        lines.push((place, line(kind, session, m, updated, &id, shaped)));
    }
    if !done {
        return Some((lines, false));
    }
    match after(c, session, m) {
        After::Work if !superseded => return Some((lines, false)),
        After::Reply => lines.extend(ending(session, m, true).map(|l| (LAST_PLACE, l))),
        _ => lines.extend(ending(session, m, false).map(|l| (LAST_PLACE, l))),
    }
    Some((lines, true))
}

/// One part of a message: its ordinal, when it last changed, and its record unless oversized.
type PartRow = (i64, i64, Option<String>);

fn part_rows(c: &Connection, session: &str, message: &str) -> Option<Vec<PartRow>> {
    let mut q = c
        .prepare(
            "SELECT ordinal, time_updated, CASE WHEN length(data) > ?3 THEN NULL ELSE data END \
             FROM session_part WHERE session_id = ?1 AND message_id = ?2 ORDER BY ordinal",
        )
        .ok()?;
    let rows = q
        .query_map(params![session, message, MAX_PART_BYTES], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .ok()?;
    Some(rows.filter_map(Result::ok).collect())
}

/// What follows a finished reply. Subagents run beside the session that asked, which says it is
/// done, waits, and speaks again when each reports back: one turn, with several last words.
enum After {
    /// A subagent's report or another reply: the turn went on.
    Reply,
    /// A subagent still at work: whether the turn is over is not known yet.
    Work,
    End,
}

/// How long a subagent may write nothing before it counts as killed rather than working.
const CHILD_SILENT_MS: i64 = 30 * 60 * 1000;

fn after(c: &Connection, session: &str, m: &Message) -> After {
    let next: Option<String> = c
        .query_row(
            "SELECT type FROM session_message WHERE session_id = ?1 AND seq > ?2 \
             AND (type IN ('user', 'assistant') OR type = 'synthetic' \
                  AND json_extract(data, '$.metadata.source') = 'subagent') \
             ORDER BY seq LIMIT 1",
            params![session, m.seq as i64],
            |r| r.get(0),
        )
        .ok();
    match next.as_deref() {
        Some("user") => After::End,
        Some(_) => After::Reply,
        None if working(c, session) => After::Work,
        None => After::End,
    }
}

/// How long after a subagent stops its report may take to reach the session that asked. Measured
/// at 12 to 24 ms.
const REPORT_MS: i64 = 2_000;

/// Whether a session this one started has yet to finish, or to report.
fn working(c: &Connection, session: &str) -> bool {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64);
    c.query_row(
        "SELECT 1 FROM session_v2 s WHERE s.parent_id = ?1 AND s.time_updated > ?2 \
         AND (s.time_updated > ?3 OR coalesce((SELECT type FROM session_message m WHERE m.session_id = s.id \
                       ORDER BY seq DESC LIMIT 1), '') <> 'idle') LIMIT 1",
        params![session, now - CHILD_SILENT_MS, now - REPORT_MS],
        |_| Ok(()),
    )
    .is_ok()
}

/// A call as version 1 wrote it. One a killed run left open will never be answered.
fn tool(part: &Value, answered: bool) -> Value {
    let state = &part["state"];
    let said = |v: &Value| -> String {
        v.as_array()
            .into_iter()
            .flatten()
            .filter_map(|c| c["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n")
    };
    let state = if !answered {
        json!({"status": "error", "input": state["input"], "error": "Interrupted."})
    } else if state["status"] == "error" {
        json!({"status": "error", "input": state["input"], "error": state["error"]["message"]})
    } else {
        json!({"status": "completed", "input": state["input"], "output": said(&state["content"])})
    };
    json!({"type": "tool", "callID": part["id"], "tool": part["name"], "state": state})
}

fn line(kind: &str, session: &str, m: &Message, updated: i64, id: &str, mut part: Value) -> String {
    part["id"] = id.into();
    part["messageID"] = m.id.clone().into();
    part["sessionID"] = session.into();
    json!({"type": kind, "timestamp": updated, "sessionID": session, "part": part}).to_string()
}

/// How a reply ended: its error, or its tokens and why it stopped. One the turn `went_on` after
/// is said as a reply that asked for a tool, which is what waiting for a subagent is.
fn ending(session: &str, m: &Message, went_on: bool) -> Option<String> {
    if m.data["error"].is_object() {
        let e = error(&m.data["error"]);
        return Some(json!({"type": "turn_end", "id": m.id, "error": e}).to_string());
    }
    let went = Value::from("tool-calls");
    m.data["finish"].is_string().then(|| {
        let part = json!({
            "type": "step-finish",
            "reason": if went_on { &went } else { &m.data["finish"] },
            "cost": m.data["cost"],
            "tokens": m.data["tokens"],
        });
        let id = format!("{}:end", m.id);
        line("step_finish", session, m, m.updated, &id, part)
    })
}

/// Where a replay of the last `max` lines starts: at the message whose lines still fit, or the
/// newest one when it alone does not.
pub(super) fn replay_start(c: &Connection, session: &str, max: u64) -> u64 {
    let count = || -> rusqlite::Result<u64> {
        let mut q = c.prepare(
            "SELECT m.seq, 1 + max((SELECT count(*) FROM session_part p WHERE p.message_id = m.id), \
                                   coalesce(json_array_length(m.data, '$.content'), 0)) \
             FROM session_message m WHERE m.session_id = ?1 AND m.type IN ('user', 'assistant') \
             ORDER BY m.seq DESC",
        )?;
        let mut rows = q.query([session])?;
        let (mut start, mut lines) = (0, 0);
        while let Some(r) = rows.next()? {
            lines += r.get::<_, i64>(1)? as u64;
            if lines > max && start > 0 {
                return Ok(start);
            }
            start = (r.get::<_, i64>(0)? as u64) << PLACE_BITS;
        }
        Ok(0)
    };
    count().unwrap_or(0)
}

/// The sessions `parent` started, each with its newest message in version 1's shape.
pub(super) fn children(c: &Connection, parent: &str, max: usize) -> Option<Vec<Child>> {
    let mut q = c
        .prepare(
            "SELECT id, agent, time_created, time_updated, \
             (SELECT json_object('role', m.type, 'data', json(m.data)) FROM session_message m \
              WHERE m.session_id = s.id AND m.type IN ('user', 'assistant') \
              ORDER BY m.seq DESC LIMIT 1) \
             FROM session_v2 s WHERE parent_id = ?1 ORDER BY time_created, id LIMIT ?2",
        )
        .ok()?;
    let found = q
        .query_map(params![parent, max as i64], |r| {
            let last: Value = r
                .get::<_, Option<String>>(4)?
                .and_then(|d| serde_json::from_str(&d).ok())
                .unwrap_or(Value::Null);
            let mut data = last["data"].clone();
            data["role"] = last["role"].clone();
            if data["error"].is_object() {
                data["error"] = error(&data["error"]);
            }
            Ok(Child {
                id: r.get(0)?,
                member: r.get(1)?,
                created: r.get(2)?,
                updated: r.get(3)?,
                last: data,
            })
        })
        .ok()?;
    Some(found.filter_map(Result::ok).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SESSION: &str = "ses_two";

    /// The columns the reader uses, with rows as 2.6.6 wrote them.
    fn db() -> (tempfile::TempDir, camino::Utf8PathBuf, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let path = camino::Utf8PathBuf::from_path_buf(dir.path().join("opencode.db")).unwrap();
        let c = Connection::open(&path).unwrap();
        c.execute_batch(
            "CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT,
               title TEXT, agent TEXT, time_created INTEGER, time_updated INTEGER);
             CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT,
               seq INTEGER, time_updated INTEGER, data TEXT);
             CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER,
               time_updated INTEGER, data TEXT, PRIMARY KEY (message_id, ordinal));
             INSERT INTO session_v2 VALUES ('ses_two', NULL, '/work', NULL, NULL, 1000, 2000);",
        )
        .unwrap();
        (dir, path, c)
    }

    fn message(c: &Connection, session: &str, seq: i64, kind: &str, data: Value) {
        c.execute(
            "INSERT OR REPLACE INTO session_message VALUES (?1, ?2, ?3, ?4, 0, ?5)",
            params![
                format!("msg_{session}_{seq}"),
                session,
                kind,
                seq,
                data.to_string()
            ],
        )
        .unwrap();
    }

    fn part(c: &Connection, seq: i64, ordinal: i64, data: Value) {
        c.execute(
            "INSERT OR REPLACE INTO session_part VALUES (?1, ?2, ?3, 0, ?4)",
            params![
                format!("msg_{SESSION}_{seq}"),
                SESSION,
                ordinal,
                data.to_string()
            ],
        )
        .unwrap();
    }

    fn call(status: &str) -> Value {
        json!({"type": "tool", "id": "call_1", "name": "shell", "state": {
            "status": status,
            "input": {"command": "echo hi"},
            "content": [{"type": "text", "text": "hi\n"}],
        }})
    }

    fn kinds(lines: &[String]) -> Vec<String> {
        let kind = |l: &String| serde_json::from_str::<Value>(l).unwrap()["type"].clone();
        lines
            .iter()
            .map(|l| kind(l).as_str().unwrap().into())
            .collect()
    }

    /// Read while it runs or all at once, a turn is the same lines, each said once.
    #[test]
    fn a_2x_session_replays_as_it_was_watched() {
        let (_dir, path, c) = db();
        let tokens =
            json!({"input": 5, "output": 2, "reasoning": 0, "cache": {"read": 0, "write": 0}});
        message(
            &c,
            SESSION,
            4,
            "user",
            json!({"time": {"created": 1000}, "text": "go"}),
        );
        message(
            &c,
            SESSION,
            7,
            "assistant",
            json!({"time": {"streamed": 5}}),
        );
        part(&c, 7, 0, json!({"type": "text", "text": "working"}));
        part(&c, 7, 1, call("running"));
        let (mut watched, next) = super::super::parts(&path, SESSION, 0, 100).unwrap();
        assert_eq!(
            kinds(&watched),
            ["user", "text"],
            "a running call is not settled"
        );

        part(&c, 7, 1, call("completed"));
        let ended = |finish: &str| json!({"time": {"streamed": 5, "completed": 6}, "finish": finish, "cost": 0, "tokens": tokens});
        message(&c, SESSION, 7, "assistant", ended("tool-calls"));
        message(&c, SESSION, 17, "assistant", ended("stop"));
        part(&c, 17, 0, json!({"type": "text", "text": "all done"}));
        message(&c, SESSION, 23, "idle", json!({"outcome": "succeeded"}));
        let (rest, next) = super::super::parts(&path, SESSION, next, 100).unwrap();
        assert_eq!(
            kinds(&rest),
            ["tool_use", "step_finish", "text", "step_finish"]
        );
        let tool: Value = serde_json::from_str(&rest[0]).unwrap();
        assert_eq!(tool["part"]["callID"], "call_1");
        assert_eq!(tool["part"]["state"]["output"], "hi\n");
        assert!(super::super::ends(&serde_json::from_str(&rest[3]).unwrap()));
        assert!(!super::super::ends(
            &serde_json::from_str(&rest[1]).unwrap()
        ));

        watched.extend(rest);
        assert_eq!(
            super::super::parts(&path, SESSION, 0, 100).unwrap().0,
            watched
        );
        assert!(
            super::super::parts(&path, SESSION, next, 100)
                .unwrap()
                .0
                .is_empty()
        );
        // Cut anywhere, the rest continues from the cut.
        let (first, cut) = super::super::parts(&path, SESSION, 0, 3).unwrap();
        let (last, _) = super::super::parts(&path, SESSION, cut, 100).unwrap();
        assert_eq!([first, last].concat(), watched);
        assert!(super::super::session_in(&path, "/work".into(), SESSION));
        assert!(!super::super::session_in(&path, "/other".into(), SESSION));
        assert_eq!(
            super::super::started(&path, "/work".into(), 500, |_| false).as_deref(),
            Some(SESSION)
        );
    }

    /// A stopped turn is stopped, and a refused sign-in keeps the provider's words and status.
    #[test]
    fn a_2x_error_ends_the_turn_as_the_version_before_did() {
        let (_dir, path, c) = db();
        message(&c, SESSION, 4, "user", json!({"text": "go"}));
        let failed = |e: Value| json!({"time": {"completed": 6}, "finish": "error", "error": e});
        message(
            &c,
            SESSION,
            7,
            "assistant",
            failed(json!({"type": "aborted", "message": "Step interrupted"})),
        );
        let (lines, _) = super::super::parts(&path, SESSION, 0, 100).unwrap();
        assert_eq!(kinds(&lines), ["user", "turn_end"]);
        assert!(lines[1].contains("MessageAbortedError"));

        let live = normal(json!({"type": "error", "error": {"type": "provider.auth",
            "message": "Invalid API key", "status": 401}}));
        assert_eq!(live["error"]["name"], "ProviderAuthError");
        assert_eq!(live["error"]["data"]["message"], "Invalid API key");
        assert_eq!(live["error"]["data"]["statusCode"], 401);
        assert_eq!(
            normal(live.clone()),
            live,
            "saying it twice changes nothing"
        );
    }

    /// The first start of version 2 moves older sessions over with their parts inside the message.
    #[test]
    fn a_session_version_1_wrote_keeps_its_replies() {
        let (_dir, path, c) = db();
        message(&c, SESSION, 0, "user", json!({"text": "go"}));
        let mut old = call("completed");
        old["name"] = "bash".into();
        let content = json!([{"type": "text", "text": "working"}, old]);
        message(
            &c,
            SESSION,
            1,
            "assistant",
            json!({"content": content, "time": {"completed": 6}, "finish": "tool-calls"}),
        );
        let (lines, _) = super::super::parts(&path, SESSION, 0, 100).unwrap();
        assert_eq!(kinds(&lines), ["user", "text", "tool_use", "step_finish"]);
        assert!(lines[2].contains("echo hi"));
    }

    /// A subagent works on after its parent says it is done, and the parent then speaks again.
    /// Ending the turn at the first "done" would check and commit files still being written.
    #[test]
    fn a_turn_is_not_over_while_its_subagent_works() {
        let (_dir, path, c) = db();
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        let reply = || json!({"time": {"completed": 6}, "finish": "stop"});
        let read = |from| super::super::parts(&path, SESSION, from, 100).unwrap();
        let ends = |l: &String| super::super::ends(&serde_json::from_str(l).unwrap());
        message(&c, SESSION, 4, "user", json!({"text": "go"}));
        message(&c, SESSION, 7, "assistant", reply());
        c.execute(
            "INSERT INTO session_v2 VALUES ('ses_kid', 'ses_two', '/work', '', 'explore', 3, ?1)",
            [now],
        )
        .unwrap();
        message(&c, "ses_kid", 4, "user", json!({"text": "look"}));
        let (lines, next) = read(0);
        assert_eq!(kinds(&lines), ["user"]);

        // Stopped, with its report still on the way.
        message(&c, "ses_kid", 9, "idle", json!({}));
        assert!(read(next).0.is_empty());
        message(
            &c,
            SESSION,
            26,
            "synthetic",
            json!({"metadata": {"source": "subagent"}, "text": "done"}),
        );
        c.execute(
            "UPDATE session_v2 SET time_updated = time_updated - 3000 WHERE id = 'ses_kid'",
            [],
        )
        .unwrap();
        let (lines, next) = read(next);
        assert_eq!(kinds(&lines), ["step_finish"]);
        assert!(!ends(&lines[0]), "the turn goes on with the report");
        message(&c, SESSION, 27, "assistant", reply());
        let (lines, _) = read(next);
        assert!(lines.len() == 1 && ends(&lines[0]));

        // One killed long ago holds nothing.
        c.execute("DELETE FROM session_message WHERE seq > 8", [])
            .unwrap();
        c.execute(
            "UPDATE session_v2 SET time_updated = 5 WHERE id = 'ses_kid'",
            [],
        )
        .unwrap();
        assert!(ends(read(0).0.last().unwrap()));
    }

    #[test]
    fn a_long_2x_replay_ends_with_the_newest_line() {
        let (_dir, path, c) = db();
        for seq in 0..50 {
            message(&c, SESSION, 2 * seq, "user", json!({"text": seq}));
            message(
                &c,
                SESSION,
                2 * seq + 1,
                "assistant",
                json!({"time": {"completed": 6}, "finish": "stop"}),
            );
        }
        let start = replay_start(&c, SESSION, 11);
        let (lines, _) = super::super::parts(&path, SESSION, start, 11).unwrap();
        assert!(lines.len() >= 10 && lines.last().unwrap().contains("msg_ses_two_99"));
        assert_eq!(replay_start(&c, SESSION, 1000), 0);
    }

    #[test]
    fn a_2x_subagent_stands_as_its_last_reply_says() {
        let (_dir, path, c) = db();
        c.execute(
            "INSERT INTO session_v2 VALUES ('ses_kid', 'ses_two', '/work', 'look', 'explore', 3, 4)",
            [],
        )
        .unwrap();
        message(&c, "ses_kid", 4, "user", json!({"text": "look"}));
        message(
            &c,
            "ses_kid",
            5,
            "assistant",
            json!({"time": {"completed": 6}, "finish": "stop"}),
        );
        message(&c, "ses_kid", 9, "idle", json!({"outcome": "succeeded"}));
        let kids = super::super::children(&path, SESSION, 10).unwrap();
        assert_eq!(kids.len(), 1);
        assert_eq!(kids[0].member.as_deref(), Some("explore"));
        assert_eq!(
            (&kids[0].last["role"], &kids[0].last["finish"]),
            (&json!("assistant"), &json!("stop"))
        );
        assert!(super::super::child_of(&path, SESSION, "ses_kid"));
        assert!(!super::super::child_of(&path, "ses_kid", SESSION));
    }
}
