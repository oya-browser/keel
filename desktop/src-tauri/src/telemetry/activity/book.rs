//! Persist only opted-in daily aggregates. Eligibility starts tomorrow and advances in one
//! direction so a clock adjustment or acknowledgment can never reopen a completed report.
use chrono::{DateTime, NaiveDate};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, VecDeque};

const DAY_MS: i64 = 86_400_000;
const RETENTION: i64 = 90;
const BATCH: usize = 7;
const PROJECTS: usize = 128;
const MAX_RUNTIME: u64 = DAY_MS as u64 * 4096;
const KEY_BYTES: usize = 32;
// Schema 2 receivers discard the source marker. A rollback must refuse, never acknowledge.
const DESKTOP_SCHEMA: u8 = 3;

/// Calendar-day totals also form the exact wire allowlist. The private key stays in Book.
#[derive(Clone, Serialize, Deserialize)]
struct Day {
    day: NaiveDate,
    steps: u32,
    runtime_ms: Option<u64>,
    project_ids: Option<BTreeSet<String>>,
}

impl Day {
    fn new(day: i64) -> Self {
        let date = DateTime::from_timestamp_millis(day * DAY_MS).expect("valid system time");
        Self {
            day: date.date_naive(),
            steps: 0,
            runtime_ms: Some(0),
            project_ids: Some(BTreeSet::new()),
        }
    }

    fn index(&self) -> i64 {
        self.day
            .signed_duration_since(DateTime::UNIX_EPOCH.date_naive())
            .num_days()
    }

    fn project(&mut self, project: Option<String>) {
        let Some(ids) = &mut self.project_ids else {
            return;
        };
        if let Some(id) = project {
            ids.insert(id);
            if ids.len() <= PROJECTS {
                return;
            }
        }
        self.project_ids = None;
    }
}

/// Unsent records include at most one mutable day. No raw project information is persisted.
#[derive(Serialize, Deserialize)]
pub(super) struct Book {
    install_id: String,
    key: [u8; KEY_BYTES],
    current: i64,
    days: VecDeque<Day>,
}

impl Book {
    /// A separate identity and key are generated every time someone opts in.
    pub(super) fn new(now: i64) -> Result<Self, ()> {
        let mut key = [0; KEY_BYTES];
        let mut id = [0; 16];
        getrandom::fill(&mut key).map_err(|_| ())?;
        getrandom::fill(&mut id).map_err(|_| ())?;
        let install_id = uuid::Builder::from_random_bytes(id).into_uuid().to_string();
        Ok(Self {
            install_id,
            key,
            current: now.div_euclid(DAY_MS) + 1,
            days: VecDeque::new(),
        })
    }

    fn day(&mut self, index: i64) -> Option<&mut Day> {
        if index < self.current {
            return None;
        }
        self.current = index;
        if self.days.back().is_none_or(|last| last.index() < index) {
            self.days.push_back(Day::new(index));
            while self
                .days
                .front()
                .is_some_and(|day| index - day.index() > RETENTION)
            {
                self.days.pop_front();
            }
        }
        self.days.back_mut()
    }

    /// Charge visible runs by elapsed time. The daemon already split each short
    /// lifetime at UTC midnight, before summing concurrent activity for that day.
    pub(super) fn checkpoint(
        &mut self,
        wall: i64,
        elapsed: u64,
        running: u64,
        short: &[(i64, u64)],
    ) {
        let today = wall.div_euclid(DAY_MS);
        let start = wall.saturating_sub_unsigned(if running > 0 { elapsed } else { 0 });
        let first = short
            .first()
            .map_or(today, |(day, _)| *day)
            .min(start.div_euclid(DAY_MS));
        for index in first.max(self.current).max(today - RETENTION)..=today {
            let end = wall.min((index + 1) * DAY_MS);
            let span = end.saturating_sub(start.max(index * DAY_MS)).max(0) as u64;
            let extra = short
                .iter()
                .find(|(day, _)| *day == index)
                .map_or(0, |(_, ms)| *ms);
            let delta = span.saturating_mul(running).saturating_add(extra);
            if (delta > 0 || index == today)
                && let Some(day) = self.day(index)
            {
                day.runtime_ms = day
                    .runtime_ms
                    .and_then(|ms| ms.checked_add(delta))
                    .filter(|ms| *ms <= MAX_RUNTIME);
            }
        }
    }

    /// Starting another run in the same checkout adds no second project.
    pub(super) fn count(
        &mut self,
        wall: i64,
        steps: u64,
        started: bool,
        path: Option<&std::path::Path>,
    ) {
        let Some(day) = self.day(wall.div_euclid(DAY_MS)) else {
            return;
        };
        day.steps = day
            .steps
            .saturating_add(u32::try_from(steps).unwrap_or(u32::MAX));
        if started {
            let id = path.map(|p| super::project::digest(&self.key, p));
            self.days.back_mut().expect("current day").project(id);
        }
    }

    /// Return only immutable days. Presence uses the same envelope and an empty array.
    pub(super) fn batch(&self, wall: i64) -> (usize, serde_json::Value) {
        let reports: Vec<_> = self
            .days
            .iter()
            .take_while(|day| day.index() < wall.div_euclid(DAY_MS))
            .take(BATCH)
            .collect();
        (
            reports.len(),
            serde_json::json!({
                "schema_version":DESKTOP_SCHEMA,"report_source":"desktop-opt-in","license_id":null,
                "install_id":self.install_id,"version":env!("CARGO_PKG_VERSION"),"os":std::env::consts::OS,
                "reports":reports
            }),
        )
    }

    /// Match dates rather than removing by count. A clock jump may have expired some pending days.
    pub(super) fn acknowledge(&mut self, payload: &serde_json::Value) {
        for day in payload["reports"].as_array().into_iter().flatten() {
            if self
                .days
                .front()
                .is_some_and(|old| old.day.to_string() == day["day"])
            {
                self.days.pop_front();
            }
        }
    }
}

#[cfg(test)]
#[path = "book_tests.rs"]
mod tests;
