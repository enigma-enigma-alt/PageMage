/** Small helpers for working with WordprocessingML through the DOM. */

export const NS = {
  w: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
  rel: 'http://schemas.openxmlformats.org/package/2006/relationships',
  ct: 'http://schemas.openxmlformats.org/package/2006/content-types',
  mc: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
  cp: 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
  dc: 'http://purl.org/dc/elements/1.1/',
} as const;

export const REL = {
  image: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
  hyperlink: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
  numbering: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering',
  header: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header',
  footer: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer',
  styles: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles',
  officeDocument:
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
} as const;

export function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const err = doc.getElementsByTagName('parsererror')[0];
  if (err)
    throw new Error('The document contains invalid XML: ' + (err.textContent ?? '').slice(0, 200));
  return doc;
}

const XMLNS = 'http://www.w3.org/2000/xmlns/';

/**
 * Serializes a node. For elements, the namespace prefixes used inside the
 * subtree are declared on its root so that serializers keep the original
 * prefixes (some would otherwise invent `ns1:`-style prefixes).
 */
export function serializeXml(node: Node): string {
  if (node.nodeType !== 1 || (node as Element).ownerDocument.documentElement === node) {
    return new XMLSerializer().serializeToString(node);
  }
  const el = (node as Element).cloneNode(true) as Element;
  const used = new Map<string, string>();
  const note = (prefix: string | null, uri: string | null) => {
    if (prefix && uri && prefix !== 'xml' && prefix !== 'xmlns' && !used.has(prefix))
      used.set(prefix, uri);
  };
  const walk = (e: Element) => {
    note(e.prefix, e.namespaceURI);
    for (const a of Array.from(e.attributes)) note(a.prefix, a.namespaceURI);
    for (let c = e.firstElementChild; c; c = c.nextElementSibling) walk(c);
  };
  walk(el);
  for (const [prefix, uri] of used) {
    if (!el.hasAttributeNS(XMLNS, prefix)) el.setAttributeNS(XMLNS, `xmlns:${prefix}`, uri);
  }
  return new XMLSerializer().serializeToString(el);
}

export function xmlDeclaration(body: string): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' + body;
}

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Strips characters that are illegal in XML 1.0. */
export function cleanXmlText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');
}

export function isW(node: Node | null | undefined, local?: string): node is Element {
  return (
    !!node &&
    node.nodeType === 1 &&
    (node as Element).namespaceURI === NS.w &&
    (local === undefined || (node as Element).localName === local)
  );
}

export function children(el: Element | null | undefined): Element[] {
  if (!el) return [];
  const out: Element[] = [];
  for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) out.push(n as Element);
  return out;
}

export function wChild(el: Element | null | undefined, local: string): Element | null {
  if (!el) return null;
  for (let n = el.firstChild; n; n = n.nextSibling) if (isW(n, local)) return n;
  return null;
}

export function wChildren(el: Element | null | undefined, local: string): Element[] {
  return children(el).filter((c) => isW(c, local));
}

export function wAttr(el: Element | null | undefined, local: string): string | null {
  if (!el) return null;
  return el.getAttributeNS(NS.w, local) ?? el.getAttribute(`w:${local}`);
}

export function rAttr(el: Element | null | undefined, local: string): string | null {
  if (!el) return null;
  return el.getAttributeNS(NS.r, local) ?? el.getAttribute(`r:${local}`);
}

/** OOXML on/off properties: present with no val, or val true/1/on. */
export function onOff(el: Element | null): boolean | null {
  if (!el) return null;
  const v = wAttr(el, 'val');
  if (v === null || v === '') return true;
  return !['0', 'false', 'off', 'none'].includes(v.toLowerCase());
}

