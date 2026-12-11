//! True redaction and text erasure for PDF pages.
//!
//! Unlike drawing a black rectangle, this rewrites the page content so the
//! information under a redaction area is no longer in the file:
//!
//! * Text glyphs whose boxes touch a redaction area are removed from the
//!   content stream. Remaining glyphs keep their exact positions (removed
//!   glyphs are replaced by equivalent positioning offsets).
//! * Raster images under a redaction area have the covered pixels destroyed
//!   (re-encoded losslessly). Images in formats that cannot be safely edited
//!   are removed entirely.
//! * Inline images and form XObjects are handled (form XObjects
//!   recursively, on a private copy).
//! * Annotations (including form widgets) overlapping a redaction area are
//!   deleted, and the page thumbnail is dropped.
//! * Orphaned objects (the original content streams and images) are pruned
//!   so the old data does not survive inside the saved file.
//!
//! The same machinery, with `draw_boxes = false` and centre-hit testing, is
//! used to erase a text run before it is rewritten by the in-place editor.

use std::collections::HashMap;
use std::io::Write;

use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, StringFormat};
use serde::{Deserialize, Serialize};

use super::fontmetrics::{resolve, FontInfo};
use super::matrix::{self, Matrix, Rect, IDENTITY};
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PageRegions {
    /// 1-based page number.
    pub page: u32,
    /// Areas in PDF user space of that page.
    pub rects: Vec<Rect>,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum HitMode {
    /// Any overlap removes the glyph (redaction: err on the safe side).
    Overlap,
    /// Only glyphs whose centre lies inside are removed (text editing).
    Center,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub draw_boxes: bool,
    pub process_images: bool,
    pub remove_annotations: bool,
    pub hit_mode: HitMode,
    /// Fill colour for boxes, RGB 0..1.
    pub box_color: [f32; 3],
}

impl Options {
    pub fn redaction() -> Self {
        Options {
            draw_boxes: true,
            process_images: true,
            remove_annotations: true,
            hit_mode: HitMode::Overlap,
            box_color: [0.0, 0.0, 0.0],
        }
    }

    pub fn erase_text() -> Self {
        Options {
            draw_boxes: false,
            process_images: false,
            remove_annotations: false,
            hit_mode: HitMode::Center,
            box_color: [0.0, 0.0, 0.0],
        }
    }
}

#[derive(Debug, Default, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub glyphs_removed: usize,
    pub images_edited: usize,
    pub images_removed: usize,
    pub annotations_removed: usize,
    pub forms_rewritten: usize,
}

struct GState {
    ctm: Matrix,
    font: Option<FontInfo>,
    size: f32,
    tc: f32,
    tw: f32,
    th: f32,
    tl: f32,
    rise: f32,
}

impl Clone for GState {
    fn clone(&self) -> Self {
        GState {
            ctm: self.ctm,
            font: self.font.clone(),
            size: self.size,
            tc: self.tc,
            tw: self.tw,
            th: self.th,
            tl: self.tl,
            rise: self.rise,
        }
    }
}

struct Ctx<'a> {
    rects: &'a [Rect],
    opts: &'a Options,
    report: Report,
    font_cache: HashMap<ObjectId, FontInfo>,
    counter: u32,
}

fn num(o: &Object) -> f32 {
    o.as_float().unwrap_or(0.0)
}

fn operands_matrix(ops: &[Object]) -> Option<Matrix> {
    if ops.len() < 6 {
        return None;
    }
    Some([
        num(&ops[0]),
        num(&ops[1]),
        num(&ops[2]),
        num(&ops[3]),
        num(&ops[4]),
        num(&ops[5]),
    ])
}

fn obj_matrix(o: Option<&Object>) -> Matrix {
    match o {
        Some(Object::Array(a)) => operands_matrix(a).unwrap_or(IDENTITY),
        _ => IDENTITY,
    }
}

impl<'a> Ctx<'a> {
    fn hit(&self, glyph: &Rect) -> bool {
        match self.opts.hit_mode {
            HitMode::Overlap => self.rects.iter().any(|r| r.intersects(glyph)),
            HitMode::Center => {
                let (cx, cy) = glyph.center();
                self.rects.iter().any(|r| r.contains(cx, cy))
            }
        }
    }

    fn any_overlap(&self, r: &Rect) -> bool {
        self.rects.iter().any(|x| x.intersects(r))
    }

