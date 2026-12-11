/**
 * Mapping between WordprocessingML property elements (w:rPr, w:pPr) and
 * the editor's formatting attributes.
 *
 * Round-trip strategy: the original property element is kept verbatim. On
 * export, the values derived from it are compared with the editor's
 * current values, and only properties that actually changed are rewritten.
 * Everything PageMage does not understand stays exactly as it was.
 */
import {
  PPR_ORDER,
  RPR_ORDER,
  num,
  onOff,
  parseFragment,
  serializeXml,
  setOrderedChild,
  wAttr,
  wChild,
  wEl,
} from './xml';

export interface RunFormat {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string | null;
  /** Font size in points. */
  size: number | null;
  font: string | null;
  highlight: string | null;
  vertAlign: 'superscript' | 'subscript' | null;
}

export const EMPTY_RUN: RunFormat = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  color: null,
  size: null,
  font: null,
  highlight: null,
  vertAlign: null,
};

/** Word highlight names → CSS colours. */
export const HIGHLIGHTS: Record<string, string> = {
  yellow: '#ffff00',
  green: '#00ff00',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  blue: '#0000ff',
  red: '#ff0000',
  darkBlue: '#000080',
  darkCyan: '#008080',
  darkGreen: '#008000',
  darkMagenta: '#800080',
  darkRed: '#800000',
  darkYellow: '#808000',
  darkGray: '#808080',
  lightGray: '#c0c0c0',
  black: '#000000',
  white: '#ffffff',
};

function nearestHighlight(css: string): string {
  const hex = css.replace('#', '').toLowerCase();
  const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  let best = 'yellow';
  let bestD = Infinity;
  for (const [name, val] of Object.entries(HIGHLIGHTS)) {
    const v = val.replace('#', '');
    const c = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16));
    const d = c.reduce((s, x, i) => s + (x - (rgb[i] ?? 0)) ** 2, 0);
    if (d < bestD) {
      bestD = d;
      best = name;
    }
  }
  return best;
}

export function deriveRun(rPr: Element | null): RunFormat {
  if (!rPr) return { ...EMPTY_RUN };
  const u = wChild(rPr, 'u');
  const uVal = u ? wAttr(u, 'val') : null;
  const color = wAttr(wChild(rPr, 'color'), 'val');
  const sz = num(wAttr(wChild(rPr, 'sz'), 'val'));
  const fonts = wChild(rPr, 'rFonts');
  const hl = wAttr(wChild(rPr, 'highlight'), 'val');
  const shd = wChild(rPr, 'shd');
  const shdFill = shd ? wAttr(shd, 'fill') : null;
  const va = wAttr(wChild(rPr, 'vertAlign'), 'val');
  return {
    bold: onOff(wChild(rPr, 'b')) ?? false,
    italic: onOff(wChild(rPr, 'i')) ?? false,
    underline: !!u && uVal !== 'none',
    strike: (onOff(wChild(rPr, 'strike')) ?? false) || (onOff(wChild(rPr, 'dstrike')) ?? false),
    color: color && color !== 'auto' ? `#${color.toLowerCase()}` : null,
    size: sz !== null ? sz / 2 : null,
    font: fonts ? (wAttr(fonts, 'ascii') ?? wAttr(fonts, 'hAnsi') ?? null) : null,
    highlight:
      hl && hl !== 'none'
        ? (HIGHLIGHTS[hl] ?? null)
        : shdFill && shdFill !== 'auto' && /^[0-9a-f]{6}$/i.test(shdFill)
          ? `#${shdFill.toLowerCase()}`
          : null,
    vertAlign: va === 'superscript' || va === 'subscript' ? va : null,
  };
}

