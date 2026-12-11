/**
 * DOCX → PDF: a compact layout engine that draws the editor document with
 * pdf-lib. Handles paragraphs (styles, alignment, indents, spacing, line
 * height), runs (font, size, bold/italic, colour, underline, strike,
 * highlight, super/subscript), lists, tables (widths, merged cells, shading,
 * borders), images, page breaks, headers/footers with page numbers and page
 * setup. Text boxes, floating layout and exact Word line breaking are not
 * reproduced.
 */
import { PDFDocument, PDFPage, StandardFonts, rgb, type PDFFont, type PDFImage } from 'pdf-lib';
import type { JSONMark, JSONNode } from '../docx/importer';
import { ListCounter } from '../docx/numbering';
import { dataUrlToBytes, type DocxPackage, type PageSetup } from '../docx/package';
import { normalizeColor } from '../docx/exporter';
import { guessStandardFamily, isWinAnsi, standardFont, type FontLoader } from '../pdf/ops';

export interface DocxToPdfOptions {
  setup: PageSetup;
  header: string;
  footer: string;
  author: string;
  loadSystemFont: FontLoader | null;
}

interface Style {
  font: string;
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: [number, number, number];
  highlight: [number, number, number] | null;
  script: 'super' | 'sub' | null;
}

type Piece =
  | { kind: 'text'; text: string; style: Style }
  | { kind: 'tab'; style: Style }
  | { kind: 'break' }
  | { kind: 'page' }
  | { kind: 'image'; src: string; w: number; h: number };

interface LineItem {
  kind: 'text' | 'image' | 'space';
  text: string;
  style: Style | null;
  width: number;
  ascent: number;
  descent: number;
  src?: string;
  h?: number;
}

