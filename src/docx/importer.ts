/**
 * DOCX → editor document (ProseMirror JSON).
 *
 * Everything the editor understands becomes a regular node or mark; the
 * original property XML rides along in attributes so it can be reused on
 * export. Everything else becomes an "opaque" node that carries its raw XML
 * and is written back untouched.
 */
import { deriveParagraph, deriveRun, type RunFormat } from './formats';
import type { DocxPackage } from './package';
import {
  NS,
  children,
  emuToPx,
  num,
  rAttr,
  serializeXml,
  twipsToPx,
  wAttr,
  wChild,
  wChildren,
} from './xml';

export interface JSONMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface JSONNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: JSONNode[];
  marks?: JSONMark[];
  text?: string;
}

export function runMarks(fmt: RunFormat, rPrXml: string | null): JSONMark[] {
  const marks: JSONMark[] = [];
  if (fmt.bold) marks.push({ type: 'bold' });
  if (fmt.italic) marks.push({ type: 'italic' });
  if (fmt.underline) marks.push({ type: 'underline' });
  if (fmt.strike) marks.push({ type: 'strike' });
  if (fmt.vertAlign === 'superscript') marks.push({ type: 'superscript' });
  if (fmt.vertAlign === 'subscript') marks.push({ type: 'subscript' });
  if (fmt.color || fmt.font || fmt.size !== null) {
    marks.push({
      type: 'textStyle',
      attrs: {
        color: fmt.color,
        fontFamily: fmt.font,
        fontSize: fmt.size !== null ? `${fmt.size}pt` : null,
      },
    });
  }
  if (fmt.highlight) marks.push({ type: 'highlight', attrs: { color: fmt.highlight } });
  if (rPrXml) marks.push({ type: 'runProps', attrs: { xml: rPrXml } });
  return marks;
}

