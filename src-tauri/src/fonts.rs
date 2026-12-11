//! Locates installed system fonts so edited PDF text can be re-embedded with
//! the closest matching typeface. Only fonts registered with Windows are
//! considered; nothing is downloaded.

use std::path::PathBuf;

use crate::error::{AppError, AppResult};

/// Normalises a PDF font name such as `ABCDEF+Arial-BoldItalicMT` into a
/// family name (`arial`) plus bold/italic flags.
pub fn parse_pdf_font_name(name: &str) -> (String, bool, bool) {
    let base = match name.split_once('+') {
        Some((prefix, rest))
            if prefix.len() == 6 && prefix.chars().all(|c| c.is_ascii_uppercase()) =>
        {
            rest
        }
        _ => name,
    };
    let lower = base.to_ascii_lowercase();
    let bold = lower.contains("bold")
        || lower.contains("black")
        || lower.contains("heavy")
        || lower.contains("semibold");
    let italic = lower.contains("italic") || lower.contains("oblique");
    let family_part = base.split([',', '-']).next().unwrap_or(base);
    let mut family = family_part.to_ascii_lowercase();
    for suffix in ["psmt", "mt", "ps", "regular", "bold", "italic"] {
        if family.ends_with(suffix) && family.len() > suffix.len() + 2 {
            family.truncate(family.len() - suffix.len());
        }
    }
    let family: String = family
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    (family, bold, italic)
}

fn squash(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase()
}

/// Scores a registry font display name (e.g. "Arial Bold Italic (TrueType)").
fn score(display: &str, family: &str, bold: bool, italic: bool) -> Option<i32> {
    let d = display.split('(').next().unwrap_or(display).trim();
    let dl = d.to_ascii_lowercase();
    let is_bold = dl.contains("bold") || dl.contains("black");
    let is_italic = dl.contains("italic") || dl.contains("oblique");
    let fam = squash(
        &dl.replace("bold", "")
            .replace("italic", "")
            .replace("oblique", "")
            .replace("regular", ""),
    );
    if fam != family {
        return None;
    }
    let mut s = 100;
    if is_bold != bold {
        s -= 30;
    }
    if is_italic != italic {
        s -= 20;
    }
    Some(s)
}

#[cfg(windows)]
fn registered_fonts() -> Vec<(String, PathBuf)> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;
    let windir = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into());
    let sys_fonts = PathBuf::from(windir).join("Fonts");
    let mut out = Vec::new();
    for hive in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        if let Ok(key) = RegKey::predef(hive)
            .open_subkey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts")
        {
            for (name, value) in key.enum_values().flatten() {
                let file = value.to_string();
                let file = file.trim_matches('"').to_string();
                let lower = file.to_ascii_lowercase();
                if !(lower.ends_with(".ttf") || lower.ends_with(".otf")) {
                    continue;
                }
                let p = PathBuf::from(&file);
                let full = if p.is_absolute() {
                    p
                } else {
                    sys_fonts.join(p)
                };
                out.push((name, full));
            }
        }
    }
    out
}

#[cfg(not(windows))]
fn registered_fonts() -> Vec<(String, PathBuf)> {
    Vec::new()
}

/// Returns the bytes of the installed font that best matches `pdf_font_name`.
pub fn find_system_font(pdf_font_name: &str) -> AppResult<Option<Vec<u8>>> {
    let (family, bold, italic) = parse_pdf_font_name(pdf_font_name);
    if family.is_empty() {
        return Ok(None);
    }
    let best = registered_fonts()
        .into_iter()
        .filter_map(|(display, path)| score(&display, &family, bold, italic).map(|s| (s, path)))
        .max_by_key(|(s, _)| *s);
    match best {
        Some((_, path)) => match std::fs::read(&path) {
            Ok(b) => Ok(Some(b)),
            Err(e) => Err(AppError::Io(e)),
        },
        None => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_subset_names() {
        assert_eq!(
            parse_pdf_font_name("ABCDEF+Arial-BoldMT"),
            ("arial".into(), true, false)
        );
        assert_eq!(
            parse_pdf_font_name("TimesNewRomanPS-ItalicMT"),
            ("timesnewroman".into(), false, true)
        );
        assert_eq!(
            parse_pdf_font_name("Calibri,Bold"),
            ("calibri".into(), true, false)
        );
        assert_eq!(
            parse_pdf_font_name("Helvetica"),
            ("helvetica".into(), false, false)
        );
    }

    #[test]
    fn scores_registry_names() {
        assert_eq!(
            score("Arial Bold (TrueType)", "arial", true, false),
            Some(100)
        );
        assert!(score("Arial (TrueType)", "arial", true, false).unwrap() < 100);
        assert_eq!(score("Calibri (TrueType)", "arial", false, false), None);
    }
}
