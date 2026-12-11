/** Editor document (ProseMirror JSON) → WordprocessingML body. */
import {
  EMPTY_PARA,
  EMPTY_RUN,
  patchParagraph,
  patchRun,
  type ParaFormat,
  type RunFormat,
} from './formats';
import type { JSONMark, JSONNode } from './importer';
import { dataUrlToBytes, type DocxPackage } from './package';
import {
  NS,
  TBLPR_ORDER,
  TCPR_ORDER,
  cleanXmlText,
  escapeXml,
  parseFragment,
  pxToEmu,
  pxToTwips,
  serializeXml,
  setOrderedChild,
  wChild,
  wEl,
} from './xml';

function mark(marks: JSONMark[] | undefined, type: string): JSONMark | undefined {
  return marks?.find((m) => m.type === type);
}

export function formatFromMarks(marks: JSONMark[] | undefined): RunFormat {
  const ts = mark(marks, 'textStyle')?.attrs ?? {};
  const size = typeof ts.fontSize === 'string' ? parseFloat(ts.fontSize) : null;
  const sizePt =
    size === null || Number.isNaN(size)
      ? null
      : String(ts.fontSize).endsWith('px')
        ? Math.round(size * 0.75 * 2) / 2
        : size;
  return {
    ...EMPTY_RUN,
    bold: !!mark(marks, 'bold'),
    italic: !!mark(marks, 'italic'),
    underline: !!mark(marks, 'underline'),
    strike: !!mark(marks, 'strike'),
    color: (ts.color as string | null | undefined) ? normalizeColor(ts.color as string) : null,
    size: sizePt,
    font:
      (ts.fontFamily as string | null | undefined)?.replace(/["']/g, '').split(',')[0]?.trim() ||
      null,
    highlight: mark(marks, 'highlight')
      ? normalizeColor((mark(marks, 'highlight')!.attrs?.color as string) ?? '#ffff00')
      : null,
    vertAlign: mark(marks, 'superscript')
      ? 'superscript'
      : mark(marks, 'subscript')
        ? 'subscript'
        : null,
  };
}

export function normalizeColor(c: string): string | null {
  const s = c.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s.slice(1).replace(/(.)/g, '$1$1');
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(s);
  if (m)
    return '#' + [m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('');
  return null;
}

function paraFormat(attrs: Record<string, unknown> | undefined): ParaFormat {
  const a = attrs ?? {};
  const n = (k: string) =>
    typeof a[k] === 'number' && Number.isFinite(a[k]) ? (a[k] as number) : null;
  return {
    ...EMPTY_PARA,
    styleId: (a.styleId as string | null) ?? null,
    align: (a.align as ParaFormat['align']) ?? null,
    indLeft: n('indLeft'),
    indRight: n('indRight'),
    indFirst: n('indFirst'),
    spBefore: n('spBefore'),
    spAfter: n('spAfter'),
    line: n('line'),
    numId: (a.numId as string | null) ?? null,
    ilvl: n('ilvl'),
  };
}

export class Exporter {
  private drawingId = 1000;

  constructor(private readonly pkg: DocxPackage) {}

  body(doc: JSONNode): string {
    return (doc.content ?? []).map((b) => this.block(b)).join('');
  }

  block(n: JSONNode): string {
    switch (n.type) {
      case 'paragraph':
        return this.paragraph(n);
      case 'table':
        return this.table(n);
      case 'opaqueBlock':
        return String(n.attrs?.xml ?? '');
      default:
        // Unknown block (should not happen): keep its text.
        return `<w:p>${this.inlines(n.content ?? [])}</w:p>`;
    }
  }

  paragraph(n: JSONNode): string {
    const pPr = patchParagraph((n.attrs?.pPrXml as string | null) ?? null, paraFormat(n.attrs));
    return `<w:p>${pPr ?? ''}${this.inlines(n.content ?? [])}</w:p>`;
  }

  inlines(nodes: JSONNode[]): string {
    let out = '';
    let i = 0;
    while (i < nodes.length) {
      const link = mark(nodes[i]!.marks, 'link');
      if (!link) {
        out += this.inline(nodes[i]!);
        i++;
        continue;
      }
      const href = String(link.attrs?.href ?? '');
      let j = i;
      let inner = '';
      while (
        j < nodes.length &&
        String(mark(nodes[j]!.marks, 'link')?.attrs?.href ?? '\0') === href
      ) {
        inner += this.inline(nodes[j]!);
        j++;
      }
      out += this.hyperlink(link, inner);
      i = j;
    }
    return out;
  }

  hyperlink(link: JSONMark, inner: string): string {
    const href = String(link.attrs?.href ?? '');
    const extra = String(link.attrs?.extra ?? '')
      .split(';')
      .filter(Boolean)
      .map((kv) => {
        const [k, ...v] = kv.split('=');
        return `${k}="${escapeXml(v.join('='))}"`;
      })
      .join(' ');
    if (href.startsWith('#')) {
      return `<w:hyperlink w:anchor="${escapeXml(href.slice(1))}"${extra ? ' ' + extra : ''}>${inner}</w:hyperlink>`;
    }
    if (!href) return inner;
    let rid = (link.attrs?.rid as string | null) ?? null;
    if (!rid || this.pkg.hyperlinkTarget(rid) !== href) rid = this.pkg.addHyperlink(href);
    const hist = extra.includes('w:history') ? '' : ' w:history="1"';
    return `<w:hyperlink r:id="${escapeXml(rid)}"${hist}${extra ? ' ' + extra : ''}>${inner}</w:hyperlink>`;
  }

  rPr(n: JSONNode): string {
    const original = (mark(n.marks, 'runProps')?.attrs?.xml as string | null) ?? null;
    return patchRun(original, formatFromMarks(n.marks)) ?? '';
  }

  inline(n: JSONNode): string {
    switch (n.type) {
      case 'text': {
        const text = cleanXmlText(n.text ?? '');
        if (!text) return '';
        return `<w:r>${this.rPr(n)}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
      }
      case 'tab':
        return `<w:r>${this.rPr(n)}<w:tab/></w:r>`;
      case 'hardBreak':
        return `<w:r>${this.rPr(n)}<w:br/></w:r>`;
      case 'pageBreak':
        return '<w:r><w:br w:type="page"/></w:r>';
      case 'opaqueInline':
        return String(n.attrs?.xml ?? '');
      case 'image':
        return `<w:r>${this.rPr(n)}${this.drawing(n)}</w:r>`;
      default:
        return '';
    }
  }

  drawing(n: JSONNode): string {
    const a = n.attrs ?? {};
    const w = Math.max(1, Math.round(Number(a.width) || 100));
    const h = Math.max(1, Math.round(Number(a.height) || 100));
    const cx = pxToEmu(w);
    const cy = pxToEmu(h);
    const raw = a.rawXml as string | null;
    const rid = a.rid as string | null;
    if (raw && rid) {
      // Reuse the original drawing; update its size if it changed.
      const el = parseFragment(raw);
      for (const tag of ['extent', 'ext']) {
        for (const e of Array.from(el.getElementsByTagName('*'))) {
          if (e.localName !== tag) continue;
          if (tag === 'ext' && e.namespaceURI !== NS.a) continue;
          if (e.getAttribute('cx') !== null) {
            e.setAttribute('cx', String(cx));
            e.setAttribute('cy', String(cy));
          }
        }
      }
      return serializeXml(el);
    }
    const src = String(a.src ?? '');
    const { bytes, mime } = dataUrlToBytes(src);
    const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/gif' ? 'gif' : 'png';
    const newRid = this.pkg.addImage(bytes, ext);
    n.attrs = { ...a, rid: newRid };
    const id = ++this.drawingId;
    const alt = escapeXml(String(a.alt ?? ''));
    return (
      `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
      `<wp:docPr id="${id}" name="Picture ${id}" descr="${alt}"/>` +
      `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
      `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
      `<pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}" descr="${alt}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${newRid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
      `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`
    );
  }

  table(n: JSONNode): string {
    const rows = n.content ?? [];
    // Column count and widths from the first row.
    const firstCells = rows[0]?.content ?? [];
    const colCount = firstCells.reduce((s, c) => s + (Number(c.attrs?.colspan) || 1), 0);
    const widths: (number | null)[] = [];
    for (const c of firstCells) {
      const span = Number(c.attrs?.colspan) || 1;
      const cw = c.attrs?.colwidth as (number | null)[] | null;
      for (let k = 0; k < span; k++) widths.push(cw?.[k] ?? null);
    }
    const twips = widths.map((w) => (w ? pxToTwips(w) : Math.round(9000 / Math.max(1, colCount))));

    let tblPr = (n.attrs?.tblPrXml as string | null) ?? null;
    if (!tblPr) {
      const el = parseFragment('<w:tblPr/>');
      const d = el.ownerDocument;
      setOrderedChild(el, 'tblW', wEl(d, 'tblW', { w: 0, type: 'auto' }), TBLPR_ORDER);
      const borders = wEl(d, 'tblBorders');
      for (const side of ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']) {
        borders.appendChild(wEl(d, side, { val: 'single', sz: 4, space: 0, color: 'auto' }));
      }
      setOrderedChild(el, 'tblBorders', borders, TBLPR_ORDER);
      setOrderedChild(el, 'tblLook', wEl(d, 'tblLook', { val: '04A0' }), TBLPR_ORDER);
      tblPr = serializeXml(el);
    }
    const grid = `<w:tblGrid>${twips.map((t) => `<w:gridCol w:w="${t}"/>`).join('')}</w:tblGrid>`;

    // Occupancy for vertical merges: remaining rows per grid column.
    const carry: { rows: number; span: number; tcPr: string | null }[] = [];
    let xml = `<w:tbl>${tblPr}${grid}`;
    for (const row of rows) {
      let rowXml = '';
      if (row.attrs?.tblPrExXml) rowXml += String(row.attrs.tblPrExXml);
      if (row.attrs?.trPrXml) rowXml += String(row.attrs.trPrXml);
      let col = 0;
      const cells = row.content ?? [];
      let ci = 0;
      const emitContinuation = () => {
        const c = carry[col]!;
        const el = parseFragment(c.tcPr ?? '<w:tcPr/>');
        setOrderedChild(el, 'vMerge', wEl(el.ownerDocument, 'vMerge'), TCPR_ORDER);
        rowXml += `<w:tc>${serializeXml(el)}<w:p/></w:tc>`;
        c.rows -= 1;
        const span = c.span;
        if (c.rows <= 0) for (let k = col; k < col + span; k++) delete carry[k];
        col += span;
      };
      while (ci < cells.length || (carry[col] && carry[col]!.rows > 0)) {
        if (carry[col] && carry[col]!.rows > 0) {
          emitContinuation();
          continue;
        }
        const cell = cells[ci++]!;
        const span = Number(cell.attrs?.colspan) || 1;
        const rowspan = Number(cell.attrs?.rowspan) || 1;
        const cw = cell.attrs?.colwidth as (number | null)[] | null;
        const w = (cw ?? []).reduce<number>((s, v) => s + (v ?? 0), 0);
        const tcPr = this.tcPr(
          cell,
          span,
          rowspan,
          w ? pxToTwips(w) : twips.slice(col, col + span).reduce((s, v) => s + v, 0),
        );
        let inner = (cell.content ?? []).map((b) => this.block(b)).join('');
        const last = cell.content?.[cell.content.length - 1];
        if (!last || last.type !== 'paragraph') inner += '<w:p/>';
        rowXml += `<w:tc>${tcPr}${inner}</w:tc>`;
        if (rowspan > 1) {
          // The continuation cells inherit the starting cell's properties.
          const cont = parseFragment(tcPr);
          setOrderedChild(cont, 'vMerge', null, TCPR_ORDER);
          for (let k = col; k < col + span; k++)
            carry[k] = { rows: rowspan - 1, span, tcPr: serializeXml(cont) };
        }
        col += span;
      }
      xml += `<w:tr>${rowXml}</w:tr>`;
    }
    return xml + '</w:tbl>';
  }

  tcPr(cell: JSONNode, span: number, rowspan: number, widthTwips: number): string {
    const el = parseFragment((cell.attrs?.tcPrXml as string | null) ?? '<w:tcPr/>');
    const d = el.ownerDocument;
    if (widthTwips > 0)
      setOrderedChild(el, 'tcW', wEl(d, 'tcW', { w: widthTwips, type: 'dxa' }), TCPR_ORDER);
    setOrderedChild(
      el,
      'gridSpan',
      span > 1 ? wEl(d, 'gridSpan', { val: span }) : null,
      TCPR_ORDER,
    );
    setOrderedChild(
      el,
      'vMerge',
      rowspan > 1 ? wEl(d, 'vMerge', { val: 'restart' }) : null,
      TCPR_ORDER,
    );
    const bg = cell.attrs?.background as string | null;
    const shd = wChild(el, 'shd');
    const curFill = shd?.getAttributeNS(NS.w, 'fill') ?? shd?.getAttribute('w:fill') ?? null;
    const want = bg ? (normalizeColor(bg)?.slice(1).toUpperCase() ?? null) : null;
    if ((curFill?.toUpperCase() ?? null) !== want && !(curFill === 'auto' && !want)) {
      setOrderedChild(
        el,
        'shd',
        want ? wEl(d, 'shd', { val: 'clear', color: 'auto', fill: want }) : null,
        TCPR_ORDER,
      );
    }
    return serializeXml(el);
  }
}

export async function exportDocx(pkg: DocxPackage, doc: JSONNode): Promise<Uint8Array> {
  const ex = new Exporter(pkg);
  return pkg.save(ex.body(doc));
}
