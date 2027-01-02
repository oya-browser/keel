//! Read and rename OpenCode's session title in its database without touching other metadata.
use super::{NativeName, files};
use camino::{Utf8Path, Utf8PathBuf};
use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};

/// What OpenCode calls a session until its title model has named it.
const UNNAMED: &str = "New session - ";

/// The authoritative row for one session and the table holding it.
struct Row {
    table: &'static str,
    title: String,
    directory: String,
    updated: i64,
}

fn checked_id(id: &str) -> Result<(), String> {
    if !crate::opencode::is_session_id(id) {
        return Err("That is not a session id".into());
    }
    Ok(())
}

/// Locate `id` in the active table and verify it belongs to `cwd`; the only checkout guard.
fn owned(c: &Connection, cwd: &Utf8Path, id: &str) -> Result<Option<Row>, String> {
    let table = crate::opencode::table_of(c, id);
    let row = c
        .query_row(
            &format!(
                "SELECT coalesce(title, ''), directory, time_updated FROM {table} WHERE id = ?1"
            ),
            [id],
            |r| {
                Ok(Row {
                    table,
                    title: r.get(0)?,
                    directory: r.get(1)?,
                    updated: r.get(2)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(row) = row else { return Ok(None) };
    if !crate::moved::same_place(Utf8Path::new(&row.directory), cwd) {
        return Err("The OpenCode session belongs to another checkout".into());
    }
    Ok(Some(row))
}

/// Read the session row — title, time, a count — and never a message's `data`.
pub(super) fn read(db: &Utf8Path, cwd: &Utf8Path, id: &str) -> Result<Option<NativeName>, String> {
    checked_id(id)?;
    if !db.exists() {
        return Ok(None);
    }
    let c = files::database(db)?;
    let Some(row) = owned(&c, cwd, id)? else {
        return Ok(None);
    };
    let query = if row.table == "session_v2" {
        "SELECT count(*) FROM session_message WHERE type IN ('user', 'assistant') AND session_id = ?1"
    } else {
        "SELECT count(*) FROM message WHERE session_id = ?1"
    };
    let messages: i64 = c
        .query_row(query, [id], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let explicit = !row.title.is_empty() && !row.title.starts_with(UNNAMED);
    Ok(Some(NativeName {
        fingerprint: format!("{explicit}:{}", row.title),
        title: (!row.title.is_empty()).then_some(row.title),
        explicit,
        last_active: Some(crate::iso(row.updated.div_euclid(1000), 0)),
        messages: messages as usize,
    }))
}

/// Write only the authoritative row's title, under an immediate lock so a concurrent OpenCode
/// writer cannot change the row between the checkout check and the update.
pub(super) fn rename(db: &Utf8Path, cwd: &Utf8Path, id: &str, name: &str) -> Result<(), String> {
    checked_id(id)?;
    let parent = db.parent().ok_or("No OpenCode database directory")?;
    files::checked(parent, db)?;
    for suffix in ["-wal", "-shm", "-journal"] {
        files::checked(parent, &Utf8PathBuf::from(format!("{db}{suffix}")))?;
    }
    if !db.exists() {
        return Err("The OpenCode session is not available yet".into());
    }
    let mut c = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|e| e.to_string())?;
    c.busy_timeout(crate::opencode::BUSY)
        .map_err(|e| e.to_string())?;
    let tx = c
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let Some(row) = owned(&tx, cwd, id)? else {
        return Err("The OpenCode session is not available yet".into());
    };
    let changed = tx
        .execute(
            &format!("UPDATE {} SET title = ?1 WHERE id = ?2", row.table),
            params![name, id],
        )
        .map_err(|e| e.to_string())?;
    if changed != 1 {
        return Err("The OpenCode session is not available yet".into());
    }
    tx.commit().map_err(|e| e.to_string())
}
