/** User-facing conversion flows (PDF ↔ DOCX). */
import { newTabId, addTab, errorMessage, toast, withBusy, setState } from '../app/store';
import { getSettings } from '../app/settings';
import { FILTERS } from '../app/actions';
import { baseName, extensionOf, getBackend } from '../platform/backend';
import { confirmDialog } from '../ui/dialogs';

export const FIDELITY_NOTICE =
  'Conversion is approximate. Text, headings, lists, tables, images and page size are carried over, but complex layouts (columns, floating objects, text boxes, exact fonts and spacing) may look different. The original file is not changed.';

async function confirmFidelity(direction: string): Promise<boolean> {
  return (await confirmDialog(`Convert ${direction}`, FIDELITY_NOTICE, { ok: 'Convert' })) === 'ok';
}

export async function convertPdfBytesToDocx(bytes: Uint8Array, name: string): Promise<void> {
  if (!(await confirmFidelity('PDF → DOCX'))) return;
  try {
    const { pdfToDocx } = await import('./pdfToDocx');
    const r = await withBusy('Converting to DOCX…', () =>
      pdfToDocx(bytes, getSettings().authorName, (p, t) =>
        setState({ busy: `Converting page ${p} of ${t}…` }),
      ),
    );
    addTab({
      id: newTabId(),
      kind: 'docx',
      name: name.replace(/\.pdf$/i, '') + '.docx',
      path: null,
      dirty: true,
      initialBytes: r.bytes,
    });
    toast(
      r.scannedPages
        ? `Converted. ${r.scannedPages} page(s) had no text and were kept as pictures — run OCR first to get editable text.`
        : 'Converted to DOCX. Review the result, then save it.',
      r.scannedPages ? 'warning' : 'success',
      8000,
    );
  } catch (e) {
    toast(`Conversion failed: ${errorMessage(e)}`, 'error');
  }
}

export async function convertDocxBytesToPdf(bytes: Uint8Array, name: string): Promise<void> {
  if (!(await confirmFidelity('DOCX → PDF'))) return;
  try {
    const { DocxPackage, readPageSetup } = await import('../docx/package');
    const { importDocx } = await import('../docx/importer');
    const { docxToPdf } = await import('./docxToPdf');
    const backend = await getBackend();
    const pdf = await withBusy('Converting to PDF…', async () => {
      const pkg = await DocxPackage.load(bytes);
      const json = await importDocx(pkg);
      const h = await pkg.headerFooter('header');
      const f = await pkg.headerFooter('footer');
      return docxToPdf(json, pkg, {
        setup: readPageSetup(pkg.sectPrXml),
        header: h.text ?? '',
        footer: f.text ?? '',
        author: getSettings().authorName,
        loadSystemFont: backend.native ? (n) => backend.systemFont(n) : null,
      });
    });
    addTab({
      id: newTabId(),
      kind: 'pdf',
      name: name.replace(/\.docx$/i, '') + '.pdf',
      path: null,
      dirty: true,
      initialBytes: pdf,
    });
    toast('Converted to PDF. Review the result, then save it.', 'success');
  } catch (e) {
    toast(`Conversion failed: ${errorMessage(e)}`, 'error');
  }
}

export async function convertFileFlow(): Promise<void> {
  const backend = await getBackend();
  const [path] = await backend.pickOpen(FILTERS.all, false);
  if (!path) return;
  const bytes = await backend.readFile(path);
  if (extensionOf(path) === 'pdf') await convertPdfBytesToDocx(bytes, baseName(path));
  else await convertDocxBytesToPdf(bytes, baseName(path));
}
