//! Read one bounded numeric snapshot per change, carrying no message text. Cumulative
//! counters tolerate coalesced updates. Pipe EOF ends every run owned by this process.
use super::{Activity, Live, now, project};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{ChildStdin, ChildStdout};

// Ninety closed dates plus today, each with two decimal integers and delimiters.
const FRAME_LIMIT: u64 = 4096;
const MAX_DAYS: usize = 91;
const MAX_RUNS: u64 = 4096;

/// A consent revision follows the existing token on the same private pipe.
pub(super) fn control(pipe: &mut ChildStdin, generation: u64) {
    let _ = writeln!(pipe, "keel-activity {generation}").and_then(|_| pipe.flush());
}

#[derive(Default, Clone, Debug, PartialEq)]
struct Frame {
    generation: u64,
    running: u64,
    started: u64,
    steps: u64,
    coalesced: std::collections::BTreeMap<i64, u64>,
}

fn short_days<'a>(
    fields: &mut impl Iterator<Item = &'a str>,
) -> Option<std::collections::BTreeMap<i64, u64>> {
    let count = fields.next()?.parse::<usize>().ok()?;
    if count > MAX_DAYS {
        return None;
    }
    let mut days = std::collections::BTreeMap::new();
    for _ in 0..count {
        let index = fields.next()?.parse().ok()?;
        let millis = fields.next()?.parse().ok()?;
        if index < 0 || days.insert(index, millis).is_some() {
            return None;
        }
    }
    Some(days)
}

impl Frame {
    fn parse(bytes: &[u8]) -> Option<Self> {
        let mut fields = std::str::from_utf8(bytes)
            .ok()?
            .strip_prefix("keel-activity ")?
            .strip_suffix('\n')?
            .split(' ');
        let frame = Self {
            generation: fields.next()?.parse().ok()?,
            running: fields.next()?.parse().ok()?,
            started: fields.next()?.parse().ok()?,
            steps: fields.next()?.parse().ok()?,
            coalesced: short_days(&mut fields)?,
        };
        (fields.next().is_none()
            && frame.running <= MAX_RUNS
            && frame.running <= frame.started
            && frame.generation != 0)
            .then_some(frame)
    }

    fn replace(&mut self, next: Self, live: &mut Live, project: Option<&Path>) {
        if self.generation != next.generation {
            *self = Self::default();
        }
        if next.started < self.started || next.steps < self.steps {
            return;
        }
        let wall = now();
        let mut delta = Vec::new();
        for (date, total) in &next.coalesced {
            let prior = self.coalesced.get(date).copied().unwrap_or(0);
            if *total < prior {
                return;
            }
            if *total > prior {
                delta.push((*date, *total - prior));
            }
        }
        live.checkpoint(wall, &delta);
        live.running = live.running.saturating_sub(self.running) + next.running;
        live.book.count(
            wall,
            next.steps - self.steps,
            next.started > self.started,
            project,
        );
        *self = next;
    }
}

impl Activity {
    /// Start draining before enabling delivery. A missing pipe cannot prevent the project from opening.
    pub(crate) fn attach(&self, stdout: Option<ChildStdout>, tie: &mut ChildStdin, path: String) {
        let Some(output) = stdout else { return };
        let owner = self.clone();
        let reader = std::thread::Builder::new()
            .name("desktop-activity".into())
            .spawn(move || {
                owner.drain(BufReader::new(output), Path::new(&path));
            });
        let generation = self.generation();
        if reader.is_ok() && generation != 0 {
            control(tie, generation)
        }
    }

    fn drain(&self, mut output: impl BufRead, path: &Path) {
        let mut previous = Frame::default();
        let mut bytes = Vec::new();
        let mut common = None;
        loop {
            bytes.clear();
            if !matches!(output.by_ref().take(FRAME_LIMIT).read_until(b'\n',&mut bytes),Ok(n) if n>0)
            {
                break;
            }
            let Some(next) = Frame::parse(&bytes) else {
                continue;
            };
            if next.generation != self.generation() {
                continue;
            }
            if next.generation != previous.generation {
                common = project::common(path)
            }
            if let Some(live) = self.lock().active(next.generation) {
                previous.replace(next, live, common.as_deref());
            }
        }
        if let Some(live) = self.lock().active(previous.generation) {
            live.advance(now());
            live.running = live.running.saturating_sub(previous.running);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_unrelated_stdout_and_unbounded_or_invalid_frames() {
        for bad in [
            "{}\n",
            "keel-activity 0 0 0 0 0\n",
            "keel-activity 1 2 1 1 0\n",
            "keel-activity 1 1 1 1 0 extra\n",
        ] {
            assert!(Frame::parse(bad.as_bytes()).is_none());
        }
    }

    #[test]
    fn eof_releases_every_remaining_run_and_stale_generations_are_ignored() {
        use super::super::{Book, State, Store};
        use std::sync::{Arc, Mutex};
        let live = Live {
            generation: 3,
            book: Book::new(0).unwrap(),
            running: 0,
            last: std::time::Instant::now(),
            worker: None,
        };
        let owner = Activity {
            state: Arc::new(Mutex::new(State {
                owner: None,
                generation: 3,
                live: Some(live),
            })),
            store: Arc::new(Store(None)),
        };
        let temp = tempfile::tempdir().unwrap();
        let input = b"keel-activity 2 1 1 10 0\nkeel-activity 3 2 2 4 0\nkeel-activity 3 2 2 4 0\n";
        owner.drain(&input[..], temp.path());
        let mut state = owner.lock();
        let live = state.active(3).unwrap();
        assert_eq!(live.running, 0);
        let (_, body) = live.book.batch(now() + 86_400_000);
        assert_eq!(body["reports"][0]["steps"], 4);
    }
}
