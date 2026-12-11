// Copies the Tesseract OCR worker, WASM core and English language data into
// public/tesseract so OCR runs fully offline from bundled files.
import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'tesseract');
const nm = join(root, 'node_modules');
if (!existsSync(join(nm, 'tesseract.js'))) {
  console.log('tesseract.js not installed yet; skipping OCR asset copy');
  process.exit(0);
}
mkdirSync(join(out, 'core'), { recursive: true });
mkdirSync(join(out, 'lang'), { recursive: true });
cpSync(join(nm, 'tesseract.js', 'dist', 'worker.min.js'), join(out, 'worker.min.js'));
for (const f of readdirSync(join(nm, 'tesseract.js-core'))) {
  if (/lstm\.(wasm|wasm\.js|js)$/.test(f)) {
    cpSync(join(nm, 'tesseract.js-core', f), join(out, 'core', f));
  }
}
cpSync(
  join(nm, '@tesseract.js-data', 'eng', '4.0.0', 'eng.traineddata.gz'),
  join(out, 'lang', 'eng.traineddata.gz'),
);
console.log('OCR assets copied to public/tesseract');