/** Returns serialized w:rPr for `fmt`, starting from `original` (xml or null). */
export function patchRun(original: string | null, fmt: RunFormat): string | null {
  const el = original ? parseFragment(original) : parseFragment('<w:rPr/>');
  const doc = el.ownerDocument;
  const before = deriveRun(original ? el : null);
  const set = (local: string, rep: Element | null) => setOrderedChild(el, local, rep, RPR_ORDER);
  const toggle = (local: string, on: boolean) => set(local, on ? wEl(doc, local) : null);

  if (fmt.bold !== before.bold) {
    toggle('b', fmt.bold);
    toggle('bCs', fmt.bold);
  }
  if (fmt.italic !== before.italic) {
    toggle('i', fmt.italic);
    toggle('iCs', fmt.italic);
  }
  if (fmt.underline !== before.underline)
    set('u', fmt.underline ? wEl(doc, 'u', { val: 'single' }) : null);
  if (fmt.strike !== before.strike) {
    set('dstrike', null);
    toggle('strike', fmt.strike);
  }
  if (fmt.color !== before.color) {
    set(
      'color',
      fmt.color ? wEl(doc, 'color', { val: fmt.color.replace('#', '').toUpperCase() }) : null,
    );
  }
  if (fmt.size !== before.size) {
    const half = fmt.size !== null ? Math.round(fmt.size * 2) : null;
    set('sz', half !== null ? wEl(doc, 'sz', { val: half }) : null);
    set('szCs', half !== null ? wEl(doc, 'szCs', { val: half }) : null);
  }
  if (fmt.font !== before.font) {
    set(
      'rFonts',
      fmt.font
        ? wEl(doc, 'rFonts', { ascii: fmt.font, hAnsi: fmt.font, cs: fmt.font, eastAsia: fmt.font })
        : null,
    );
  }
  if (fmt.highlight !== before.highlight) {
    set('shd', null);
    if (!fmt.highlight) set('highlight', null);
    else {
      const name = Object.entries(HIGHLIGHTS).find(
        ([, v]) => v === fmt.highlight?.toLowerCase(),
      )?.[0];
      if (name) set('highlight', wEl(doc, 'highlight', { val: name }));
      else {
        set('highlight', wEl(doc, 'highlight', { val: nearestHighlight(fmt.highlight) }));
      }
    }
  }
  if (fmt.vertAlign !== before.vertAlign) {
    set('vertAlign', fmt.vertAlign ? wEl(doc, 'vertAlign', { val: fmt.vertAlign }) : null);
  }
  if (!el.firstChild && !original) return null;
  return serializeXml(el);
}

export interface ParaFormat {
  styleId: string | null;
  align: 'left' | 'center' | 'right' | 'justify' | null;
  /** Indents in twips; `first` is negative for a hanging indent. */
  indLeft: number | null;
  indRight: number | null;
  indFirst: number | null;
  spBefore: number | null;
  spAfter: number | null;
  /** Line spacing in 240ths of a line when lineRule is auto. */
  line: number | null;
  numId: string | null;
  ilvl: number | null;
}

export const EMPTY_PARA: ParaFormat = {
  styleId: null,
  align: null,
  indLeft: null,
  indRight: null,
  indFirst: null,
  spBefore: null,
  spAfter: null,
  line: null,
  numId: null,
  ilvl: null,
};

export function deriveParagraph(pPr: Element | null): ParaFormat {
  if (!pPr) return { ...EMPTY_PARA };
  const jc = wAttr(wChild(pPr, 'jc'), 'val');
  const ind = wChild(pPr, 'ind');
  const sp = wChild(pPr, 'spacing');
  const numPr = wChild(pPr, 'numPr');
  const hanging = num(wAttr(ind, 'hanging'));
  const first = num(wAttr(ind, 'firstLine'));
  const lineRule = wAttr(sp, 'lineRule');
  const align =
    jc === 'center'
      ? 'center'
      : jc === 'right' || jc === 'end'
        ? 'right'
        : jc === 'both' || jc === 'distribute'
          ? 'justify'
          : jc === 'left' || jc === 'start'
            ? 'left'
            : null;
  return {
    styleId: wAttr(wChild(pPr, 'pStyle'), 'val'),
    align,
    indLeft: num(wAttr(ind, 'left') ?? wAttr(ind, 'start')),
    indRight: num(wAttr(ind, 'right') ?? wAttr(ind, 'end')),
    indFirst: hanging !== null ? -hanging : first,
    spBefore: num(wAttr(sp, 'before')),
    spAfter: num(wAttr(sp, 'after')),
    line: !lineRule || lineRule === 'auto' ? num(wAttr(sp, 'line')) : null,
    numId: wAttr(wChild(numPr, 'numId'), 'val'),
    ilvl: num(wAttr(wChild(numPr, 'ilvl'), 'val')),
  };
}

