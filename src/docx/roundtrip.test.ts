import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { buildRichDocx } from './fixtures';
import { exportDocx } from './exporter';
import { importDocx, type JSONNode } from './importer';
import { DocxPackage, readPageSetup, writePageSetup } from './package';
import { ListCounter } from './numbering';

function text(n: JSONNode): string {
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'tab') return '\t';
  return (n.content ?? []).map(text).join(n.type === 'doc' || n.type === 'tableRow' ? '\n' : '');
}

function find(n: JSONNode, pred: (x: JSONNode) => boolean): JSONNode[] {
  const out: JSONNode[] = [];
  const walk = (x: JSONNode) => {
    if (pred(x)) out.push(x);
    (x.content ?? []).forEach(walk);
  };
  walk(n);
  return out;
}

async function roundTrip(bytes: Uint8Array, edit?: (doc: JSONNode) => void) {
  const pkg = await DocxPackage.load(bytes);
  const doc = await importDocx(pkg);
  edit?.(doc);
  const out = await exportDocx(pkg, doc);
  const pkg2 = await DocxPackage.load(out);
  return { doc, out, pkg2, doc2: await importDocx(pkg2) };
}

describe('DOCX round trip', () => {
  it('imports structure and formatting', async () => {
    const pkg = await DocxPackage.load(await buildRichDocx());
    const doc = await importDocx(pkg);
    const paras = find(doc, (n) => n.type === 'paragraph');
    expect(paras[0]?.attrs?.styleId).toBe('Heading1');
    expect(paras[1]?.attrs?.align).toBe('justify');
    const bold = find(doc, (n) => n.type === 'text' && n.text === 'Bold red ')[0]!;
    expect(bold.marks?.map((m) => m.type)).toEqual(
      expect.arrayContaining(['bold', 'textStyle', 'runProps']),
    );
    const link = find(doc, (n) => n.text === 'a link')[0]!;
    expect(link.marks?.find((m) => m.type === 'link')?.attrs?.href).toBe('https://example.com/');
    const table = find(doc, (n) => n.type === 'table')[0]!;
    const cells = find(table, (n) => n.type === 'tableCell');
    expect(cells[0]?.attrs?.colspan).toBe(2);
    expect(cells[0]?.attrs?.background).toBe('#ddeeff');
    expect(cells[1]?.attrs?.rowspan).toBe(2);
    expect(cells).toHaveLength(4);
    const img = find(doc, (n) => n.type === 'image')[0]!;
    expect(img.attrs?.width).toBe(100);
    expect(String(img.attrs?.src)).toMatch(/^data:image\/png;base64,/);
    expect(find(doc, (n) => n.type === 'pageBreak')).toHaveLength(1);
    const field = find(doc, (n) => n.type === 'opaqueInline' && n.attrs?.kind === 'field')[0];
    expect(field?.attrs?.label).toBe('2026');
  });

  it('preserves content, unknown parts and unknown elements when unchanged', async () => {
    const original = await buildRichDocx();
    const { doc, doc2, out } = await roundTrip(original);
    expect(text(doc2)).toBe(text(doc));
    const zipA = await JSZip.loadAsync(original);
    const zipB = await JSZip.loadAsync(out);
    // Parts PageMage does not edit are byte-identical.
    for (const part of [
      'word/footnotes.xml',
      'customXml/item1.xml',
      'word/styles.xml',
      'word/media/image1.png',
      'word/numbering.xml',
    ]) {
      const a = await zipA.file(part)!.async('uint8array');
      const b = await zipB.file(part)!.async('uint8array');
      expect(b, part).toEqual(a);
    }
    const docXml = await zipB.file('word/document.xml')!.async('string');
    expect(docXml).toContain('w:footnoteReference');
    expect(docXml).toContain('urn:pagemage:test');
    expect(docXml).toContain('w:customXml');
    expect(docXml).toContain('w:bookmarkStart');
    expect(docXml).toContain('DATE');
    expect(docXml).toContain('<w:lang w:val="en-GB"/>');
    expect(docXml).toContain('w:gridSpan w:val="2"');
    expect(docXml).toMatch(/w:vMerge w:val="restart"/);
    expect(docXml).toMatch(/<w:vMerge\/>/);
    expect(docXml).toContain('r:embed="rIdImg1"');
    expect(docXml).toContain('w:pgSz w:w="12240"');
    // Second round trip is stable.
    const again = await roundTrip(out);
    expect(text(again.doc2)).toBe(text(doc));
  });

  it('writes edits: text, formatting, new image, page setup', async () => {
    const { out, doc2, pkg2 } = await roundTrip(await buildRichDocx(), (doc) => {
      const heading = find(doc, (n) => n.text === 'Quarterly Report')[0]!;
      heading.text = 'Annual Report';
      heading.marks = [{ type: 'bold' }];
      const p = find(doc, (n) => n.type === 'paragraph')[1]!;
      p.attrs = { ...p.attrs, align: 'center' };
      doc.content!.push({
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'Added & <escaped>',
            marks: [
              { type: 'italic' },
              {
                type: 'textStyle',
                attrs: { color: '#00ff00', fontSize: '14pt', fontFamily: 'Arial' },
              },
            ],
          },
          {
            type: 'image',
            attrs: {
              src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
              width: 20,
              height: 10,
              rid: null,
              rawXml: null,
            },
          },
        ],
      });
    });
    const t = text(doc2);
    expect(t).toContain('Annual Report');
    expect(t).toContain('Added & <escaped>');
    const added = find(doc2, (n) => n.text === 'Added & <escaped>')[0]!;
    expect(added.marks?.map((m) => m.type)).toEqual(
      expect.arrayContaining(['italic', 'textStyle']),
    );
    const ts = added.marks?.find((m) => m.type === 'textStyle')?.attrs;
    expect(ts).toMatchObject({ color: '#00ff00', fontSize: '14pt', fontFamily: 'Arial' });
    const paras = find(doc2, (n) => n.type === 'paragraph');
    expect(paras[1]?.attrs?.align).toBe('center');
    expect(find(doc2, (n) => n.type === 'image')).toHaveLength(2);
    const zip = await JSZip.loadAsync(out);
    expect(Object.keys(zip.files).some((f) => /word\/media\/pm_image1\.png/.test(f))).toBe(true);
    expect(pkg2.rels.list.some((r) => r.target === 'media/pm_image1.png')).toBe(true);

    const setup = readPageSetup(pkg2.sectPrXml);
    expect(setup.width).toBe(12240);
    const changed = writePageSetup(pkg2.sectPrXml, {
      ...setup,
      orientation: 'landscape',
      width: 15840,
      height: 12240,
    });
    expect(readPageSetup(changed)).toMatchObject({
      orientation: 'landscape',
      width: 15840,
      marginLeft: 1080,
    });
  });

  it('creates a valid blank document with lists and headers', async () => {
    const pkg = await DocxPackage.blank('Enigma');
    const numId = pkg.numbering.ensure('decimal');
    pkg.setHeaderFooter('footer', 'Page {PAGE} of {NUMPAGES}');
    const doc: JSONNode = {
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: { numId, ilvl: 0 }, content: [{ type: 'text', text: 'One' }] },
        { type: 'paragraph', attrs: { numId, ilvl: 0 }, content: [{ type: 'text', text: 'Two' }] },
      ],
    };
    const out = await exportDocx(pkg, doc);
    const pkg2 = await DocxPackage.load(out);
    const doc2 = await importDocx(pkg2);
    const counter = new ListCounter(pkg2.numbering);
    const labels = find(doc2, (n) => n.type === 'paragraph').map((p) =>
      counter.next(p.attrs?.numId as string, p.attrs?.ilvl as number),
    );
    expect(labels).toEqual(['1.', '2.']);
    const footer = await pkg2.headerFooter('footer');
    expect(footer).toMatchObject({ text: 'Page {PAGE} of {NUMPAGES}', editable: true });
    const core = await (await JSZip.loadAsync(out)).file('docProps/core.xml')!.async('string');
    expect(core).toContain('<dc:creator>Enigma</dc:creator>');
  });

  it('rejects files that are not DOCX', async () => {
    await expect(DocxPackage.load(new Uint8Array([1, 2, 3]))).rejects.toThrow(/not a valid DOCX/);
  });
});
