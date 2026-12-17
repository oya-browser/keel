//! Keep consent, key and retry data in one private file. No earlier analytics
//! setting can turn on reporting, even on upgrade from a metered release.
use super::book::Book;
use std::{
    fs, io,
    path::{Path, PathBuf},
};

const LIMIT: u64 = 1_048_576;

/// Sole persistence boundary. A missing or unreadable file never enables collection.
pub(super) struct Store(pub(super) Option<PathBuf>);

impl Store {
    /// The lock has its own inode. Replacing or removing a report must not release ownership.
    pub(super) fn claim(&self) -> io::Result<fs::File> {
        let path = self.path()?.with_extension("lock");
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let lock = fs::File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)?;
        lock.try_lock().map_err(io::Error::from)?;
        Ok(lock)
    }

    fn path(&self) -> io::Result<&Path> {
        self.0
            .as_deref()
            .ok_or_else(|| io::Error::other("no configuration directory"))
    }

    pub(super) fn read(&self) -> Option<Book> {
        use std::io::Read;
        let path = self.path().ok()?;
        let meta = path.symlink_metadata().ok()?;
        if !meta.is_file() || meta.len() > LIMIT {
            return None;
        }
        let input = fs::File::open(path).ok()?.take(LIMIT);
        serde_json::from_reader(io::BufReader::new(input)).ok()
    }

    /// Atomic replacement makes a crash before acknowledgment an idempotent retry.
    pub(super) fn save(&self, book: &Book) -> io::Result<()> {
        use std::io::Write;
        let path = self.path()?;
        let parent = path
            .parent()
            .ok_or_else(|| io::Error::other("missing parent"))?;
        fs::create_dir_all(parent)?;
        let mut temp = tempfile::NamedTempFile::new_in(parent)?;
        temp.write_all(&serde_json::to_vec(book)?)?;
        temp.as_file().sync_all()?;
        temp.persist(path).map_err(|e| e.error)?;
        Ok(())
    }

    /// Remove consent and all pending records together. A failed deletion is visible in Settings.
    pub(super) fn clear(&self) -> io::Result<()> {
        match fs::remove_file(self.path()?) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            result => result,
        }
    }
}
