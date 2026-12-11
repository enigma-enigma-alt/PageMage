/**
 * PDF structure operations and export, built on pdf-lib.
 */
import fontkit from '@pdf-lib/fontkit';
import {
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFName,
  PDFOptionList,
  PDFPage,
  PDFRadioGroup,
  PDFString,
  PDFHexString,
  PDFTextField,
  BlendMode,
  LineCapStyle,
  StandardFonts,
  degrees,
  rgb,
  type PDFFont,
} from 'pdf-lib';
import type { OverlayItem, PdfModel, Rgb, StandardFontName } from './model';
import { normRect } from './model';

export const APP_NAME = 'PageMage';

export async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
  return PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: false });
}

async function saveDoc(doc: PDFDocument): Promise<Uint8Array> {
  return doc.save({ useObjectStreams: true });
}

export async function getPageCount(bytes: Uint8Array): Promise<number> {
  return (await loadPdf(bytes)).getPageCount();
}

function checkIndices(doc: PDFDocument, indices: number[]): void {
  const n = doc.getPageCount();
  for (const i of indices) {
    if (!Number.isInteger(i) || i < 0 || i >= n) throw new Error(`Page ${i + 1} does not exist.`);
  }
}

/** Rotates pages by `delta` degrees (multiple of 90). */
export async function rotatePages(
  bytes: Uint8Array,
  indices: number[],
  delta: number,
): Promise<Uint8Array> {
  const doc = await loadPdf(bytes);
  checkIndices(doc, indices);
  for (const i of indices) {
    const p = doc.getPage(i);
    const cur = p.getRotation().angle;
    p.setRotation(degrees((((cur + delta) % 360) + 360) % 360));
  }
  return saveDoc(doc);
}

export async function deletePages(bytes: Uint8Array, indices: number[]): Promise<Uint8Array> {
  const doc = await loadPdf(bytes);
  checkIndices(doc, indices);
  const unique = [...new Set(indices)].sort((a, b) => b - a);
  if (unique.length >= doc.getPageCount()) {
    throw new Error('A PDF must keep at least one page.');
  }
  for (const i of unique) doc.removePage(i);
  return saveDoc(doc);
}

/**
 * Reorders pages. `order[newIndex] = oldIndex`; must be a permutation.
 * Pages are moved within the same document so forms, links and
 * annotations are preserved.
 */
export async function reorderPages(bytes: Uint8Array, order: number[]): Promise<Uint8Array> {
  const doc = await loadPdf(bytes);
  const n = doc.getPageCount();
  if (order.length !== n || new Set(order).size !== n || order.some((i) => i < 0 || i >= n)) {
    throw new Error('Invalid page order.');
  }
  const pages = doc.getPages();
  for (let i = n - 1; i >= 0; i--) doc.removePage(i);
  for (const old of order) {
    const page = pages[old];
    if (page) doc.addPage(page);
  }
  return saveDoc(doc);
}

/** Moves the pages at `from` so they start at `to` (index in the result). */
export function moveOrder(n: number, from: number[], to: number): number[] {
  const moving = [...new Set(from)].sort((a, b) => a - b);
  const rest = Array.from({ length: n }, (_, i) => i).filter((i) => !moving.includes(i));
  const at = Math.max(0, Math.min(rest.length, to));
  return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
}

/** Moves pages so they sit before original page index `before` (n = end). */
export function moveBefore(n: number, from: number[], before: number): number[] {
  const moving = [...new Set(from)].sort((a, b) => a - b);
  const rest = Array.from({ length: n }, (_, i) => i).filter((i) => !moving.includes(i));
  const at = rest.filter((i) => i < before).length;
  return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
}

export async function insertBlankPage(
  bytes: Uint8Array,
  at: number,
  size?: [number, number],
): Promise<Uint8Array> {
  const doc = await loadPdf(bytes);
  const ref = doc.getPage(Math.max(0, Math.min(at, doc.getPageCount() - 1)));
  const s = size ?? [ref.getWidth(), ref.getHeight()];
  doc.insertPage(Math.max(0, Math.min(at, doc.getPageCount())), s);
  return saveDoc(doc);
}

export async function insertPdfPages(
  bytes: Uint8Array,
  other: Uint8Array,
  at: number,
): Promise<{ bytes: Uint8Array; count: number }> {
  const doc = await loadPdf(bytes);
  const src = await loadPdf(other);
  const copied = await doc.copyPages(src, src.getPageIndices());
  let pos = Math.max(0, Math.min(at, doc.getPageCount()));
  for (const p of copied) doc.insertPage(pos++, p);
  return { bytes: await saveDoc(doc), count: copied.length };
}