    fn font_for(&mut self, doc: &Document, res: &Dictionary, name: &[u8]) -> FontInfo {
        let fonts = match res.get(b"Font") {
            Ok(o) => resolve(doc, o),
            Err(_) => return FontInfo::fallback(),
        };
        let Ok(fonts) = fonts.as_dict() else {
            return FontInfo::fallback();
        };
        let Ok(entry) = fonts.get(name) else {
            return FontInfo::fallback();
        };
        if let Object::Reference(id) = entry {
            if let Some(f) = self.font_cache.get(id) {
                return f.clone();
            }
            let info = match resolve(doc, entry).as_dict() {
                Ok(d) => FontInfo::from_dict(doc, d),
                Err(_) => FontInfo::fallback(),
            };
            self.font_cache.insert(*id, info.clone());
            return info;
        }
        match entry.as_dict() {
            Ok(d) => FontInfo::from_dict(doc, d),
            Err(_) => FontInfo::fallback(),
        }
    }

    /// Processes a text-showing string; returns the TJ elements to emit and
    /// whether anything was removed.
    fn show_string(
        &mut self,
        gs: &GState,
        tm: &mut Matrix,
        bytes: &[u8],
        format: StringFormat,
        out: &mut Vec<Object>,
    ) -> bool {
        let font = gs.font.clone().unwrap_or_else(FontInfo::fallback);
        let codes = font.codes(bytes);
        let size = gs.size;
        let th = gs.th / 100.0;
        let mut kept: Vec<u32> = Vec::new();
        let mut pending_shift: f32 = 0.0;
        let mut removed_any = false;
        let flush_kept = |kept: &mut Vec<u32>, out: &mut Vec<Object>| {
            if !kept.is_empty() {
                out.push(Object::String(font.encode(kept), format));
                kept.clear();
            }
        };
        for code in codes {
            let w0 = font.width(code) / 1000.0;
            let is_space = !font.two_byte && code == 32;
            let adv = (w0 * size + gs.tc + if is_space { gs.tw } else { 0.0 }) * th;
            let glyph_w = (w0 * size * th).max(0.01 * size.abs());
            let desc = -0.25 * size;
            let asc = 0.9 * size;
            let trm = matrix::mul(tm, &gs.ctm);
            let gbox = Rect {
                x0: 0.0,
                y0: gs.rise + desc,
                x1: glyph_w,
                y1: gs.rise + asc,
            }
            .normalized()
            .transformed(&trm);
            let remove = size.abs() > 1e-6 && self.hit(&gbox);
            if remove {
                removed_any = true;
                self.report.glyphs_removed += 1;
                flush_kept(&mut kept, out);
                pending_shift += adv;
            } else {
                if pending_shift != 0.0 {
                    out.push(Object::Real(f64::from(
                        -pending_shift * 1000.0 / (size * th),
                    )));
                    pending_shift = 0.0;
                }
                kept.push(code);
            }
            *tm = matrix::mul(&matrix::translate(adv, 0.0), tm);
        }
        flush_kept(&mut kept, out);
        if pending_shift != 0.0 && size.abs() > 1e-6 && th.abs() > 1e-6 {
            out.push(Object::Real(f64::from(
                -pending_shift * 1000.0 / (size * th),
            )));
        }
        removed_any
    }

