//! Minimal font width lookup used to locate glyphs inside content streams.

use std::collections::HashMap;

use lopdf::{Dictionary, Document, Object};

/// Helvetica advance widths (1/1000 em) for codes 32..=126, from the
/// standard Adobe font metrics. Used for standard-14 fonts without /Widths.
const HELVETICA: [u16; 95] = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
    556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
    611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
    667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
    222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

#[derive(Debug, Clone)]
pub struct FontInfo {
    /// True when character codes are two bytes wide (Type0 / CID fonts).
    pub two_byte: bool,
    widths: HashMap<u32, f32>,
    default_width: f32,
    /// Multiplier from font width units to 1/1000 text space (Type3 fonts).
    scale: f32,
    monospace_guess: bool,
}

impl FontInfo {
    pub fn fallback() -> Self {
        FontInfo {
            two_byte: false,
            widths: HashMap::new(),
            default_width: 556.0,
            scale: 1.0,
            monospace_guess: false,
        }
    }

    /// Advance width of `code` in 1/1000 em.
    pub fn width(&self, code: u32) -> f32 {
        if let Some(w) = self.widths.get(&code) {
            return *w * self.scale;
        }
        if self.monospace_guess {
            return 600.0;
        }
        if !self.two_byte && (32..=126).contains(&code) && self.widths.is_empty() {
            return HELVETICA[(code - 32) as usize] as f32;
        }
        self.default_width * self.scale
    }

    /// Splits a string operand into character codes.
    pub fn codes(&self, bytes: &[u8]) -> Vec<u32> {
        if self.two_byte {
            bytes
                .chunks(2)
                .map(|c| {
                    if c.len() == 2 {
                        (c[0] as u32) << 8 | c[1] as u32
                    } else {
                        c[0] as u32
                    }
                })
                .collect()
        } else {
            bytes.iter().map(|b| *b as u32).collect()
        }
    }

    pub fn encode(&self, codes: &[u32]) -> Vec<u8> {
        let mut out = Vec::with_capacity(codes.len() * 2);
        for c in codes {
            if self.two_byte {
                out.push((c >> 8) as u8);
                out.push(*c as u8);
            } else {
                out.push(*c as u8);
            }
        }
        out
    }

    pub fn from_dict(doc: &Document, font: &Dictionary) -> Self {
        let subtype = font
            .get(b"Subtype")
            .and_then(|o| o.as_name())
            .unwrap_or(b"");
        let base = font
            .get(b"BaseFont")
            .and_then(|o| o.as_name())
            .map(|n| String::from_utf8_lossy(n).to_ascii_lowercase())
            .unwrap_or_default();
        let mut info = FontInfo::fallback();
        info.monospace_guess = base.contains("courier") || base.contains("mono");

        if subtype == b"Type0" {
            info.two_byte = true;
            info.monospace_guess = false;
            info.default_width = 1000.0;
            let desc = font
                .get(b"DescendantFonts")
                .ok()
                .and_then(|o| resolve(doc, o).as_array().ok().cloned())
                .and_then(|a| a.first().cloned())
                .map(|o| resolve(doc, &o).clone());
            if let Some(Object::Dictionary(d)) = desc {
                if let Ok(dw) = d.get(b"DW").and_then(|o| o.as_float()) {
                    info.default_width = dw;
                }
                if let Ok(w) = d.get(b"W") {
                    if let Ok(arr) = resolve(doc, w).as_array() {
                        parse_cid_widths(doc, arr, &mut info.widths);
                    }
                }
            }
            return info;
        }

        if subtype == b"Type3" {
            if let Ok(m) = font.get(b"FontMatrix").and_then(|o| o.as_array()) {
                if let Some(a) = m.first().and_then(|o| o.as_float().ok()) {
                    info.scale = a * 1000.0;
                }
            }
        }

        let first = font
            .get(b"FirstChar")
            .and_then(|o| o.as_i64())
            .unwrap_or(0)
            .max(0) as u32;
        if let Ok(w) = font.get(b"Widths") {
            if let Ok(arr) = resolve(doc, w).as_array() {
                for (i, o) in arr.iter().enumerate() {
                    if let Ok(v) = resolve(doc, o).as_float() {
                        info.widths.insert(first + i as u32, v);
                    }
                }
                info.monospace_guess = false;
            }
        }
        if let Ok(fd) = font.get(b"FontDescriptor") {
            if let Ok(d) = resolve(doc, fd).as_dict() {
                if let Ok(mw) = d.get(b"MissingWidth").and_then(|o| o.as_float()) {
                    if mw > 0.0 {
                        info.default_width = mw;
                    }
                }
            }
        }
        info
    }
}

fn parse_cid_widths(doc: &Document, arr: &[Object], out: &mut HashMap<u32, f32>) {
    let mut i = 0;
    while i < arr.len() {
        let first = match resolve(doc, &arr[i]).as_i64() {
            Ok(v) => v as u32,
            Err(_) => break,
        };
        match arr.get(i + 1).map(|o| resolve(doc, o)) {
            Some(Object::Array(ws)) => {
                for (k, w) in ws.iter().enumerate() {
                    if let Ok(v) = resolve(doc, w).as_float() {
                        out.insert(first + k as u32, v);
                    }
                }
                i += 2;
            }
            Some(o) => {
                let last = o.as_i64().unwrap_or(first as i64) as u32;
                let w = arr
                    .get(i + 2)
                    .and_then(|o| resolve(doc, o).as_float().ok())
                    .unwrap_or(1000.0);
                for c in first..=last.min(first + 65535) {
                    out.insert(c, w);
                }
                i += 3;
            }
            None => break,
        }
    }
}

/// Follows references until a direct object is reached.
pub fn resolve<'a>(doc: &'a Document, obj: &'a Object) -> &'a Object {
    let mut cur = obj;
    for _ in 0..32 {
        match cur {
            Object::Reference(id) => match doc.get_object(*id) {
                Ok(o) => cur = o,
                Err(_) => return &Object::Null,
            },
            _ => return cur,
        }
    }
    &Object::Null
}
