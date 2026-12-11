/** WYSIWYG DOCX editor (TipTap/ProseMirror) with a Word-like page view. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { CellSelection } from '@tiptap/pm/tables';
import { markDirty, saveTab } from '../app/actions';
import { registerCommands, type Command } from '../app/commands';
import { getSettings } from '../app/settings';
import { errorMessage, registerHandle, toast, updateTab, withBusy, type Tab } from '../app/store';
import { getBackend } from '../platform/backend';
import { Icon } from '../ui/Icon';
import { Dialog, alertDialog, openDialog, promptText } from '../ui/dialogs';
import { exportDocx } from './exporter';
import { importDocx, type JSONNode } from './importer';
import {
  DocxPackage,
  bytesToDataUrl,
  readPageSetup,
  writePageSetup,
  type PageSetup,
} from './package';
import { paginationExtension, paginationKey, repaginate, type PageGeometry } from './pagination';
import { docxExtensions, findKey, findMatches } from './schema';

const FONTS = [
  'Calibri',
  'Calibri Light',
  'Cambria',
  'Arial',
  'Segoe UI',
  'Times New Roman',
  'Georgia',
  'Garamond',
  'Verdana',
  'Tahoma',
  'Trebuchet MS',
  'Aptos',
  'Consolas',
  'Courier New',
  'Comic Sans MS',
];
const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];
const PAPER: Record<string, [number, number]> = {
  A4: [11906, 16838],
  Letter: [12240, 15840],
  Legal: [12240, 20160],
  A5: [8391, 11906],
  A3: [16838, 23811],
};

type RibbonTab = 'home' | 'insert' | 'layout' | 'table' | 'review';

function currentPara(editor: Editor): Record<string, unknown> {
  return (editor.getAttributes('paragraph') ?? {}) as Record<string, unknown>;
}

function setParaAttrs(editor: Editor, attrs: Record<string, unknown>) {
  editor.chain().focus().updateAttributes('paragraph', attrs).run();
}

export default function DocxEditor({ tab, active }: { tab: Tab; active: boolean }) {
  const [pkg, setPkg] = useState<DocxPackage | null>(null);
  const [initial, setInitial] = useState<JSONNode | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const bytes = tab.initialBytes;
    if (!bytes) return;
    void (async () => {
      try {
        const p = await DocxPackage.load(bytes);
        const json = await importDocx(p);
        if (!cancelled) {
          setPkg(p);
          setInitial(json);
          updateTab(tab.id, { initialBytes: null });
        }
      } catch (e) {
        if (!cancelled) setError(errorMessage(e));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error) {
    return (
      <div className="editor" hidden={!active} style={{ padding: 40 }}>
        <div className="notice warning" role="alert">
          <strong>PageMage could not open this document.</strong>
          <p>{error}</p>
        </div>
      </div>
    );
  }
  if (!pkg || !initial) {
    return (
      <div
        className="editor"
        hidden={!active}
        style={{ display: active ? 'grid' : 'none', placeItems: 'center' }}
      >
        <div className="row">
          <div className="spinner" /> Loading document…
        </div>
      </div>
    );
  }
  return <LoadedDocx tab={tab} active={active} pkg={pkg} initial={initial} />;
}

function LoadedDocx({
  tab,
  active,
  pkg,
  initial,
}: {
  tab: Tab;
  active: boolean;
  pkg: DocxPackage;
  initial: JSONNode;
}) {
  const [setup, setSetup] = useState<PageSetup>(() => readPageSetup(pkg.sectPrXml));
  const [hf, setHf] = useState({ header: '', footer: '' });
  const [zoom, setZoom] = useState(1);
  const [ribbon, setRibbon] = useState<RibbonTab>('home');
  const [findOpen, setFindOpen] = useState(false);
  const geoRef = useRef<PageGeometry>({
    contentHeight: 0,
    marginTop: 96,
    marginBottom: 96,
    gap: 20,
    sidePadding: 96,
    header: '',
    footer: '',
  });
  const scrollRef = useRef<HTMLDivElement>(null);
  const savedDoc = useRef<unknown>(null);

  const pageW = setup.width / 15;
  const pageH = setup.height / 15;
  const padL = setup.marginLeft / 15;
  const padR = setup.marginRight / 15;
  geoRef.current = {
    contentHeight: pageH - setup.marginTop / 15 - setup.marginBottom / 15,
    marginTop: setup.marginTop / 15,
    marginBottom: setup.marginBottom / 15,
    gap: 20,
    sidePadding: padL,
    header: hf.header,
    footer: hf.footer,
  };

  const extensions = useMemo(
    () => [...docxExtensions(() => pkg.numbering), paginationExtension(() => geoRef.current)],
    [pkg],
  );

  const editor = useEditor({
    extensions,
    content: initial,
    editorProps: {
      attributes: { 'aria-label': `${tab.name} document body`, spellcheck: 'true' },
      handleDrop: (_view, event) => {
        const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
          /^image\/(png|jpe?g|gif)$/.test(f.type),
        );
        if (!files.length) return false;
        event.preventDefault();
        for (const f of files) void insertImageFile(f);
        return true;
      },
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []).filter((f) =>
          /^image\//.test(f.type),
        );
        if (!files.length) return false;
        for (const f of files) void insertImageFile(f);
        return true;
      },
    },
    onUpdate: ({ editor: ed, transaction }) => {
      if (transaction.docChanged) markDirty(tab.id, ed.state.doc !== savedDoc.current);
    },
    onCreate: ({ editor: ed }) => {
      savedDoc.current = ed.state.doc;
    },
  });

  const insertImageFile = useCallback(
    async (f: Blob) => {
      if (!editor) return;
      const url = await bytesToDataUrl(
        new Uint8Array(await f.arrayBuffer()),
        f.type || 'image/png',
      );
      const img = new Image();
      img.src = url;
      await img.decode().catch(() => {});
      const maxW = pageW - padL - padR;
      const w = Math.min(img.naturalWidth || 200, maxW);
      const h = Math.round(((img.naturalHeight || 150) * w) / (img.naturalWidth || 200));
      editor
        .chain()
        .focus()
        .insertContent({ type: 'image', attrs: { src: url, width: Math.round(w), height: h } })
        .run();
    },
    [editor, pageW, padL, padR],
  );

  // Headers/footers text for the page view.
  useEffect(() => {
    void (async () => {
      const h = await pkg.headerFooter('header');
      const f = await pkg.headerFooter('footer');
      setHf({ header: h.text ?? '', footer: f.text ?? '' });
    })();
  }, [pkg]);

  useEffect(() => {
    if (editor) repaginate(editor.view);
  }, [editor, setup, hf]);

  const doExport = useCallback(async () => {
    if (!editor) throw new Error('Editor not ready');
    return exportDocx(pkg, editor.getJSON() as JSONNode);
  }, [editor, pkg]);

  const handleRef = useRef({ doExport, editor });
  handleRef.current = { doExport, editor };

  useEffect(() => {
    if (!editor) return;
    return registerHandle(tab.id, {
      kind: 'docx',
      exportBytes: () => handleRef.current.doExport(),
      snapshot: () => handleRef.current.doExport(),
      undo: () => editor.commands.undo(),
      redo: () => editor.commands.redo(),
      canUndo: () => editor.can().undo(),
      canRedo: () => editor.can().redo(),
      markSaved: () => {
        savedDoc.current = editor.state.doc;
      },
      zoomIn: () => setZoom((z) => Math.min(3, +(z + 0.1).toFixed(2))),
      zoomOut: () => setZoom((z) => Math.max(0.3, +(z - 0.1).toFixed(2))),
      zoomFit: (mode) => {
        const el = scrollRef.current;
        if (!el) return;
        setZoom(
          mode === 'width'
            ? Math.max(0.3, (el.clientWidth - 48) / pageW)
            : Math.max(0.3, (el.clientHeight - 48) / pageH),
        );
      },
      find: () => setFindOpen(true),
      print: () => window.print(),
    });
  }, [editor, tab.id, pageW, pageH]);

  const pageSetupDialog = useCallback(async () => {
    const result = await openDialog<PageSetup | null>((close) => (
      <PageSetupBody initial={setup} close={close} />
    ));
    if (!result) return;
    pkg.sectPrXml = writePageSetup(pkg.sectPrXml, result);
    setSetup(result);
    markDirty(tab.id);
  }, [pkg, setup, tab.id]);

  const headerFooterDialog = useCallback(async () => {
    const h = await pkg.headerFooter('header');
    const f = await pkg.headerFooter('footer');
    const result = await openDialog<{ header: string; footer: string } | null>((close) => (
      <HeaderFooterBody header={h} footer={f} close={close} />
    ));
    if (!result) return;
    if (h.editable && result.header !== (h.text ?? ''))
      pkg.setHeaderFooter('header', result.header);
    if (f.editable && result.footer !== (f.text ?? ''))
      pkg.setHeaderFooter('footer', result.footer);
    setHf({
      header: h.editable ? result.header : (h.text ?? ''),
      footer: f.editable ? result.footer : (f.text ?? ''),
    });
    markDirty(tab.id);
  }, [pkg, tab.id]);

  const exportPdf = useCallback(async () => {
    if (!editor) return;
    const { docxToPdf } = await import('../convert/docxToPdf');
    const backend = await getBackend();
    const ok = await alertConversion('DOCX → PDF');
    if (!ok) return;
    try {
      const bytes = await withBusy('Exporting PDF…', async () =>
        docxToPdf(editor.getJSON() as JSONNode, pkg, {
          setup,
          header: hf.header,
          footer: hf.footer,
          author: getSettings().authorName,
          loadSystemFont: backend.native ? (n) => backend.systemFont(n) : null,
        }),
      );
      const path = await backend.pickSave(tab.name.replace(/\.docx$/i, '') + '.pdf', [
        { name: 'PDF document', extensions: ['pdf'] },
      ]);
      if (!path) return;
      await backend.writeFile(path.toLowerCase().endsWith('.pdf') ? path : `${path}.pdf`, bytes);
      toast('PDF exported.', 'success');
    } catch (e) {
      toast(`Export failed: ${errorMessage(e)}`, 'error');
    }
  }, [editor, pkg, setup, hf, tab.name]);

  const insertSignature = useCallback(async () => {
    if (!editor) return;
    const { pickSignature } = await import('../pdf/signatures');
    const sig = await pickSignature();
    if (!sig) return;
    const url = await bytesToDataUrl(sig.png, 'image/png');
    const h = 60;
    const w = Math.round((sig.width / sig.height) * h);
    editor
      .chain()
      .focus()
      .insertContent({ type: 'image', attrs: { src: url, width: w, height: h, alt: 'Signature' } })
      .run();
  }, [editor]);

  useEffect(() => {
    if (!active || !editor) return;
    return registerCommands(`docx-${tab.id}`, () =>
      docxCommands(editor, {
        pageSetupDialog,
        headerFooterDialog,
        exportPdf,
        insertSignature,
        insertImage: async () => {
          const backend = await getBackend();
          const [p] = await backend.pickOpen(
            [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif'] }],
            false,
          );
          if (!p) return;
          const bytes = await backend.readFile(p);
          const ext = p.split('.').pop()?.toLowerCase();
          await insertImageFile(
            new Blob([bytes as BlobPart], {
              type: ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : 'image/jpeg',
            }),
          );
        },
        toggleFind: () => setFindOpen(true),
        convertToPdf: exportPdf,
      }),
    );
  }, [
    active,
    editor,
    tab.id,
    pageSetupDialog,
    headerFooterDialog,
    exportPdf,
    insertSignature,
    insertImageFile,
  ]);

  const styleCss = useMemo(() => pkg.styles.css(`.docx-ed-${tab.id}`), [pkg, tab.id]);
  const pages = useEditorState({
    editor,
    selector: (s) => (s.editor ? (paginationKey.getState(s.editor.state)?.pages ?? 1) : 1),
  });
  const words = useEditorState({
    editor,
    selector: (s) => (s.editor ? (s.editor.state.doc.textContent.match(/\S+/g) ?? []).length : 0),
  });

  if (!editor) return null;
  return (
    <div className={`editor docx-ed-${tab.id}`} hidden={!active}>
      <style>{styleCss}</style>
      <div className="ribbon-tabs" role="tablist" aria-label="Ribbon">
        {(['home', 'insert', 'layout', 'table', 'review'] as RibbonTab[]).map((r) => (
          <button key={r} role="tab" aria-selected={ribbon === r} onClick={() => setRibbon(r)}>
            {r[0]!.toUpperCase() + r.slice(1)}
          </button>
        ))}
      </div>
      <DocxRibbon
        editor={editor}
        tab={ribbon}
        styles={pkg.styles.paragraphStyles}
        actions={{
          save: () => void saveTab(tab.id),
          pageSetup: () => void pageSetupDialog(),
          headerFooter: () => void headerFooterDialog(),
          exportPdf: () => void exportPdf(),
          insertSignature: () => void insertSignature(),
          find: () => setFindOpen(true),
          numbering: pkg.numbering,
          pickImage: async () => {
            const backend = await getBackend();
            const [p] = await backend.pickOpen(
              [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif'] }],
              false,
            );
            if (!p) return;
            const bytes = await backend.readFile(p);
            const ext = p.split('.').pop()?.toLowerCase();
            await insertImageFile(
              new Blob([bytes as BlobPart], {
                type: ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : 'image/jpeg',
              }),
            );
          },
        }}
      />
      {findOpen ? <FindReplace editor={editor} onClose={() => setFindOpen(false)} /> : null}
      <div className="docx-scroll" ref={scrollRef}>
        <div style={{ zoom }}>
          <div
            className="docx-page"
            style={{
              width: pageW,
              minHeight: pageH,
              padding: `0 ${padR}px 0 ${padL}px`,
            }}
          >
            <div
              className="docx-hf"
              style={{
                height: setup.marginTop / 15,
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'center',
                paddingTop: Math.min(30, setup.marginTop / 30),
                fontSize: '9pt',
                color: '#555',
              }}
              aria-hidden="true"
            >
              {hf.header.replace(/\{PAGE\}/g, '1').replace(/\{NUMPAGES\}/g, String(pages))}
            </div>
            <EditorContent editor={editor} />
            <div
              className="docx-hf"
              style={{
                height: setup.marginBottom / 15,
                display: 'flex',
                alignItems: 'flex-end',
                justifyContent: 'center',
                paddingBottom: Math.min(30, setup.marginBottom / 30),
                fontSize: '9pt',
                color: '#555',
              }}
              aria-hidden="true"
            >
              {hf.footer
                .replace(/\{PAGE\}/g, String(pages))
                .replace(/\{NUMPAGES\}/g, String(pages))}
            </div>
          </div>
        </div>
      </div>
      <div className="statusbar">
        <span>
          Page view: about {pages} page{pages === 1 ? '' : 's'}
        </span>
        <span>{words} words</span>
        <span className="spacer" />
        <span title="Page breaks are approximate; Word may paginate slightly differently.">
          Pagination approximate
        </span>
        <button
          className="icon-btn small"
          aria-label="Zoom out"
          onClick={() => setZoom((z) => Math.max(0.3, +(z - 0.1).toFixed(2)))}
        >
          <Icon name="minus" />
        </button>
        <span>{Math.round(zoom * 100)}%</span>
        <button
          className="icon-btn small"
          aria-label="Zoom in"
          onClick={() => setZoom((z) => Math.min(3, +(z + 0.1).toFixed(2)))}
        >
          <Icon name="plus" />
        </button>
      </div>
    </div>
  );
}

async function alertConversion(kind: string): Promise<boolean> {
  const { confirmDialog } = await import('../ui/dialogs');
  const r = await confirmDialog(
    `Convert ${kind}`,
    <div className="notice warning">
      Conversion is approximate. Text, headings, lists, tables, images and page setup are carried
      over, but complex layouts (columns, floating objects, text boxes, exact fonts and spacing) may
      look different. Your original file is not changed.
    </div>,
    { ok: 'Continue' },
  );
  return r === 'ok';
}

interface RibbonActions {
  save: () => void;
  pageSetup: () => void;
  headerFooter: () => void;
  exportPdf: () => void;
  insertSignature: () => void;
  find: () => void;
  pickImage: () => Promise<void>;
  numbering: DocxPackage['numbering'];
}

function Btn({
  icon,
  label,
  onClick,
  pressed,
  disabled,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      className="icon-btn"
      aria-label={label}
      title={label}
      aria-pressed={pressed === undefined ? undefined : pressed}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      <Icon name={icon} />
    </button>
  );
}

function toggleList(
  editor: Editor,
  numbering: DocxPackage['numbering'],
  kind: 'bullet' | 'decimal',
) {
  const a = currentPara(editor);
  const numId = a.numId as string | null;
  const isKind =
    numId && (kind === 'bullet' ? numbering.isBullet(numId) : !numbering.isBullet(numId));
  if (isKind) {
    setParaAttrs(editor, { numId: null, ilvl: null });
  } else {
    setParaAttrs(editor, { numId: numbering.ensure(kind), ilvl: (a.ilvl as number | null) ?? 0 });
  }
  editor.view.dispatch(editor.state.tr.setMeta('pmListLabels', true));
}

function DocxRibbon({
  editor,
  tab,
  styles,
  actions,
}: {
  editor: Editor;
  tab: RibbonTab;
  styles: { id: string; name: string }[];
  actions: RibbonActions;
}) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const p = currentPara(e);
      const ts = e.getAttributes('textStyle');
      return {
        bold: e.isActive('bold'),
        italic: e.isActive('italic'),
        underline: e.isActive('underline'),
        strike: e.isActive('strike'),
        sub: e.isActive('subscript'),
        sup: e.isActive('superscript'),
        link: e.isActive('link'),
        styleId: (p.styleId as string | null) ?? '',
        align: (p.align as string | null) ?? 'left',
        numId: p.numId as string | null,
        line: (p.line as number | null) ?? null,
        font: ((ts.fontFamily as string | undefined) ?? '').replace(/["']/g, ''),
        size: ((ts.fontSize as string | undefined) ?? '').replace('pt', ''),
        color: (ts.color as string | undefined) ?? '#000000',
        inTable: e.isActive('table'),
        canUndo: e.can().undo(),
        canRedo: e.can().redo(),
        cellSel: e.state.selection instanceof CellSelection,
      };
    },
  });
  const chain = () => editor.chain().focus();
  const bulletActive = !!s.numId && actions.numbering.isBullet(s.numId);
  const numberActive = !!s.numId && !actions.numbering.isBullet(s.numId);
  const indent = (delta: number) => {
    const a = currentPara(editor);
    if (a.numId) {
      setParaAttrs(editor, {
        ilvl: Math.max(0, Math.min(8, ((a.ilvl as number | null) ?? 0) + (delta > 0 ? 1 : -1))),
      });
      editor.view.dispatch(editor.state.tr.setMeta('pmListLabels', true));
    } else {
      setParaAttrs(editor, { indLeft: Math.max(0, ((a.indLeft as number | null) ?? 0) + delta) });
    }
  };
  return (
    <div className="ribbon" role="toolbar" aria-label="Formatting">
      <Btn icon="save" label="Save (Ctrl+S)" onClick={actions.save} />
      <Btn
        icon="undo"
        label="Undo (Ctrl+Z)"
        onClick={() => chain().undo().run()}
        disabled={!s.canUndo}
      />
      <Btn
        icon="redo"
        label="Redo (Ctrl+Y)"
        onClick={() => chain().redo().run()}
        disabled={!s.canRedo}
      />
      <span className="sep" />
      {tab === 'home' ? (
        <>
          <select
            aria-label="Paragraph style"
            value={s.styleId}
            onChange={(e) => setParaAttrs(editor, { styleId: e.target.value || null })}
            style={{ width: 130 }}
          >
            <option value="">Normal</option>
            {styles
              .filter((x) => x.id !== 'Normal')
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name.replace(/^heading/, 'Heading')}
                </option>
              ))}
          </select>
          <select
            aria-label="Font"
            value={s.font}
            onChange={(e) =>
              e.target.value
                ? chain().setFontFamily(e.target.value).run()
                : chain().unsetFontFamily().run()
            }
            style={{ width: 130 }}
          >
            <option value="">(Style font)</option>
            {[...new Set([s.font, ...FONTS])].filter(Boolean).map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
          <select
            aria-label="Font size"
            value={s.size}
            onChange={(e) =>
              e.target.value
                ? chain().setFontSize(`${e.target.value}pt`).run()
                : chain().unsetFontSize().run()
            }
            style={{ width: 64 }}
          >
            <option value="">—</option>
            {[...new Set([s.size, ...SIZES.map(String)])].filter(Boolean).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <Btn
            icon="bold"
            label="Bold (Ctrl+B)"
            pressed={s.bold}
            onClick={() => chain().toggleBold().run()}
          />
          <Btn
            icon="italic"
            label="Italic (Ctrl+I)"
            pressed={s.italic}
            onClick={() => chain().toggleItalic().run()}
          />
          <Btn
            icon="underline"
            label="Underline (Ctrl+U)"
            pressed={s.underline}
            onClick={() => chain().toggleUnderline().run()}
          />
          <Btn
            icon="strike"
            label="Strikethrough"
            pressed={s.strike}
            onClick={() => chain().toggleStrike().run()}
          />
          <button
            className="icon-btn"
            aria-label="Subscript"
            aria-pressed={s.sub}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => chain().toggleSubscript().run()}
          >
            x₂
          </button>
          <button
            className="icon-btn"
            aria-label="Superscript"
            aria-pressed={s.sup}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => chain().toggleSuperscript().run()}
          >
            x²
          </button>
          <label className="row" title="Text colour" style={{ gap: 2 }}>
            <Icon name="color" />
            <input
              type="color"
              aria-label="Text colour"
              value={/^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#000000'}
              onChange={(e) => chain().setColor(e.target.value).run()}
            />
          </label>
          <label className="row" title="Highlight" style={{ gap: 2 }}>
            <Icon name="highlight" />
            <input
              type="color"
              aria-label="Highlight colour"
              defaultValue="#ffff00"
              onChange={(e) => chain().setHighlight({ color: e.target.value }).run()}
            />
          </label>
          <Btn
            icon="clear"
            label="Clear formatting"
            onClick={() => chain().unsetAllMarks().run()}
          />
          <span className="sep" />
          <Btn
            icon="alignLeft"
            label="Align left"
            pressed={s.align === 'left'}
            onClick={() => setParaAttrs(editor, { align: 'left' })}
          />
          <Btn
            icon="alignCenter"
            label="Centre"
            pressed={s.align === 'center'}
            onClick={() => setParaAttrs(editor, { align: 'center' })}
          />
          <Btn
            icon="alignRight"
            label="Align right"
            pressed={s.align === 'right'}
            onClick={() => setParaAttrs(editor, { align: 'right' })}
          />
          <Btn
            icon="alignJustify"
            label="Justify"
            pressed={s.align === 'justify'}
            onClick={() => setParaAttrs(editor, { align: 'justify' })}
          />
          <Btn
            icon="bullets"
            label="Bullets"
            pressed={bulletActive}
            onClick={() => toggleList(editor, actions.numbering, 'bullet')}
          />
          <Btn
            icon="numbers"
            label="Numbering"
            pressed={numberActive}
            onClick={() => toggleList(editor, actions.numbering, 'decimal')}
          />
          <Btn icon="outdent" label="Decrease indent" onClick={() => indent(-720)} />
          <Btn icon="indent" label="Increase indent" onClick={() => indent(720)} />
          <select
            aria-label="Line spacing"
            value={s.line === null ? '' : String(s.line)}
            onChange={(e) =>
              setParaAttrs(editor, { line: e.target.value ? Number(e.target.value) : null })
            }
            style={{ width: 70 }}
            title="Line spacing"
          >
            <option value="">Line</option>
            <option value="240">1.0</option>
            <option value="276">1.15</option>
            <option value="360">1.5</option>
            <option value="480">2.0</option>
          </select>
          <select
            aria-label="Paragraph spacing"
            title="Space after paragraph"
            onChange={(e) => {
              if (e.target.value !== '') setParaAttrs(editor, { spAfter: Number(e.target.value) });
              e.target.value = '';
            }}
            defaultValue=""
            style={{ width: 90 }}
          >
            <option value="">Spacing</option>
            <option value="0">After: 0 pt</option>
            <option value="120">After: 6 pt</option>
            <option value="160">After: 8 pt</option>
            <option value="240">After: 12 pt</option>
          </select>
        </>
      ) : null}
      {tab === 'insert' ? (
        <>
          <Btn icon="table" label="Insert table" onClick={() => void insertTableDialog(editor)} />
          <Btn icon="image" label="Insert picture" onClick={() => void actions.pickImage()} />
          <Btn icon="sign" label="Insert signature" onClick={actions.insertSignature} />
          <Btn
            icon="link"
            label="Insert or edit link (Ctrl+K in text)"
            pressed={s.link}
            onClick={() => void editLink(editor)}
          />
          <Btn
            icon="pageBreak"
            label="Page break (Ctrl+Enter)"
            onClick={() =>
              chain()
                .insertContent([{ type: 'pageBreak' }])
                .run()
            }
          />
          <Btn icon="header" label="Header, footer & page numbers" onClick={actions.headerFooter} />
        </>
      ) : null}
      {tab === 'layout' ? (
        <>
          <button className="btn" onClick={actions.pageSetup}>
            Page setup (size, margins, orientation)…
          </button>
          <button className="btn" onClick={actions.headerFooter}>
            Header &amp; footer…
          </button>
          <button className="btn" onClick={actions.exportPdf}>
            Export as PDF…
          </button>
        </>
      ) : null}
      {tab === 'table' ? (
        <>
          <Btn icon="table" label="Insert table" onClick={() => void insertTableDialog(editor)} />
          <span className="sep" />
          <button
            className="btn"
            disabled={!s.inTable}
            onClick={() => chain().addRowBefore().run()}
          >
            Row above
          </button>
          <button className="btn" disabled={!s.inTable} onClick={() => chain().addRowAfter().run()}>
            Row below
          </button>
          <button
            className="btn"
            disabled={!s.inTable}
            onClick={() => chain().addColumnBefore().run()}
          >
            Column left
          </button>
          <button
            className="btn"
            disabled={!s.inTable}
            onClick={() => chain().addColumnAfter().run()}
          >
            Column right
          </button>
          <button className="btn" disabled={!s.inTable} onClick={() => chain().deleteRow().run()}>
            Delete row
          </button>
          <button
            className="btn"
            disabled={!s.inTable}
            onClick={() => chain().deleteColumn().run()}
          >
            Delete column
          </button>
          <button className="btn" disabled={!s.cellSel} onClick={() => chain().mergeCells().run()}>
            Merge cells
          </button>
          <button className="btn" disabled={!s.inTable} onClick={() => chain().splitCell().run()}>
            Split cell
          </button>
          <label className="row" title="Cell shading">
            Shading
            <input
              type="color"
              aria-label="Cell shading"
              disabled={!s.inTable}
              defaultValue="#ffffff"
              onChange={(e) => chain().setCellAttribute('background', e.target.value).run()}
            />
          </label>
          <button className="btn" disabled={!s.inTable} onClick={() => toggleBorders(editor)}>
            Borders on/off
          </button>
          <button
            className="btn danger"
            disabled={!s.inTable}
            onClick={() => chain().deleteTable().run()}
          >
            Delete table
          </button>
        </>
      ) : null}
      {tab === 'review' ? (
        <>
          <Btn icon="search" label="Find and replace (Ctrl+F)" onClick={actions.find} />
        </>
      ) : null}
    </div>
  );
}

function toggleBorders(editor: Editor) {
  const { state } = editor;
  const $from = state.selection.$from;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.name !== 'table') continue;
    const xml =
      (node.attrs.tblPrXml as string | null) ??
      '<w:tblPr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>';
    const has =
      /<w:tblBorders[\s>]/.test(xml) &&
      !/w:val="(none|nil)"/.test(xml.match(/<w:tblBorders[\s\S]*?<\/w:tblBorders>/)?.[0] ?? '');
    const val = has ? 'nil' : 'single';
    const borders =
      '<w:tblBorders>' +
      ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
        .map((s) => `<w:${s} w:val="${val}" w:sz="4" w:space="0" w:color="auto"/>`)
        .join('') +
      '</w:tblBorders>';
    let next = xml.replace(/<w:tblBorders[\s\S]*?<\/w:tblBorders>|<w:tblBorders\/>/, '');
    next = /<w:tblPr[^>]*\/>/.test(next)
      ? next.replace(/<w:tblPr([^>]*)\/>/, `<w:tblPr$1>${borders}</w:tblPr>`)
      : next.replace(/<\/w:tblPr>/, `${borders}</w:tblPr>`);
    editor.view.dispatch(
      state.tr.setNodeMarkup($from.before(d), undefined, { ...node.attrs, tblPrXml: next }),
    );
    toast(has ? 'Table borders removed.' : 'Table borders added.', 'info', 1800);
    return;
  }
}

async function insertTableDialog(editor: Editor) {
  const r = await openDialog<{ rows: number; cols: number } | null>((close) => (
    <TableBody close={close} />
  ));
  if (r)
    editor.chain().focus().insertTable({ rows: r.rows, cols: r.cols, withHeaderRow: false }).run();
}

function TableBody({ close }: { close: (v: { rows: number; cols: number } | null) => void }) {
  const [rows, setRows] = useState(3);
  const [cols, setCols] = useState(3);
  return (
    <Dialog
      title="Insert table"
      onCancel={() => close(null)}
      footer={
        <>
          <button className="btn" onClick={() => close(null)}>
            Cancel
          </button>
          <button
            className="btn primary"
            onClick={() => close({ rows: Math.max(1, rows), cols: Math.max(1, cols) })}
          >
            Insert
          </button>
        </>
      }
    >
      <div className="row">
        <label className="field">
          Rows
          <input
            type="number"
            min={1}
            max={200}
            value={rows}
            onChange={(e) => setRows(Number(e.target.value))}
          />
        </label>
        <label className="field">
          Columns
          <input
            type="number"
            min={1}
            max={30}
            value={cols}
            onChange={(e) => setCols(Number(e.target.value))}
          />
        </label>
      </div>
    </Dialog>
  );
}

async function editLink(editor: Editor) {
  const prev = (editor.getAttributes('link').href as string | undefined) ?? '';
  const href = await promptText(
    'Link',
    'Address (https://…, mailto:… or #bookmark). Leave empty to remove.',
    { initial: prev },
  );
  if (href === null) return;
  if (!href.trim()) {
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    return;
  }
  const clean = href.trim();
  if (!/^(https?:|mailto:|#)/i.test(clean)) {
    await alertDialog('Link', 'Links must start with https://, http://, mailto: or #.');
    return;
  }
  if (editor.state.selection.empty && !prev) {
    editor
      .chain()
      .focus()
      .insertContent({
        type: 'text',
        text: clean,
        marks: [{ type: 'link', attrs: { href: clean } }],
      })
      .run();
  } else {
    editor.chain().focus().extendMarkRange('link').setLink({ href: clean }).run();
  }
}

function FindReplace({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [rep, setRep] = useState('');
  const [cs, setCs] = useState(false);
  const [idx, setIdx] = useState(0);
  const matches = useMemo(() => findMatches(editor.state.doc, q, cs), [editor.state.doc, q, cs]);
  useEffect(() => {
    editor.view.dispatch(editor.state.tr.setMeta(findKey, { query: q, caseSensitive: cs }));
    return () => {
      if (!editor.isDestroyed)
        editor.view.dispatch(editor.state.tr.setMeta(findKey, { query: '', caseSensitive: false }));
    };
  }, [editor, q, cs]);
  const go = (i: number) => {
    if (!matches.length) return;
    const n = ((i % matches.length) + matches.length) % matches.length;
    setIdx(n);
    const m = matches[n]!;
    editor.chain().setTextSelection(m).scrollIntoView().run();
  };
  const replaceOne = () => {
    const m = matches[idx];
    if (!m) return;
    editor.chain().focus().insertContentAt(m, rep).run();
  };
  const replaceAll = () => {
    if (!matches.length) return;
    let tr = editor.state.tr;
    for (const m of [...matches].reverse()) {
      tr = rep ? tr.insertText(rep, m.from, m.to) : tr.delete(m.from, m.to);
    }
    editor.view.dispatch(tr);
    toast(
      `Replaced ${matches.length} occurrence${matches.length === 1 ? '' : 's'}.`,
      'success',
      2500,
    );
  };
  return (
    <div className="findbar" role="search">
      <input
        type="search"
        autoFocus
        placeholder="Find"
        aria-label="Find"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setIdx(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') go(e.shiftKey ? idx - 1 : idx + 1);
          if (e.key === 'Escape') onClose();
        }}
      />
      <span className="muted" aria-live="polite">
        {q ? `${matches.length ? idx + 1 : 0}/${matches.length}` : ''}
      </span>
      <Btn icon="undo" label="Previous match" onClick={() => go(idx - 1)} />
      <Btn icon="redo" label="Next match" onClick={() => go(idx + 1)} />
      <input
        type="text"
        placeholder="Replace with"
        aria-label="Replace with"
        value={rep}
        onChange={(e) => setRep(e.target.value)}
      />
      <button className="btn" onClick={replaceOne} disabled={!matches.length}>
        Replace
      </button>
      <button className="btn" onClick={replaceAll} disabled={!matches.length}>
        Replace all
      </button>
      <label className="row">
        <input type="checkbox" checked={cs} onChange={(e) => setCs(e.target.checked)} /> Match case
      </label>
      <span className="spacer" />
      <Btn icon="close" label="Close find" onClick={onClose} />
    </div>
  );
}

function PageSetupBody({
  initial,
  close,
}: {
  initial: PageSetup;
  close: (v: PageSetup | null) => void;
}) {
  const [s, setS] = useState(initial);
  const mm = (tw: number) => Math.round((tw / 1440) * 25.4 * 10) / 10;
  const tw = (v: number) => Math.round((v / 25.4) * 1440);
  const paper =
    Object.entries(PAPER).find(
      ([, [w, h]]) =>
        Math.abs(w - Math.min(s.width, s.height)) < 20 &&
        Math.abs(h - Math.max(s.width, s.height)) < 20,
    )?.[0] ?? 'Custom';
  const setPaper = (name: string) => {
    const p = PAPER[name];
    if (!p) return;
    const [w, h] = s.orientation === 'landscape' ? [p[1], p[0]] : p;
    setS({ ...s, width: w, height: h });
  };
  const setOrientation = (o: PageSetup['orientation']) => {
    if (o === s.orientation) return;
    setS({ ...s, orientation: o, width: s.height, height: s.width });
  };
  const margin = (
    k: 'marginTop' | 'marginBottom' | 'marginLeft' | 'marginRight',
    label: string,
  ) => (
    <label className="field">
      {label} (mm)
      <input
        type="number"
        step={0.5}
        min={0}
        value={mm(s[k])}
        onChange={(e) => setS({ ...s, [k]: tw(Number(e.target.value)) })}
      />
    </label>
  );
  return (
    <Dialog
      title="Page setup"
      onCancel={() => close(null)}
      footer={
        <>
          <button className="btn" onClick={() => close(null)}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => close(s)}>
            Apply
          </button>
        </>
      }
    >
      <div className="row">
        <label className="field">
          Paper size
          <select value={paper} onChange={(e) => setPaper(e.target.value)}>
            {Object.keys(PAPER).map((k) => (
              <option key={k}>{k}</option>
            ))}
            {paper === 'Custom' ? <option>Custom</option> : null}
          </select>
        </label>
        <label className="field">
          Orientation
          <select
            value={s.orientation}
            onChange={(e) => setOrientation(e.target.value as PageSetup['orientation'])}
          >
            <option value="portrait">Portrait</option>
            <option value="landscape">Landscape</option>
          </select>
        </label>
      </div>
      <div className="row">
        {margin('marginTop', 'Top')}
        {margin('marginBottom', 'Bottom')}
      </div>
      <div className="row">
        {margin('marginLeft', 'Left')}
        {margin('marginRight', 'Right')}
      </div>
    </Dialog>
  );
}

function HeaderFooterBody({
  header,
  footer,
  close,
}: {
  header: { text: string | null; editable: boolean };
  footer: { text: string | null; editable: boolean };
  close: (v: { header: string; footer: string } | null) => void;
}) {
  const [h, setH] = useState(header.text ?? '');
  const [f, setF] = useState(footer.text ?? '');
  const area = (label: string, value: string, set: (v: string) => void, editable: boolean) => (
    <label className="field">
      {label}
      <textarea rows={2} value={value} disabled={!editable} onChange={(e) => set(e.target.value)} />
      {!editable ? (
        <span className="muted">
          This {label.toLowerCase()} has content PageMage keeps as is (pictures, tables or special
          fields).
        </span>
      ) : null}
      {editable ? (
        <span className="row">
          <button className="btn" type="button" onClick={() => set(`${value}{PAGE}`)}>
            Insert page number
          </button>
          <button className="btn" type="button" onClick={() => set(`${value}{NUMPAGES}`)}>
            Insert page count
          </button>
        </span>
      ) : null}
    </label>
  );
  return (
    <Dialog
      title="Header & footer"
      onCancel={() => close(null)}
      footer={
        <>
          <button className="btn" onClick={() => close(null)}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => close({ header: h, footer: f })}>
            Apply
          </button>
        </>
      }
    >
      {area('Header', h, setH, header.editable)}
      {area('Footer', f, setF, footer.editable)}
      <p className="muted" style={{ margin: 0 }}>
        {'{PAGE}'} becomes the page number and {'{NUMPAGES}'} the page count. Applies to the default
        header and footer.
      </p>
    </Dialog>
  );
}

function docxCommands(
  editor: Editor,
  a: {
    pageSetupDialog: () => Promise<void>;
    headerFooterDialog: () => Promise<void>;
    exportPdf: () => Promise<void>;
    insertSignature: () => Promise<void>;
    insertImage: () => Promise<void>;
    toggleFind: () => void;
    convertToPdf: () => Promise<void>;
  },
): Command[] {
  const c = () => editor.chain().focus();
  const section = 'Word';
  return [
    {
      id: 'dx-bold',
      title: 'Bold',
      shortcut: 'Ctrl+B',
      section,
      run: () => void c().toggleBold().run(),
    },
    {
      id: 'dx-italic',
      title: 'Italic',
      shortcut: 'Ctrl+I',
      section,
      run: () => void c().toggleItalic().run(),
    },
    {
      id: 'dx-underline',
      title: 'Underline',
      shortcut: 'Ctrl+U',
      section,
      run: () => void c().toggleUnderline().run(),
    },
    {
      id: 'dx-pagebreak',
      title: 'Insert page break',
      shortcut: 'Ctrl+Enter',
      section,
      run: () =>
        void c()
          .insertContent([{ type: 'pageBreak' }])
          .run(),
    },
    { id: 'dx-table', title: 'Insert table…', section, run: () => insertTableDialog(editor) },
    { id: 'dx-image', title: 'Insert picture…', section, run: a.insertImage },
    { id: 'dx-signature', title: 'Insert signature…', section, run: a.insertSignature },
    { id: 'dx-link', title: 'Insert or edit link…', section, run: () => editLink(editor) },
    { id: 'dx-pagesetup', title: 'Page setup…', section, run: a.pageSetupDialog },
    { id: 'dx-hf', title: 'Header, footer and page numbers…', section, run: a.headerFooterDialog },
    { id: 'dx-pdf', title: 'Export as PDF…', section, run: a.exportPdf },
    { id: 'dx-replace', title: 'Find and replace', shortcut: 'Ctrl+H', section, run: a.toggleFind },
    {
      id: 'dx-left',
      title: 'Align left',
      shortcut: 'Ctrl+L',
      section,
      run: () => setParaAttrs(editor, { align: 'left' }),
    },
    {
      id: 'dx-center',
      title: 'Centre',
      shortcut: 'Ctrl+E',
      section,
      run: () => setParaAttrs(editor, { align: 'center' }),
    },
    {
      id: 'dx-right',
      title: 'Align right',
      shortcut: 'Ctrl+R',
      section,
      run: () => setParaAttrs(editor, { align: 'right' }),
    },
    {
      id: 'dx-justify',
      title: 'Justify',
      shortcut: 'Ctrl+J',
      section,
      run: () => setParaAttrs(editor, { align: 'justify' }),
    },
    {
      id: 'dx-clear',
      title: 'Clear formatting',
      shortcut: 'Ctrl+Space',
      section,
      run: () => void c().unsetAllMarks().run(),
    },
  ];
}
