//! Drive the real submission writer with a simulated gap and failures at both flush boundaries.
use super::super::Typist;
use super::*;
use std::io;
use std::sync::mpsc;

#[derive(Default)]
struct Writer {
    bytes: Vec<u8>,
    flushes: usize,
    fail_at: usize,
}

impl Write for Writer {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.bytes.write(bytes)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.flushes += 1;
        if self.flushes == self.fail_at {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        Ok(())
    }
}

fn next(rx: &mpsc::Receiver<Cmd>) -> Submission {
    let Cmd::Submit(message) = rx.try_recv().unwrap() else {
        panic!("expected one submission")
    };
    message
}

#[tokio::test]
async fn a_failed_paste_suppresses_enter_and_a_failed_enter_never_gets_retried() {
    let (tx, rx) = mpsc::channel();
    let lane = "failed-writes";
    let _held = Typist::hold(lane.into(), tx);
    for fail_at in [1, 2] {
        let mut writer = Writer {
            fail_at,
            ..Writer::default()
        };
        let (sent, ()) = tokio::join!(biased; send(lane, "once"), async {
            next(&rx).write_with_gap(&mut writer, || {});
        });
        assert_eq!(sent, Some(false));
        assert_eq!(writer.flushes, fail_at);
        assert_eq!(writer.bytes.ends_with(b"\r"), fail_at == 2);
        assert!(rx.try_recv().is_err());
    }
}

#[tokio::test]
async fn a_replacement_during_the_gap_never_receives_an_orphan_enter() {
    let (tx, rx) = mpsc::channel();
    let (new_tx, new_rx) = mpsc::channel();
    let lane = "replacement-during-submit";
    let _old = Typist::hold(lane.into(), tx);
    let mut data = Vec::new();
    let (sent, ()) = tokio::join!(biased; send(lane, "one"), async {
        next(&rx).write_with_gap(&mut data, || drop(Typist::hold(lane.into(), new_tx)));
    });
    assert_eq!(sent, Some(false));
    assert_eq!(data, b"\x1b[200~one\x1b[201~");
    assert!(new_rx.try_recv().is_err());
}

#[tokio::test(start_paused = true)]
async fn a_timed_out_submission_cannot_type_when_a_blocked_writer_recovers() {
    let (tx, rx) = mpsc::channel();
    let lane = "expired-submission";
    let _held = Typist::hold(lane.into(), tx);
    assert_eq!(send(lane, "late").await, Some(false));
    let mut data = Vec::new();
    next(&rx).write_with_gap(&mut data, || panic!("expired message was written"));
    assert!(data.is_empty());
}

#[tokio::test]
async fn a_submission_without_time_for_enter_writes_nothing() {
    let (tx, rx) = mpsc::channel();
    let lane = "expiring-submission";
    let _held = Typist::hold(lane.into(), tx);
    let mut data = Vec::new();
    let (sent, ()) = tokio::join!(biased; send(lane, "too late"), async {
        let mut message = next(&rx);
        message.deadline = Instant::now() + SUBMIT_GAP;
        message.write_with_gap(&mut data, || panic!("not enough time for Enter"));
    });
    assert_eq!(sent, Some(false));
    assert!(data.is_empty());
}

#[tokio::test]
async fn a_key_arriving_during_submit_follows_the_entire_message() {
    let (tx, rx) = mpsc::channel();
    let lane = "interleaved-submission";
    let _held = Typist::hold(lane.into(), tx.clone());
    let mut data = Vec::new();
    let (sent, ()) = tokio::join!(biased; send(lane, "run"), async {
        next(&rx).write_with_gap(&mut data, || tx.send(Cmd::Input(b"x".to_vec())).unwrap());
    });
    assert_eq!(sent, Some(true));
    assert_eq!(data, b"\x1b[200~run\x1b[201~\r");
    assert!(matches!(rx.try_recv(), Ok(Cmd::Input(bytes)) if bytes == b"x"));
}
