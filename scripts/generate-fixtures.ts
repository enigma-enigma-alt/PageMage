/**
 * Writes the small test fixtures in tests/fixtures/. All content is
 * generated here; no third-party sample files are used.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { buildRichDocx } from '../src/docx/fixtures';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixtures');
mkdirSync(out, { recursive: true });

async function samplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setAuthor('Enigma');
  doc.setTitle('PageMage sample');
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let i = 1; i <= 3; i++) {
    const p = doc.addPage([612, 792]);
    p.drawText(`PageMage sample — page ${i}`, {
      x: 72,
      y: 720,
      size: 22,
      font: bold,
      color: rgb(0.2, 0.15, 0.5),
    });
    const lines = [
      'This paragraph is ordinary PDF text that can be edited in place.',
      'Account number: SECRET-4242 should be redacted before sharing.',
      'The quick brown fox jumps over the lazy dog.',
    ];
    lines.forEach((l, k) => p.drawText(l, { x: 72, y: 680 - k * 18, size: 12, font: helv }));
    p.drawRectangle({
      x: 72,
      y: 420,
      width: 200,
      height: 120,
      color: rgb(0.85, 0.9, 1),
      borderColor: rgb(0.3, 0.4, 0.8),
      borderWidth: 1,
    });
  }
  return doc.save();
}

async function formPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([612, 792]);
  p.drawText('Application form', { x: 72, y: 720, size: 20, font: helv });
  p.drawText('Name', { x: 72, y: 664, size: 12, font: helv });
  p.drawText('I agree', { x: 96, y: 624, size: 12, font: helv });
  p.drawText('Plan', { x: 72, y: 584, size: 12, font: helv });
  const form = doc.getForm();
  form.createTextField('name').addToPage(p, { x: 140, y: 658, width: 220, height: 20 });
  form.createCheckBox('agree').addToPage(p, { x: 72, y: 620, width: 16, height: 16 });
  const plan = form.createDropdown('plan');
  plan.addOptions(['Basic', 'Plus', 'Pro']);
  plan.addToPage(p, { x: 140, y: 578, width: 120, height: 20 });
  return doc.save();
}

writeFileSync(join(out, 'sample.pdf'), await samplePdf());
writeFileSync(join(out, 'form.pdf'), await formPdf());
writeFileSync(join(out, 'rich.docx'), await buildRichDocx());
console.log(`Fixtures written to ${out}`);
