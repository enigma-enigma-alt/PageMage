/**
 * PDF → DOCX. Text is rebuilt as paragraphs (with sizes, bold/italic and
 * heading detection); pages without a text layer (scans) are carried over
 * as page images. Layout fidelity is approximate by nature.
 */
import { exportDocx } from '../docx/exporter';
import type { JSONNode } from '../docx/importer';
import { DocxPackage, bytesToDataUrl, readPageSetup, writePageSetup } from '../docx/package';
import { closePdfJs, getTextRuns, groupBlocks, openPdfJs } from '../pdf/pdfjs';

export interface PdfToDocxResult {
  bytes: Uint8Array;
  scannedPages: number;
}

export async function pdfToDocx(
  pdfBytes: Uint8Array,
  author: string,
  onProgress?: (page: number, total: number) => void,
): Promise<PdfToDocxResult> {
  const pdf = await openPdfJs(pdfBytes);
  const content: JSONNode[] = [];
  let scannedPages = 0;
  let pageW = 612;
  let pageH = 792;
  try {
    // Median font size → body text size.
    const sizes: number[] = [];
    const perPage: Awaited<ReturnType<typeof getTextRuns>>[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const runs = await getTextRuns(page);
      perPage.push(runs);
      runs.forEach((r) => sizes.push(r.fontSize));
    }
    sizes.sort((a, b) => a - b);
    const body = sizes[Math.floor(sizes.length / 2)] ?? 11;

    for (let i = 1; i <= pdf.numPages; i++) {
      onProgress?.(i, pdf.numPages);
      const page = await pdf.getPage(i);
      const vp = page.getViewport({ scale: 1 });
      if (i === 1) {
        pageW = vp.width;
        pageH = vp.height;
      }
      if (i > 1) {
        const last = content[content.length - 1];
        if (last?.type === 'paragraph') (last.content ??= []).push({ type: 'pageBreak' });
        else content.push({ type: 'paragraph', content: [{ type: 'pageBreak' }] });
      }
      const runs = perPage[i - 1] ?? [];
      if (runs.length < 3) {
        // Probably a scan: keep the page as a picture.
        scannedPages++;
        const scale = 1.5;
        const v = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(v.width);
        canvas.height = Math.ceil(v.height);
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: ctx, viewport: v }).promise;
        const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
        if (blob) {
          const url = await bytesToDataUrl(new Uint8Array(await blob.arrayBuffer()), 'image/jpeg');
          const maxW = ((vp.width - 144) * 96) / 72;
          const w = Math.min(maxW, (vp.width * 96) / 72);
          const h = (w * vp.height) / vp.width;
          content.push({
            type: 'paragraph',
            content: [
              {
                type: 'image',
                attrs: { src: url, width: Math.round(w), height: Math.round(h), alt: `Page ${i}` },
              },
            ],
          });
        }
        continue;
      }
      const blocks = groupBlocks(runs).sort((a, b) => b.baseline - a.baseline || a.x - b.x);
      const minX = Math.min(...blocks.map((b) => b.x));
      for (const b of blocks) {
        const ratio = b.fontSize / body;
        const name = b.pdfFontName.toLowerCase();
        const bold = /bold|black|heavy|semibold/.test(name);
        const italic = /italic|oblique/.test(name);
        const styleId =
          ratio >= 1.6
            ? 'Heading1'
            : ratio >= 1.3
              ? 'Heading2'
              : ratio >= 1.15 && bold
                ? 'Heading3'
                : null;
        const marks: JSONNode['marks'] = [];
        if (bold && !styleId) marks.push({ type: 'bold' });
        if (italic) marks.push({ type: 'italic' });
        if (!styleId)
          marks.push({
            type: 'textStyle',
            attrs: {
              fontSize: `${Math.round(b.fontSize * 2) / 2}pt`,
              fontFamily: null,
              color: null,
            },
          });
        const indent = Math.max(0, Math.round((b.x - minX) * 20));
        content.push({
          type: 'paragraph',
          attrs: { styleId, indLeft: indent > 100 ? indent : null, spAfter: 120 },
          content: b.text ? [{ type: 'text', text: b.text, marks }] : undefined,
        });
      }
    }
  } finally {
    await closePdfJs(pdf);
  }
  const pkg = await DocxPackage.blank(author);
  const setup = readPageSetup(pkg.sectPrXml);
  const landscape = pageW > pageH;
  pkg.sectPrXml = writePageSetup(pkg.sectPrXml, {
    ...setup,
    width: Math.round(pageW * 20),
    height: Math.round(pageH * 20),
    orientation: landscape ? 'landscape' : 'portrait',
    marginLeft: 1080,
    marginRight: 1080,
  });
  if (!content.length) content.push({ type: 'paragraph' });
  return { bytes: await exportDocx(pkg, { type: 'doc', content }), scannedPages };
}