    fn process(
        &mut self,
        doc: &mut Document,
        ops: Vec<Operation>,
        res: &Dictionary,
        base_ctm: Matrix,
    ) -> AppResult<(Vec<Operation>, Dictionary)> {
        let mut res = res.clone();
        let mut out: Vec<Operation> = Vec::with_capacity(ops.len());
        let mut stack: Vec<GState> = Vec::new();
        let mut gs = GState {
            ctm: base_ctm,
            font: None,
            size: 0.0,
            tc: 0.0,
            tw: 0.0,
            th: 100.0,
            tl: 0.0,
            rise: 0.0,
        };
        let mut tm = IDENTITY;
        let mut tlm = IDENTITY;
        let mut replaced: HashMap<Vec<u8>, Option<Vec<u8>>> = HashMap::new();

        for op in ops {
            let o = op.operands.as_slice();
            match op.operator.as_str() {
                "q" => {
                    stack.push(gs.clone());
                    out.push(op);
                }
                "Q" => {
                    if let Some(s) = stack.pop() {
                        gs = s;
                    }
                    out.push(op);
                }
                "cm" => {
                    if let Some(m) = operands_matrix(o) {
                        gs.ctm = matrix::mul(&m, &gs.ctm);
                    }
                    out.push(op);
                }
                "BT" => {
                    tm = IDENTITY;
                    tlm = IDENTITY;
                    out.push(op);
                }
                "Tf" => {
                    if o.len() >= 2 {
                        if let Ok(name) = o[0].as_name() {
                            gs.font = Some(self.font_for(doc, &res, name));
                        }
                        gs.size = num(&o[1]);
                    }
                    out.push(op);
                }
                "Tc" => {
                    gs.tc = o.first().map(num).unwrap_or(0.0);
                    out.push(op);
                }
                "Tw" => {
                    gs.tw = o.first().map(num).unwrap_or(0.0);
                    out.push(op);
                }
                "Tz" => {
                    gs.th = o.first().map(num).unwrap_or(100.0);
                    out.push(op);
                }
                "TL" => {
                    gs.tl = o.first().map(num).unwrap_or(0.0);
                    out.push(op);
                }
                "Ts" => {
                    gs.rise = o.first().map(num).unwrap_or(0.0);
                    out.push(op);
                }
                "Td" | "TD" => {
                    let tx = o.first().map(num).unwrap_or(0.0);
                    let ty = o.get(1).map(num).unwrap_or(0.0);
                    if op.operator == "TD" {
                        gs.tl = -ty;
                    }
                    tlm = matrix::mul(&matrix::translate(tx, ty), &tlm);
                    tm = tlm;
                    out.push(op);
                }
                "Tm" => {
                    if let Some(m) = operands_matrix(o) {
                        tm = m;
                        tlm = m;
                    }
                    out.push(op);
                }
                "T*" => {
                    tlm = matrix::mul(&matrix::translate(0.0, -gs.tl), &tlm);
                    tm = tlm;
                    out.push(op);
                }
                "Tj" | "'" | "\"" => {
                    let (s_idx, is_quote2) = match op.operator.as_str() {
                        "\"" => (2, true),
                        _ => (0, false),
                    };
                    if is_quote2 && o.len() >= 3 {
                        gs.tw = num(&o[0]);
                        gs.tc = num(&o[1]);
                    }
                    if op.operator != "Tj" {
                        tlm = matrix::mul(&matrix::translate(0.0, -gs.tl), &tlm);
                        tm = tlm;
                    }
                    let Some(Object::String(bytes, fmt)) = o.get(s_idx) else {
                        out.push(op);
                        continue;
                    };
                    let mut arr = Vec::new();
                    let removed = self.show_string(&gs, &mut tm, bytes, *fmt, &mut arr);
                    if !removed {
                        out.push(op);
                    } else {
                        if is_quote2 {
                            out.push(Operation::new("Tw", vec![o[0].clone()]));
                            out.push(Operation::new("Tc", vec![o[1].clone()]));
                        }
                        if op.operator != "Tj" {
                            out.push(Operation::new("T*", vec![]));
                        }
                        out.push(Operation::new("TJ", vec![Object::Array(arr)]));
                    }
                }
                "TJ" => {
                    let Some(Object::Array(items)) = o.first() else {
                        out.push(op);
                        continue;
                    };
                    let mut arr = Vec::new();
                    let mut removed = false;
                    let th = gs.th / 100.0;
                    for item in items {
                        match item {
                            Object::String(bytes, fmt) => {
                                removed |= self.show_string(&gs, &mut tm, bytes, *fmt, &mut arr);
                            }
                            other => {
                                let n = num(other);
                                let shift = -n / 1000.0 * gs.size * th;
                                tm = matrix::mul(&matrix::translate(shift, 0.0), &tm);
                                arr.push(other.clone());
                            }
                        }
                    }
                    if removed {
                        out.push(Operation::new("TJ", vec![Object::Array(arr)]));
                    } else {
                        out.push(op);
                    }
                }
                "Do" => {
                    let Some(Ok(name)) = o.first().map(|n| n.as_name()) else {
                        out.push(op);
                        continue;
                    };
                    let name = name.to_vec();
                    // A replaced/dropped XObject stays replaced everywhere on
                    // this content: the original data must not be drawn.
                    if let Some(prev) = replaced.get(&name) {
                        if let Some(new) = prev {
                            out.push(Operation::new("Do", vec![Object::Name(new.clone())]));
                        }
                        continue;
                    }
                    match self.handle_xobject(doc, &mut res, &name, &gs.ctm)? {
                        XAction::Keep => out.push(op),
                        XAction::Drop => {
                            replaced.insert(name, None);
                        }
                        XAction::Rename(new) => {
                            replaced.insert(name, Some(new.clone()));
                            out.push(Operation::new("Do", vec![Object::Name(new)]));
                        }
                    }
                }
                "BI" => {
                    // Inline image: occupies the unit square under the CTM.
                    let bounds = Rect {
                        x0: 0.0,
                        y0: 0.0,
                        x1: 1.0,
                        y1: 1.0,
                    }
                    .transformed(&gs.ctm);
                    if self.opts.process_images && self.any_overlap(&bounds) {
                        self.report.images_removed += 1;
                    } else {
                        out.push(op);
                    }
                }
                _ => out.push(op),
            }
        }
        Ok((out, res))
    }