function label(el: Element, max = 60): string {
  const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

function opaqueInline(xml: string, text: string, kind = ''): JSONNode {
  return { type: 'opaqueInline', attrs: { xml, label: text, kind } };
}

class Importer {
  private images: Promise<void>[] = [];

  constructor(private readonly pkg: DocxPackage) {}

  async run(): Promise<JSONNode> {
    const body = wChild(this.pkg.documentXml.documentElement, 'body');
    const content = this.blocks(body, true);
    await Promise.all(this.images);
    if (!content.length) content.push({ type: 'paragraph', attrs: {} });
    return { type: 'doc', content };
  }

  blocks(parent: Element | null, isBody = false): JSONNode[] {
    const out: JSONNode[] = [];
    const kids = children(parent);
    kids.forEach((el, i) => {
      if (el.namespaceURI === NS.w) {
        if (el.localName === 'p') {
          out.push(this.paragraph(el));
          return;
        }
        if (el.localName === 'tbl') {
          out.push(this.table(el));
          return;
        }
        if (el.localName === 'sectPr' && isBody && i === kids.length - 1) return;
        if (el.localName === 'tcPr') return;
      }
      out.push({
        type: 'opaqueBlock',
        attrs: { xml: serializeXml(el), label: label(el) || `[${el.localName}]` },
      });
    });
    return out;
  }

  paragraph(p: Element): JSONNode {
    const pPr = wChild(p, 'pPr');
    const fmt = deriveParagraph(pPr);
    const attrs: Record<string, unknown> = { ...fmt, pPrXml: pPr ? serializeXml(pPr) : null };
    const content = this.inlines(p, null);
    return content.length ? { type: 'paragraph', attrs, content } : { type: 'paragraph', attrs };
  }

  inlines(parent: Element, link: JSONMark | null): JSONNode[] {
    const out: JSONNode[] = [];
    const kids = children(parent);
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i]!;
      if (el.namespaceURI !== NS.w) {
        out.push(opaqueInline(serializeXml(el), label(el), el.localName));
        continue;
      }
      switch (el.localName) {
        case 'pPr':
        case 'proofErr':
          break;
        case 'r': {
          // Complex field: capture begin … end as one opaque unit.
          const fc = wChild(el, 'fldChar');
          if (fc && wAttr(fc, 'fldCharType') === 'begin') {
            const end = this.findFieldEnd(kids, i);
            if (end > i) {
              const parts = kids.slice(i, end + 1);
              let instr = '';
              let result = '';
              let afterSep = false;
              for (const r of parts) {
                for (const c of children(r)) {
                  if (c.localName === 'instrText') instr += c.textContent ?? '';
                  if (c.localName === 'fldChar' && wAttr(c, 'fldCharType') === 'separate')
                    afterSep = true;
                  if (c.localName === 't' && afterSep) result += c.textContent ?? '';
                }
              }
              out.push(
                opaqueInline(
                  parts.map((x) => serializeXml(x)).join(''),
                  result || `{${instr.trim().split(/\s+/)[0] ?? 'FIELD'}}`,
                  'field',
                ),
              );
              i = end;
              break;
            }
          }
          out.push(...this.runContent(el, link));
          break;
        }
        case 'hyperlink': {
          const rid = rAttr(el, 'id');
          const anchor = wAttr(el, 'anchor');
          const href = this.pkg.hyperlinkTarget(rid) ?? (anchor ? `#${anchor}` : '');
          const extra = Array.from(el.attributes)
            .filter((a) => !/(^|:)(id|anchor)$/.test(a.name) && !a.name.startsWith('xmlns'))
            .map((a) => `${a.name}=${a.value}`)
            .join(';');
          out.push(
            ...this.inlines(el, {
              type: 'link',
              attrs: { href, rid, anchor, extra: extra || null },
            }),
          );
          break;
        }
        case 'fldSimple':
          out.push(
            opaqueInline(
              serializeXml(el),
              label(el) || `{${(wAttr(el, 'instr') ?? '').trim()}}`,
              'field',
            ),
          );
          break;
        case 'bookmarkStart':
        case 'bookmarkEnd':
        case 'commentRangeStart':
        case 'commentRangeEnd':
        case 'permStart':
        case 'permEnd':
          out.push(opaqueInline(serializeXml(el), '', 'marker'));
          break;
        default:
          out.push(opaqueInline(serializeXml(el), label(el) || `[${el.localName}]`, el.localName));
      }
    }
    return out;
  }

  findFieldEnd(kids: Element[], start: number): number {
    let depth = 0;
    for (let j = start; j < kids.length; j++) {
      const k = kids[j]!;
      if (k.namespaceURI !== NS.w || k.localName !== 'r') {
        if (k.localName === 'proofErr' || k.localName.startsWith('bookmark')) continue;
        return -1;
      }
      for (const fc of wChildren(k, 'fldChar')) {
        const t = wAttr(fc, 'fldCharType');
        if (t === 'begin') depth++;
        if (t === 'end') {
          depth--;
          if (depth === 0) return j;
        }
      }
    }
    return -1;
  }

  runContent(r: Element, link: JSONMark | null): JSONNode[] {
    const rPr = wChild(r, 'rPr');
    const rPrXml = rPr ? serializeXml(rPr) : null;
    const marks = runMarks(deriveRun(rPr), rPrXml);
    if (link) marks.push(link);
    const withMarks = (n: JSONNode): JSONNode => (marks.length ? { ...n, marks } : n);
    const out: JSONNode[] = [];
    let text = '';
    const flush = () => {
      if (text) out.push(withMarks({ type: 'text', text }));
      text = '';
    };
    for (const c of children(r)) {
      if (c.namespaceURI === NS.w) {
        switch (c.localName) {
          case 'rPr':
          case 'lastRenderedPageBreak':
            continue;
          case 't':
            text += c.textContent ?? '';
            continue;
          case 'noBreakHyphen':
            text += '‑';
            continue;
          case 'softHyphen':
            text += '­';
            continue;
          case 'tab':
            flush();
            out.push(withMarks({ type: 'tab' }));
            continue;
          case 'cr':
            flush();
            out.push(withMarks({ type: 'hardBreak' }));
            continue;
          case 'br': {
            flush();
            const t = wAttr(c, 'type');
            if (t === 'page') out.push({ type: 'pageBreak' });
            else if (!t || t === 'textWrapping') out.push(withMarks({ type: 'hardBreak' }));
            else
              out.push(opaqueInline(`<w:r>${rPrXml ?? ''}${serializeXml(c)}</w:r>`, '', 'break'));
            continue;
          }
          case 'drawing': {
            flush();
            const img = this.image(c, rPrXml);
            out.push(
              img
                ? withMarks(img)
                : opaqueInline(
                    `<w:r>${rPrXml ?? ''}${serializeXml(c)}</w:r>`,
                    '[Shape]',
                    'drawing',
                  ),
            );
            continue;
          }
        }
      }
      flush();
      const lbl = c.localName === 'sym' ? '¤' : label(c) || `[${c.localName}]`;
      out.push(opaqueInline(`<w:r>${rPrXml ?? ''}${serializeXml(c)}</w:r>`, lbl, c.localName));
    }
    flush();
    return out;
  }

  image(drawing: Element, _rPrXml: string | null): JSONNode | null {
    const blip = drawing.getElementsByTagNameNS(NS.a, 'blip')[0];
    const rid = blip ? rAttr(blip, 'embed') : null;
    if (!rid) return null;
    const holder = children(drawing)[0];
    if (!holder) return null;
    const extent = children(holder).find((c) => c.localName === 'extent');
    const cx = num(extent?.getAttribute('cx')) ?? 0;
    const cy = num(extent?.getAttribute('cy')) ?? 0;
    const docPr = children(holder).find((c) => c.localName === 'docPr');
    const node: JSONNode = {
      type: 'image',
      attrs: {
        src: null,
        rid,
        width: emuToPx(cx),
        height: emuToPx(cy),
        alt: docPr?.getAttribute('descr') ?? '',
        rawXml: serializeXml(drawing),
        floating: holder.localName === 'anchor',
      },
    };
    this.images.push(
      this.pkg.imageUrl(rid).then((url) => {
        node.attrs!.src = url;
      }),
    );
    return node;
  }

  table(tbl: Element): JSONNode {
    const fallback = (): JSONNode => ({
      type: 'opaqueBlock',
      attrs: { xml: serializeXml(tbl), label: `[Table] ${label(tbl)}` },
    });
    const tblPr = wChild(tbl, 'tblPr');
    const grid = wChild(tbl, 'tblGrid');
    const gridCols = wChildren(grid, 'gridCol').map((g) => num(wAttr(g, 'w')) ?? 0);
    const rows: JSONNode[] = [];
    // Cells that start a vertical merge, by grid column.
    const openMerges = new Map<number, JSONNode>();
    for (const el of children(tbl)) {
      if (el.namespaceURI !== NS.w) return fallback();
      if (el.localName === 'tblPr' || el.localName === 'tblGrid') continue;
      if (el.localName !== 'tr') return fallback();
      const trPr = wChild(el, 'trPr');
      const tblPrEx = wChild(el, 'tblPrEx');
      const cells: JSONNode[] = [];
      let col = 0;
      for (const c of children(el)) {
        if (c.localName === 'trPr' || c.localName === 'tblPrEx') continue;
        if (c.namespaceURI !== NS.w || c.localName !== 'tc') return fallback();
        const tcPr = wChild(c, 'tcPr');
        const span = num(wAttr(wChild(tcPr, 'gridSpan'), 'val')) ?? 1;
        const vm = wChild(tcPr, 'vMerge');
        const vmVal = vm ? (wAttr(vm, 'val') ?? 'continue') : null;
        if (vmVal === 'continue') {
          const start = openMerges.get(col);
          if (start) {
            start.attrs!.rowspan = (start.attrs!.rowspan as number) + 1;
            col += span;
            continue;
          }
        }
        const widths = gridCols.slice(col, col + span).map((w) => Math.round(twipsToPx(w)));
        const tcW = num(wAttr(wChild(tcPr, 'tcW'), 'w'));
        const tcWType = wAttr(wChild(tcPr, 'tcW'), 'type');
        const colwidth =
          widths.length === span && widths.every((w) => w > 0)
            ? widths
            : tcW && tcWType === 'dxa'
              ? Array.from({ length: span }, () => Math.round(twipsToPx(tcW / span)))
              : null;
        const shd = wChild(tcPr, 'shd');
        const fill = shd ? wAttr(shd, 'fill') : null;
        const cell: JSONNode = {
          type: 'tableCell',
          attrs: {
            colspan: span,
            rowspan: 1,
            colwidth,
            tcPrXml: tcPr ? serializeXml(tcPr) : null,
            background: fill && /^[0-9a-f]{6}$/i.test(fill) ? `#${fill.toLowerCase()}` : null,
          },
          content: this.blocks(c),
        };
        if (!cell.content!.length) cell.content!.push({ type: 'paragraph', attrs: {} });
        if (vmVal === 'restart') openMerges.set(col, cell);
        else for (let k = col; k < col + span; k++) openMerges.delete(k);
        cells.push(cell);
        col += span;
      }
      if (!cells.length) return fallback();
      rows.push({
        type: 'tableRow',
        attrs: {
          trPrXml: trPr ? serializeXml(trPr) : null,
          tblPrExXml: tblPrEx ? serializeXml(tblPrEx) : null,
        },
        content: cells,
      });
    }
    if (!rows.length) return fallback();
    return {
      type: 'table',
      attrs: {
        tblPrXml: tblPr ? serializeXml(tblPr) : null,
        gridXml: grid ? serializeXml(grid) : null,
      },
      content: rows,
    };
  }
}

export function importDocx(pkg: DocxPackage): Promise<JSONNode> {
  return new Importer(pkg).run();
}
