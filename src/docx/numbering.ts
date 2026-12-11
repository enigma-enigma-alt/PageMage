/** Reading and extending numbering.xml (bullets and numbered lists). */
import { NS, num, parseXml, wAttr, wChild, wChildren, wEl } from './xml';

export interface LevelDef {
  fmt: string;
  text: string;
  start: number;
  indLeft: number | null;
  hanging: number | null;
}

export class Numbering {
  /** numId → level definitions. */
  private readonly levels = new Map<string, LevelDef[]>();
  doc: Document;
  modified = false;

  constructor(xml: string | null) {
    this.doc = parseXml(xml ?? `<w:numbering xmlns:w="${NS.w}" xmlns:r="${NS.r}"></w:numbering>`);
    this.reindex();
  }

  private reindex(): void {
    this.levels.clear();
    const root = this.doc.documentElement;
    const abstract = new Map<string, LevelDef[]>();
    for (const an of wChildren(root, 'abstractNum')) {
      const id = wAttr(an, 'abstractNumId');
      if (id === null) continue;
      abstract.set(id, parseLevels(an));
    }
    for (const n of wChildren(root, 'num')) {
      const id = wAttr(n, 'numId');
      const absId = wAttr(wChild(n, 'abstractNumId'), 'val');
      if (id === null || absId === null) continue;
      const lv = (abstract.get(absId) ?? []).map((l) => ({ ...l }));
      for (const ov of wChildren(n, 'lvlOverride')) {
        const ilvl = num(wAttr(ov, 'ilvl')) ?? 0;
        const so = num(wAttr(wChild(ov, 'startOverride'), 'val'));
        const lvlEl = wChild(ov, 'lvl');
        if (lvlEl) lv[ilvl] = parseLevel(lvlEl);
        else if (so !== null && lv[ilvl]) lv[ilvl] = { ...lv[ilvl], start: so };
      }
      this.levels.set(id, lv);
    }
  }

  level(numId: string | null, ilvl: number | null): LevelDef | null {
    if (!numId || numId === '0') return null;
    const l = this.levels.get(numId);
    return l?.[ilvl ?? 0] ?? l?.[0] ?? null;
  }

  isBullet(numId: string | null): boolean {
    return this.level(numId, 0)?.fmt === 'bullet';
  }

  /** Finds or creates a list definition of the given kind; returns its numId. */
  ensure(kind: 'bullet' | 'decimal'): string {
    for (const [id, lv] of this.levels) {
      if (lv[0]?.fmt === kind && (kind === 'decimal' ? lv[0].text === '%1.' : true)) return id;
    }
    const root = this.doc.documentElement;
    const absIds = wChildren(root, 'abstractNum').map((a) => num(wAttr(a, 'abstractNumId')) ?? 0);
    const numIds = wChildren(root, 'num').map((a) => num(wAttr(a, 'numId')) ?? 0);
    const absId = String(Math.max(-1, ...absIds) + 1);
    const numId = String(Math.max(0, ...numIds) + 1);
    const an = wEl(this.doc, 'abstractNum', { abstractNumId: absId });
    an.appendChild(wEl(this.doc, 'multiLevelType', { val: 'hybridMultilevel' }));
    const bullets = ['•', '◦', '▪'];
    const fmts = ['decimal', 'lowerLetter', 'lowerRoman'];
    for (let i = 0; i < 9; i++) {
      const lvl = wEl(this.doc, 'lvl', { ilvl: i });
      lvl.appendChild(wEl(this.doc, 'start', { val: 1 }));
      lvl.appendChild(
        wEl(this.doc, 'numFmt', { val: kind === 'bullet' ? 'bullet' : fmts[i % 3]! }),
      );
      lvl.appendChild(
        wEl(this.doc, 'lvlText', { val: kind === 'bullet' ? bullets[i % 3]! : `%${i + 1}.` }),
      );
      lvl.appendChild(wEl(this.doc, 'lvlJc', { val: 'left' }));
      const ppr = wEl(this.doc, 'pPr');
      ppr.appendChild(wEl(this.doc, 'ind', { left: 720 * (i + 1), hanging: 360 }));
      lvl.appendChild(ppr);
      an.appendChild(lvl);
    }
    // abstractNum elements must precede num elements.
    const firstNum = wChild(root, 'num');
    root.insertBefore(an, firstNum);
    const n = wEl(this.doc, 'num', { numId });
    n.appendChild(wEl(this.doc, 'abstractNumId', { val: absId }));
    root.appendChild(n);
    this.modified = true;
    this.reindex();
    return numId;
  }
}