    fn fresh_name(&mut self, base: &[u8], xobjects: &Dictionary) -> Vec<u8> {
        loop {
            self.counter += 1;
            let mut n = base.to_vec();
            n.extend_from_slice(format!("_pm{}", self.counter).as_bytes());
            if !xobjects.has(&n) {
                return n;
            }
        }
    }

    fn handle_xobject(
        &mut self,
        doc: &mut Document,
        res: &mut Dictionary,
        name: &[u8],
        ctm: &Matrix,
    ) -> AppResult<XAction> {
        let xobjects = match res.get(b"XObject") {
            Ok(o) => match resolve(doc, o).as_dict() {
                Ok(d) => d.clone(),
                Err(_) => return Ok(XAction::Keep),
            },
            Err(_) => return Ok(XAction::Keep),
        };
        let Ok(entry) = xobjects.get(name) else {
            return Ok(XAction::Keep);
        };
        let stream = match resolve(doc, entry) {
            Object::Stream(s) => s.clone(),
            _ => return Ok(XAction::Keep),
        };
        let subtype = stream
            .dict
            .get(b"Subtype")
            .and_then(|o| o.as_name())
            .unwrap_or(b"")
            .to_vec();

        let new_stream = if subtype == b"Image" {
            if !self.opts.process_images {
                return Ok(XAction::Keep);
            }
            let bounds = Rect {
                x0: 0.0,
                y0: 0.0,
                x1: 1.0,
                y1: 1.0,
            }
            .transformed(ctm);
            if !self.any_overlap(&bounds) {
                return Ok(XAction::Keep);
            }
            match redact_image(doc, &stream, ctm, self.rects) {
                Some(s) => {
                    self.report.images_edited += 1;
                    s
                }
                None => {
                    self.report.images_removed += 1;
                    let mut xo = xobjects;
                    xo.remove(name);
                    res.set("XObject", Object::Dictionary(xo));
                    return Ok(XAction::Drop);
                }
            }
        } else if subtype == b"Form" {
            let fm = obj_matrix(stream.dict.get(b"Matrix").ok());
            let form_ctm = matrix::mul(&fm, ctm);
            let bbox = match stream.dict.get(b"BBox").map(|o| resolve(doc, o)) {
                Ok(Object::Array(a)) if a.len() == 4 => Rect {
                    x0: num(&a[0]),
                    y0: num(&a[1]),
                    x1: num(&a[2]),
                    y1: num(&a[3]),
                }
                .normalized()
                .transformed(&form_ctm),
                _ => Rect {
                    x0: f32::MIN,
                    y0: f32::MIN,
                    x1: f32::MAX,
                    y1: f32::MAX,
                },
            };
            if !self.any_overlap(&bbox) {
                return Ok(XAction::Keep);
            }
            let form_res = match stream.dict.get(b"Resources") {
                Ok(o) => resolve(doc, o)
                    .as_dict()
                    .cloned()
                    .unwrap_or_else(|_| res.clone()),
                Err(_) => res.clone(),
            };
            let content = stream
                .decompressed_content()
                .unwrap_or_else(|_| stream.content.clone());
            let ops = Content::decode(&content)
                .map_err(|e| AppError::Pdf(e.to_string()))?
                .operations;
            let before = self.report.clone();
            let (new_ops, new_res) = self.process(doc, ops, &form_res, form_ctm)?;
            if self.report == before {
                return Ok(XAction::Keep);
            }
            self.report.forms_rewritten += 1;
            let encoded = Content {
                operations: new_ops,
            }
            .encode()
            .map_err(|e| AppError::Pdf(e.to_string()))?;
            let mut dict = stream.dict.clone();
            dict.remove(b"Filter");
            dict.remove(b"DecodeParms");
            dict.remove(b"Length");
            dict.set("Resources", Object::Dictionary(new_res));
            let mut s = Stream::new(dict, encoded);
            let _ = s.compress();
            s
        } else {
            return Ok(XAction::Keep);
        };

        let id = doc.add_object(Object::Stream(new_stream));
        let new_name = self.fresh_name(name, &xobjects);
        let mut xo = xobjects;
        xo.remove(name);
        xo.set(new_name.clone(), Object::Reference(id));
        res.set("XObject", Object::Dictionary(xo));
        Ok(XAction::Rename(new_name))
    }
}

