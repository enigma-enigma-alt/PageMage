/**
 * TipTap extensions for the DOCX editor. Paragraph, run, table and image
 * nodes carry the original OOXML so export can be lossless.
 */
import { Extension, Mark, Node, mergeAttributes } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Paragraph from '@tiptap/extension-paragraph';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { TextStyle, Color, FontFamily, FontSize } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { ListCounter, type Numbering } from './numbering';

const keep = (name: string, def: unknown = null) => ({
  [name]: { default: def, rendered: false, keepOnSplit: true },
});

export const DocParagraph = Paragraph.extend({
  addAttributes() {
    return {
      styleId: {
        default: null,
        keepOnSplit: true,
        parseHTML: (el: HTMLElement) => el.getAttribute('data-style'),
        renderHTML: (a: Record<string, unknown>) => (a.styleId ? { 'data-style': a.styleId } : {}),
      },
      align: { default: null, keepOnSplit: true, rendered: false },
      indLeft: { default: null, keepOnSplit: true, rendered: false },
      indRight: { default: null, keepOnSplit: true, rendered: false },
      indFirst: { default: null, keepOnSplit: true, rendered: false },
      spBefore: { default: null, keepOnSplit: true, rendered: false },
      spAfter: { default: null, keepOnSplit: true, rendered: false },
      line: { default: null, keepOnSplit: true, rendered: false },
      numId: { default: null, keepOnSplit: true, rendered: false },
      ilvl: { default: null, keepOnSplit: true, rendered: false },
      ...keep('pPrXml'),
    };
  },
  renderHTML({ node, HTMLAttributes }) {
    const a = node.attrs as Record<string, number | string | null>;
    const css: string[] = [];
    if (a.align) css.push(`text-align:${a.align}`);
    if (typeof a.indLeft === 'number') css.push(`margin-left:${a.indLeft / 15}px`);
    if (typeof a.indRight === 'number') css.push(`margin-right:${a.indRight / 15}px`);
    if (typeof a.indFirst === 'number') css.push(`text-indent:${a.indFirst / 15}px`);
    if (typeof a.spBefore === 'number') css.push(`margin-top:${a.spBefore / 20}pt`);
    if (typeof a.spAfter === 'number') css.push(`margin-bottom:${a.spAfter / 20}pt`);
    if (typeof a.line === 'number') css.push(`line-height:${(a.line / 240) * 1.15}`);
    return ['p', mergeAttributes(HTMLAttributes, css.length ? { style: css.join(';') } : {}), 0];
  },
});

export const DocLink = Link.extend({
  addAttributes() {
    return { ...this.parent?.(), ...keep('rid'), ...keep('anchor'), ...keep('extra') };
  },
}).configure({
  openOnClick: false,
  autolink: false,
  linkOnPaste: true,
  protocols: ['mailto'],
  HTMLAttributes: { rel: null, target: null },
});

export const RunProps = Mark.create({
  name: 'runProps',
  excludes: '',
  addAttributes() {
    return keep('xml');
  },
  parseHTML() {
    return [];
  },
  renderHTML() {
    return ['span', {}, 0];
  },
});

export const Tab = Node.create({
  name: 'tab',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  parseHTML() {
    return [{ tag: 'span.pm-tab' }];
  },
  renderHTML() {
    return ['span', { class: 'pm-tab', style: 'display:inline-block;min-width:3em' }, ' '];
  },
  renderText() {
    return '\t';
  },
  addKeyboardShortcuts() {
    return {
      Tab: ({ editor }) => {
        if (editor.isActive('tableCell')) return false;
        return editor.commands.insertContent({ type: 'tab' });
      },
    };
  },
});

export const PageBreak = Node.create({
  name: 'pageBreak',
  group: 'inline',
  inline: true,
  atom: true,
  priority: 1000,
  addKeyboardShortcuts() {
    return { 'Mod-Enter': ({ editor }) => editor.commands.insertContent({ type: 'pageBreak' }) };
  },
  parseHTML() {
    return [{ tag: 'span.pm-page-break' }];
  },
  renderHTML() {
    return ['span', { class: 'pm-page-break', 'data-page-break': '1' }];
  },
});

export const OpaqueInline = Node.create({
  name: 'opaqueInline',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return { ...keep('xml', ''), ...keep('label', ''), ...keep('kind', '') };
  },
  parseHTML() {
    return [];
  },
  renderHTML({ node }) {
    const label = String(node.attrs.label ?? '');
    if (!label) return ['span', { class: 'pm-marker' }];
    return [
      'span',
      {
        class: node.attrs.kind === 'field' ? 'pm-field' : 'pm-opaque',
        title:
          node.attrs.kind === 'field' ? 'Field (kept as is)' : 'Content PageMage keeps unchanged',
        contenteditable: 'false',
      },
      label,
    ];
  },
  renderText({ node }) {
    return String(node.attrs.label ?? '');
  },
});

export const OpaqueBlock = Node.create({
  name: 'opaqueBlock',
  group: 'block',
  atom: true,
  addAttributes() {
    return { ...keep('xml', ''), ...keep('label', '') };
  },
  parseHTML() {
    return [];
  },
  renderHTML({ node }) {
    return [
      'div',
      { class: 'pm-opaque', title: 'Content PageMage keeps unchanged', contenteditable: 'false' },
      String(node.attrs.label || '[Preserved content]'),
    ];
  },
});

