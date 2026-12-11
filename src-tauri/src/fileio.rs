//! Safe file reading and atomic writing.
//!
//! Saving never truncates the original file in place: the new bytes are
//! written to a temporary file in the same directory, flushed to disk and
//! then atomically renamed over the target. If anything fails, the original
//! is left untouched.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::error::AppError;

/// Largest document PageMage will load into memory (1 GiB).
pub const MAX_FILE_BYTES: u64 = 1024 * 1024 * 1024;

pub fn read_document(path: &Path) -> Result<Vec<u8>, AppError> {
    let meta = fs::metadata(path)?;
    if !meta.is_file() {
        return Err(AppError::Invalid(format!(
            "{} is not a file",
            path.display()
        )));
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err(AppError::Invalid(
            "The file is larger than 1 GB and cannot be opened.".into(),
        ));
    }
    Ok(fs::read(path)?)
}

/// Writes `bytes` to `target` atomically.
pub fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let dir: PathBuf = match target.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => PathBuf::from("."),
    };
    if !dir.is_dir() {
        return Err(AppError::Invalid(format!(
            "Folder {} does not exist",
            dir.display()
        )));
    }
    let mut tmp = tempfile::Builder::new()
        .prefix(".pagemage-")
        .suffix(".tmp")
        .tempfile_in(&dir)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(target).map_err(|e| AppError::Io(e.error))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_replaces_content() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.pdf");
        fs::write(&p, b"old").unwrap();
        write_atomic(&p, b"new content").unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"new content");
        // No temp files left behind.
        let leftovers: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[test]
    fn atomic_write_fails_without_touching_original_when_dir_missing() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("missing").join("a.pdf");
        assert!(write_atomic(&p, b"x").is_err());
    }

    #[test]
    fn read_rejects_directories() {
        let dir = tempfile::tempdir().unwrap();
        assert!(read_document(dir.path()).is_err());
    }
}