enum XAction {
    Keep,
    Drop,
    Rename(Vec<u8>),
}

fn components(doc: &Document, dict: &Dictionary) -> Option<usize> {
    let cs = dict.get(b"ColorSpace").ok().map(|o| resolve(doc, o))?;
    match cs {
        Object::Name(n) => match n.as_slice() {
            b"DeviceGray" | b"G" | b"CalGray" => Some(1),
            b"DeviceRGB" | b"RGB" | b"CalRGB" => Some(3),
            b"DeviceCMYK" | b"CMYK" => Some(4),
            _ => None,
        },
        Object::Array(a) => {
            let kind = a.first()?.as_name().ok()?;
            match kind {
                b"ICCBased" => {
                    let s = resolve(doc, a.get(1)?);
                    let n = s.as_stream().ok()?.dict.get(b"N").ok()?.as_i64().ok()?;
                    Some(n as usize)
                }
                b"Indexed" | b"I" => Some(1),
                b"CalGray" => Some(1),
                b"CalRGB" | b"Lab" => Some(3),
                _ => None,
            }
        }
        _ => None,
    }
}

/// Destroys the pixels of `stream` that fall inside `rects`. Returns `None`
/// when the image cannot be safely edited (the caller then removes it).
fn redact_image(doc: &Document, stream: &Stream, ctm: &Matrix, rects: &[Rect]) -> Option<Stream> {
    let d = &stream.dict;
    if d.get(b"ImageMask")
        .and_then(|o| o.as_bool())
        .unwrap_or(false)
    {
        return None;
    }
    let w = resolve(doc, d.get(b"Width").ok()?).as_i64().ok()? as usize;
    let h = resolve(doc, d.get(b"Height").ok()?).as_i64().ok()? as usize;
    if w == 0 || h == 0 || w * h > 200_000_000 {
        return None;
    }
    let filters: Vec<Vec<u8>> = match d.get(b"Filter").ok().map(|o| resolve(doc, o)) {
        None => vec![],
        Some(Object::Name(n)) => vec![n.clone()],
        Some(Object::Array(a)) => a
            .iter()
            .filter_map(|o| o.as_name().ok().map(|n| n.to_vec()))
            .collect(),
        Some(_) => return None,
    };

    let (mut pixels, ncomp, new_cs): (Vec<u8>, usize, Option<&[u8]>) = if filters.len() == 1
        && filters[0] == b"DCTDecode"
    {
        let img =
            image::load_from_memory_with_format(&stream.content, image::ImageFormat::Jpeg).ok()?;
        if img.color().channel_count() == 1 {
            (img.to_luma8().into_raw(), 1, Some(b"DeviceGray"))
        } else {
            (img.to_rgb8().into_raw(), 3, Some(b"DeviceRGB"))
        }
    } else if filters.is_empty() || (filters.len() == 1 && filters[0] == b"FlateDecode") {
        let bpc = d
            .get(b"BitsPerComponent")
            .and_then(|o| o.as_i64())
            .unwrap_or(8);
        if bpc != 8 {
            return None;
        }
        let n = components(doc, d)?;
        let data = if filters.is_empty() {
            stream.content.clone()
        } else {
            stream.decompressed_content().ok()?
        };
        if data.len() < w * h * n {
            return None;
        }
        (data, n, None)
    } else {
        return None;
    };
    if ncomp == 0 || pixels.len() < w * h * ncomp {
        return None;
    }

    let inv = matrix::invert(ctm)?;
    for r in rects {
        // Rect in image unit space.
        let u = r.transformed(&inv);
        let px0 = (u.x0.max(0.0) * w as f32).floor() as usize;
        let px1 = ((u.x1.min(1.0)) * w as f32).ceil().max(0.0) as usize;
        let py0 = ((1.0 - u.y1.min(1.0)) * h as f32).floor().max(0.0) as usize;
        let py1 = ((1.0 - u.y0.max(0.0)) * h as f32).ceil().max(0.0) as usize;
        for y in py0.min(h)..py1.min(h) {
            for x in px0.min(w)..px1.min(w) {
                let i = (y * w + x) * ncomp;
                for c in 0..ncomp {
                    pixels[i + c] = if ncomp == 4 && c == 3 { 255 } else { 0 };
                }
            }
        }
    }

    let mut dict = d.clone();
    dict.remove(b"DecodeParms");
    dict.remove(b"Length");
    dict.set("Filter", Object::Name(b"FlateDecode".to_vec()));
    dict.set("BitsPerComponent", Object::Integer(8));
    if let Some(cs) = new_cs {
        dict.set("ColorSpace", Object::Name(cs.to_vec()));
        dict.remove(b"Decode");
    }
    let mut enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    enc.write_all(&pixels[..w * h * ncomp]).ok()?;
    let compressed = enc.finish().ok()?;
    Some(Stream::new(dict, compressed))
}