function hexRgb(hex: string | null | undefined): [number, number, number] | null {
  const n = hex ? normalizeColor(hex) : null;
  if (!n) return null;
  const v = parseInt(n.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

class Fonts {
  private cache = new Map<string, PDFFont>();
  constructor(
    private doc: PDFDocument,
    private loader: FontLoader | null,
  ) {}

  async get(family: string, bold: boolean, italic: boolean, sample: string): Promise<PDFFont> {
    const unicode = !isWinAnsi(sample);
    const key = `${family}|${bold}|${italic}|${unicode}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    let font: PDFFont | null = null;
    if (this.loader) {
      const name = `${family.replace(/\s+/g, '')}${bold || italic ? '-' : ''}${bold ? 'Bold' : ''}${italic ? 'Italic' : ''}`;
      const bytes = await this.loader(name).catch(() => null);
      if (bytes?.length) {
        const fontkit = (await import('@pdf-lib/fontkit')).default;
        this.doc.registerFontkit(fontkit);
        font = await this.doc.embedFont(bytes, { subset: true }).catch(() => null);
      }
      if (!font && unicode) {
        for (const n of ['Segoe UI', 'Arial']) {
          const b = await this.loader(n).catch(() => null);
          if (b?.length) {
            const fontkit = (await import('@pdf-lib/fontkit')).default;
            this.doc.registerFontkit(fontkit);
            font = await this.doc.embedFont(b, { subset: true }).catch(() => null);
            if (font) break;
          }
        }
      }
    }
    if (!font) {
      const g = guessStandardFamily(family);
      font = await this.doc.embedFont(standardFont(g.family, bold, italic));
    }
    this.cache.set(key, font);
    return font;
  }
}

function safeText(font: PDFFont, text: string): string {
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

export async function docxToPdf(
  doc: JSONNode,
  pkg: DocxPackage,
  opts: DocxToPdfOptions,
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setProducer('PageMage');
  pdf.setCreator('PageMage');
  pdf.setAuthor(opts.author);
  const fonts = new Fonts(pdf, opts.loadSystemFont);
  const images = new Map<string, PDFImage>();
  const pw = opts.setup.width / 20;
  const ph = opts.setup.height / 20;
  const ml = opts.setup.marginLeft / 20;
  const mr = opts.setup.marginRight / 20;
  const mt = opts.setup.marginTop / 20;
  const mb = opts.setup.marginBottom / 20;
  const contentW = pw - ml - mr;
  const counter = new ListCounter(pkg.numbering);
  const labels = new WeakMap<JSONNode, string | null>();
  const labelFor = (node: JSONNode): string | null => {
    if (labels.has(node)) return labels.get(node)!;
    const numId = (node.attrs?.numId as string | null) ?? null;
    const l = numId ? counter.next(numId, (node.attrs?.ilvl as number | null) ?? 0) : null;
    labels.set(node, l);
    return l;
  };

  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;
  const newPage = () => {
    page = pdf.addPage([pw, ph]);
    pages.push(page);
    y = ph - mt;
  };
  newPage();

  const baseStyle = (styleId: string | null): Style => {
    const r = pkg.styles.resolve(styleId);
    return {
      font: r.font,
      size: r.size,
      bold: r.bold,
      italic: r.italic,
      underline: false,
      strike: false,
      color: hexRgb(r.color) ?? [0, 0, 0],
      highlight: null,
      script: null,
    };
  };

  const applyMarks = (s: Style, marks: JSONMark[] | undefined): Style => {
    const out = { ...s };
    for (const m of marks ?? []) {
      switch (m.type) {
        case 'bold':
          out.bold = true;
          break;
        case 'italic':
          out.italic = true;
          break;
        case 'underline':
          out.underline = true;
          break;
        case 'strike':
          out.strike = true;
          break;
        case 'superscript':
          out.script = 'super';
          break;
        case 'subscript':
          out.script = 'sub';
          break;
        case 'link':
          out.color = [0.02, 0.39, 0.76];
          out.underline = true;
          break;
        case 'highlight':
          out.highlight = hexRgb(m.attrs?.color as string) ?? [1, 1, 0];
          break;
        case 'textStyle': {
          const a = m.attrs ?? {};
          if (a.fontFamily)
            out.font = String(a.fontFamily).replace(/["']/g, '').split(',')[0]!.trim();
          if (a.fontSize) {
            const v = parseFloat(String(a.fontSize));
            if (v > 0) out.size = String(a.fontSize).endsWith('px') ? v * 0.75 : v;
          }
          const c = hexRgb(a.color as string);
          if (c) out.color = c;
          break;
        }
      }
    }
    return out;
  };

  const pieces = (nodes: JSONNode[], base: Style): Piece[] => {
    const out: Piece[] = [];
    for (const n of nodes) {
      const st = applyMarks(base, n.marks);
      switch (n.type) {
        case 'text':
          out.push({ kind: 'text', text: n.text ?? '', style: st });
          break;
        case 'tab':
          out.push({ kind: 'tab', style: st });
          break;
        case 'hardBreak':
          out.push({ kind: 'break' });
          break;
        case 'pageBreak':
          out.push({ kind: 'page' });
          break;
        case 'image': {
          const src = String(n.attrs?.src ?? '');
          if (src.startsWith('data:')) {
            out.push({
              kind: 'image',
              src,
              w: (Number(n.attrs?.width) || 100) * 0.75,
              h: (Number(n.attrs?.height) || 100) * 0.75,
            });
          }
          break;
        }
        case 'opaqueInline':
          if (n.attrs?.label) out.push({ kind: 'text', text: String(n.attrs.label), style: st });
          break;
      }
    }
    return out;
  };

  const measure = async (it: { text: string; style: Style }) => {
    const f = await fonts.get(it.style.font, it.style.bold, it.style.italic, it.text);
    const size = it.style.script ? it.style.size * 0.65 : it.style.size;
    return { font: f, size, width: f.widthOfTextAtSize(safeText(f, it.text), size) };
  };

  const getImage = async (src: string): Promise<PDFImage | null> => {
    if (images.has(src)) return images.get(src)!;
    try {
      const { bytes, mime } = dataUrlToBytes(src);
      const img =
        mime === 'image/png'
          ? await pdf.embedPng(bytes)
          : mime === 'image/jpeg'
            ? await pdf.embedJpg(bytes)
            : null;
      if (img) images.set(src, img);
      return img;
    } catch {
      return null;
    }
  };

  /** Lays out one paragraph inside [x, x+width]; draws when `draw` is set. */
  const layoutParagraph = async (
    node: JSONNode,
    x: number,
    width: number,
    draw: boolean,
    target: { page: PDFPage; y: number; canBreak: boolean } | null,
  ): Promise<{ height: number; lines: LineItem[][]; pageBreakAfter: boolean; endY: number }> => {
    const a = node.attrs ?? {};
    const styleId = (a.styleId as string | null) ?? null;
    const resolved = pkg.styles.resolve(styleId);
    const base = baseStyle(styleId);
    const align = (a.align as string | null) ?? resolved.align ?? 'left';
    const numId = (a.numId as string | null) ?? null;
    const ilvl = (a.ilvl as number | null) ?? 0;
    const label = labelFor(node);
    const lvl = numId ? pkg.numbering.level(numId, ilvl) : null;
    const indLeft = (((a.indLeft as number | null) ?? lvl?.indLeft ?? 0) as number) / 20;
    const indRight = (((a.indRight as number | null) ?? 0) as number) / 20;
    const indFirst =
      (((a.indFirst as number | null) ?? (lvl ? -(lvl.hanging ?? 360) : 0)) as number) / 20;
    const lineFactor = typeof a.line === 'number' ? a.line / 240 : 1.15;
    const ps = pieces(node.content ?? [], base);
    const pageBreakAfter = ps.some((p) => p.kind === 'page');

    // Build words.
    const lines: LineItem[][] = [[]];
    let lineW = 0;
    const firstIndent = indFirst;
    const avail = (lineIndex: number) =>
      width - indLeft - indRight - (lineIndex === 0 ? firstIndent : 0);
    const push = (item: LineItem) => {
      const cur = lines[lines.length - 1]!;
      if (
        item.kind !== 'space' &&
        lineW + item.width > avail(lines.length - 1) &&
        cur.some((c) => c.kind !== 'space')
      ) {
        while (cur.length && cur[cur.length - 1]!.kind === 'space') cur.pop();
        lines.push([]);
        lineW = 0;
      }
      if (item.kind === 'space' && lines[lines.length - 1]!.length === 0 && lines.length > 1)
        return;
      lines[lines.length - 1]!.push(item);
      lineW += item.width;
    };
    if (label) {
      const st = { ...base };
      const m = await measure({ text: label, style: st });
      const hang = -indFirst || 18;
      lines[0]!.push({
        kind: 'text',
        text: label,
        style: st,
        width: Math.max(m.width + 4, hang),
        ascent: m.size * 0.8,
        descent: m.size * 0.2,
      });
      lineW += Math.max(m.width + 4, hang);
    }
    for (const p of ps) {
      if (p.kind === 'text') {
        for (const tok of p.text.split(/(\s+)/)) {
          if (!tok) continue;
          const m = await measure({ text: tok, style: p.style });
          const item: LineItem = {
            kind: /^\s+$/.test(tok) ? 'space' : 'text',
            text: tok,
            style: p.style,
            width: m.width,
            ascent: m.size * 0.8,
            descent: m.size * 0.22,
          };
          if (item.kind === 'text' && item.width > avail(lines.length - 1)) {
            // Break very long words.
            let rest = tok;
            while (rest) {
              let cut = rest.length;
              while (
                cut > 1 &&
                (await measure({ text: rest.slice(0, cut), style: p.style })).width >
                  avail(lines.length - 1)
              )
                cut--;
              const part = rest.slice(0, cut);
              push({
                ...item,
                text: part,
                width: (await measure({ text: part, style: p.style })).width,
              });
              rest = rest.slice(cut);
            }
          } else push(item);
        }
      } else if (p.kind === 'tab') {
        const stop = 36;
        const next = (Math.floor((lineW + 1) / stop) + 1) * stop;
        push({
          kind: 'space',
          text: ' ',
          style: p.style,
          width: Math.max(4, next - lineW),
          ascent: p.style.size * 0.8,
          descent: p.style.size * 0.2,
        });
      } else if (p.kind === 'break') {
        lines.push([]);
        lineW = 0;
      } else if (p.kind === 'image') {
        let w = p.w;
        let h = p.h;
        const maxW = avail(lines.length - 1);
        if (w > maxW) {
          h = (h * maxW) / w;
          w = maxW;
        }
        const maxH = ph - mt - mb - 4;
        if (h > maxH) {
          w = (w * maxH) / h;
          h = maxH;
        }
        push({
          kind: 'image',
          text: '',
          style: null,
          width: w,
          ascent: h,
          descent: 0,
          src: p.src,
          h,
        });
      }
    }
    const lineHeights = lines.map((l) => {
      const asc = Math.max(base.size * 0.8, ...l.map((i) => i.ascent));
      const desc = Math.max(base.size * 0.22, ...l.map((i) => i.descent));
      const textual = l.every((i) => i.kind !== 'image');
      return { asc, desc, h: textual ? (asc + desc) * lineFactor : asc + desc + 2 };
    });
    const spBefore = ((a.spBefore as number | null) ?? resolved.spBefore) / 20;
    const spAfter = ((a.spAfter as number | null) ?? resolved.spAfter) / 20;
    const height = spBefore + lineHeights.reduce((s, l) => s + l.h, 0) + spAfter;

    let endY = target ? target.y - height : 0;
    if (draw && target) {
      let cy = target.y - spBefore;
      for (let li = 0; li < lines.length; li++) {
        const line = lines[li]!;
        const lh = lineHeights[li]!;
        if (target.canBreak && cy - lh.h < mb && cy < ph - mt - 1) {
          newPage();
          target.page = page;
          cy = ph - mt;
        }
        const baseline = cy - lh.asc - (lh.h - lh.asc - lh.desc) / 2;
        const used = line.reduce((s, i) => s + i.width, 0);
        const room = avail(li) - used;
        let cx = x + indLeft + (li === 0 ? firstIndent : 0);
        const isLast = li === lines.length - 1;
        let spaceExtra = 0;
        if (align === 'center') cx += room / 2;
        else if (align === 'right') cx += room;
        else if (align === 'justify' && !isLast) {
          const spaces = line.filter((i) => i.kind === 'space').length;
          if (spaces) spaceExtra = room / spaces;
        }
        for (const it of line) {
          if (it.kind === 'image' && it.src) {
            const img = await getImage(it.src);
            if (img)
              target.page.drawImage(img, {
                x: cx,
                y: baseline,
                width: it.width,
                height: it.h ?? it.ascent,
              });
          } else if (it.kind === 'text' && it.style) {
            const m = await measure({ text: it.text, style: it.style });
            const dy =
              it.style.script === 'super'
                ? it.style.size * 0.33
                : it.style.script === 'sub'
                  ? -it.style.size * 0.12
                  : 0;
            if (it.style.highlight) {
              target.page.drawRectangle({
                x: cx,
                y: baseline - m.size * 0.22,
                width: it.width,
                height: m.size * 1.1,
                color: rgb(...it.style.highlight),
              });
            }
            target.page.drawText(safeText(m.font, it.text), {
              x: cx,
              y: baseline + dy,
              size: m.size,
              font: m.font,
              color: rgb(...it.style.color),
            });
            if (it.style.underline) {
              target.page.drawLine({
                start: { x: cx, y: baseline - m.size * 0.12 },
                end: { x: cx + it.width, y: baseline - m.size * 0.12 },
                thickness: Math.max(0.5, m.size / 18),
                color: rgb(...it.style.color),
              });
            }
            if (it.style.strike) {
              target.page.drawLine({
                start: { x: cx, y: baseline + m.size * 0.28 },
                end: { x: cx + it.width, y: baseline + m.size * 0.28 },
                thickness: Math.max(0.5, m.size / 18),
                color: rgb(...it.style.color),
              });
            }
          } else if (it.kind === 'space' && it.style?.underline) {
            target.page.drawLine({
              start: { x: cx, y: baseline - it.style.size * 0.12 },
              end: { x: cx + it.width + spaceExtra, y: baseline - it.style.size * 0.12 },
              thickness: 0.5,
              color: rgb(...it.style.color),
            });
          }
          cx += it.width + (it.kind === 'space' ? spaceExtra : 0);
        }
        cy -= lh.h;
      }
      endY = cy - spAfter;
    }
    return { height, lines, pageBreakAfter, endY };
  };

  /** Draws a paragraph at the cursor; long paragraphs continue on the next page. */
  const flowParagraph = async (node: JSONNode) => {
    const m = await layoutParagraph(node, ml, contentW, false, null);
    const pageRoom = ph - mt - mb;
    // Keep short paragraphs together; let long ones split line by line.
    if (m.height > y - mb && m.height <= pageRoom && y < ph - mt - 1) newPage();
    const r = await layoutParagraph(node, ml, contentW, true, { page, y, canBreak: true });
    y = r.endY;
    if (m.pageBreakAfter) newPage();
  };

  const drawTable = async (node: JSONNode) => {
    const rows = node.content ?? [];
    const firstCells = rows[0]?.content ?? [];
    const colCount = firstCells.reduce((s, c) => s + (Number(c.attrs?.colspan) || 1), 0) || 1;
    const widths: number[] = [];
    for (const c of firstCells) {
      const span = Number(c.attrs?.colspan) || 1;
      const cw = c.attrs?.colwidth as (number | null)[] | null;
      for (let k = 0; k < span; k++) widths.push(cw?.[k] ? cw[k]! * 0.75 : 0);
    }
    const known = widths.reduce((s, w) => s + w, 0);
    const unknown = widths.filter((w) => !w).length;
    for (let k = 0; k < colCount; k++) {
      if (!widths[k])
        widths[k] = unknown ? Math.max(20, (contentW - known) / unknown) : contentW / colCount;
    }
    const total = widths.reduce((s, w) => s + w, 0);
    const scale = total > contentW ? contentW / total : 1;
    const colW = widths.map((w) => w * scale);
    const tblXml = String(node.attrs?.tblPrXml ?? '');
    const borders = !/w:tblBorders[\s\S]*w:val="(nil|none)"/.test(tblXml);
    const pad = 4;
    const occupied: number[] = [];
    for (const row of rows) {
      const cells = row.content ?? [];
      // Measure.
      let col = 0;
      const placed: { node: JSONNode; x: number; w: number; height: number }[] = [];
      let ci = 0;
      while (ci < cells.length) {
        while ((occupied[col] ?? 0) > 0) col++;
        const cell = cells[ci++]!;
        const span = Number(cell.attrs?.colspan) || 1;
        const x = ml + colW.slice(0, col).reduce((s, w) => s + w, 0);
        const w = colW.slice(col, col + span).reduce((s, v) => s + v, 0);
        let h = pad * 2;
        for (const b of cell.content ?? []) {
          if (b.type === 'paragraph')
            h += (await layoutParagraph(b, x + pad, w - pad * 2, false, null)).height;
        }
        placed.push({ node: cell, x, w, height: h });
        const rs = Number(cell.attrs?.rowspan) || 1;
        for (let k = col; k < col + span; k++) occupied[k] = rs;
        col += span;
      }
      const rowH = Math.max(
        14,
        ...placed.filter((p) => (Number(p.node.attrs?.rowspan) || 1) === 1).map((p) => p.height),
        14,
      );
      if (rowH > y - mb && y < ph - mt - 1) newPage();
      for (const p of placed) {
        const bg = hexRgb(p.node.attrs?.background as string);
        const rs = Number(p.node.attrs?.rowspan) || 1;
        const h = rs > 1 ? Math.max(rowH, p.height) : rowH;
        if (bg) page.drawRectangle({ x: p.x, y: y - h, width: p.w, height: h, color: rgb(...bg) });
        let cy = y - pad;
        for (const b of p.node.content ?? []) {
          if (b.type !== 'paragraph') continue;
          const r = await layoutParagraph(b, p.x + pad, p.w - pad * 2, true, {
            page,
            y: cy,
            canBreak: false,
          });
          cy = r.endY;
        }
        if (borders) {
          page.drawRectangle({
            x: p.x,
            y: y - h,
            width: p.w,
            height: h,
            borderColor: rgb(0.3, 0.3, 0.3),
            borderWidth: 0.5,
          });
        }
      }
      y -= rowH;
      for (let k = 0; k < occupied.length; k++) if (occupied[k]) occupied[k]!--;
    }
    y -= 6;
  };

  for (const block of doc.content ?? []) {
    if (block.type === 'paragraph') await flowParagraph(block);
    else if (block.type === 'table') await drawTable(block);
    else if (block.type === 'opaqueBlock') {
      await flowParagraph({
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: String(block.attrs?.label ?? ''),
            marks: [{ type: 'italic' }, { type: 'textStyle', attrs: { color: '#777777' } }],
          },
        ],
      });
    }
  }

  // Headers and footers with page numbers.
  const hfFont = await pdf.embedFont(StandardFonts.Helvetica);
  const total = pages.length;
  pages.forEach((p, i) => {
    const put = (template: string, yPos: number) => {
      if (!template) return;
      template.split('\n').forEach((line, li) => {
        const t = safeText(
          hfFont,
          line
            .replace(/\{PAGE\}/g, String(i + 1))
            .replace(/\{NUMPAGES\}/g, String(total))
            .replace(/\t/g, '    '),
        );
        const w = hfFont.widthOfTextAtSize(t, 9);
        p.drawText(t, {
          x: (pw - w) / 2,
          y: yPos - li * 11,
          size: 9,
          font: hfFont,
          color: rgb(0.3, 0.3, 0.3),
        });
      });
    };
    put(opts.header, ph - opts.setup.header / 20 - 9);
    put(opts.footer, opts.setup.footer / 20);
  });
  return pdf.save({ useObjectStreams: true });
}
