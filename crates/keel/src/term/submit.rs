//! Phone submissions stay on one PTY writer, including the boundary between a paste and Enter.
use super::{Cmd, Screen, phone_screen};
use crate::lock::Locked;
use std::io::Write;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};
use tokio::sync::oneshot;

/// Keep Enter separate even when Codex is busy redrawing. With an 80 ms gap it
/// occasionally joined two prompts under load, even with a bracketed paste.
const SUBMIT_GAP: Duration = Duration::from_millis(150);
/// Leave room for the reply inside the phone's ten-second request deadline.
const RECEIPT_LIMIT: Duration = Duration::from_secs(5);

/// A queued prompt must neither keep its own sender alive nor follow a replacement terminal.
pub(super) struct Submission {
    screen: Weak<Screen>,
    paste: Vec<u8>,
    deadline: Instant,
    receipt: oneshot::Sender<bool>,
}

/// Only refusal before enqueue is known to be safe to retry. Every ambiguous result
/// keeps a visible preview, including an interrupted write or a lost acknowledgment.
pub(super) async fn send(lane: &str, text: &str) -> Option<bool> {
    let screen = phone_screen(lane)?;
    let input = screen.recent.locked().input.clone()?;
    let (receipt, written) = oneshot::channel();
    let message = Submission {
        screen: Arc::downgrade(&screen),
        paste: format!("\x1b[200~{text}\x1b[201~").into_bytes(),
        deadline: Instant::now() + RECEIPT_LIMIT,
        receipt,
    };
    input.send(Cmd::Submit(message)).ok()?;
    drop(input);
    Some(matches!(
        tokio::time::timeout(RECEIPT_LIMIT, written).await,
        Ok(Ok(true))
    ))
}

impl Submission {
    /// Run on the PTY's owning thread. No key, resize or second message can split the pair.
    pub(super) fn write(self, writer: &mut dyn Write) {
        self.write_with_gap(writer, || std::thread::sleep(SUBMIT_GAP));
    }

    fn current(&self, required: Duration) -> bool {
        self.screen
            .upgrade()
            .is_some_and(|screen| !screen.recent.locked().ended)
            && self.deadline.saturating_duration_since(Instant::now()) > required
    }

    /// Start the pause after a successful flush, so writer backlog never consumes it.
    pub(super) fn write_with_gap(self, writer: &mut dyn Write, wait: impl FnOnce()) {
        // Do not start a paste when the queued command would expire during the gap.
        if self.receipt.is_closed()
            || !self.current(SUBMIT_GAP)
            || !flush_bytes(writer, &self.paste)
        {
            let _ = self.receipt.send(false);
            return;
        }
        // Once typing started, losing the HTTP caller alone must not strand a partial prompt.
        wait();
        let sent = self.current(Duration::ZERO) && flush_bytes(writer, b"\r");
        let _ = self.receipt.send(sent);
    }
}

fn flush_bytes(writer: &mut dyn Write, bytes: &[u8]) -> bool {
    writer
        .write_all(bytes)
        .and_then(|()| writer.flush())
        .is_ok()
}

#[cfg(test)]
#[path = "submit_tests.rs"]
mod tests;
