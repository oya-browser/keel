//! Aggregate supervised runs for a consenting desktop. CLI servers never enroll themselves.
//! A coalescing mailbox keeps a stalled parent pipe off the agent and approval paths.
mod calls;
mod short;

use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock, mpsc};
use std::time::{Duration, Instant};

const CONTROL_LIMIT: u64 = 64;
static GENERATION: AtomicU64 = AtomicU64::new(0);
static COUNTS: Mutex<Counts> = Mutex::new(Counts::empty(0));

#[derive(Clone)]
struct Counts {
    generation: u64,
    running: u64,
    started: u64,
    steps: u64,
    published_starts: u64,
    coalesced: short::Daily,
}

impl Counts {
    const fn empty(generation: u64) -> Self {
        Self {
            generation,
            running: 0,
            started: 0,
            steps: 0,
            published_starts: 0,
            coalesced: short::Daily::new(),
        }
    }

    fn snapshot(&mut self) -> Self {
        self.published_starts = self.started;
        self.clone()
    }

    // The shell times every visible run. Add only lifetimes that ended before
    // the writer took even one snapshot of them, including overlapping runs.
    fn finish(&mut self, sequence: u64, elapsed: Duration, wall: Duration) {
        if sequence > self.published_starts {
            self.coalesced.record(wall, elapsed);
        }
        self.running = self.running.saturating_sub(1);
    }

    fn publish(&self, mut pipe: impl Write) -> std::io::Result<()> {
        writeln!(
            pipe,
            "keel-activity {} {} {} {} {}",
            self.generation,
            self.running,
            self.started,
            self.steps,
            self.coalesced.fields()
        )?;
        pipe.flush()
    }
}

fn mailbox() -> &'static mpsc::SyncSender<()> {
    static TX: OnceLock<mpsc::SyncSender<()>> = OnceLock::new();
    TX.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel(1);
        let _ = std::thread::Builder::new()
            .name("activity".into())
            .spawn(move || {
                while rx.recv().is_ok() {
                    let counts = COUNTS.lock().unwrap_or_else(|e| e.into_inner()).snapshot();
                    if counts.generation != 0 && counts.publish(std::io::stdout().lock()).is_err() {
                        break;
                    }
                }
            });
        tx
    })
}

/// Only the token pipe can change consent. End of that pipe still terminates the daemon.
pub(crate) fn controls(mut pipe: impl BufRead) {
    use std::io::Read;
    let mut line = Vec::new();
    loop {
        line.clear();
        let Ok(n) = pipe
            .by_ref()
            .take(CONTROL_LIMIT)
            .read_until(b'\n', &mut line)
        else {
            break;
        };
        if n == 0 {
            break;
        }
        let Ok(text) = std::str::from_utf8(&line) else {
            continue;
        };
        let Some(number) = text
            .strip_prefix("keel-activity ")
            .and_then(|s| s.strip_suffix('\n'))
        else {
            continue;
        };
        if let Ok(generation) = number.parse::<u64>() {
            let mut state = COUNTS.lock().unwrap_or_else(|e| e.into_inner());
            *state = Counts::empty(generation);
            GENERATION.store(generation, Ordering::Release);
        }
    }
}

/// Exactly one guard per supervised provider run. Followers, idle runtimes and checks own none.
pub(crate) struct Run {
    generation: u64,
    seen: calls::Calls,
    started: Option<(u64, Instant)>,
}

impl Run {
    /// Capture the permission at launch. An existing turn cannot join midway through opt-in.
    pub(crate) fn start() -> Self {
        let mut run = Self {
            generation: GENERATION.load(Ordering::Acquire),
            seen: calls::Calls::default(),
            started: None,
        };
        let mut started = None;
        run.update(|state| {
            state.running += 1;
            state.started += 1;
            started = Some((state.started, Instant::now()));
        });
        run.started = started;
        run
    }

    fn enabled(&self) -> bool {
        self.generation != 0 && self.generation == GENERATION.load(Ordering::Acquire)
    }

    fn update(&self, change: impl FnOnce(&mut Counts)) {
        if !self.enabled() {
            return;
        }
        let mut state = COUNTS.lock().unwrap_or_else(|e| e.into_inner());
        if self.generation == state.generation {
            change(&mut state);
            let _ = mailbox().try_send(());
        }
    }

    /// Observe provider messages only while opted in. Nothing from the message enters the pipe.
    pub(crate) fn observe(&mut self, event: &str, data: &serde_json::Value) {
        if !self.enabled() {
            return;
        }
        let added = self.seen.observe(event, data);
        if added > 0 {
            self.update(|state| state.steps += added);
        }
    }

    /// Raw CLI records have no normalized runtime wrapper.
    pub(crate) fn line(&mut self, line: &str) {
        if self.enabled()
            && let Ok(data) = serde_json::from_str(line)
        {
            self.observe("msg", &data);
        }
    }
}

impl Drop for Run {
    fn drop(&mut self) {
        if let Some((sequence, start)) = self.started {
            self.update(|state| state.finish(sequence, start.elapsed(), short::wall()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_contains_only_cumulative_integers() {
        let mut frame = Vec::new();
        Counts {
            generation: 9,
            running: 2,
            started: 4,
            steps: 6,
            ..Counts::empty(9)
        }
        .publish(&mut frame)
        .unwrap();
        assert_eq!(frame, b"keel-activity 9 2 4 6 0\n");
    }

    #[test]
    fn coalesced_runtime_includes_only_starts_the_writer_never_saw() {
        let mut counts = Counts {
            started: 1,
            running: 1,
            ..Counts::empty(1)
        };
        counts.snapshot();
        counts.started += 1;
        counts.running += 1;
        counts.finish(2, Duration::from_millis(17), Duration::from_secs(1));
        counts.finish(1, Duration::from_millis(20), Duration::from_secs(1));
        assert_eq!(counts.snapshot().coalesced.fields(), "1 0 17");
    }
}
