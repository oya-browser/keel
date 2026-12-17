//! The desktop is the only consent and delivery owner. The daemon receives just an
//! in-memory generation number and has no network or disk reporting code.
mod book;
mod pipe;
mod project;
mod sender;
mod store;

use book::Book;
use std::{
    sync::{Arc, Mutex},
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use store::Store;
use tauri::Manager;

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

struct Live {
    generation: u64,
    book: Book,
    running: u64,
    last: Instant,
    worker: Option<tauri::async_runtime::JoinHandle<()>>,
}

impl Live {
    fn advance(&mut self, wall: i64) {
        self.checkpoint(wall, &[]);
    }

    fn checkpoint(&mut self, wall: i64, coalesced: &[(i64, u64)]) {
        let instant = Instant::now();
        let elapsed = instant.saturating_duration_since(self.last).as_millis() as u64;
        self.book.checkpoint(wall, elapsed, self.running, coalesced);
        self.last = instant;
    }
}

#[derive(Default)]
struct State {
    owner: Option<std::fs::File>,
    generation: u64,
    live: Option<Live>,
}

impl State {
    fn active(&mut self, generation: u64) -> Option<&mut Live> {
        self.live
            .as_mut()
            .filter(|live| live.generation == generation)
    }

    fn revoke(&mut self) {
        if let Some(mut live) = self.live.take()
            && let Some(worker) = live.worker.take()
        {
            worker.abort();
        }
    }
}

/// State is separate from the two existing build-key preferences and shared only inside Tauri.
#[derive(Clone)]
pub(crate) struct Activity {
    state: Arc<Mutex<State>>,
    store: Arc<Store>,
}

impl Activity {
    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Load only this feature's own explicit choice. Upgrades, including former license users, start off.
    pub(crate) fn start(app: &tauri::App) -> Self {
        let file = app
            .path()
            .app_config_dir()
            .ok()
            .map(|dir| dir.join("desktop-activity.json"));
        let owner = Self {
            state: Arc::default(),
            store: Arc::new(Store(file)),
        };
        let _ = owner.restore();
        owner
    }

    fn restore(&self) -> Result<(), ()> {
        let mut state = self.lock();
        if state.owner.is_none() {
            state.owner = Some(self.store.claim().map_err(|_| ())?);
            if let Some(book) = self.store.read() {
                self.begin(&mut state, book);
            }
        }
        Ok(())
    }

    fn begin(&self, state: &mut State, book: Book) {
        state.generation += 1;
        let generation = state.generation;
        let worker = tauri::async_runtime::spawn(sender::run(self.clone(), generation));
        state.live = Some(Live {
            generation,
            book,
            running: 0,
            last: Instant::now(),
            worker: Some(worker),
        });
    }

    fn choose(&self, enabled: bool) -> Result<(), ()> {
        let mut state = self.lock();
        state.owner.as_ref().ok_or(())?;
        if !enabled {
            state.revoke();
            return self.store.clear().map_err(|_| ());
        }
        if state.live.is_none() {
            let book = Book::new(now())?;
            self.store.save(&book).map_err(|_| ())?;
            self.begin(&mut state, book);
        }
        Ok(())
    }

    fn generation(&self) -> u64 {
        self.lock().live.as_ref().map_or(0, |live| live.generation)
    }

    /// Save the last partial minute on normal quit, without waiting for a network reply.
    pub(crate) fn shutdown(&self) {
        let mut state = self.lock();
        if let Some(live) = &mut state.live {
            live.advance(now());
            let _ = self.store.save(&live.book);
        }
        state.revoke();
        state.owner = None;
    }
}

fn update(activity: &Activity, daemons: &crate::Daemons, choice: Option<bool>) -> Result<bool, ()> {
    let mut all = daemons.lock();
    let previous = activity.generation();
    let saved = match choice {
        None => activity.restore(),
        Some(enabled) => activity.choose(enabled),
    };
    let generation = activity.generation();
    if generation != previous {
        for tie in all.values_mut().filter_map(|daemon| daemon._tie.as_mut()) {
            pipe::control(tie, generation);
        }
    }
    saved.map(|_| generation != 0)
}

/// Give the settings webview only the choice, never identity, key or aggregate data.
#[tauri::command(async)]
pub(crate) fn activity_status(
    activity: tauri::State<'_, Activity>,
    daemons: tauri::State<'_, crate::Daemons>,
) -> Result<bool, ()> {
    update(&activity, &daemons, None)
}

/// Serialize enrollment with new project registration. Revocation also stops already-open daemons.
#[tauri::command(async)]
pub(crate) fn activity_set(
    enabled: bool,
    webview: tauri::Webview,
    activity: tauri::State<'_, Activity>,
    daemons: tauri::State<'_, crate::Daemons>,
) -> Result<bool, ()> {
    if webview.label() != "main" {
        return Err(());
    }
    update(&activity, &daemons, Some(enabled))
}

#[cfg(test)]
mod tests;