export const DocImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...keep('rid'),
      ...keep('rawXml'),
      ...keep('floating', false),
    };
  },
}).configure({
  inline: true,
  allowBase64: true,
  resize: { enabled: true, alwaysPreserveAspectRatio: true, minWidth: 16, minHeight: 16 },
});

export const DocTable = Table.extend({
  addAttributes() {
    return { ...this.parent?.(), ...keep('tblPrXml'), ...keep('gridXml') };
  },
}).configure({ resizable: true, cellMinWidth: 24 });

export const DocRow = TableRow.extend({
  addAttributes() {
    return { ...this.parent?.(), ...keep('trPrXml'), ...keep('tblPrExXml') };
  },
});

export const DocCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...keep('tcPrXml'),
      background: {
        default: null,
        parseHTML: (el: HTMLElement) => el.getAttribute('data-bg'),
        renderHTML: (a: Record<string, unknown>) =>
          a.background
            ? { 'data-bg': a.background, style: `background-color:${String(a.background)}` }
            : {},
      },
    };
  },
});

/** Draws list numbers/bullets in front of paragraphs that have numPr. */
export function listLabels(getNumbering: () => Numbering): Extension {
  const key = new PluginKey('pmListLabels');
  const build = (doc: PMNode) => {
    const numbering = getNumbering();
    const counter = new ListCounter(numbering);
    const decos: Decoration[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name !== 'paragraph') return true;
      const numId = node.attrs.numId as string | null;
      if (!numId || numId === '0') return false;
      const ilvl = (node.attrs.ilvl as number | null) ?? 0;
      const label = counter.next(numId, ilvl);
      if (label === null) return false;
      const lvl = numbering.level(numId, ilvl);
      const left = (node.attrs.indLeft as number | null) ?? lvl?.indLeft ?? 720 * (ilvl + 1);
      const hanging = lvl?.hanging ?? 360;
      decos.push(
        Decoration.node(pos, pos + node.nodeSize, {
          style: `padding-left:${left / 15}px;text-indent:${-hanging / 15}px;margin-left:0`,
        }),
      );
      decos.push(
        Decoration.widget(
          pos + 1,
          () => {
            const s = document.createElement('span');
            s.className = 'pm-list-label';
            s.textContent = label;
            s.style.display = 'inline-block';
            s.style.minWidth = `${hanging / 15}px`;
            s.style.textIndent = '0';
            s.contentEditable = 'false';
            return s;
          },
          { side: -1, key: `${label}-${ilvl}` },
        ),
      );
      return false;
    });
    return DecorationSet.create(doc, decos);
  };
  return Extension.create({
    name: 'listLabels',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key,
          state: {
            init: (_, state) => build(state.doc),
            apply: (tr, old) => (tr.docChanged || tr.getMeta(key) ? build(tr.doc) : old),
          },
          props: {
            decorations(state) {
              return key.getState(state) as DecorationSet;
            },
          },
        }),
      ];
    },
  });
}

/** Highlights find results. */
export const findKey = new PluginKey<{ query: string; caseSensitive: boolean }>('pmFind');

export function findMatches(
  doc: PMNode,
  query: string,
  caseSensitive: boolean,
): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  if (!query) return out;
  const q = caseSensitive ? query : query.toLowerCase();
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // Map text offsets to positions, skipping non-text inline nodes.
    let text = '';
    const map: number[] = [];
    node.forEach((child, offset) => {
      if (child.isText) {
        for (let i = 0; i < child.text!.length; i++) {
          text += child.text![i];
          map.push(pos + 1 + offset + i);
        }
      } else {
        text += '￼';
        map.push(pos + 1 + offset);
      }
    });
    const hay = caseSensitive ? text : text.toLowerCase();
    let i = hay.indexOf(q);
    while (i >= 0) {
      out.push({ from: map[i]!, to: map[i + q.length - 1]! + 1 });
      i = hay.indexOf(q, i + Math.max(1, q.length));
    }
    return false;
  });
  return out;
}

export const FindHighlight = Extension.create({
  name: 'findHighlight',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: findKey,
        state: {
          init: () => ({ query: '', caseSensitive: false }),
          apply: (tr, v) => (tr.getMeta(findKey) as typeof v | undefined) ?? v,
        },
        props: {
          decorations(state) {
            const s = findKey.getState(state);
            if (!s?.query) return null;
            return DecorationSet.create(
              state.doc,
              findMatches(state.doc, s.query, s.caseSensitive).map((m) =>
                Decoration.inline(m.from, m.to, { class: 'find-hit', nodeName: 'mark' }),
              ),
            );
          },
        },
      }),
    ];
  },
});

export function docxExtensions(getNumbering: () => Numbering) {
  return [
    StarterKit.configure({
      heading: false,
      bulletList: false,
      orderedList: false,
      listItem: false,
      listKeymap: false,
      codeBlock: false,
      code: false,
      blockquote: false,
      horizontalRule: false,
      paragraph: false,
      trailingNode: false,
      link: false,
      undoRedo: { depth: 500 },
    }),
    DocParagraph,
    DocLink,
    RunProps,
    Tab,
    PageBreak,
    OpaqueInline,
    OpaqueBlock,
    DocImage,
    DocTable,
    DocRow,
    DocCell,
    TableHeader,
    TextStyle,
    Color,
    FontFamily,
    FontSize,
    Highlight.configure({ multicolor: true }),
    Subscript,
    Superscript,
    listLabels(getNumbering),
    FindHighlight,
  ];
}
