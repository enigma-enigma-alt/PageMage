import { describe, expect, it, vi } from 'vitest';
import { PDFDocument, PDFRawStream, decodePDFRawStream, PDFArray } from 'pdf-lib';

vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, PasswordResponses: {} }));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '' }));

import { addTextLayer } from './ocr';

async function pageContent(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(0);
  const contents = page.node.Contents();
  const streams =
    contents instanceof PDFArray
      ? contents.asArray().map((r) => doc.context.lookup(r))
      : [contents];
  let out = '';
  for (const s of streams) {
    if (s instanceof PDFRawStream)
      out += new TextDecoder('latin1').decode(decodePDFRawStream(s).decode());
  }
  return out;
}

describe('OCR text layer', () => {
  it('writes invisible, positioned text', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 300]);
    const bytes = await doc.save();
    const out = await addTextLayer(
      bytes,
      new Map([[0, [{ text: 'Scanned', x0: 20, y0: 200, x1: 120, y1: 200, height: 14 }]]]),
    );
    const content = await pageContent(out);
    expect(content).toContain('3 Tr');
    expect(content).toMatch(/1 0 -?0 1 20 200 Tm/);
    expect(content).toContain('Tz');
    // "Scanned" hex-encoded in WinAnsi.
    expect(content.toLowerCase()).toContain('5363616e6e6564');
  });
});
