//! Tauri command handlers. Each command is a thin adapter over a module that
//! holds the actual logic (and its unit tests).
//!
//! Binary payloads travel as raw IPC bodies (no base64), with small JSON
//! arguments carried in the percent-encoded `x-args` header.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};

use crate::error::{AppError, AppResult};
use crate::pdf::{crypt, redact};
use crate::recovery::{RecoveryEntry, RecoveryStore};
use crate::vault::Vault;
use crate::{fileio, fonts};

/// Files passed on the command line that the UI has not collected yet.
#[derive(Default)]
pub struct PendingFiles(pub Mutex<Vec<String>>);

fn args<T: DeserializeOwned>(req: &Request<'_>) -> AppResult<T> {
    let raw = req
        .headers()
        .get("x-args")
        .ok_or_else(|| AppError::Invalid("missing arguments".into()))?
        .to_str()
        .map_err(|e| AppError::Invalid(e.to_string()))?;
    let decoded = percent_encoding::percent_decode_str(raw)
        .decode_utf8()
        .map_err(|e| AppError::Invalid(e.to_string()))?;
    Ok(serde_json::from_str(&decoded)?)
}

fn body<'a>(req: &'a Request<'_>) -> AppResult<&'a [u8]> {
    match req.body() {
        InvokeBody::Raw(b) => Ok(b),
        _ => Err(AppError::Invalid("expected binary body".into())),
    }
}

fn data_dir(app: &AppHandle) -> AppResult<PathBuf> {
    app.path()
        .app_local_data_dir()
        .map_err(|e| AppError::Invalid(e.to_string()))
}

fn check_doc_path(path: &str) -> AppResult<PathBuf> {
    let p = PathBuf::from(path);
    if !p.is_absolute() {
        return Err(AppError::Invalid("path must be absolute".into()));
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "pdf" | "docx" | "png" | "jpg" | "jpeg") {
        return Err(AppError::Invalid(
            "PageMage only reads and writes PDF, DOCX and image files".into(),
        ));
    }
    Ok(p)
}

#[tauri::command]
pub fn read_file(path: String) -> AppResult<Response> {
    let p = check_doc_path(&path)?;
    Ok(Response::new(fileio::read_document(&p)?))
}

#[derive(Deserialize)]
struct WriteArgs {
    path: String,
}

#[tauri::command]
pub fn write_file(request: Request<'_>) -> AppResult<()> {
    let a: WriteArgs = args(&request)?;
    let p = check_doc_path(&a.path)?;
    fileio::write_atomic(&p, body(&request)?)
}

#[tauri::command]
pub fn take_pending_files(state: State<'_, PendingFiles>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap_or_else(|e| e.into_inner()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RedactArgs {
    regions: Vec<redact::PageRegions>,
    options: redact::Options,
}

#[tauri::command]
pub fn pdf_redact(request: Request<'_>) -> AppResult<Response> {
    let a: RedactArgs = args(&request)?;
    let (bytes, report) = redact::apply(body(&request)?, &a.regions, &a.options)?;
    // Report travels as a 4-byte length-prefixed JSON header before the PDF.
    let json = serde_json::to_vec(&report)?;
    let mut out = Vec::with_capacity(4 + json.len() + bytes.len());
    out.extend_from_slice(&(json.len() as u32).to_le_bytes());
    out.extend(json);
    out.extend(bytes);
    Ok(Response::new(out))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PasswordArgs {
    password: String,
}

#[tauri::command]
pub fn pdf_decrypt(request: Request<'_>) -> AppResult<Response> {
    let a: PasswordArgs = args(&request)?;
    Ok(Response::new(crypt::decrypt(body(&request)?, &a.password)?))
}

#[tauri::command]
pub fn pdf_encrypt(request: Request<'_>) -> AppResult<Response> {
    let a: PasswordArgs = args(&request)?;
    Ok(Response::new(crypt::encrypt(body(&request)?, &a.password)?))
}

#[tauri::command]
pub fn pdf_is_encrypted(request: Request<'_>) -> AppResult<bool> {
    Ok(crypt::is_encrypted(body(&request)?))
}

#[tauri::command]
pub fn system_font(name: String) -> AppResult<Response> {
    match fonts::find_system_font(&name)? {
        Some(b) => Ok(Response::new(b)),
        None => Ok(Response::new(Vec::new())),
    }
}

#[tauri::command]
pub fn vault_load(app: AppHandle) -> AppResult<String> {
    Vault::new(data_dir(&app)?.join("vault")).load()
}

#[tauri::command]
pub fn vault_save(app: AppHandle, json: String) -> AppResult<()> {
    Vault::new(data_dir(&app)?.join("vault")).save(&json)
}

fn recovery(app: &AppHandle) -> AppResult<RecoveryStore> {
    Ok(RecoveryStore::new(data_dir(app)?.join("recovery")))
}

#[tauri::command]
pub fn recovery_save(app: AppHandle, request: Request<'_>) -> AppResult<()> {
    let entry: RecoveryEntry = args(&request)?;
    recovery(&app)?.save(&entry, body(&request)?)
}

#[tauri::command]
pub fn recovery_list(app: AppHandle) -> AppResult<Vec<RecoveryEntry>> {
    recovery(&app)?.list()
}

#[tauri::command]
pub fn recovery_load(app: AppHandle, id: String) -> AppResult<Response> {
    Ok(Response::new(recovery(&app)?.load(&id)?))
}

#[tauri::command]
pub fn recovery_clear(app: AppHandle, id: String) -> AppResult<()> {
    recovery(&app)?.clear(&id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_checks() {
        assert!(check_doc_path("relative.pdf").is_err());
        #[cfg(windows)]
        {
            assert!(check_doc_path("C:\\x\\a.pdf").is_ok());
            assert!(check_doc_path("C:\\x\\a.DOCX").is_ok());
            assert!(check_doc_path("C:\\Windows\\system.ini").is_err());
        }
    }
}
