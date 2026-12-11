import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  deletePages,
  exportPdf,
  extractPages,
  guessStandardFamily,
  insertBlankPage,
  insertPdfPages,
  isWinAnsi,
  mergePdfs,
  moveBefore,
  moveOrder,
  parseRanges,
  readFormFields,
  reorderPages,
  rotatePages,
  splitPdf,
  wrapText,
} from './ops';
import { addItem, createModel, newId } from './model';

async function makePdf(pages: string[], withForm = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const label of pages) {
    const p = doc.addPage([300, 400]);
    p.drawText(label, { x: 20, y: 350, size: 14, font });
  }
  if (withForm) {
    const form = doc.getForm();
    form
      .createTextField('name')
      .addToPage(doc.getPage(0), { x: 20, y: 200, width: 150, height: 20 });
    form
      .createCheckBox('agree')
      .addToPage(doc.getPage(0), { x: 20, y: 160, width: 14, height: 14 });
  }
  return doc.save();
}

async function labels(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => Math.round(p.getWidth()));
}

describe('page operations', () => {
  it('rotates, deletes and reorders pages', async () => {
    const pdf = await makePdf(['A', 'B', 'C']);
    const rotated = await PDFDocument.load(await rotatePages(pdf, [1], 90));
    expect(rotated.getPage(1).getRotation().angle).toBe(90);
    expect(rotated.getPage(0).getRotation().angle).toBe(0);

    const deleted = await deletePages(pdf, [0, 2]);
    expect((await PDFDocument.load(deleted)).getPageCount()).toBe(1);
    await expect(deletePages(pdf, [0, 1, 2])).rejects.toThrow(/at least one/);

    // Give pages distinct sizes so the order can be checked.
    const doc = await PDFDocument.create();
    [100, 200, 300].forEach((w) => doc.addPage([w, 100]));
    const sized = await doc.save();
    expect(await labels(await reorderPages(sized, [2, 0, 1]))).toEqual([300, 100, 200]);
    await expect(reorderPages(sized, [0, 0, 1])).rejects.toThrow();
  });

  it('computes move orders', () => {
    expect(moveOrder(5, [0], 3)).toEqual([1, 2, 3, 0, 4]);
    expect(moveOrder(5, [3, 4], 0)).toEqual([3, 4, 0, 1, 2]);
    expect(moveBefore(5, [0], 3)).toEqual([1, 2, 0, 3, 4]);
    expect(moveBefore(5, [4], 0)).toEqual([4, 0, 1, 2, 3]);
    expect(moveBefore(3, [0, 1], 3)).toEqual([2, 0, 1]);
  });

  it('inserts, extracts, splits and merges', async () => {
    const a = await makePdf(['A', 'B']);
    const b = await makePdf(['X']);
    expect((await PDFDocument.load(await insertBlankPage(a, 1))).getPageCount()).toBe(3);
    const ins = await insertPdfPages(a, b, 1);
    expect(ins.count).toBe(1);
    expect((await PDFDocument.load(ins.bytes)).getPageCount()).toBe(3);
    expect((await PDFDocument.load(await extractPages(a, [1]))).getPageCount()).toBe(1);
    const parts = await splitPdf(a, [[0], [1]]);
    expect(parts).toHaveLength(2);
    expect((await PDFDocument.load(await mergePdfs([a, b]))).getPageCount()).toBe(3);
  });

  it('parses page ranges', () => {
    expect(parseRanges('1-2, 4', 5)).toEqual([[0, 1], [3]]);
    expect(parseRanges('3-', 4)).toEqual([[2, 3]]);
    expect(() => parseRanges('9', 3)).toThrow();
    expect(() => parseRanges('a', 3)).toThrow();
  });
});

describe('text helpers', () => {
  it('wraps text to a width', () => {
    const measure = (t: string) => t.length * 10;
    expect(wrapText('hello world again', measure, 100)).toEqual(['hello', 'world', 'again']);
    expect(wrapText('one two\nthree', measure, 200)).toEqual(['one two', 'three']);
    expect(wrapText('abcdefghij', measure, 50)).toEqual(['abcde', 'fghij']);
  });

  it('guesses standard families', () => {
    expect(guessStandardFamily('ABCDEF+TimesNewRomanPS-BoldMT')).toEqual({
      family: 'Times',
      bold: true,
      italic: false,
    });
    expect(guessStandardFamily('CourierNew').family).toBe('Courier');
    expect(guessStandardFamily('Arial-ItalicMT')).toMatchObject({
      family: 'Helvetica',
      italic: true,
    });
  });

  it('detects WinAnsi text', () => {
    expect(isWinAnsi('Café – “ok”')).toBe(true);
    expect(isWinAnsi('日本')).toBe(false);
  });
});

describe('export', () => {
  it('fills forms, creates fields and flattens markup', async () => {
    const pdf = await makePdf(['A'], true);
    const fields = await readFormFields(pdf);
    expect(fields.map((f) => f.name).sort()).toEqual(['agree', 'name']);
    expect(fields.find((f) => f.name === 'name')?.widgets[0]?.page).toBe(0);

    let m = createModel(pdf, 1);
    m = { ...m, fieldValues: { name: 'Enigma', agree: true } };
    m = addItem(m, 0, {
      id: newId(),
      type: 'markup',
      kind: 'highlight',
      rects: [{ x0: 20, y0: 345, x1: 40, y1: 365 }],
      color: [1, 1, 0],
      opacity: 0.4,
    });
    m = addItem(m, 0, {
      id: newId(),
      type: 'field',
      kind: 'dropdown',
      name: 'colour',
      rect: { x0: 20, y0: 100, x1: 120, y1: 120 },
      options: ['Red', 'Blue'],
      opacity: 1,
    });
    m = addItem(m, 0, {
      id: newId(),
      type: 'note',
      at: { x: 250, y: 380 },
      text: 'Check this',
      author: 'Enigma',
      color: [1, 0.8, 0],
      opacity: 1,
    });
    const out = await exportPdf(m, { author: 'Enigma', loadSystemFont: null });
    const after = await readFormFields(out);
    expect(after.find((f) => f.name === 'name')?.value).toBe('Enigma');
    expect(after.find((f) => f.name === 'agree')?.value).toBe(true);
    expect(after.find((f) => f.name === 'colour')?.options).toEqual(['Red', 'Blue']);
    const doc = await PDFDocument.load(out, { updateMetadata: false });
    expect(doc.getAuthor()).toBe('Enigma');
    expect(doc.getProducer()).toBe('PageMage');
    expect(doc.getPage(0).node.Annots()?.size()).toBeGreaterThanOrEqual(1);
  });
});