function parseLevel(lvl: Element): LevelDef {
  const ind = wChild(wChild(lvl, 'pPr'), 'ind');
  return {
    fmt: wAttr(wChild(lvl, 'numFmt'), 'val') ?? 'decimal',
    text: wAttr(wChild(lvl, 'lvlText'), 'val') ?? '',
    start: num(wAttr(wChild(lvl, 'start'), 'val')) ?? 1,
    indLeft: num(wAttr(ind, 'left') ?? wAttr(ind, 'start')),
    hanging: num(wAttr(ind, 'hanging')),
  };
}

function parseLevels(an: Element): LevelDef[] {
  const out: LevelDef[] = [];
  for (const lvl of wChildren(an, 'lvl')) {
    out[num(wAttr(lvl, 'ilvl')) ?? out.length] = parseLevel(lvl);
  }
  return out;
}

const ROMAN: [number, string][] = [
  [1000, 'm'],
  [900, 'cm'],
  [500, 'd'],
  [400, 'cd'],
  [100, 'c'],
  [90, 'xc'],
  [50, 'l'],
  [40, 'xl'],
  [10, 'x'],
  [9, 'ix'],
  [5, 'v'],
  [4, 'iv'],
  [1, 'i'],
];

export function formatNumber(n: number, fmt: string): string {
  switch (fmt) {
    case 'lowerLetter':
    case 'upperLetter': {
      let s = '';
      let v = n;
      while (v > 0) {
        v -= 1;
        s = String.fromCharCode(97 + (v % 26)) + s;
        v = Math.floor(v / 26);
      }
      return fmt === 'upperLetter' ? s.toUpperCase() : s;
    }
    case 'lowerRoman':
    case 'upperRoman': {
      let s = '';
      let v = n;
      for (const [k, r] of ROMAN) {
        while (v >= k) {
          s += r;
          v -= k;
        }
      }
      return fmt === 'upperRoman' ? s.toUpperCase() : s;
    }
    case 'decimalZero':
      return n < 10 ? `0${n}` : String(n);
    case 'none':
      return '';
    default:
      return String(n);
  }
}

/** Symbol-font bullet characters do not render in normal fonts; map them. */
export function displayBullet(text: string, ilvl: number): string {
  const t = text.trim();
  if (!t || /[-]/.test(t) || t === 'o' || t === '§') {
    return ['•', '◦', '▪'][ilvl % 3]!;
  }
  return t;
}

/** Computes list labels for a sequence of (numId, ilvl) paragraphs. */
export class ListCounter {
  private counters = new Map<string, number[]>();

  constructor(private readonly numbering: Numbering) {}

  next(numId: string | null, ilvl: number | null): string | null {
    const lv = this.numbering.level(numId, ilvl);
    if (!lv || !numId) return null;
    const level = ilvl ?? 0;
    if (lv.fmt === 'bullet') return displayBullet(lv.text, level);
    const c = this.counters.get(numId) ?? [];
    for (let i = 0; i <= level; i++) {
      if (c[i] === undefined) c[i] = (this.numbering.level(numId, i)?.start ?? 1) - 1;
    }
    c[level] = (c[level] ?? 0) + 1;
    c.length = level + 1;
    this.counters.set(numId, c);
    return lv.text.replace(/%(\d)/g, (_, d: string) => {
      const i = Number(d) - 1;
      const f = this.numbering.level(numId, i)?.fmt ?? 'decimal';
      return formatNumber(c[i] ?? 1, f);
    });
  }
}
