/**
 * Reads styles.xml (and the theme fonts) into CSS so the editor shows
 * paragraphs roughly as Word would.
 */
import { deriveParagraph, deriveRun } from './formats';
import { NS, num, parseXml, wAttr, wChild, wChildren } from './xml';

export interface StyleInfo {
  id: string;
  name: string;
  type: string;
  basedOn: string | null;
  rPr: Element | null;
  pPr: Element | null;
}

export interface StyleSheet {
  paragraphStyles: { id: string; name: string }[];
  defaultFont: string;
  defaultSize: number;
  css: (scope: string) => string;
  /** Resolved run format for a paragraph style (used by DOCX→PDF export). */
  resolve: (styleId: string | null) => {
    size: number;
    bold: boolean;
    italic: boolean;
    color: string | null;
    font: string;
    spBefore: number;
    spAfter: number;
    align: string | null;
  };
}

export function themeFonts(themeXml: string | null): { major: string; minor: string } {
  const fallback = { major: 'Calibri Light', minor: 'Calibri' };
  if (!themeXml) return fallback;
  try {
    const doc = parseXml(themeXml);
    const get = (tag: string) => {
      const el = doc.getElementsByTagNameNS(NS.a, tag)[0];
      const latin = el?.getElementsByTagNameNS(NS.a, 'latin')[0];
      return latin?.getAttribute('typeface') || null;
    };
    return { major: get('majorFont') ?? fallback.major, minor: get('minorFont') ?? fallback.minor };
  } catch {
    return fallback;
  }
}

function cssString(s: string): string {
  return `"${s.replace(/["\\]/g, '')}"`;
}

export function parseStyles(stylesXml: string | null, themeXml: string | null): StyleSheet {
  const fonts = themeFonts(themeXml);
  const styles = new Map<string, StyleInfo>();
  let defRPr: Element | null = null;
  let defPPr: Element | null = null;
  let defaultParagraphStyle: string | null = null;
  if (stylesXml) {
    const doc = parseXml(stylesXml);
    const root = doc.documentElement;
    const dd = wChild(root, 'docDefaults');
    defRPr = wChild(wChild(dd, 'rPrDefault'), 'rPr');
    defPPr = wChild(wChild(dd, 'pPrDefault'), 'pPr');
    for (const s of wChildren(root, 'style')) {
      const id = wAttr(s, 'styleId');
      if (!id) continue;
      const info: StyleInfo = {
        id,
        name: wAttr(wChild(s, 'name'), 'val') ?? id,
        type: wAttr(s, 'type') ?? 'paragraph',
        basedOn: wAttr(wChild(s, 'basedOn'), 'val'),
        rPr: wChild(s, 'rPr'),
        pPr: wChild(s, 'pPr'),
      };
      styles.set(id, info);
      if (info.type === 'paragraph' && ['1', 'true', 'on'].includes(wAttr(s, 'default') ?? '')) {
        defaultParagraphStyle = id;
      }
    }
  }

  const fontOf = (rPr: Element | null): string | null => {
    const f = wChild(rPr, 'rFonts');
    if (!f) return null;
    const theme = wAttr(f, 'asciiTheme');
    if (theme) return theme.startsWith('major') ? fonts.major : fonts.minor;
    return wAttr(f, 'ascii') ?? wAttr(f, 'hAnsi');
  };

  const defaultFont = fontOf(defRPr) ?? fonts.minor;
  const defaultSize = (num(wAttr(wChild(defRPr, 'sz'), 'val')) ?? 22) / 2;
  const defPara = deriveParagraph(defPPr);

  const chain = (id: string | null): StyleInfo[] => {
    const out: StyleInfo[] = [];
    const seen = new Set<string>();
    let cur = id
      ? styles.get(id)
      : defaultParagraphStyle
        ? styles.get(defaultParagraphStyle)
        : undefined;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      out.unshift(cur);
      cur = cur.basedOn ? styles.get(cur.basedOn) : undefined;
    }
    return out;
  };

  const resolve: StyleSheet['resolve'] = (styleId) => {
    let size = defaultSize;
    let bold = false;
    let italic = false;
    let color: string | null = null;
    let font = defaultFont;
    let spBefore = defPara.spBefore ?? 0;
    let spAfter = defPara.spAfter ?? 0;
    let align: string | null = defPara.align;
    for (const s of chain(styleId)) {
      const r = deriveRun(s.rPr);
      if (r.size !== null) size = r.size;
      if (wChild(s.rPr, 'b')) bold = r.bold;
      if (wChild(s.rPr, 'i')) italic = r.italic;
      if (r.color) color = r.color;
      const f = fontOf(s.rPr);
      if (f) font = f;
      const p = deriveParagraph(s.pPr);
      if (p.spBefore !== null) spBefore = p.spBefore;
      if (p.spAfter !== null) spAfter = p.spAfter;
      if (p.align) align = p.align;
    }
    return { size, bold, italic, color, font, spBefore, spAfter, align };
  };

  const paragraphStyles = [...styles.values()]
    .filter((s) => s.type === 'paragraph')
    .map((s) => ({ id: s.id, name: s.name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const css = (scope: string) => {
    const rules: string[] = [];
    const base = resolve(null);
    rules.push(
      `${scope} .ProseMirror{font-family:${cssString(base.font)},Calibri,sans-serif;font-size:${base.size}pt;}`,
    );
    rules.push(`${scope} .ProseMirror p{margin:${base.spBefore / 20}pt 0 ${base.spAfter / 20}pt;}`);
    for (const s of styles.values()) {
      if (s.type !== 'paragraph') continue;
      const r = resolve(s.id);
      rules.push(
        `${scope} .ProseMirror p[data-style=${cssString(s.id)}]{font-family:${cssString(r.font)},sans-serif;` +
          `font-size:${r.size}pt;font-weight:${r.bold ? 700 : 400};font-style:${r.italic ? 'italic' : 'normal'};` +
          `${r.color ? `color:${r.color};` : ''}margin:${r.spBefore / 20}pt 0 ${r.spAfter / 20}pt;` +
          `${r.align ? `text-align:${r.align};` : ''}}`,
      );
    }
    return rules.join('\n');
  };

  return { paragraphStyles, defaultFont, defaultSize, css, resolve };
}
