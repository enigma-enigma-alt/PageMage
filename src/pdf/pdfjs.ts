/**
 * PDF.js integration: parsing runs in a dedicated web worker; pages are
 * rendered on demand (only those near the viewport) with cancellation.
 */
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type { PDFDocumentProxy, PDFPageProxy };

export class PasswordRequiredError extends Error {
  constructor(public readonly incorrect: boolean) {
    super(incorrect ? 'The password is incorrect.' : 'This PDF is password protected.');
  }
}

export async function openPdfJs(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  // PDF.js transfers the buffer to its worker, so give it a copy.
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    enableXfa: false,
    // Offline: never fetch fonts/CMaps from anywhere; use built-in fallbacks.
    useSystemFonts: true,
    disableFontFace: false,
    stopAtErrors: false,
  });
  try {
    return await task.promise;
  } catch (e) {
    const err = e as { name?: string; code?: number };
    if (err?.name === 'PasswordException') {
      throw new PasswordRequiredError(err.code === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
    }
    throw e;
  }
}

/** Releases a document and its worker resources. */
export function closePdfJs(doc: PDFDocumentProxy | null | undefined): Promise<void> {
  return doc ? doc.loadingTask.destroy().catch(() => {}) : Promise.resolve();
}

export interface TextRun {
  str: string;
  /** Baseline origin in PDF user space. */
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontName: string;
  /** Font name as stored in the PDF (e.g. ABCDEF+Arial-BoldMT), if known. */
  pdfFontName: string;
  angle: number;
}

/** Extracts positioned text runs from a page. */
export async function getTextRuns(page: PDFPageProxy): Promise<TextRun[]> {
  const tc = await page.getTextContent();
  const runs: TextRun[] = [];
  for (const item of tc.items) {
    if (!('str' in item) || !item.str) continue;
    const [a, b, , , e, f] = item.transform as number[];
    const fontSize = Math.hypot(a ?? 0, b ?? 0) || item.height;
    let pdfFontName = item.fontName;
    try {
      const fontObj = page.commonObjs.has(item.fontName)
        ? (page.commonObjs.get(item.fontName) as { name?: string } | undefined)
        : undefined;
      if (fontObj?.name) pdfFontName = fontObj.name;
    } catch {
      /* font not loaded yet */
    }
    runs.push({
      str: item.str,
      x: e ?? 0,
      y: f ?? 0,
      width: item.width,
      height: item.height || fontSize,
      fontSize,
      fontName: tc.styles[item.fontName]?.fontFamily ?? 'sans-serif',
      pdfFontName,
      angle: (Math.atan2(b ?? 0, a ?? 1) * 180) / Math.PI,
    });
  }
  return runs;
}

export interface TextBlock {
  runs: TextRun[];
  text: string;
  x: number;
  /** Baseline of the first line. */
  baseline: number;
  width: number;
  lineHeight: number;
  fontSize: number;
  pdfFontName: string;
  angle: number;
  /** Bounds in PDF space. */
  rect: { x0: number; y0: number; x1: number; y1: number };
}

/**
 * Groups runs into editable blocks: runs on the same line are joined, and
 * consecutive lines with the same font size, left edge and regular spacing
 * form one paragraph that can be reflowed.
 */
export function groupBlocks(runs: TextRun[]): TextBlock[] {
  const upright = runs.filter((r) => Math.abs(r.angle) < 0.5);
  const others = runs.filter((r) => Math.abs(r.angle) >= 0.5);
  // 1. Lines.
  const sorted = [...upright].sort((p, q) => q.y - p.y || p.x - q.x);
  const lines: TextRun[][] = [];
  for (const r of sorted) {
    const line = lines.find(
      (l) =>
        Math.abs(l[0]!.y - r.y) < r.fontSize * 0.3 && Math.abs(l[0]!.fontSize - r.fontSize) < 0.5,
    );
    if (line) {
      const last = line[line.length - 1]!;
      const gap = r.x - (last.x + last.width);
      if (gap < r.fontSize * 1.5 && gap > -r.fontSize) {
        line.push(r);
        continue;
      }
    }
    lines.push([r]);
  }
  for (const l of lines) l.sort((p, q) => p.x - q.x);
  // 2. Paragraphs.
  const blocks: TextRun[][][] = [];
  const ordered = [...lines].sort((p, q) => q[0]!.y - p[0]!.y || p[0]!.x - q[0]!.x);
  for (const line of ordered) {
    const first = line[0]!;
    const para = blocks.find((b) => {
      const prev = b[b.length - 1]!;
      const pf = prev[0]!;
      const dy = pf.y - first.y;
      const lh = b.length > 1 ? b[0]![0]!.y - b[1]![0]!.y : dy;
      return (
        Math.abs(pf.fontSize - first.fontSize) < 0.5 &&
        Math.abs(pf.x - first.x) < first.fontSize * 0.6 &&
        dy > first.fontSize * 0.9 &&
        dy < first.fontSize * 1.9 &&
        Math.abs(dy - lh) < first.fontSize * 0.25
      );
    });
    if (para) para.push(line);
    else blocks.push([line]);
  }
  const lineText = (l: TextRun[]) => {
    let s = '';
    l.forEach((r, i) => {
      if (i > 0) {
        const prev = l[i - 1]!;
        const gap = r.x - (prev.x + prev.width);
        if (gap > r.fontSize * 0.15 && !s.endsWith(' ') && !r.str.startsWith(' ')) s += ' ';
      }
      s += r.str;
    });
    return s;
  };
  const toBlock = (lineGroup: TextRun[][]): TextBlock => {
    const all = lineGroup.flat();
    const first = lineGroup[0]![0]!;
    const x0 = Math.min(...all.map((r) => r.x));
    const x1 = Math.max(...all.map((r) => r.x + r.width));
    const y1 = Math.max(...all.map((r) => r.y + r.fontSize * 0.9));
    const y0 = Math.min(...all.map((r) => r.y - r.fontSize * 0.25));
    const lineHeight =
      lineGroup.length > 1 ? lineGroup[0]![0]!.y - lineGroup[1]![0]!.y : first.fontSize * 1.2;
    return {
      runs: all,
      text: lineGroup
        .map(lineText)
        .join(lineGroup.length > 1 ? ' ' : '\n')
        .replace(/\s+/g, ' ')
        .trim(),
      x: x0,
      baseline: first.y,
      width: x1 - x0,
      lineHeight,
      fontSize: first.fontSize,
      pdfFontName: first.pdfFontName,
      angle: 0,
      rect: { x0, y0, x1, y1 },
    };
  };
  const result = blocks.map(toBlock);
  for (const r of others) {
    const rad = (r.angle * Math.PI) / 180;
    const ex = r.x + Math.cos(rad) * r.width;
    const ey = r.y + Math.sin(rad) * r.width;
    result.push({
      runs: [r],
      text: r.str,
      x: r.x,
      baseline: r.y,
      width: r.width,
      lineHeight: r.fontSize * 1.2,
      fontSize: r.fontSize,
      pdfFontName: r.pdfFontName,
      angle: r.angle,
      rect: {
        x0: Math.min(r.x, ex) - r.fontSize,
        y0: Math.min(r.y, ey) - r.fontSize,
        x1: Math.max(r.x, ex) + r.fontSize,
        y1: Math.max(r.y, ey) + r.fontSize,
      },
    });
  }
  return result;
}