export function patchParagraph(original: string | null, fmt: ParaFormat): string | null {
  const el = original ? parseFragment(original) : parseFragment('<w:pPr/>');
  const doc = el.ownerDocument;
  const before = deriveParagraph(original ? el : null);
  const set = (local: string, rep: Element | null) => setOrderedChild(el, local, rep, PPR_ORDER);

  if (fmt.styleId !== before.styleId) {
    set('pStyle', fmt.styleId ? wEl(doc, 'pStyle', { val: fmt.styleId }) : null);
  }
  if (fmt.align !== before.align) {
    const map = { left: 'left', center: 'center', right: 'right', justify: 'both' } as const;
    set('jc', fmt.align ? wEl(doc, 'jc', { val: map[fmt.align] }) : null);
  }
  if (
    fmt.indLeft !== before.indLeft ||
    fmt.indRight !== before.indRight ||
    fmt.indFirst !== before.indFirst
  ) {
    const ind = wChild(el, 'ind') ?? wEl(doc, 'ind');
    const setA = (k: string, v: number | null) => {
      ind.removeAttributeNS(ind.namespaceURI, k);
      ind.removeAttribute(`w:${k}`);
      if (v !== null) ind.setAttributeNS(ind.namespaceURI, `w:${k}`, String(Math.round(v)));
    };
    for (const k of ['start', 'end']) setA(k, null);
    setA('left', fmt.indLeft);
    setA('right', fmt.indRight);
    setA('hanging', fmt.indFirst !== null && fmt.indFirst < 0 ? -fmt.indFirst : null);
    setA('firstLine', fmt.indFirst !== null && fmt.indFirst >= 0 ? fmt.indFirst : null);
    set('ind', ind.attributes.length ? ind : null);
  }
  if (
    fmt.spBefore !== before.spBefore ||
    fmt.spAfter !== before.spAfter ||
    fmt.line !== before.line
  ) {
    const sp = wChild(el, 'spacing') ?? wEl(doc, 'spacing');
    const setA = (k: string, v: number | null) => {
      sp.removeAttributeNS(sp.namespaceURI, k);
      sp.removeAttribute(`w:${k}`);
      if (v !== null) sp.setAttributeNS(sp.namespaceURI, `w:${k}`, String(Math.round(v)));
    };
    setA('before', fmt.spBefore);
    setA('after', fmt.spAfter);
    if (fmt.line !== before.line) {
      setA('line', fmt.line);
      sp.removeAttributeNS(sp.namespaceURI, 'lineRule');
      sp.removeAttribute('w:lineRule');
      if (fmt.line !== null) sp.setAttributeNS(sp.namespaceURI, 'w:lineRule', 'auto');
    }
    set('spacing', sp.attributes.length ? sp : null);
  }
  if (fmt.numId !== before.numId || fmt.ilvl !== before.ilvl) {
    if (fmt.numId === null) set('numPr', null);
    else {
      const np = wEl(doc, 'numPr');
      np.appendChild(wEl(doc, 'ilvl', { val: fmt.ilvl ?? 0 }));
      np.appendChild(wEl(doc, 'numId', { val: fmt.numId }));
      set('numPr', np);
    }
  }
  if (!el.firstChild && !original) return null;
  return serializeXml(el);
}
