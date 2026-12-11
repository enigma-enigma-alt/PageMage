/**
 * Local OCR with Tesseract (English). Recognised words are written as an
 * invisible text layer so scanned pages become searchable and selectable.
 * The worker, WASM core and language data are bundled; nothing is fetched
 * from outside the app.
 */
import {
  PDFName,
  StandardFonts,
  TextRenderingMode,
  beginText,
  endText,
  popGraphicsState,
  pushGraphicsState,
  setCharacterSqueeze,
  setFontAndSize,
  setTextMatrix,
  setTextRenderingMode,
  showText,
} from 'pdf-lib';
import type { PDFDocumentProxy } from './pdfjs';
import { loadPdf, sanitizeForFont } from './ops';

export interface OcrWord {
  text: string;
  /** Baseline start and end, and height, in PDF user space. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  height: number;
}

export interface OcrProgress {
  page: number;
  pageCount: number;
  status: string;
  progress: number;
}

const OCR_SCALE = 2.5;

export async function recognizePages(
  pdf: PDFDocumentProxy,
  pages: number[],
  onProgress: (p: OcrProgress) => void,
  signal: { cancelled: boolean },
): Promise<Map<number, OcrWord[]>> {
  const { createWorker } = await import('tesseract.js');
  let current = 0;
  const base = new URL('tesseract/', document.baseURI).href;
  const worker = await createWorker('eng', 1, {
    workerPath: `${base}worker.min.js`,
    corePath: `${base}core`,
    langPath: `${base}lang`,
    gzip: true,
    workerBlobURL: false,
    cacheMethod: 'none',
    logger: (m: { status: string; progress: number }) =>
      onProgress({
        page: pages[current] ?? 0,
        pageCount: pages.length,
        status: m.status,
        progress: m.progress,
      }),
  });
  const out = new Map<number, OcrWord[]>();
  try {
    for (let i = 0; i < pages.length; i++) {
      if (signal.cancelled) break;
      current = i;
      const pageIndex = pages[i]!;
      const page = await pdf.getPage(pageIndex + 1);
      const viewport = page.getViewport({ scale: OCR_SCALE });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
      const words: OcrWord[] = [];
      for (const block of data.blocks ?? []) {
        for (const para of block.paragraphs) {
          for (const line of para.lines) {
            for (const w of line.words) {
              const text = w.text.trim();
              if (!text || w.confidence < 30) continue;
              const [ax, ay] = viewport.convertToPdfPoint(w.bbox.x0, w.bbox.y1) as [number, number];
              const [bx, by] = viewport.convertToPdfPoint(w.bbox.x1, w.bbox.y1) as [number, number];
              const [, ty] = viewport.convertToPdfPoint(w.bbox.x0, w.bbox.y0) as [number, number];
              const [tx2] = viewport.convertToPdfPoint(w.bbox.x0, w.bbox.y0) as [number, number];
              words.push({
                text,
                x0: ax,
                y0: ay,
                x1: bx,
                y1: by,
                height: Math.max(1, Math.hypot(tx2 - ax, ty - ay)),
              });
            }
          }
        }
      }
      out.set(pageIndex, words);
      canvas.width = canvas.height = 0;
    }
  } finally {
    await worker.terminate();
  }
  return out;
}

/** Adds an invisible, searchable text layer. */
export async function addTextLayer(
  bytes: Uint8Array,
  words: Map<number, OcrWord[]>,
): Promise<Uint8Array> {
  const doc = await loadPdf(bytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const [pageIndex, list] of words) {
    if (!list.length) continue;
    const page = doc.getPage(pageIndex);
    const key = page.node.newFontDictionary('PmOcr', font.ref);
    const ops = [
      pushGraphicsState(),
      beginText(),
      setTextRenderingMode(TextRenderingMode.Invisible),
    ];
    for (const w of list) {
      const text = sanitizeForFont(w.text, font);
      const size = w.height * 0.85;
      const len = Math.hypot(w.x1 - w.x0, w.y1 - w.y0);
      const natural = font.widthOfTextAtSize(text, size);
      if (natural <= 0 || len <= 0) continue;
      const angle = Math.atan2(w.y1 - w.y0, w.x1 - w.x0);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      ops.push(
        setFontAndSize(key, size),
        setCharacterSqueeze(Math.max(1, Math.min(1000, (len / natural) * 100))),
        setTextMatrix(cos, sin, -sin, cos, w.x0, w.y0),
        showText(font.encodeText(text)),
      );
    }
    ops.push(endText(), popGraphicsState());
    page.pushOperators(...ops);
  }
  doc.catalog.delete(PDFName.of('PmOcrMarker'));
  return doc.save({ useObjectStreams: true });
}
