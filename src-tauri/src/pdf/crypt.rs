//! Password protection (AES-256, PDF 2.0 security handler) and removal.

use std::collections::BTreeMap;
use std::sync::Arc;

use lopdf::encryption::crypt_filters::{Aes256CryptFilter, CryptFilter};
use lopdf::{Document, EncryptionState, EncryptionVersion, Permissions};
use rand::RngCore;

use crate::error::{AppError, AppResult};

pub fn is_encrypted(bytes: &[u8]) -> bool {
    // A cheap check that also works when the document cannot be fully
    // parsed without a password.
    match Document::load_mem(bytes) {
        Ok(doc) => doc.is_encrypted(),
        Err(_) => bytes.windows(8).any(|w| w == b"/Encrypt"),
    }
}

const MASK: &[u8; 8] = b"/Encrpt_";

/// lopdf only parses the objects of an encrypted file when the user password
/// is empty. To open files protected with a real password, the `/Encrypt`
/// trailer reference is masked (same byte length, so offsets stay valid),
/// the file is parsed with its objects still encrypted, and the reference is
/// restored so lopdf's own `decrypt` can run.
fn load_still_encrypted(bytes: &[u8]) -> AppResult<Document> {
    let mut masked = bytes.to_vec();
    let mut i = 0;
    while i + 8 <= masked.len() {
        if &masked[i..i + 8] == b"/Encrypt" && is_reference_after(&masked[i + 8..]) {
            masked[i..i + 8].copy_from_slice(MASK);
            i += 8;
        } else {
            i += 1;
        }
    }
    let mut doc = Document::load_mem(&masked)?;
    let enc = doc
        .trailer
        .remove(MASK[1..].as_ref())
        .ok_or_else(|| AppError::Pdf("encryption dictionary not found".into()))?;
    doc.trailer.set("Encrypt", enc);
    Ok(doc)
}

/// True if `rest` starts with whitespace, `N G R` (an indirect reference).
fn is_reference_after(rest: &[u8]) -> bool {
    let s: Vec<u8> = rest.iter().take(32).copied().collect();
    let text = String::from_utf8_lossy(&s);
    let mut parts = text.split_ascii_whitespace();
    matches!(
        (parts.next(), parts.next(), parts.next()),
        (Some(a), Some(b), Some(r)) if a.chars().all(|c| c.is_ascii_digit())
            && b.chars().all(|c| c.is_ascii_digit())
            && r.starts_with('R')
    )
}

/// Removes encryption, given the user or owner password.
pub fn decrypt(bytes: &[u8], password: &str) -> AppResult<Vec<u8>> {
    if !is_encrypted(bytes) {
        return Ok(bytes.to_vec());
    }
    let mut doc = load_still_encrypted(bytes)?;
    doc.decrypt(password)
        .map_err(|_| AppError::Invalid("The password is incorrect.".into()))?;
    doc.trailer.remove(b"Encrypt");
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(AppError::Io)?;
    Ok(out)
}

/// Encrypts with AES-256 so that `password` is required to open the file.
pub fn encrypt(bytes: &[u8], password: &str) -> AppResult<Vec<u8>> {
    if password.is_empty() {
        return Err(AppError::Invalid("The password must not be empty.".into()));
    }
    let mut doc = Document::load_mem(bytes)?;
    if doc.is_encrypted() {
        return Err(AppError::Invalid(
            "The document is already password protected.".into(),
        ));
    }
    let mut key = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut key);
    let filter: Arc<dyn CryptFilter> = Arc::new(Aes256CryptFilter);
    let version = EncryptionVersion::V5 {
        encrypt_metadata: true,
        crypt_filters: BTreeMap::from([(b"StdCF".to_vec(), filter)]),
        file_encryption_key: &key,
        stream_filter: b"StdCF".to_vec(),
        string_filter: b"StdCF".to_vec(),
        owner_password: password,
        user_password: password,
        permissions: Permissions::all(),
    };
    let state = EncryptionState::try_from(version).map_err(|e| AppError::Crypto(e.to_string()))?;
    doc.encrypt(&state)?;
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(AppError::Io)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::redact::all_stream_bytes;
    use lopdf::content::{Content, Operation};
    use lopdf::{dictionary, Object, Stream};

    fn simple_pdf() -> Vec<u8> {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let content = Content {
            operations: vec![
                Operation::new("BT", vec![]),
                Operation::new("Tj", vec![Object::string_literal("TopSecretWords")]),
                Operation::new("ET", vec![]),
            ],
        };
        let cid = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
        let pid = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "Contents" => cid,
            "MediaBox" => vec![0.into(), 0.into(), 100.into(), 100.into()],
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(
                dictionary! { "Type" => "Pages", "Kids" => vec![pid.into()], "Count" => 1 },
            ),
        );
        let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", cat);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[test]
    fn encrypt_then_decrypt() {
        let plain = simple_pdf();
        let enc = encrypt(&plain, "pw123").unwrap();
        assert!(is_encrypted(&enc));
        assert!(!enc.windows(14).any(|w| w == b"TopSecretWords"));
        assert!(decrypt(&enc, "wrong").is_err());
        let dec = decrypt(&enc, "pw123").unwrap();
        assert!(!is_encrypted(&dec));
        let all = all_stream_bytes(&dec).unwrap();
        assert!(all.windows(14).any(|w| w == b"TopSecretWords"));
    }

    #[test]
    fn empty_password_rejected() {
        assert!(encrypt(&simple_pdf(), "").is_err());
    }
}
