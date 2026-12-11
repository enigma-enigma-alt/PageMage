import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { Editor } from '@tiptap/core';
import { buildRichDocx } from './fixtures';
import { exportDocx } from './exporter';
import { importDocx, type JSONNode } from './importer';
import { DocxPackage } from './package';
import { docxExtensions, findMatches } from './schema';

describe('DOCX through the editor schema', () => {
  it('keeps preserved XML and formatting through the editor', async () => {
    const pkg = await DocxPackage.load(await buildRichDocx());
    const json = await importDocx(pkg);
    const editor = new Editor({ extensions: docxExtensions(() => pkg.numbering), content: json });
    const back = editor.getJSON() as JSONNode;
    const out = await exportDocx(pkg, back);
    const xml = await (await JSZip.loadAsync(out)).file('word/document.xml')!.async('string');
    for (const needle of [
      'w:footnoteReference',
      'urn:pagemage:test',
      'w:customXml',
      '<w:lang w:val="en-GB"/>',
      'w:gridSpan w:val="2"',
      'w:vMerge w:val="restart"',
      'r:embed="rIdImg1"',
      'r:id="rIdLink1"',
      'w:pStyle w:val="Heading1"',
      'w:numId w:val="1"',
      'w:shd w:val="clear" w:color="auto" w:fill="DDEEFF"',
      'w:br w:type="page"',
      'DATE',
    ]) {
      expect(xml, needle).toContain(needle);
    }
    const listParas = editor.view.dom.querySelectorAll('.pm-list-label');
    expect([...listParas].map((n) => n.textContent)).toEqual(['•', '◦']);
    editor.destroy();
  });

  it('edits with commands and finds text', async () => {
    const pkg = await DocxPackage.blank('Enigma');
    const editor = new Editor({
      extensions: docxExtensions(() => pkg.numbering),
      content: await importDocx(pkg),
    });
    editor.commands.insertContent('Hello PageMage world');
    editor.commands.selectAll();
    editor.commands.toggleBold();
    const matches = findMatches(editor.state.doc, 'pagemage', false);
    expect(matches).toHaveLength(1);
    const out = await exportDocx(pkg, editor.getJSON() as JSONNode);
    const xml = await (await JSZip.loadAsync(out)).file('word/document.xml')!.async('string');
    expect(xml).toContain('Hello PageMage world');
    expect(xml).toMatch(/<w:b\/>/);
    editor.destroy();
  });
});