export async function extractPages(bytes: Uint8Array, indices: number[]): Promise<Uint8Array> {
  const src = await loadPdf(bytes);
  checkIndices(src, indices);
  const out = await PDFDocument.create();
  out.setProducer(APP_NAME);
  out.setCreator(APP_NAME);
  const pages = await out.copyPages(src, indices);
  pages.forEach((p) => out.addPage(p));
  return saveDoc(out);
}

/** Parses a page-range expression like "1-3, 5, 8-" (1-based) into groups. */
export function parseRanges(expr: string, pageCount: number): number[][] {
  const groups: number[][] = [];
  for (const raw of expr.split(/[,;]/)) {
    const part = raw.trim();
    if (!part) continue;
    const m = /^(\d*)\s*-\s*(\d*)$/.exec(part);
    let a: number;
    let b: number;
    if (m) {
      a = m[1] ? parseInt(m[1], 10) : 1;
      b = m[2] ? parseInt(m[2], 10) : pageCount;
    } else if (/^\d+$/.test(part)) {
      a = b = parseInt(part, 10);
    } else {
      throw new Error(`"${part}" is not a page range.`);
    }
    if (a < 1 || b > pageCount || a > b)
      throw new Error(`Range "${part}" is outside 1–${pageCount}.`);
    groups.push(Array.from({ length: b - a + 1 }, (_, i) => a - 1 + i));
  }
  if (!groups.length) throw new Error('Enter at least one page range.');
  return groups;
}

export async function splitPdf(bytes: Uint8Array, groups: number[][]): Promise<Uint8Array[]> {
  const out: Uint8Array[] = [];
  for (const g of groups) out.push(await extractPages(bytes, g));
  return out;
}

export async function mergePdfs(list: Uint8Array[]): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  out.setProducer(APP_NAME);
  out.setCreator(APP_NAME);
  for (const b of list) {
    const src = await loadPdf(b);
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((p) => out.addPage(p));
  }
  return saveDoc(out);
}

// ---------------------------------------------------------------------------
// Fonts and text layout
// ---------------------------------------------------------------------------

export const WIN_ANSI_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';

/** True if every character can be drawn with a standard (WinAnsi) font. */
export function isWinAnsi(text: string): boolean {
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    if (ch === '\n' || ch === '\r' || ch === '\t') continue;
    if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff)) continue;
    if (WIN_ANSI_EXTRA.includes(ch)) continue;
    return false;
  }
  return true;
}

export function standardFont(name: StandardFontName, bold = false, italic = false): StandardFonts {
  const table: Record<StandardFontName, StandardFonts[]> = {
    Helvetica: [
      StandardFonts.Helvetica,
      StandardFonts.HelveticaBold,
      StandardFonts.HelveticaOblique,
      StandardFonts.HelveticaBoldOblique,
    ],
    Times: [
      StandardFonts.TimesRoman,
      StandardFonts.TimesRomanBold,
      StandardFonts.TimesRomanItalic,
      StandardFonts.TimesRomanBoldItalic,
    ],
    Courier: [
      StandardFonts.Courier,
      StandardFonts.CourierBold,
      StandardFonts.CourierOblique,
      StandardFonts.CourierBoldOblique,
    ],
  };
  return table[name][(bold ? 1 : 0) + (italic ? 2 : 0)] as StandardFonts;
}

/** Picks the closest standard family for a PDF font name such as "ABCDEF+Georgia-Bold". */
export function guessStandardFamily(fontName: string): {
  family: StandardFontName;
  bold: boolean;
  italic: boolean;
} {
  const n = fontName.toLowerCase();
  const family: StandardFontName = /courier|mono|consol|code/.test(n)
    ? 'Courier'
    : /times|serif|georgia|garamond|cambria|book|minion|roman/.test(n) && !/sans/.test(n)
      ? 'Times'
      : 'Helvetica';
  return {
    family,
    bold: /bold|black|heavy|semibold|demi/.test(n),
    italic: /italic|oblique/.test(n),
  };
}

export type MeasureFn = (text: string) => number;

