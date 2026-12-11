//! Encrypted-at-rest storage for the signature/initials library.
//!
//! The library (a JSON document) is encrypted with AES-256-GCM. The 256-bit
//! key is random, generated on first use, and stored next to the vault
//! protected with Windows DPAPI (bound to the current Windows user). On
//! non-Windows builds (used only for development and tests) the key is
//! stored unprotected.

use std::fs;
use std::path::{Path, PathBuf};

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use rand::RngCore;

use crate::error::{AppError, AppResult};
use crate::fileio::write_atomic;

const MAGIC: &[u8; 4] = b"PMV1";

pub struct Vault {
    dir: PathBuf,
}

impl Vault {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    fn key_path(&self) -> PathBuf {
        self.dir.join("vault.key")
    }

    fn data_path(&self) -> PathBuf {
        self.dir.join("signatures.vault")
    }

    fn key(&self) -> AppResult<[u8; 32]> {
        fs::create_dir_all(&self.dir)?;
        let kp = self.key_path();
        if kp.exists() {
            let protected = fs::read(&kp)?;
            let raw = unprotect(&protected)?;
            if raw.len() != 32 {
                return Err(AppError::Crypto("vault key has the wrong length".into()));
            }
            let mut k = [0u8; 32];
            k.copy_from_slice(&raw);
            return Ok(k);
        }
        let mut k = [0u8; 32];
        rand::rng().fill_bytes(&mut k);
        write_atomic(&kp, &protect(&k)?)?;
        Ok(k)
    }

    pub fn load(&self) -> AppResult<String> {
        let dp = self.data_path();
        if !dp.exists() {
            return Ok("{\"items\":[]}".into());
        }
        let blob = fs::read(&dp)?;
        decrypt(&self.key()?, &blob)
    }

    pub fn save(&self, json: &str) -> AppResult<()> {
        // Validate before writing so a bad payload never replaces good data.
        serde_json::from_str::<serde_json::Value>(json)?;
        let blob = encrypt(&self.key()?, json.as_bytes())?;
        write_atomic(&self.data_path(), &blob)
    }
}

pub fn encrypt(key: &[u8; 32], plain: &[u8]) -> AppResult<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| AppError::Crypto(e.to_string()))?;
    let mut nonce = [0u8; 12];
    rand::rng().fill_bytes(&mut nonce);
    let ct = cipher
        .encrypt(&Nonce::from(nonce), plain)
        .map_err(|e| AppError::Crypto(e.to_string()))?;
    let mut out = Vec::with_capacity(4 + 12 + ct.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ct);
    Ok(out)
}

pub fn decrypt(key: &[u8; 32], blob: &[u8]) -> AppResult<String> {
    if blob.len() < 16 || &blob[..4] != MAGIC {
        return Err(AppError::Crypto(
            "signature library is not a PageMage vault".into(),
        ));
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| AppError::Crypto(e.to_string()))?;
    let nonce: [u8; 12] = blob[4..16]
        .try_into()
        .map_err(|_| AppError::Crypto("signature library is damaged".into()))?;
    let plain = cipher
        .decrypt(&Nonce::from(nonce), &blob[16..])
        .map_err(|_| AppError::Crypto("signature library could not be decrypted".into()))?;
    String::from_utf8(plain).map_err(|e| AppError::Crypto(e.to_string()))
}

#[cfg(windows)]
fn protect(data: &[u8]) -> AppResult<Vec<u8>> {
    dpapi::protect(data)
}
#[cfg(windows)]
fn unprotect(data: &[u8]) -> AppResult<Vec<u8>> {
    dpapi::unprotect(data)
}
#[cfg(not(windows))]
fn protect(data: &[u8]) -> AppResult<Vec<u8>> {
    Ok(data.to_vec())
}
#[cfg(not(windows))]
fn unprotect(data: &[u8]) -> AppResult<Vec<u8>> {
    Ok(data.to_vec())
}

#[cfg(windows)]
mod dpapi {
    use super::*;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    fn run(data: &[u8], encrypt: bool) -> AppResult<Vec<u8>> {
        let input = CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        // SAFETY: input points to a valid buffer for the duration of the call;
        // output is allocated by the OS and freed with LocalFree below.
        let ok = unsafe {
            if encrypt {
                CryptProtectData(
                    &input,
                    std::ptr::null(),
                    std::ptr::null(),
                    std::ptr::null(),
                    std::ptr::null(),
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut output,
                )
            } else {
                CryptUnprotectData(
                    &input,
                    std::ptr::null_mut(),
                    std::ptr::null(),
                    std::ptr::null(),
                    std::ptr::null(),
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut output,
                )
            }
        };
        if ok == 0 {
            return Err(AppError::Crypto("Windows DPAPI call failed".into()));
        }
        // SAFETY: the OS returned a buffer of cbData bytes at pbData.
        let out =
            unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
        unsafe {
            LocalFree(output.pbData as _);
        }
        Ok(out)
    }

    pub fn protect(data: &[u8]) -> AppResult<Vec<u8>> {
        run(data, true)
    }
    pub fn unprotect(data: &[u8]) -> AppResult<Vec<u8>> {
        run(data, false)
    }
}

/// Exposed for tests: path helper.
pub fn vault_dir(base: &Path) -> PathBuf {
    base.join("vault")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_ciphertext_is_opaque() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::new(dir.path());
        let json = r#"{"items":[{"name":"Enigma","kind":"typed"}]}"#;
        v.save(json).unwrap();
        assert_eq!(v.load().unwrap(), json);
        let raw = fs::read(dir.path().join("signatures.vault")).unwrap();
        assert!(!raw.windows(6).any(|w| w == b"Enigma"));
    }

    #[test]
    fn tampering_is_detected() {
        let key = [7u8; 32];
        let mut blob = encrypt(&key, b"hello").unwrap();
        let last = blob.len() - 1;
        blob[last] ^= 0xff;
        assert!(decrypt(&key, &blob).is_err());
    }

    #[test]
    fn invalid_json_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::new(dir.path());
        assert!(v.save("not json").is_err());
    }
}