fn page_resources(doc: &Document, page_id: ObjectId) -> Dictionary {
    // Walk up the page tree for inherited resources.
    let mut cur = Some(page_id);
    for _ in 0..64 {
        let Some(id) = cur else { break };
        let Ok(dict) = doc.get_dictionary(id) else {
            break;
        };
        if let Ok(r) = dict.get(b"Resources") {
            if let Ok(d) = resolve(doc, r).as_dict() {
                return d.clone();
            }
        }
        cur = dict.get(b"Parent").and_then(|o| o.as_reference()).ok();
    }
    Dictionary::new()
}

/// Applies redaction / erasure to the given pages and returns the new file.
pub fn apply(
    bytes: &[u8],
    regions: &[PageRegions],
    opts: &Options,
) -> AppResult<(Vec<u8>, Report)> {
    let mut doc = Document::load_mem(bytes)?;
    if doc.is_encrypted() {
        return Err(AppError::Invalid(
            "Remove the document password before redacting.".into(),
        ));
    }
    let pages = doc.get_pages();
    let mut total = Report::default();
    for region in regions {
        let rects: Vec<Rect> = region.rects.iter().map(|r| r.normalized()).collect();
        if rects.is_empty() {
            continue;
        }
        let Some(&page_id) = pages.get(&region.page) else {
            return Err(AppError::Invalid(format!(
                "page {} does not exist",
                region.page
            )));
        };
        let content = doc.get_page_content(page_id);
        let ops = Content::decode(&content)
            .map_err(|e| AppError::Pdf(e.to_string()))?
            .operations;
        let res = page_resources(&doc, page_id);
        let mut ctx = Ctx {
            rects: &rects,
            opts,
            report: Report::default(),
            font_cache: HashMap::new(),
            counter: 0,
        };
        let (new_ops, new_res) = ctx.process(&mut doc, ops, &res, IDENTITY)?;
        let mut encoded = b"q\n".to_vec();
        encoded.extend(
            Content {
                operations: new_ops,
            }
            .encode()
            .map_err(|e| AppError::Pdf(e.to_string()))?,
        );
        encoded.extend_from_slice(b"\nQ\n");
        if opts.draw_boxes {
            let [r, g, b] = opts.box_color;
            encoded.extend_from_slice(format!("q {r} {g} {b} rg\n").as_bytes());
            for rc in &rects {
                encoded.extend_from_slice(
                    format!(
                        "{} {} {} {} re f\n",
                        rc.x0,
                        rc.y0,
                        rc.x1 - rc.x0,
                        rc.y1 - rc.y0
                    )
                    .as_bytes(),
                );
            }
            encoded.extend_from_slice(b"Q\n");
        }
        let mut stream = Stream::new(Dictionary::new(), encoded);
        let _ = stream.compress();
        let content_id = doc.add_object(Object::Stream(stream));

        // Annotations.
        let mut annots_keep: Option<Vec<Object>> = None;
        if opts.remove_annotations {
            let page = doc.get_dictionary(page_id)?;
            if let Ok(a) = page.get(b"Annots") {
                let list = resolve(&doc, a).as_array().cloned().unwrap_or_default();
                let mut keep = Vec::new();
                for item in list {
                    let rect = resolve(&doc, &item)
                        .as_dict()
                        .ok()
                        .and_then(|d| d.get(b"Rect").ok())
                        .and_then(|r| resolve(&doc, r).as_array().ok().cloned());
                    let hit = match rect {
                        Some(r) if r.len() == 4 => {
                            let rr = Rect {
                                x0: num(&r[0]),
                                y0: num(&r[1]),
                                x1: num(&r[2]),
                                y1: num(&r[3]),
                            }
                            .normalized();
                            rects.iter().any(|x| x.intersects(&rr))
                        }
                        _ => false,
                    };
                    if hit {
                        ctx.report.annotations_removed += 1;
                    } else {
                        keep.push(item);
                    }
                }
                annots_keep = Some(keep);
            }
        }

        let page = doc.get_dictionary_mut(page_id)?;
        page.set("Contents", Object::Reference(content_id));
        page.set("Resources", Object::Dictionary(new_res));
        if opts.draw_boxes {
            page.remove(b"Thumb");
        }
        if let Some(keep) = annots_keep {
            page.set("Annots", Object::Array(keep));
        }

        let r = ctx.report;
        total.glyphs_removed += r.glyphs_removed;
        total.images_edited += r.images_edited;
        total.images_removed += r.images_removed;
        total.annotations_removed += r.annotations_removed;
        total.forms_rewritten += r.forms_rewritten;
    }

    // Removed annotations may still be referenced from the AcroForm field list.
    if opts.remove_annotations && total.annotations_removed > 0 {
        prune_acroform_fields(&mut doc);
    }
    doc.prune_objects();
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(AppError::Io)?;
    Ok((out, total))
}