/** Greedy word wrap. Explicit newlines start new paragraphs. */
export function wrapText(text: string, measure: MeasureFn, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    const words = para.split(/(\s+)/).filter((w) => w.length > 0);
    let line = '';
    for (const w of words) {
      const candidate = line + w;
      if (line.trim() && measure(candidate.trimEnd()) > maxWidth && w.trim()) {
        lines.push(line.trimEnd());
        line = w.trimStart();
      } else {
        line = candidate;
      }
      // Break words that are longer than a whole line.
      while (measure(line.trimEnd()) > maxWidth && line.trimEnd().length > 1) {
        let cut = line.length - 1;
        while (cut > 1 && measure(line.slice(0, cut)) > maxWidth) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

export type FontLoader = (pdfFontName: string) => Promise<Uint8Array | null>;

/** Embeds the best available font: installed system font, else a standard font. */
export async function embedBestFont(
  doc: PDFDocument,
  pdfFontName: string,
  text: string,
  loadSystemFont: FontLoader | null,
  fallback: StandardFontName = 'Helvetica',
): Promise<{ font: PDFFont; matched: 'system' | 'standard' | 'unicode-fallback' }> {
  const guess = guessStandardFamily(pdfFontName || fallback);
  if (loadSystemFont && pdfFontName) {
    const bytes = await loadSystemFont(pdfFontName).catch(() => null);
    if (bytes && bytes.length) {
      doc.registerFontkit(fontkit);
      try {
        return { font: await doc.embedFont(bytes, { subset: true }), matched: 'system' };
      } catch {
        /* fall through */
      }
    }
  }
  if (!isWinAnsi(text) && loadSystemFont) {
    for (const name of ['Segoe UI', 'Arial', 'Arial Unicode MS']) {
      const bytes = await loadSystemFont(name).catch(() => null);
      if (bytes && bytes.length) {
        doc.registerFontkit(fontkit);
        try {
          return {
            font: await doc.embedFont(bytes, { subset: true }),
            matched: 'unicode-fallback',
          };
        } catch {
          /* try next */
        }
      }
    }
  }
  const family = pdfFontName ? guess.family : fallback;
  return {
    font: await doc.embedFont(standardFont(family, guess.bold, guess.italic)),
    matched: 'standard',
  };
}

/** Replaces characters a standard font cannot encode. */
export function sanitizeForFont(text: string, font: PDFFont): string {
  let out = '';
  for (const ch of text) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += '?';
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// In-place text editing (after the original run was erased by the backend)
// ---------------------------------------------------------------------------

export interface TextEditSpec {
  page: number;
  /** Top-left x of the block and baseline of its first line, PDF units. */
  x: number;
  baseline: number;
  width: number;
  lineHeight: number;
  fontName: string;
  fontSize: number;
  color: Rgb;
  text: string;
  /** Text matrix rotation in degrees (counter-clockwise). */
  angle: number;
}

export async function drawTextEdit(
  bytes: Uint8Array,
  spec: TextEditSpec,
  loadSystemFont: FontLoader | null,
): Promise<{
  bytes: Uint8Array;
  matched: 'system' | 'standard' | 'unicode-fallback';
  lines: number;
}> {
  const doc = await loadPdf(bytes);
  const page = doc.getPage(spec.page);
  const { font, matched } = await embedBestFont(doc, spec.fontName, spec.text, loadSystemFont);
  const text = sanitizeForFont(spec.text, font);
  const lines = wrapText(
    text,
    (t) => font.widthOfTextAtSize(t, spec.fontSize),
    Math.max(spec.width, 10),
  );
  const rad = (spec.angle * Math.PI) / 180;
  lines.forEach((line, i) => {
    const dy = -i * spec.lineHeight;
    page.drawText(line, {
      x: spec.x - Math.sin(rad) * dy,
      y: spec.baseline + Math.cos(rad) * dy,
      size: spec.fontSize,
      font,
      color: rgb(...spec.color),
      rotate: degrees(spec.angle),
    });
  });
  return { bytes: await saveDoc(doc), matched, lines: lines.length };
}

// ---------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------

export interface FormFieldInfo {
  name: string;
  kind: 'text' | 'checkbox' | 'radio' | 'dropdown' | 'list' | 'other';
  value: string | boolean;
  options: string[];
  readOnly: boolean;
  multiline: boolean;
  widgets: { page: number; rect: { x0: number; y0: number; x1: number; y1: number } }[];
}

export async function readFormFields(bytes: Uint8Array): Promise<FormFieldInfo[]> {
  const doc = await loadPdf(bytes);
  const form = doc.getForm();
  const pages = doc.getPages();
  const pageIndex = new Map(pages.map((p, i) => [p.ref.toString(), i]));
  const out: FormFieldInfo[] = [];
  for (const f of form.getFields()) {
    const widgets = f.acroField.getWidgets().map((w) => {
      const r = w.getRectangle();
      const pRef = w.P();
      let page = pRef ? (pageIndex.get(pRef.toString()) ?? -1) : -1;
      if (page < 0) {
        // Find the page whose /Annots contains this widget.
        page = pages.findIndex((p) =>
          p.node
            .Annots()
            ?.asArray()
            .some((a) => doc.context.lookup(a) === w.dict),
        );
      }
      return { page, rect: { x0: r.x, y0: r.y, x1: r.x + r.width, y1: r.y + r.height } };
    });
    const base = { name: f.getName(), readOnly: f.isReadOnly(), widgets, multiline: false };
    if (f instanceof PDFTextField) {
      out.push({
        ...base,
        kind: 'text',
        value: f.getText() ?? '',
        options: [],
        multiline: f.isMultiline(),
      });
    } else if (f instanceof PDFCheckBox) {
      out.push({ ...base, kind: 'checkbox', value: f.isChecked(), options: [] });
    } else if (f instanceof PDFRadioGroup) {
      out.push({ ...base, kind: 'radio', value: f.getSelected() ?? '', options: f.getOptions() });
    } else if (f instanceof PDFDropdown) {
      out.push({
        ...base,
        kind: 'dropdown',
        value: f.getSelected()[0] ?? '',
        options: f.getOptions(),
      });
    } else if (f instanceof PDFOptionList) {
      out.push({ ...base, kind: 'list', value: f.getSelected()[0] ?? '', options: f.getOptions() });
    } else {
      out.push({ ...base, kind: 'other', value: '', options: [] });
    }
  }
  return out;
}

function applyFieldValues(doc: PDFDocument, values: Record<string, string | boolean>): void {
  const names = Object.keys(values);
  if (!names.length) return;
  const form = doc.getForm();
  for (const name of names) {
    const v = values[name];
    let f;
    try {
      f = form.getField(name);
    } catch {
      continue;
    }
    if (f instanceof PDFTextField) f.setText(String(v ?? ''));
    else if (f instanceof PDFCheckBox) {
      if (v) f.check();
      else f.uncheck();
    } else if (f instanceof PDFRadioGroup) {
      if (typeof v === 'string' && v) f.select(v);
      else f.clear();
    } else if (f instanceof PDFDropdown || f instanceof PDFOptionList) {
      if (typeof v === 'string' && v) f.select(v);
      else f.clear();
    }
  }
}

// ---------------------------------------------------------------------------
// Export: write overlays and form values into the file
// ---------------------------------------------------------------------------

export interface ExportOptions {
  author: string;
  loadSystemFont: FontLoader | null;
}

function drawArrowHead(
  page: PDFPage,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  w: number,
  color: Rgb,
  opacity: number,
) {
  const ang = Math.atan2(y1 - y0, x1 - x0);
  const len = Math.max(8, w * 4);
  for (const s of [-1, 1]) {
    const a = ang + Math.PI - (s * Math.PI) / 7;
    page.drawLine({
      start: { x: x1, y: y1 },
      end: { x: x1 + Math.cos(a) * len, y: y1 + Math.sin(a) * len },
      thickness: w,
      color: rgb(...color),
      opacity,
      lineCap: LineCapStyle.Round,
    });
  }
}

async function drawItem(
  doc: PDFDocument,
  page: PDFPage,
  it: OverlayItem,
  fonts: Map<string, PDFFont>,
  opts: ExportOptions,
): Promise<void> {
  const getFont = async (name: StandardFontName, bold: boolean, text: string) => {
    if (!isWinAnsi(text) && opts.loadSystemFont) {
      const key = 'unicode';
      if (!fonts.has(key)) {
        const { font } = await embedBestFont(doc, '', text, opts.loadSystemFont, name);
        fonts.set(key, font);
      }
      return fonts.get(key)!;
    }
    const sf = standardFont(name, bold);
    if (!fonts.has(sf)) fonts.set(sf, await doc.embedFont(sf));
    return fonts.get(sf)!;
  };

  switch (it.type) {
    case 'markup':
      for (const r0 of it.rects) {
        const r = normRect(r0);
        if (it.kind === 'highlight') {
          page.drawRectangle({
            x: r.x0,
            y: r.y0,
            width: r.x1 - r.x0,
            height: r.y1 - r.y0,
            color: rgb(...it.color),
            opacity: it.opacity,
            blendMode: BlendMode.Multiply,
          });
        } else {
          const h = r.y1 - r.y0;
          const y = it.kind === 'underline' ? r.y0 + h * 0.08 : r.y0 + h * 0.45;
          page.drawLine({
            start: { x: r.x0, y },
            end: { x: r.x1, y },
            thickness: Math.max(0.75, h * 0.07),
            color: rgb(...it.color),
            opacity: it.opacity,
          });
        }
      }
      break;
    case 'ink':
      for (const s of it.strokes) {
        for (let i = 1; i < s.length; i++) {
          const a = s[i - 1]!;
          const b = s[i]!;
          page.drawLine({
            start: a,
            end: b,
            thickness: it.width,
            color: rgb(...it.color),
            opacity: it.opacity,
            lineCap: LineCapStyle.Round,
          });
        }
        if (s.length === 1) {
          const p = s[0]!;
          page.drawCircle({
            x: p.x,
            y: p.y,
            size: it.width / 2,
            color: rgb(...it.color),
            opacity: it.opacity,
          });
        }
      }
      break;
    case 'shape': {
      const r = normRect(it.rect);
      const stroke = rgb(...it.stroke);
      if (it.kind === 'rect') {
        page.drawRectangle({
          x: r.x0,
          y: r.y0,
          width: r.x1 - r.x0,
          height: r.y1 - r.y0,
          borderColor: stroke,
          borderWidth: it.width,
          color: it.fill ? rgb(...it.fill) : undefined,
          opacity: it.opacity,
          borderOpacity: it.opacity,
        });
      } else if (it.kind === 'ellipse') {
        page.drawEllipse({
          x: (r.x0 + r.x1) / 2,
          y: (r.y0 + r.y1) / 2,
          xScale: (r.x1 - r.x0) / 2,
          yScale: (r.y1 - r.y0) / 2,
          borderColor: stroke,
          borderWidth: it.width,
          color: it.fill ? rgb(...it.fill) : undefined,
          opacity: it.opacity,
          borderOpacity: it.opacity,
        });
      } else {
        const { x0, y0, x1, y1 } = it.rect;
        page.drawLine({
          start: { x: x0, y: y0 },
          end: { x: x1, y: y1 },
          thickness: it.width,
          color: stroke,
          opacity: it.opacity,
          lineCap: LineCapStyle.Round,
        });
        if (it.kind === 'arrow')
          drawArrowHead(page, x0, y0, x1, y1, it.width, it.stroke, it.opacity);
      }
      break;
    }
    case 'text': {
      const r = normRect(it.rect);
      const font = await getFont(it.font, false, it.text);
      const text = sanitizeForFont(it.text, font);
      const lines = wrapText(text, (t) => font.widthOfTextAtSize(t, it.fontSize), r.x1 - r.x0 - 4);
      const lh = it.fontSize * 1.2;
      lines.forEach((line, i) => {
        page.drawText(line, {
          x: r.x0 + 2,
          y: r.y1 - 2 - it.fontSize * 0.9 - i * lh,
          size: it.fontSize,
          font,
          color: rgb(...it.color),
          opacity: it.opacity,
        });
      });
      break;
    }
    case 'stamp': {
      const r = normRect(it.rect);
      const font = await getFont('Helvetica', true, it.label);
      const label = sanitizeForFont(it.label.toUpperCase(), font);
      const h = r.y1 - r.y0;
      const w = r.x1 - r.x0;
      let size = h * 0.5;
      const tw = font.widthOfTextAtSize(label, size);
      if (tw > w * 0.9) size *= (w * 0.9) / tw;
      page.drawRectangle({
        x: r.x0,
        y: r.y0,
        width: w,
        height: h,
        borderColor: rgb(...it.color),
        borderWidth: Math.max(1.5, h * 0.06),
        opacity: 0,
        borderOpacity: it.opacity,
      });
      page.drawText(label, {
        x: r.x0 + (w - font.widthOfTextAtSize(label, size)) / 2,
        y: r.y0 + (h - size * 0.7) / 2,
        size,
        font,
        color: rgb(...it.color),
        opacity: it.opacity,
      });
      break;
    }
    case 'image': {
      const r = normRect(it.rect);
      const img =
        it.mime === 'image/png' ? await doc.embedPng(it.data) : await doc.embedJpg(it.data);
      const w = r.x1 - r.x0;
      const h = r.y1 - r.y0;
      const theta = (-it.rotation * Math.PI) / 180;
      const cx = r.x0 + w / 2;
      const cy = r.y0 + h / 2;
      // pdf-lib rotates around the bottom-left corner; offset so the image
      // rotates around its centre.
      const x = cx + (-w / 2) * Math.cos(theta) - (-h / 2) * Math.sin(theta);
      const y = cy + (-w / 2) * Math.sin(theta) + (-h / 2) * Math.cos(theta);
      page.drawImage(img, {
        x,
        y,
        width: w,
        height: h,
        rotate: degrees(-it.rotation),
        opacity: it.opacity,
      });
      break;
    }
    case 'note': {
      const annot = doc.context.obj({
        Type: 'Annot',
        Subtype: 'Text',
        Rect: [it.at.x, it.at.y - 20, it.at.x + 20, it.at.y],
        Contents: PDFHexString.fromText(it.text),
        T: PDFHexString.fromText(it.author),
        C: it.color,
        Name: 'Comment',
        Open: false,
        F: 4,
        M: PDFString.fromDate(new Date()),
      });
      const ref = doc.context.register(annot);
      page.node.addAnnot(ref);
      break;
    }
    case 'redact':
      // Pending redaction marks are never written as plain boxes; the UI
      // requires them to be applied (true redaction) or discarded.
      break;
    case 'field':
      break;
  }
}

function createFields(doc: PDFDocument, overlays: OverlayItem[][]): void {
  const form = doc.getForm();
  const radios = new Map<string, PDFRadioGroup>();
  overlays.forEach((items, pi) => {
    const page = doc.getPage(pi);
    for (const it of items) {
      if (it.type !== 'field') continue;
      const r = normRect(it.rect);
      const box = { x: r.x0, y: r.y0, width: r.x1 - r.x0, height: r.y1 - r.y0 };
      const name = it.name.trim() || `field_${it.id}`;
      switch (it.kind) {
        case 'text': {
          const f = form.createTextField(uniqueName(form, name));
          f.addToPage(page, box);
          break;
        }
        case 'checkbox': {
          const f = form.createCheckBox(uniqueName(form, name));
          f.addToPage(page, box);
          break;
        }
        case 'radio': {
          let g = radios.get(name);
          if (!g) {
            g = form.createRadioGroup(uniqueName(form, name));
            radios.set(name, g);
          }
          g.addOptionToPage(it.options[0] || `Option ${g.getOptions().length + 1}`, page, box);
          break;
        }
        case 'dropdown': {
          const f = form.createDropdown(uniqueName(form, name));
          f.addOptions(it.options.length ? it.options : ['Option 1']);
          f.addToPage(page, box);
          break;
        }
      }
    }
  });
}

function uniqueName(form: ReturnType<PDFDocument['getForm']>, name: string): string {
  const taken = new Set(form.getFields().map((f) => f.getName()));
  if (!taken.has(name)) return name;
  let i = 2;
  while (taken.has(`${name}_${i}`)) i++;
  return `${name}_${i}`;
}

export function hasPendingRedactions(m: PdfModel): boolean {
  return m.overlays.some((items) => items.some((i) => i.type === 'redact'));
}

/** Produces the final PDF bytes (before optional encryption). */
export async function exportPdf(m: PdfModel, opts: ExportOptions): Promise<Uint8Array> {
  const doc = await loadPdf(m.bytes);
  const fonts = new Map<string, PDFFont>();
  applyFieldValues(doc, m.fieldValues);
  createFields(doc, m.overlays);
  for (let pi = 0; pi < m.overlays.length && pi < doc.getPageCount(); pi++) {
    const page = doc.getPage(pi);
    for (const it of m.overlays[pi] ?? []) {
      await drawItem(doc, page, it, fonts, opts);
    }
  }
  try {
    const form = doc.getForm();
    if (form.getFields().length) {
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      form.updateFieldAppearances(helv);
    }
  } catch {
    /* forms with exotic fonts keep their existing appearances */
  }
  doc.setProducer(APP_NAME);
  doc.setModificationDate(new Date());
  if (!doc.getAuthor() && opts.author) doc.setAuthor(opts.author);
  // Keep the catalog clean: never reference remote resources.
  doc.catalog.delete(PDFName.of('URI'));
  return saveDoc(doc);
}