export function num(v: string | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Creates a `w:` element in `doc`. */
export function wEl(
  doc: Document,
  local: string,
  attrs: Record<string, string | number> = {},
): Element {
  const el = doc.createElementNS(NS.w, `w:${local}`);
  for (const [k, v] of Object.entries(attrs)) el.setAttributeNS(NS.w, `w:${k}`, String(v));
  return el;
}

/**
 * Replaces (or removes, when `replacement` is null) the child named `local`
 * and inserts the replacement at the position the schema requires.
 */
export function setOrderedChild(
  parent: Element,
  local: string,
  replacement: Element | null,
  order: readonly string[],
): void {
  for (const c of wChildren(parent, local)) parent.removeChild(c);
  if (!replacement) return;
  const idx = order.indexOf(local);
  let before: Element | null = null;
  if (idx >= 0) {
    for (const c of children(parent)) {
      const ci = order.indexOf(c.localName);
      if (c.namespaceURI === NS.w && ci > idx) {
        before = c;
        break;
      }
    }
  }
  parent.insertBefore(replacement, before);
}

export const RPR_ORDER = [
  'rStyle',
  'rFonts',
  'b',
  'bCs',
  'i',
  'iCs',
  'caps',
  'smallCaps',
  'strike',
  'dstrike',
  'outline',
  'shadow',
  'emboss',
  'imprint',
  'noProof',
  'snapToGrid',
  'vanish',
  'webHidden',
  'color',
  'spacing',
  'w',
  'kern',
  'position',
  'sz',
  'szCs',
  'highlight',
  'u',
  'effect',
  'bdr',
  'shd',
  'fitText',
  'vertAlign',
  'rtl',
  'cs',
  'em',
  'lang',
  'eastAsianLayout',
  'specVanish',
  'oMath',
] as const;

export const PPR_ORDER = [
  'pStyle',
  'keepNext',
  'keepLines',
  'pageBreakBefore',
  'framePr',
  'widowControl',
  'numPr',
  'suppressLineNumbers',
  'pBdr',
  'shd',
  'tabs',
  'suppressAutoHyphens',
  'kinsoku',
  'wordWrap',
  'overflowPunct',
  'topLinePunct',
  'autoSpaceDE',
  'autoSpaceDN',
  'bidi',
  'adjustRightInd',
  'snapToGrid',
  'spacing',
  'ind',
  'contextualSpacing',
  'mirrorIndents',
  'suppressOverlap',
  'jc',
  'textDirection',
  'textAlignment',
  'textboxTightWrap',
  'outlineLvl',
  'divId',
  'cnfStyle',
  'rPr',
  'sectPr',
  'pPrChange',
] as const;

export const TCPR_ORDER = [
  'cnfStyle',
  'tcW',
  'gridSpan',
  'hMerge',
  'vMerge',
  'tcBorders',
  'shd',
  'noWrap',
  'tcMar',
  'textDirection',
  'tcFitText',
  'vAlign',
  'hideMark',
  'headers',
  'cellIns',
  'cellDel',
  'cellMerge',
  'tcPrChange',
] as const;

export const TBLPR_ORDER = [
  'tblStyle',
  'tblpPr',
  'tblOverlap',
  'bidiVisual',
  'tblStyleRowBandSize',
  'tblStyleColBandSize',
  'tblW',
  'jc',
  'tblCellSpacing',
  'tblInd',
  'tblBorders',
  'shd',
  'tblLayout',
  'tblCellMar',
  'tblLook',
  'tblCaption',
  'tblDescription',
  'tblPrChange',
] as const;

export const SECTPR_ORDER = [
  'headerReference',
  'footerReference',
  'footnotePr',
  'endnotePr',
  'type',
  'pgSz',
  'pgMar',
  'paperSrc',
  'pgBorders',
  'lnNumType',
  'pgNumType',
  'cols',
  'formProt',
  'vAlign',
  'noEndnote',
  'titlePg',
  'textDirection',
  'bidi',
  'rtlGutter',
  'docGrid',
  'printerSettings',
  'sectPrChange',
] as const;

/** Parses a fragment that may use the usual WordprocessingML prefixes. */
export function parseFragment(xml: string): Element {
  const wrapped =
    `<root xmlns:w="${NS.w}" xmlns:r="${NS.r}" xmlns:wp="${NS.wp}" xmlns:a="${NS.a}" ` +
    `xmlns:pic="${NS.pic}" xmlns:mc="${NS.mc}">${xml}</root>`;
  const doc = parseXml(wrapped);
  const el = children(doc.documentElement)[0];
  if (!el) throw new Error('empty fragment');
  return el;
}

export function emuToPx(emu: number): number {
  return Math.round(emu / 9525);
}

export function pxToEmu(px: number): number {
  return Math.round(px * 9525);
}

export function twipsToPx(tw: number): number {
  return tw / 15;
}

export function pxToTwips(px: number): number {
  return Math.round(px * 15);
}
