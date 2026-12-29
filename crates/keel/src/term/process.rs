//! The owning socket can stop a PTY even when the command thread is stuck writing to it.
use super::Out;
use crate::lock::Locked;
use std::sync::Mutex;
use std::time::{Duration, Instant};

type Child = Box<dyn portable_pty::Child + Send + Sync>;
const EXIT_GRACE: Duration = Duration::from_millis(1500);
const EXIT_POLL: Duration = Duration::from_millis(50);

#[derive(Default)]
enum State {
    #[default]
    Starting,
    Live(Child),
    Closed,
}

/// Only the child handle is shared. No PTY read, write or channel send holds this lock.
#[derive(Default)]
pub(super) struct Process(Mutex<State>);

impl Process {
    /// A forced switch can close the terminal before an installer has yielded an agent PTY.
    pub(super) fn closed(&self) -> bool {
        matches!(*self.0.locked(), State::Closed)
    }

    /// A close during installation or launch must also retire the late arrival.
    pub(super) fn start(&self, child: Child) -> bool {
        let mut state = self.0.locked();
        if matches!(*state, State::Starting) {
            *state = State::Live(child);
            return true;
        }
        stop(child);
        false
    }

    /// Report a natural exit on the socket. A close initiated by the socket needs no echo.
    pub(super) fn running(&self, out: &tokio::sync::mpsc::Sender<Out>) -> bool {
        let status = {
            let mut state = self.0.locked();
            let State::Live(child) = &mut *state else {
                return false;
            };
            child.try_wait().ok().flatten()
        };
        let Some(status) = status else { return true };
        let _ = out.blocking_send(Out::Bytes(
            format!("\r\n[exited {}]\r\n", status.exit_code()).into_bytes(),
        ));
        false
    }

    /// The first caller owns cleanup. Keep lane ownership until the whole tree has stopped.
    pub(super) fn close(&self) {
        let mut state = self.0.locked();
        if let State::Live(child) = std::mem::replace(&mut *state, State::Closed) {
            stop(child);
        }
    }
}

/// Capture detached tools before the leader exits, then give the CLI time to flush its
/// transcript and remove its PID file. Reap it even if the terminal had already exited.
fn stop(mut child: Child) {
    let leader = child.process_id();
    #[cfg(unix)]
    let stragglers = leader.map(crate::signals::descendants).unwrap_or_default();
    if matches!(child.try_wait(), Ok(None)) {
        if let Some(pid) = leader {
            crate::signals::group(pid, crate::signals::INTERRUPT);
            let deadline = Instant::now() + EXIT_GRACE;
            while Instant::now() < deadline && matches!(child.try_wait(), Ok(None)) {
                std::thread::sleep(EXIT_POLL);
            }
            crate::signals::end_tree(pid);
        }
        let _ = child.kill();
    }
    // A natural exit can also leave background processes holding the terminal open.
    if let Some(pid) = leader {
        #[cfg(unix)]
        crate::signals::end_all(pid, &stragglers);
        #[cfg(not(unix))]
        crate::signals::end_tree(pid);
    }
    let _ = child.wait();
}