/// Drops AcroForm field references whose widgets are no longer on any page.
fn prune_acroform_fields(doc: &mut Document) {
    let mut on_pages: std::collections::HashSet<ObjectId> = Default::default();
    for (_, pid) in doc.get_pages() {
        if let Ok(p) = doc.get_dictionary(pid) {
            if let Ok(a) = p.get(b"Annots") {
                if let Ok(arr) = resolve(doc, a).as_array() {
                    for o in arr {
                        if let Object::Reference(id) = o {
                            on_pages.insert(*id);
                        }
                    }
                }
            }
        }
    }
    let Ok(root) = doc.trailer.get(b"Root").and_then(|o| o.as_reference()) else {
        return;
    };
    let acro = match doc.get_dictionary(root).and_then(|r| r.get(b"AcroForm")) {
        Ok(Object::Reference(id)) => Some(*id),
        _ => None,
    };
    let fields = {
        let d = match acro {
            Some(id) => doc.get_dictionary(id).ok(),
            None => doc
                .get_dictionary(root)
                .ok()
                .and_then(|r| r.get(b"AcroForm").ok())
                .and_then(|o| o.as_dict().ok()),
        };
        d.and_then(|d| d.get(b"Fields").ok())
            .and_then(|f| f.as_array().ok())
            .cloned()
    };
    let Some(fields) = fields else { return };
    let keep: Vec<Object> = fields
        .into_iter()
        .filter(|f| match f {
            Object::Reference(id) => {
                on_pages.contains(id)
                    || doc
                        .get_dictionary(*id)
                        .ok()
                        .and_then(|d| d.get(b"Kids").ok())
                        .and_then(|k| k.as_array().ok())
                        .map(|kids| {
                            kids.iter().any(
                                |k| matches!(k, Object::Reference(kid) if on_pages.contains(kid)),
                            )
                        })
                        .unwrap_or(false)
            }
            _ => true,
        })
        .collect();
    let target = match acro {
        Some(id) => doc.get_dictionary_mut(id).ok(),
        None => doc
            .get_dictionary_mut(root)
            .ok()
            .and_then(|r| r.get_mut(b"AcroForm").ok())
            .and_then(|o| o.as_dict_mut().ok()),
    };
    if let Some(d) = target {
        d.set("Fields", Object::Array(keep));
    }
}

