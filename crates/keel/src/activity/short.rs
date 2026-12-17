//! Runs that finish before the writer notices their start must be timed individually.
//! Splitting the sum would put simultaneous runs on different dates at midnight.
use std::collections::BTreeMap;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const DAY: u64 = 86_400;
const CLOSED_DAYS: u64 = 90;

/// Only the date comes from the wall clock. All measured lifetimes use Instant.
pub(super) fn wall() -> Duration {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
}

/// Cumulative per-date totals make repeated frames idempotent without exposing call IDs.
#[derive(Clone)]
pub(super) struct Daily(BTreeMap<u64, Duration>);

impl Daily {
    /// A daemon starts with an empty local aggregate even when an earlier consent existed.
    pub(super) const fn new() -> Self {
        Self(BTreeMap::new())
    }

    /// Add one lifetime at a time, retaining no more dates than the shell can report.
    pub(super) fn record(&mut self, end: Duration, elapsed: Duration) {
        let oldest = (end.as_secs() / DAY).saturating_sub(CLOSED_DAYS);
        let mut start = end
            .saturating_sub(elapsed)
            .max(Duration::from_secs(oldest * DAY));
        while start < end {
            let index = start.as_secs() / DAY;
            let until = end.min(Duration::from_secs((index + 1) * DAY));
            let total = self.0.entry(index).or_default();
            *total = total.saturating_add(until - start);
            start = until;
        }
        self.0
            .retain(|day, _| *day >= oldest && *day <= oldest + CLOSED_DAYS);
    }

    /// Length-prefixed integer pairs travel only over the local parent pipe.
    pub(super) fn fields(&self) -> String {
        use std::fmt::Write;
        let mut fields = self.0.len().to_string();
        for (day, total) in &self.0 {
            let _ = write!(fields, " {day} {}", total.as_millis());
        }
        fields
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlapping_runs_split_individually_at_the_boundary() {
        let mut days = Daily::new();
        let midnight = Duration::from_secs(DAY);
        for _ in 0..2 {
            days.record(midnight + Duration::from_secs(1), Duration::from_secs(1));
        }
        assert_eq!(days.fields(), "1 1 2000");
        days.record(
            midnight + Duration::from_millis(500),
            Duration::from_secs(1),
        );
        assert_eq!(days.fields(), "2 0 500 1 2500");
    }
}
