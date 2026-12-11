//! Autosave snapshots used for crash recovery.
//!
//! Each open, modified tab periodically writes a snapshot of its document
//! bytes plus a small JSON manifest. Snapshots are deleted when the tab is
//! saved or closed cleanly; anything left over on the next launch is offered
//! to the user for recovery.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::fileio::write_atomic;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryEntry {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub original_path: Option<String>,
    pub saved_at: u64,
}

pub struct RecoveryStore {
    dir: PathBuf,
}

fn valid_id(id: &str) -> AppResult<()> {
    if id.is_empty()
        || id.len() > 64
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(AppError::Invalid("invalid recovery id".into()));
    }
    Ok(())
}

impl RecoveryStore {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    fn paths(&self, id: &str) -> AppResult<(PathBuf, PathBuf)> {
        valid_id(id)?;
        Ok((
            self.dir.join(format!("{id}.json")),
            self.dir.join(format!("{id}.bin")),
        ))
    }

    pub fn save(&self, entry: &RecoveryEntry, bytes: &[u8]) -> AppResult<()> {
        fs::create_dir_all(&self.dir)?;
        let (meta, data) = self.paths(&entry.id)?;
        write_atomic(&data, bytes)?;
        write_atomic(&meta, serde_json::to_string(entry)?.as_bytes())?;
        Ok(())
    }

    pub fn list(&self) -> AppResult<Vec<RecoveryEntry>> {
        let mut out = Vec::new();
        if !self.dir.is_dir() {
            return Ok(out);
        }
        for e in fs::read_dir(&self.dir)?.flatten() {
            let p = e.path();
            if p.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            if let Ok(text) = fs::read_to_string(&p) {
                if let Ok(entry) = serde_json::from_str::<RecoveryEntry>(&text) {
                    if self.dir.join(format!("{}.bin", entry.id)).exists() {
                        out.push(entry);
                    }
                }
            }
        }
        out.sort_by_key(|e| std::cmp::Reverse(e.saved_at));
        Ok(out)
    }

    pub fn load(&self, id: &str) -> AppResult<Vec<u8>> {
        let (_, data) = self.paths(id)?;
        Ok(fs::read(data)?)
    }

    pub fn clear(&self, id: &str) -> AppResult<()> {
        let (meta, data) = self.paths(id)?;
        remove_if_exists(&meta)?;
        remove_if_exists(&data)?;
        Ok(())
    }
}

fn remove_if_exists(p: &Path) -> AppResult<()> {
    match fs::remove_file(p) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, t: u64) -> RecoveryEntry {
        RecoveryEntry {
            id: id.into(),
            name: "a.pdf".into(),
            kind: "pdf".into(),
            original_path: None,
            saved_at: t,
        }
    }

    #[test]
    fn save_list_load_clear() {
        let dir = tempfile::tempdir().unwrap();
        let s = RecoveryStore::new(dir.path());
        s.save(&entry("one", 1), b"111").unwrap();
        s.save(&entry("two", 2), b"222").unwrap();
        let l = s.list().unwrap();
        assert_eq!(l.len(), 2);
        assert_eq!(l[0].id, "two");
        assert_eq!(s.load("one").unwrap(), b"111");
        s.clear("one").unwrap();
        assert_eq!(s.list().unwrap().len(), 1);
    }

    #[test]
    fn rejects_path_traversal_ids() {
        let dir = tempfile::tempdir().unwrap();
        let s = RecoveryStore::new(dir.path());
        assert!(s.load("../evil").is_err());
        assert!(s.clear("a/b").is_err());
    }
}
