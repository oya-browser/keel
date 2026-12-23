//! One checkout reservation spans cancellation, reconciliation, push, creation, and cleanup.
use super::{PrQuery, github, repository, target};
use crate::serve::{AppState, Checkout, Held};
use axum::{
    extract::{Query, State},
    response::sse::{Event, KeepAlive, Sse},
};
use serde_json::json;
use std::{convert::Infallible, sync::Arc};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;

type Tx = mpsc::Sender<Result<Event, Infallible>>;

async fn say(tx: &Tx, event: &'static str, text: impl Into<String>) {
    let _ = tx
        .send(Ok(Event::default().event(event).data(text.into())))
        .await;
}

/// A disconnected window does not relinquish an in-flight publication to a duplicate request.
pub async fn create(
    State(state): State<Arc<AppState>>,
    Checkout(repo): Checkout,
    Query(query): Query<PrQuery>,
) -> impl axum::response::IntoResponse {
    // no-blocking: only creates the channel and spawns; every git call runs in `open` under spawn_blocking.
    let (tx, rx) = mpsc::channel(64);
    tokio::spawn(async move {
        let result = open(state, repo, query, &tx).await;
        if let Err(error) = &result {
            say(&tx, "fatal", error.clone()).await;
        }
        say(&tx, "done", if result.is_ok() { "0" } else { "1" }).await;
    });
    Sse::new(ReceiverStream::new(rx)).keep_alive(KeepAlive::default())
}

/// Install the GitHub CLI when it is missing, before the checkout is reserved: a download must
/// not hold up a lane that wants to write.
async fn have_github_cli(tx: &Tx) -> Result<(), String> {
    let tx = tx.clone();
    tokio::task::spawn_blocking(move || {
        if crate::install::missing("gh").is_none() {
            return Ok(());
        }
        let line = |text: &str| {
            let _ = tx.blocking_send(Ok(Event::default().event("line").data(text)));
        };
        line("Installing GitHub CLI…");
        crate::install::run("gh", line, || tx.is_closed())
            .map_err(|why| format!("Couldn't install GitHub CLI: {why}."))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// How often a waiting open looks at who holds the checkout and whether its window has gone.
const LOOK: std::time::Duration = std::time::Duration::from_millis(500);

/// The checkout, once the turn using it ends. Refusing here was the second wall after a save: the
/// agent asks for the pull request, so its turn is usually still running when Open is pressed.
/// `waiting` carries who it waits on, and nothing once it has the checkout. Closing the stream
/// cancels a wait and only a wait: the reservation is let run to its end rather than dropped,
/// which could leave a claim taken with nobody to give it back.
async fn reserve(state: Arc<AppState>, repo: &camino::Utf8Path, tx: &Tx) -> Result<Held, String> {
    let receipt = crate::context::request_id();
    let key = format!("keel:pr:{repo}");
    let taking = super::wait::reserve_when_free(state, repo.to_owned(), key, receipt.clone());
    tokio::pin!(taking);
    let mut said = None;
    loop {
        let taken = tokio::select! {
            taken = &mut taking => Some(taken),
            () = tokio::time::sleep(LOOK) => None,
        };
        if tx.is_closed() {
            super::wait::cancel(&receipt);
        }
        let now = super::wait::holder(&receipt);
        if now != said {
            say(tx, "waiting", json!(now).to_string()).await;
            said = now;
        }
        if let Some(taken) = taken {
            return taken;
        }
    }
}

async fn open(
    state: Arc<AppState>,
    repo: camino::Utf8PathBuf,
    query: PrQuery,
    tx: &Tx,
) -> Result<(), String> {
    have_github_cli(tx).await?;
    say(tx, "line", "Checking the pull request target…").await;
    let _held = reserve(state.clone(), &repo, tx).await?;
    crate::prereview::cancel_for_open(&repo).await?;
    let sent = tx.clone();
    let pushed = tokio::task::spawn_blocking(move || {
        let tx = sent;
        let target = target::capture(&repo, &query)?;
        let hosting = repository::capture(&mut |program, args| github::command(&repo, program, args))?;
        let opened = github::publish(&repo, &target, &hosting, &query, &mut |program, args| github::command(&repo, program, args), &mut |line| {
            let _ = tx.blocking_send(Ok(Event::default().event("line").data(line)));
        })?;
        super::remember(&repo, &target.branch, &opened.url);
        // What went into it, in the page's words: one commit is named, several are counted.
        let commits = super::ahead(&target.base, |args| crate::git::run(&repo, args));
        let files = [format!("origin/{}", target.base), target.base.clone()].iter().find_map(|base| {
            crate::git::run(&repo, &["diff", "--name-only", &format!("{base}...HEAD")]).ok()
        }).map(|names| names.lines().count());
        let title = crate::git::trimmed(&repo, &["log", "-1", "--format=%s"]).ok();
        let data = json!({"url":opened.url,"existing":opened.existing,"branch":target.branch,"head":opened.head,"requested_head":target.sha,"base":target.base,"commits":commits,"files":files,"title":title});
        let _ = tx.blocking_send(Ok(Event::default().event("pr").data(data.to_string())));
        let _ = tx.blocking_send(Ok(Event::default().event("line").data(opened.url.clone())));
        let number = opened.url.rsplit('/').next().and_then(|n| n.parse::<u64>().ok());
        let ours = github::to_record(&opened, &target.sha);
        Ok::<_, String>(number.filter(|_| ours).map(|pr| (hosting.base, target.sha, pr)))
    }).await.map_err(|e| e.to_string())??;
    if let Some((repo, sha, pr)) = pushed
        && let Some(line) = crate::gateway::account::attest(&repo, &sha, pr).await
    {
        say(tx, "line", line).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn checkout() -> (tempfile::TempDir, Arc<AppState>, camino::Utf8PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = camino::Utf8PathBuf::from_path_buf(dir.path().to_owned()).unwrap();
        (dir, Arc::new(AppState::new(path.clone())), path)
    }

    /// Open pressed while a turn runs says it is waiting and goes on when the turn ends.
    #[tokio::test]
    async fn an_open_waits_for_the_turn_and_then_has_the_checkout() {
        let (_dir, state, path) = checkout();
        let token = state.claim("lane-a", &path, true).unwrap();
        let (tx, mut rx) = mpsc::channel(8);
        let (s, p) = (state.clone(), path.clone());
        let opening = tokio::spawn(async move { reserve(s, &p, &tx).await.map(drop) });
        let said = format!("{:?}", rx.recv().await.unwrap().unwrap());
        assert!(
            said.contains("waiting") && said.contains("lane-a"),
            "{said}"
        );
        state.release("lane-a", token);
        assert_eq!(opening.await.unwrap(), Ok(()));
        let said = format!("{:?}", rx.recv().await.unwrap().unwrap());
        assert!(said.contains("null"), "{said}");
    }

    /// A window that goes away while waiting opens nothing, and leaves the checkout free.
    #[tokio::test]
    async fn closing_the_window_cancels_the_wait() {
        let (_dir, state, path) = checkout();
        let token = state.claim("lane-a", &path, true).unwrap();
        let (tx, rx) = mpsc::channel(8);
        drop(rx);
        let ended = reserve(state.clone(), &path, &tx).await.map(drop);
        assert_eq!(ended, Err(super::super::wait::CANCELLED.to_string()));
        state.release("lane-a", token);
        assert!(state.claim("next", &path, true).is_ok());
    }
}