/// Decompresses every stream and returns the concatenated bytes. Used by
/// tests (and the UI's verification step) to prove removed text is gone.
pub fn all_stream_bytes(bytes: &[u8]) -> AppResult<Vec<u8>> {
    let doc = Document::load_mem(bytes)?;
    let mut out = Vec::new();
    for obj in doc.objects.values() {
        match obj {
            Object::Stream(s) => {
                out.extend(
                    s.decompressed_content()
                        .unwrap_or_else(|_| s.content.clone()),
                );
                out.push(b'\n');
            }
            Object::String(s, _) => {
                out.extend_from_slice(s);
                out.push(b'\n');
            }
            _ => {}
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::dictionary;

    /// Builds a one-page PDF with two lines of Helvetica text and an image.
    fn sample_pdf() -> Vec<u8> {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
            "Encoding" => "WinAnsiEncoding",
        });
        // 4x4 grey image covering (300,300)-(400,400).
        let img = Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 4,
                "Height" => 4,
                "ColorSpace" => "DeviceGray",
                "BitsPerComponent" => 8,
            },
            vec![200u8; 16],
        );
        let img_id = doc.add_object(img);
        let content = Content {
            operations: vec![
                Operation::new("BT", vec![]),
                Operation::new("Tf", vec!["F1".into(), 12.into()]),
                Operation::new("Td", vec![72.into(), 700.into()]),
                Operation::new(
                    "Tj",
                    vec![Object::string_literal("Public SECRET123 visible")],
                ),
                Operation::new("Td", vec![0.into(), (-20).into()]),
                Operation::new("Tj", vec![Object::string_literal("Second line stays")]),
                Operation::new("ET", vec![]),
                Operation::new("q", vec![]),
                Operation::new(
                    "cm",
                    vec![
                        100.into(),
                        0.into(),
                        0.into(),
                        100.into(),
                        300.into(),
                        300.into(),
                    ],
                ),
                Operation::new("Do", vec!["Im1".into()]),
                Operation::new("Q", vec![]),
            ],
        };
        let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "Contents" => content_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "Font" => dictionary! { "F1" => font_id },
                "XObject" => dictionary! { "Im1" => img_id },
            },
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
            }),
        );
        let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog_id);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    fn contains(hay: &[u8], needle: &[u8]) -> bool {
        hay.windows(needle.len()).any(|w| w == needle)
    }

    fn text_x(prefix: &str) -> f32 {
        72.0 + prefix
            .bytes()
            .map(|c| FontInfo::fallback().width(c as u32) * 12.0 / 1000.0)
            .sum::<f32>()
    }

    #[test]
    fn redaction_removes_text_from_file() {
        let pdf = sample_pdf();
        assert!(contains(&all_stream_bytes(&pdf).unwrap(), b"SECRET123"));
        let x0 = text_x("Public ");
        let x1 = text_x("Public SECRET123");
        let regions = vec![PageRegions {
            page: 1,
            rects: vec![Rect {
                x0: x0 + 0.5,
                y0: 698.0,
                x1: x1 - 0.5,
                y1: 710.0,
            }],
        }];
        let (out, report) = apply(&pdf, &regions, &Options::redaction()).unwrap();
        let all = all_stream_bytes(&out).unwrap();
        // The secret is gone from every stream and string in the file …
        assert!(!contains(&all, b"SECRET"));
        assert!(!contains(&all, b"ET123"));
        // … and from the raw bytes too (nothing left in an old object).
        assert!(!contains(&out, b"SECRET"));
        // Surrounding text survives.
        assert!(contains(&all, b"Public"));
        assert!(contains(&all, b"visible"));
        assert!(contains(&all, b"Second line stays"));
        assert_eq!(report.glyphs_removed, "SECRET123".len());
        // A black box is drawn.
        assert!(contains(&all, b"re f"));
    }

    #[test]
    fn redaction_destroys_image_pixels() {
        let pdf = sample_pdf();
        let regions = vec![PageRegions {
            page: 1,
            rects: vec![Rect {
                x0: 300.0,
                y0: 300.0,
                x1: 350.0,
                y1: 350.0,
            }],
        }];
        let (out, report) = apply(&pdf, &regions, &Options::redaction()).unwrap();
        assert_eq!(report.images_edited, 1);
        let doc = Document::load_mem(&out).unwrap();
        let mut found = false;
        let images = doc
            .objects
            .values()
            .filter(|o| matches!(o, Object::Stream(s) if s.dict.get(b"Subtype").and_then(|o| o.as_name()).ok() == Some(b"Image")))
            .count();
        assert_eq!(images, 1, "original image must be pruned from the file");
        for obj in doc.objects.values() {
            if let Object::Stream(s) = obj {
                if s.dict.get(b"Subtype").and_then(|o| o.as_name()).ok() == Some(b"Image") {
                    let px = s
                        .decompressed_content()
                        .unwrap_or_else(|_| s.content.clone());
                    assert_eq!(px.len(), 16);
                    // Bottom-left quadrant (rows 2..4, cols 0..2) is destroyed.
                    assert_eq!(px[2 * 4], 0);
                    assert_eq!(px[3 * 4 + 1], 0);
                    // Top-right untouched.
                    assert_eq!(px[3], 200);
                    found = true;
                }
            }
        }
        assert!(found, "edited image present");
    }

    #[test]
    fn erase_text_center_mode_keeps_neighbours() {
        let pdf = sample_pdf();
        // Box around the second line only.
        let regions = vec![PageRegions {
            page: 1,
            rects: vec![Rect {
                x0: 60.0,
                y0: 676.0,
                x1: 400.0,
                y1: 690.0,
            }],
        }];
        let (out, report) = apply(&pdf, &regions, &Options::erase_text()).unwrap();
        let all = all_stream_bytes(&out).unwrap();
        assert!(!contains(&all, b"Second"));
        assert!(contains(&all, b"SECRET123"));
        assert!(!contains(&all, b"re f"));
        assert_eq!(report.images_edited, 0);
    }

    #[test]
    fn untouched_pages_round_trip() {
        let pdf = sample_pdf();
        let (out, report) = apply(&pdf, &[], &Options::redaction()).unwrap();
        assert_eq!(report, Report::default());
        assert!(contains(&all_stream_bytes(&out).unwrap(), b"SECRET123"));
    }
}
