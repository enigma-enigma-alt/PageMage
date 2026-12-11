/** PDF editor: viewer, page management, markup, forms, signatures, text editing, redaction, OCR. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FILTERS, markDirty, pdfPasswords, saveTab } from '../app/actions';
import { History } from '../app/history';
import { registerCommands, type Command } from '../app/commands';
import { getSettings } from '../app/settings';
import {
  errorMessage,
  registerHandle,
  setState,
  toast,
  updateTab,
  withBusy,
  type Tab,
} from '../app/store';
import { getBackend } from '../platform/backend';
import { ERASE_TEXT_OPTIONS, REDACTION_OPTIONS } from '../platform/types';
import { Icon } from '../ui/Icon';
import { Dialog, alertDialog, confirmDialog, openDialog, promptText } from '../ui/dialogs';
import {
  addItem,
  createModel,
  findItem,
  hexToRgb,
  itemBounds,
  newId,
  normRect,
  remapOverlays,
  removeItem,
  resizeItem,
  rgbToHex,
  translateItem,
  updateItem,
  type OverlayItem,
  type PdfModel,
  type PdfRect,
  type Pt,
  type StandardFontName,
} from './model';
import {
  deletePages,
  drawTextEdit,
  exportPdf,
  extractPages,
  hasPendingRedactions,
  insertBlankPage,
  insertPdfPages,
  moveBefore,
  readFormFields,
  reorderPages,
  rotatePages,
  type FormFieldInfo,
} from './ops';
import { PageView, type Draft, type PageSize, type PointerInfo } from './PageView';
import {
  closePdfJs,
  getTextRuns,
  groupBlocks,
  openPdfJs,
  type PDFDocumentProxy,
  type TextBlock,
  type TextRun,
} from './pdfjs';

type Tool =
  | 'select'
  | 'hand'
  | 'editText'
  | 'highlight'
  | 'underline'
  | 'strike'
  | 'ink'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'text'
  | 'note'
  | 'stamp'
  | 'image'
  | 'signature'
  | 'redact'
  | 'fieldText'
  | 'fieldCheckbox'
  | 'fieldRadio'
  | 'fieldDropdown';

type RibbonTab = 'home' | 'edit' | 'annotate' | 'pages' | 'forms' | 'protect';

interface ToolOptions {
  color: string;
  highlight: string;
  width: number;
  opacity: number;
  fontSize: number;
  font: StandardFontName;
  stamp: string;
  fill: boolean;
}

const STAMPS = [
  'Approved',
  'Rejected',
  'Draft',
  'Confidential',
  'Final',
  'Reviewed',
  'Paid',
  'Void',
];
const MAX_HISTORY = 40;

function cursorFor(tool: Tool): string {
  switch (tool) {
    case 'select':
      return 'default';
    case 'hand':
      return 'grab';
    case 'editText':
      return 'text';
    case 'highlight':
    case 'underline':
    case 'strike':
      return 'text';
    default:
      return 'crosshair';
  }
}

/** Rects of text runs that intersect a drag rectangle, merged per line. */
function snapToText(runs: TextRun[], area: PdfRect): PdfRect[] {
  const a = normRect(area);
  const hits = runs
    .filter((r) => Math.abs(r.angle) < 1)
    .map((r) => ({
      x0: r.x,
      y0: r.y - r.fontSize * 0.22,
      x1: r.x + r.width,
      y1: r.y + r.fontSize * 0.82,
      run: r,
    }))
    .filter((b) => b.x0 < a.x1 && b.x1 > a.x0 && b.y0 < a.y1 && b.y1 > a.y0);
  // Clip horizontally to the drag area on the first/last lines (approx. by characters).
  const lines = new Map<number, PdfRect>();
  for (const h of hits) {
    const perChar = h.run.str.length ? (h.x1 - h.x0) / h.run.str.length : 0;
    let x0 = h.x0;
    let x1 = h.x1;
    if (perChar > 0) {
      if (a.x0 > x0) x0 = h.x0 + Math.floor((a.x0 - h.x0) / perChar) * perChar;
      if (a.x1 < x1) x1 = h.x0 + Math.ceil((a.x1 - h.x0) / perChar) * perChar;
    }
    const key = Math.round(h.run.y);
    const cur = lines.get(key);
    lines.set(
      key,
      cur
        ? {
            x0: Math.min(cur.x0, x0),
            y0: Math.min(cur.y0, h.y0),
            x1: Math.max(cur.x1, x1),
            y1: Math.max(cur.y1, h.y1),
          }
        : { x0, y0: h.y0, x1, y1: h.y1 },
    );
  }
  return [...lines.values()];
}

export default function PdfEditor({ tab, active }: { tab: Tab; active: boolean }) {
  const historyRef = useRef<History<PdfModel> | null>(null);
  const [model, setModel] = useState<PdfModel | null>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [docVersion, setDocVersion] = useState(0);
  const [sizes, setSizes] = useState<PageSize[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [scale, setScale] = useState(1.25);
  const [tool, setTool] = useState<Tool>('select');
  const [ribbon, setRibbon] = useState<RibbonTab>('home');
  const [opts, setOpts] = useState<ToolOptions>({
    color: '#d32f2f',
    highlight: '#ffeb3b',
    width: 2,
    opacity: 1,
    fontSize: 12,
    font: 'Helvetica',
    stamp: 'Approved',
    fill: false,
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [selPages, setSelPages] = useState<number[]>([0]);
  const [draft, setDraft] = useState<(Draft & { page: number }) | null>(null);
  const [fields, setFields] = useState<FormFieldInfo[]>([]);
  const [blocks, setBlocks] = useState<Map<number, TextBlock[]>>(new Map());
  const [editing, setEditing] = useState<{ page: number; block: TextBlock; text: string } | null>(
    null,
  );
  const [findOpen, setFindOpen] = useState(false);
  const [findHits, setFindHits] = useState<Map<number, PdfRect[]>>(new Map());
  const [currentPage, setCurrentPage] = useState(0);
  const [pendingSig, setPendingSig] = useState<{
    png: Uint8Array;
    width: number;
    height: number;
  } | null>(null);
  const [pendingImage, setPendingImage] = useState<{
    data: Uint8Array;
    mime: 'image/png' | 'image/jpeg';
    width: number;
    height: number;
  } | null>(null);
  const savedRef = useRef<PdfModel | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const visiblePages = useRef(new Set<number>());
  const runsCache = useRef(new Map<string, TextRun[]>());
  const dragRef = useRef<{
    mode: 'move' | 'resize' | 'rotate' | 'draw' | 'pan';
    start: Pt;
    page: number;
    itemId?: string;
    orig?: OverlayItem;
    handle?: string;
    scrollStart?: { x: number; y: number; cx: number; cy: number };
  } | null>(null);

  // ----- Loading -----------------------------------------------------------
  const loadPdfJs = useCallback(async (bytes: Uint8Array) => {
    const doc = await openPdfJs(bytes);
    const s: PageSize[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const vp = (await doc.getPage(i)).getViewport({ scale: 1 });
      s.push({ width: vp.width, height: vp.height });
    }
    runsCache.current.clear();
    setPdf((old) => {
      void closePdfJs(old);
      return doc;
    });
    setSizes(s);
    setDocVersion((v) => v + 1);
    setBlocks(new Map());
    try {
      setFields(await readFormFields(bytes));
    } catch {
      setFields([]);
    }
    return doc.numPages;
  }, []);

  useEffect(() => {
    const bytes = tab.initialBytes;
    if (!bytes) return;
    let cancelled = false;
    void (async () => {
      try {
        const n = await loadPdfJs(bytes);
        if (cancelled) return;
        const m: PdfModel = {
          ...createModel(bytes, n),
          password: pdfPasswords.get(tab.id) ?? null,
        };
        historyRef.current = new History(m, MAX_HISTORY);
        savedRef.current = tab.dirty ? null : m;
        setModel(m);
        updateTab(tab.id, { initialBytes: null });
      } catch (e) {
        if (!cancelled) setError(errorMessage(e));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => void closePdfJs(pdf), [pdf]);

  // ----- Model updates ------------------------------------------------------
  const commit = useCallback(
    async (next: PdfModel, opts2: { bytesChanged?: boolean } = {}) => {
      const h = historyRef.current;
      if (!h) return;
      h.push(next);
      setModel(next);
      markDirty(tab.id, next !== savedRef.current);
      if (opts2.bytesChanged) await loadPdfJs(next.bytes);
    },
    [tab.id, loadPdfJs],
  );

  const applyHistory = useCallback(
    async (dir: 'undo' | 'redo') => {
      const h = historyRef.current;
      if (!h) return;
      const before = h.current;
      const next = dir === 'undo' ? h.undo() : h.redo();
      if (next === before) return;
      setModel(next);
      setSelected(null);
      markDirty(tab.id, next !== savedRef.current);
      if (next.bytes !== before.bytes) await loadPdfJs(next.bytes);
    },
    [tab.id, loadPdfJs],
  );

  const modelRef = useRef(model);
  modelRef.current = model;
  const cur = () => modelRef.current!;

  const runsFor = useCallback(
    async (page: number): Promise<TextRun[]> => {
      const key = `${docVersion}:${page}`;
      const hit = runsCache.current.get(key);
      if (hit) return hit;
      if (!pdf) return [];
      const runs = await getTextRuns(await pdf.getPage(page + 1));
      runsCache.current.set(key, runs);
      return runs;
    },
    [pdf, docVersion],
  );

  // Text blocks for the edit-text tool.
  useEffect(() => {
    if (tool !== 'editText' || !pdf) return;
    let cancelled = false;
    void (async () => {
      const pages = [...visiblePages.current].sort((a, b) => a - b);
      const next = new Map(blocks);
      for (const p of pages) {
        if (next.has(p)) continue;
        next.set(p, groupBlocks(await runsFor(p)));
      }
      if (!cancelled) setBlocks(next);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, pdf, docVersion, currentPage]);

  // ----- Export / handle ----------------------------------------------------
  const exportBytes = useCallback(async () => {
    const m = cur();
    if (hasPendingRedactions(m)) {
      const r = await confirmDialog(
        'Pending redactions',
        'This document has redaction marks that have not been applied. Saved files never contain unapplied marks. Apply them now (the covered content is removed permanently)?',
        { ok: 'Apply and save', extra: 'Save without them', cancel: 'Cancel' },
      );
      if (r === 'cancel') throw new Error('cancelled');
      if (r === 'ok') await applyRedactions();
    }
    const backend = await getBackend();
    let out = await exportPdf(cur(), {
      author: getSettings().authorName,
      loadSystemFont: backend.native ? (n) => backend.systemFont(n) : null,
    });
    const pw = cur().password;
    if (pw) out = await backend.pdfEncrypt(out, pw);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const exportRef = useRef(exportBytes);
  exportRef.current = exportBytes;

  const zoomFit = useCallback(
    (mode: 'width' | 'page') => {
      const el = scrollRef.current;
      const s = sizes[currentPage] ?? sizes[0];
      if (!el || !s) return;
      const sw = (el.clientWidth - 48) / s.width;
      const sh = (el.clientHeight - 48) / s.height;
      setScale(Math.max(0.2, Math.min(6, mode === 'width' ? sw : Math.min(sw, sh))));
    },
    [sizes, currentPage],
  );

  useEffect(() => {
    if (!model) return;
    return registerHandle(tab.id, {
      kind: 'pdf',
      exportBytes: () => exportRef.current(),
      snapshot: async () =>
        exportPdf(cur(), { author: getSettings().authorName, loadSystemFont: null }),
      undo: () => void applyHistory('undo'),
      redo: () => void applyHistory('redo'),
      canUndo: () => !!historyRef.current?.canUndo,
      canRedo: () => !!historyRef.current?.canRedo,
      markSaved: () => {
        savedRef.current = cur();
      },
      zoomIn: () => setScale((s) => Math.min(6, +(s * 1.15).toFixed(3))),
      zoomOut: () => setScale((s) => Math.max(0.2, +(s / 1.15).toFixed(3))),
      zoomFit,
      find: () => setFindOpen(true),
      print: () => void printPdf(),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!model, tab.id, applyHistory, zoomFit]);

  // ----- Printing -----------------------------------------------------------
  const printPdf = useCallback(async () => {
    if (!pdf) return;
    const container = document.createElement('div');
    container.className = 'print-only';
    container.setAttribute('aria-hidden', 'true');
    try {
      await withBusy('Preparing pages for printing…', async () => {
        const bytes = await exportPdf(cur(), {
          author: getSettings().authorName,
          loadSystemFont: null,
        });
        const doc = await openPdfJs(bytes);
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i);
          const vp = page.getViewport({ scale: 2 });
          const c = document.createElement('canvas');
          c.width = vp.width;
          c.height = vp.height;
          await page.render({ canvas: c, canvasContext: c.getContext('2d')!, viewport: vp })
            .promise;
          const img = document.createElement('img');
          img.src = c.toDataURL('image/png');
          img.style.cssText = 'width:100%;page-break-after:always;display:block';
          container.appendChild(img);
        }
        await closePdfJs(doc);
      });
      const style = document.createElement('style');
      style.textContent =
        '@media print{body>*:not(.print-only){display:none!important}.print-only{display:block!important}} .print-only{display:none}';
      container.appendChild(style);
      document.body.appendChild(container);
      window.print();
    } finally {
      setTimeout(() => container.remove(), 1000);
    }
  }, [pdf]);

  // ----- Item helpers ------------------------------------------------------
  const base = (): { id: string; opacity: number } => ({ id: newId(), opacity: opts.opacity });

  const addAndSelect = (page: number, it: OverlayItem) => {
    void commit(addItem(cur(), page, it));
    setSelected(it.id);
  };

  const deleteSelected = useCallback(() => {
    if (!selected) return;
    const f = findItem(cur(), selected);
    if (!f) return;
    void commit(removeItem(cur(), f.page, selected));
    setSelected(null);
  }, [selected, commit]);

  // ----- Pointer handling ---------------------------------------------------
  const onPointerDown = (info: PointerInfo, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const m = cur();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    setCurrentPage(info.page);
    if (tool === 'hand') {
      const el = scrollRef.current!;
      dragRef.current = {
        mode: 'pan',
        start: info.pt,
        page: info.page,
        scrollStart: { x: el.scrollLeft, y: el.scrollTop, cx: e.clientX, cy: e.clientY },
      };
      return;
    }
    if (tool === 'select') {
      const sel = selected ? findItem(m, selected) : null;
      if (info.handle && sel) {
        dragRef.current = {
          mode: info.handle === 'rotate' ? 'rotate' : 'resize',
          start: info.pt,
          page: sel.page,
          itemId: sel.item.id,
          orig: sel.item,
          handle: info.handle,
        };
        return;
      }
      if (info.itemId) {
        const f = findItem(m, info.itemId);
        setSelected(info.itemId);
        if (f)
          dragRef.current = {
            mode: 'move',
            start: info.pt,
            page: f.page,
            itemId: f.item.id,
            orig: f.item,
          };
        return;
      }
      setSelected(null);
      return;
    }
    if (tool === 'note' || tool === 'stamp' || tool === 'image' || tool === 'signature') return; // handled on up
    if (tool === 'editText') return;
    dragRef.current = { mode: 'draw', start: info.pt, page: info.page };
    setDraft({
      kind: tool,
      page: info.page,
      x0: info.pt.x,
      y0: info.pt.y,
      x1: info.pt.x,
      y1: info.pt.y,
      points: tool === 'ink' ? [info.pt] : undefined,
    });
  };

  const onPointerMove = (info: PointerInfo, e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    if (d.mode === 'pan' && d.scrollStart) {
      const el = scrollRef.current!;
      el.scrollLeft = d.scrollStart.x - (e.clientX - d.scrollStart.cx);
      el.scrollTop = d.scrollStart.y - (e.clientY - d.scrollStart.cy);
      return;
    }
    if (info.page !== d.page) return;
    if (d.mode === 'draw') {
      setDraft((dr) => {
        if (!dr) return dr;
        if (dr.points)
          return { ...dr, x1: info.pt.x, y1: info.pt.y, points: [...dr.points, info.pt] };
        let { x, y } = info.pt;
        if (info.shift && (dr.kind === 'line' || dr.kind === 'arrow')) {
          const dx = x - dr.x0;
          const dy = y - dr.y0;
          const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
          const len = Math.hypot(dx, dy);
          x = dr.x0 + Math.cos(ang) * len;
          y = dr.y0 + Math.sin(ang) * len;
        }
        return { ...dr, x1: x, y1: y };
      });
      return;
    }
    if (!d.orig || !d.itemId) return;
    const dx = info.pt.x - d.start.x;
    const dy = info.pt.y - d.start.y;
    let next: OverlayItem = d.orig;
    if (d.mode === 'move') next = translateItem(d.orig, dx, dy);
    else if (d.mode === 'resize') {
      const b = itemBounds(d.orig);
      const r = { ...b };
      if (d.handle?.includes('w')) r.x0 = b.x0 + dx;
      if (d.handle?.includes('e')) r.x1 = b.x1 + dx;
      if (d.handle?.includes('s')) r.y0 = b.y0 + dy;
      if (d.handle?.includes('n')) r.y1 = b.y1 + dy;
      if ((d.orig.type === 'image' || info.shift) && b.x1 - b.x0 > 0) {
        // Keep aspect ratio.
        const ratio = (b.y1 - b.y0) / (b.x1 - b.x0);
        const w = Math.abs(r.x1 - r.x0);
        if (d.handle?.includes('s')) r.y0 = r.y1 - w * ratio;
        else r.y1 = r.y0 + w * ratio;
      }
      next = resizeItem(d.orig, normRect(r));
    } else if (d.mode === 'rotate' && d.orig.type === 'image') {
      const b = itemBounds(d.orig);
      const cx = (b.x0 + b.x1) / 2;
      const cy = (b.y0 + b.y1) / 2;
      const ang = (Math.atan2(info.pt.x - cx, info.pt.y - cy) * 180) / Math.PI;
      next = { ...d.orig, rotation: info.shift ? Math.round(ang / 15) * 15 : Math.round(ang) };
    }
    const m = cur();
    const overlays = m.overlays.slice();
    overlays[d.page] = (overlays[d.page] ?? []).map((it) => (it.id === d.itemId ? next : it));
    // Live preview without creating history steps.
    historyRef.current?.replace({ ...m, overlays });
    setModel({ ...m, overlays });
  };

  const onPointerUp = (info: PointerInfo) => {
    const d = dragRef.current;
    dragRef.current = null;
    if (d && (d.mode === 'move' || d.mode === 'resize' || d.mode === 'rotate') && d.orig) {
      // Turn the live preview into one undo step.
      const h = historyRef.current!;
      const finalModel = h.current;
      const reverted = { ...finalModel, overlays: finalModel.overlays.slice() };
      reverted.overlays[d.page] = (reverted.overlays[d.page] ?? []).map((it) =>
        it.id === d.itemId ? d.orig! : it,
      );
      h.replace(reverted);
      if (
        JSON.stringify(itemBounds(d.orig)) !==
          JSON.stringify(itemBounds(findItem(finalModel, d.itemId!)?.item ?? d.orig)) ||
        d.mode === 'rotate'
      ) {
        void commit(finalModel);
      } else {
        setModel(reverted);
      }
      return;
    }
    const page = info.page;
    const pt = info.pt;
    const color = hexToRgb(opts.color);
    switch (tool) {
      case 'note': {
        void (async () => {
          const text = await promptText('Sticky note', 'Note text', { ok: 'Add note' });
          if (!text) return;
          addAndSelect(page, {
            ...base(),
            type: 'note',
            at: pt,
            text,
            author: getSettings().signerName,
            color: hexToRgb('#ffd54f'),
          });
        })();
        return;
      }
      case 'stamp': {
        const w = Math.max(90, opts.stamp.length * 13);
        addAndSelect(page, {
          ...base(),
          type: 'stamp',
          rect: { x0: pt.x - w / 2, y0: pt.y - 18, x1: pt.x + w / 2, y1: pt.y + 18 },
          label: opts.stamp,
          color: hexToRgb(
            opts.stamp === 'Approved' || opts.stamp === 'Paid' || opts.stamp === 'Final'
              ? '#2e7d32'
              : '#c62828',
          ),
        });
        setTool('select');
        return;
      }
      case 'image':
      case 'signature': {
        const src =
          tool === 'signature'
            ? pendingSig
              ? {
                  data: pendingSig.png,
                  mime: 'image/png' as const,
                  width: pendingSig.width,
                  height: pendingSig.height,
                }
              : null
            : pendingImage;
        if (!src) return;
        const targetW = tool === 'signature' ? 160 : Math.min(300, src.width * 0.75);
        const w = targetW;
        const h = (src.height / src.width) * w;
        addAndSelect(page, {
          ...base(),
          type: 'image',
          rect: { x0: pt.x - w / 2, y0: pt.y - h / 2, x1: pt.x + w / 2, y1: pt.y + h / 2 },
          data: src.data,
          mime: src.mime,
          rotation: 0,
          signature: tool === 'signature',
        });
        setTool('select');
        setPendingSig(null);
        setPendingImage(null);
        return;
      }
    }
    if (!d || d.mode !== 'draw' || !draft) return;
    const dr = draft;
    setDraft(null);
    const rect = normRect(dr);
    const tiny = rect.x1 - rect.x0 < 3 && rect.y1 - rect.y0 < 3;
    switch (tool) {
      case 'highlight':
      case 'underline':
      case 'strike': {
        void (async () => {
          const runs = await runsFor(dr.page);
          let rects = snapToText(
            runs,
            tiny ? { x0: rect.x0 - 1, y0: rect.y0 - 1, x1: rect.x1 + 1, y1: rect.y1 + 1 } : rect,
          );
          if (!rects.length) {
            if (tiny) return;
            rects = [rect];
          }
          addAndSelect(dr.page, {
            ...base(),
            type: 'markup',
            kind: tool,
            rects,
            color: hexToRgb(tool === 'highlight' ? opts.highlight : opts.color),
            opacity: tool === 'highlight' ? Math.min(opts.opacity, 0.45) : opts.opacity,
          });
        })();
        return;
      }
      case 'ink':
        if (dr.points && dr.points.length) {
          const pts = dr.points.filter(
            (p0, i, arr) => i === 0 || Math.hypot(p0.x - arr[i - 1]!.x, p0.y - arr[i - 1]!.y) > 0.4,
          );
          addAndSelect(dr.page, {
            ...base(),
            type: 'ink',
            strokes: [pts],
            color,
            width: opts.width,
          });
          setSelected(null);
        }
        return;
      case 'rect':
      case 'ellipse':
      case 'line':
      case 'arrow':
        if (tiny) return;
        addAndSelect(dr.page, {
          ...base(),
          type: 'shape',
          kind: tool,
          rect:
            tool === 'line' || tool === 'arrow'
              ? { x0: dr.x0, y0: dr.y0, x1: dr.x1, y1: dr.y1 }
              : rect,
          stroke: color,
          fill: opts.fill ? color : null,
          width: opts.width,
        });
        return;
      case 'text': {
        const r = tiny
          ? { x0: pt.x, y0: pt.y - opts.fontSize * 1.5, x1: pt.x + 200, y1: pt.y }
          : rect;
        void (async () => {
          const text = await promptText('Text box', 'Text', { ok: 'Add' });
          if (!text) return;
          addAndSelect(dr.page, {
            ...base(),
            type: 'text',
            rect: r,
            text,
            fontSize: opts.fontSize,
            color,
            font: opts.font,
          });
        })();
        return;
      }
      case 'redact':
        if (tiny) return;
        addAndSelect(dr.page, { ...base(), type: 'redact', rect, opacity: 1 });
        return;
      case 'fieldText':
      case 'fieldCheckbox':
      case 'fieldRadio':
      case 'fieldDropdown': {
        const kind = (
          {
            fieldText: 'text',
            fieldCheckbox: 'checkbox',
            fieldRadio: 'radio',
            fieldDropdown: 'dropdown',
          } as const
        )[tool];
        const r = tiny
          ? {
              x0: pt.x,
              y0: pt.y - (kind === 'text' || kind === 'dropdown' ? 20 : 14),
              x1: pt.x + (kind === 'text' || kind === 'dropdown' ? 160 : 14),
              y1: pt.y,
            }
          : rect;
        void (async () => {
          const name = await promptText(
            'New form field',
            kind === 'radio'
              ? 'Group name (radio buttons with the same name form one group)'
              : 'Field name',
            { initial: `${kind}${fields.length + 1}` },
          );
          if (!name) return;
          let options: string[] = [];
          if (kind === 'dropdown' || kind === 'radio') {
            const o = await promptText(
              kind === 'radio' ? 'Radio option' : 'Dropdown options',
              kind === 'radio' ? 'Value of this option' : 'Options, separated by commas',
              { initial: kind === 'radio' ? 'Option 1' : 'Option 1, Option 2' },
            );
            if (o === null) return;
            options = o
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean);
          }
          addAndSelect(dr.page, {
            ...base(),
            type: 'field',
            kind,
            name,
            rect: r,
            options,
            opacity: 1,
          });
        })();
        return;
      }
    }
  };

  const onDoubleClick = (info: PointerInfo) => {
    if (!info.itemId) return;
    const f = findItem(cur(), info.itemId);
    if (!f) return;
    if (f.item.type === 'text' || f.item.type === 'note') {
      const it = f.item;
      void (async () => {
        const text = await promptText(it.type === 'note' ? 'Edit note' : 'Edit text', 'Text', {
          initial: it.text,
        });
        if (text !== null) void commit(updateItem(cur(), f.page, it.id, { text }));
      })();
    }
  };

  // ----- Text editing in place -----------------------------------------------
  const commitTextEdit = useCallback(async () => {
    const ed = editing;
    if (!ed) return;
    setEditing(null);
    const newText = ed.text.replace(/\s+$/g, '');
    if (newText === ed.block.text) return;
    const backend = await getBackend();
    if (!backend.native) {
      toast('Editing existing PDF text needs the desktop app.', 'warning');
      return;
    }
    try {
      const b = ed.block;
      const pad = b.fontSize * 0.1;
      const erase = {
        x0: b.rect.x0 - pad,
        y0: b.rect.y0 - pad,
        x1: b.rect.x1 + pad,
        y1: b.rect.y1 + pad,
      };
      const { bytes, report } = await withBusy('Updating text…', () =>
        backend.redact(cur().bytes, [{ page: ed.page + 1, rects: [erase] }], ERASE_TEXT_OPTIONS),
      );
      if (report.glyphsRemoved === 0) {
        await alertDialog(
          'This text cannot be edited in place',
          'PageMage could not find this text in the page content. It may be part of an image or drawn as outlines. Use a text box or the redaction tool instead.',
        );
        return;
      }
      const r = await drawTextEdit(
        bytes,
        {
          page: ed.page,
          x: b.x,
          baseline: b.baseline,
          width: Math.max(b.width, 40),
          lineHeight: b.lineHeight,
          fontName: b.pdfFontName,
          fontSize: b.fontSize,
          color: [0, 0, 0],
          text: newText,
          angle: b.angle,
        },
        (n) => backend.systemFont(n),
      );
      await commit({ ...cur(), bytes: r.bytes }, { bytesChanged: true });
      if (r.matched !== 'system') {
        toast(
          r.matched === 'unicode-fallback'
            ? 'The original font is not installed; a Unicode system font was used.'
            : 'The original font is not installed (or is a subset); the closest standard font was used. Check the result.',
          'warning',
          7000,
        );
      }
    } catch (e) {
      toast(`Could not edit the text: ${errorMessage(e)}`, 'error');
    }
  }, [editing, commit]);

  // ----- Redaction ----------------------------------------------------------
  const applyRedactions = useCallback(async () => {
    const m = cur();
    const regions = m.overlays
      .map((items, page) => ({
        page: page + 1,
        rects: items
          .filter((i) => i.type === 'redact')
          .map((i) => normRect((i as { rect: PdfRect }).rect)),
      }))
      .filter((r) => r.rects.length);
    if (!regions.length) {
      toast('Mark areas with the Redact tool first.', 'info');
      return;
    }
    const backend = await getBackend();
    if (!backend.native) {
      toast('True redaction needs the desktop app.', 'warning');
      return;
    }
    const ok = await confirmDialog(
      'Apply redactions',
      `Permanently remove the text, image pixels and annotations under ${regions.reduce((s, r) => s + r.rects.length, 0)} marked area(s)? This cannot be undone after you save.`,
      { ok: 'Redact', danger: true },
    );
    if (ok !== 'ok') return;
    try {
      // Write pending markup first so it is redacted too.
      const flattened = await exportPdf(
        {
          ...m,
          overlays: m.overlays.map((items) => items.filter((i) => i.type !== 'redact')),
          fieldValues: m.fieldValues,
        },
        { author: getSettings().authorName, loadSystemFont: null },
      );
      const { bytes, report } = await withBusy('Redacting…', () =>
        backend.redact(flattened, regions, REDACTION_OPTIONS),
      );
      await commit(
        { ...m, bytes, overlays: m.overlays.map(() => []), fieldValues: {} },
        { bytesChanged: true },
      );
      toast(
        `Redacted: ${report.glyphsRemoved} characters removed, ${report.imagesEdited} image(s) cleaned, ${report.imagesRemoved} image(s) removed, ${report.annotationsRemoved} annotation(s) removed.`,
        'success',
        9000,
      );
    } catch (e) {
      toast(`Redaction failed: ${errorMessage(e)}`, 'error');
    }
  }, [commit]);

  const searchAndMark = useCallback(async () => {
    if (!pdf) return;
    const q = await promptText(
      'Find and redact',
      'Text to redact on every page (case-insensitive)',
      { ok: 'Mark matches' },
    );
    if (!q) return;
    let m = cur();
    let count = 0;
    for (let p = 0; p < pdf.numPages; p++) {
      for (const r of await findInRuns(await runsFor(p), q)) {
        m = addItem(m, p, { id: newId(), type: 'redact', rect: r, opacity: 1 });
        count++;
      }
    }
    if (!count) toast(`No matches for “${q}”.`, 'info');
    else {
      await commit(m);
      toast(
        `Marked ${count} match(es). Review them, then choose “Apply redactions”.`,
        'info',
        7000,
      );
    }
  }, [pdf, runsFor, commit]);

  // ----- OCR -----------------------------------------------------------------
  const runOcr = useCallback(async () => {
    if (!pdf) return;
    const choice = await confirmDialog(
      'Recognise text (OCR)',
      'PageMage will read the page images with its built-in English OCR and add an invisible text layer so the text can be searched and selected. This runs entirely on this computer and can take a while for many pages.',
      { ok: 'All pages', extra: `Selected (${selPages.length})`, cancel: 'Cancel' },
    );
    if (choice === 'cancel') return;
    const pages =
      choice === 'ok'
        ? Array.from({ length: pdf.numPages }, (_, i) => i)
        : [...selPages].sort((a, b) => a - b);
    const signal = { cancelled: false };
    try {
      const { recognizePages, addTextLayer } = await import('./ocr');
      setState({ busy: 'Starting OCR…' });
      const words = await recognizePages(
        pdf,
        pages,
        (p) =>
          setState({
            busy: `OCR page ${p.page + 1} (${pages.indexOf(p.page) + 1} of ${p.pageCount}): ${p.status} ${Math.round(p.progress * 100)}%`,
          }),
        signal,
      );
      const total = [...words.values()].reduce((s, w) => s + w.length, 0);
      if (!total) {
        toast('No text was recognised.', 'warning');
        return;
      }
      const bytes = await addTextLayer(cur().bytes, words);
      await commit({ ...cur(), bytes }, { bytesChanged: true });
      toast(`OCR added ${total} words. The text is now searchable.`, 'success');
    } catch (e) {
      toast(`OCR failed: ${errorMessage(e)}`, 'error');
    } finally {
      setState({ busy: null });
    }
  }, [pdf, selPages, commit]);

  // ----- Pages ------------------------------------------------------------------
  const structural = useCallback(
    async (label: string, fn: (m: PdfModel) => Promise<PdfModel>) => {
      try {
        const next = await withBusy(label, () => fn(cur()));
        await commit(next, { bytesChanged: true });
      } catch (e) {
        toast(errorMessage(e), 'error');
      }
    },
    [commit],
  );

  const pageOps = useMemo(
    () => ({
      rotate: (delta: number) =>
        structural('Rotating…', async (m) => ({
          ...m,
          bytes: await rotatePages(m.bytes, selPages, delta),
        })),
      remove: async () => {
        const ok = await confirmDialog('Delete pages', `Delete ${selPages.length} page(s)?`, {
          ok: 'Delete',
          danger: true,
        });
        if (ok !== 'ok') return;
        await structural('Deleting…', async (m) => {
          const keep = m.overlays.map((_, i) => i).filter((i) => !selPages.includes(i));
          return {
            ...m,
            bytes: await deletePages(m.bytes, selPages),
            overlays: remapOverlays(m.overlays, keep),
          };
        });
        setSelPages([Math.max(0, Math.min(...selPages) - 1)]);
      },
      insertBlank: (after: boolean) =>
        structural('Inserting…', async (m) => {
          const at = after ? Math.max(...selPages) + 1 : Math.min(...selPages);
          const order: (number | null)[] = m.overlays.map((_, i) => i);
          order.splice(at, 0, null);
          return {
            ...m,
            bytes: await insertBlankPage(m.bytes, at),
            overlays: remapOverlays(m.overlays, order),
          };
        }),
      insertFile: async () => {
        const backend = await getBackend();
        const [p] = await backend.pickOpen(FILTERS.pdf, false);
        if (!p) return;
        const other = await backend.readFile(p);
        await structural('Inserting pages…', async (m) => {
          const at = Math.max(...selPages) + 1;
          const r = await insertPdfPages(m.bytes, other, at);
          const order: (number | null)[] = m.overlays.map((_, i) => i);
          order.splice(at, 0, ...Array.from({ length: r.count }, () => null));
          return { ...m, bytes: r.bytes, overlays: remapOverlays(m.overlays, order) };
        });
      },
      move: (order: number[]) =>
        structural('Moving pages…', async (m) => ({
          ...m,
          bytes: await reorderPages(m.bytes, order),
          overlays: remapOverlays(m.overlays, order),
        })),
      extract: async () => {
        try {
          const flattened = await exportPdf(cur(), {
            author: getSettings().authorName,
            loadSystemFont: null,
          });
          const bytes = await extractPages(
            flattened,
            [...selPages].sort((a, b) => a - b),
          );
          const { addTab, newTabId } = await import('../app/store');
          addTab({
            id: newTabId(),
            kind: 'pdf',
            name: tab.name.replace(/\.pdf$/i, '') + `-pages.pdf`,
            path: null,
            dirty: true,
            initialBytes: bytes,
          });
        } catch (e) {
          toast(errorMessage(e), 'error');
        }
      },
      split: async () => {
        const { splitFlow } = await import('./pageTools');
        const flattened = await exportPdf(cur(), {
          author: getSettings().authorName,
          loadSystemFont: null,
        });
        await splitFlow(flattened, tab.name, sizes.length);
      },
      merge: async () => {
        const { mergeFilesFlow } = await import('./pageTools');
        const flattened = await exportPdf(cur(), {
          author: getSettings().authorName,
          loadSystemFont: null,
        });
        await mergeFilesFlow({ name: tab.name, bytes: flattened });
      },
    }),
    [selPages, structural, sizes.length, tab.name],
  );

  // ----- Password ---------------------------------------------------------------
  const passwordDialog = useCallback(async () => {
    const backend = await getBackend();
    if (!backend.native) {
      toast('Password protection needs the desktop app.', 'warning');
      return;
    }
    const m = cur();
    if (m.password) {
      const r = await confirmDialog(
        'Password protection',
        'This document is password protected. Remove the password when saving?',
        { ok: 'Remove password', extra: 'Change password', danger: true },
      );
      if (r === 'ok') {
        await commit({ ...m, password: null });
        toast('The password will be removed when you save.', 'info');
        return;
      }
      if (r !== 'extra') return;
    }
    const pw = await openDialog<string | null>((close) => <PasswordBody close={close} />);
    if (!pw) return;
    await commit({ ...cur(), password: pw });
    toast('The document will be encrypted (AES-256) when you save.', 'success');
  }, [commit]);

  // ----- Find ---------------------------------------------------------------------
  const runFind = useCallback(
    async (q: string) => {
      if (!pdf || !q) {
        setFindHits(new Map());
        return [] as { page: number; rect: PdfRect }[];
      }
      const hits = new Map<number, PdfRect[]>();
      const flat: { page: number; rect: PdfRect }[] = [];
      for (let p = 0; p < pdf.numPages; p++) {
        const rs = await findInRuns(await runsFor(p), q);
        if (rs.length) {
          hits.set(p, rs);
          rs.forEach((r) => flat.push({ page: p, rect: r }));
        }
      }
      setFindHits(hits);
      return flat;
    },
    [pdf, runsFor],
  );

  const scrollToPage = useCallback((p: number) => {
    const el = scrollRef.current?.querySelector(`[data-page="${p}"]`);
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    setCurrentPage(p);
  }, []);

  // ----- Commands -------------------------------------------------------------------
  const pickSignatureAndPlace = useCallback(async () => {
    const { pickSignature } = await import('./signatures');
    const s = await pickSignature();
    if (!s) return;
    setPendingSig(s);
    setTool('signature');
    toast('Click on the page where the signature should go.', 'info', 3500);
  }, []);

  const pickImageAndPlace = useCallback(async () => {
    const backend = await getBackend();
    const [p] = await backend.pickOpen(FILTERS.images, false);
    if (!p) return;
    const data = await backend.readFile(p);
    const mime = /\.png$/i.test(p) ? 'image/png' : 'image/jpeg';
    const img = new Image();
    img.src = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }));
    await img.decode().catch(() => {});
    setPendingImage({
      data,
      mime,
      width: img.naturalWidth || 300,
      height: img.naturalHeight || 200,
    });
    URL.revokeObjectURL(img.src);
    setTool('image');
    toast('Click on the page where the image should go.', 'info', 3500);
  }, []);

  const convertToDocx = useCallback(async () => {
    const { convertPdfBytesToDocx } = await import('../convert/flows');
    const bytes = await exportPdf(cur(), {
      author: getSettings().authorName,
      loadSystemFont: null,
    });
    await convertPdfBytesToDocx(bytes, tab.name);
  }, [tab.name]);

  useEffect(() => {
    if (!active || !model) return;
    const section = 'PDF';
    const t = (id: Tool, title: string, shortcut?: string): Command => ({
      id: `pdf-tool-${id}`,
      title: `Tool: ${title}`,
      shortcut,
      section,
      run: () => setTool(id),
    });
    return registerCommands(`pdf-${tab.id}`, () => [
      t('select', 'Select', 'V'),
      t('hand', 'Hand (pan)', 'H'),
      t('editText', 'Edit text', 'E'),
      t('highlight', 'Highlight', 'Alt+H'),
      t('underline', 'Underline', 'Alt+U'),
      t('strike', 'Strikethrough', 'Alt+S'),
      t('ink', 'Draw', 'P'),
      t('rect', 'Rectangle', 'R'),
      t('ellipse', 'Ellipse', 'O'),
      t('line', 'Line', 'L'),
      t('arrow', 'Arrow', 'A'),
      t('text', 'Text box', 'T'),
      t('note', 'Sticky note', 'N'),
      t('stamp', 'Stamp', 'S'),
      t('redact', 'Redact area', 'X'),
      {
        id: 'pdf-sign',
        title: 'Add signature…',
        section,
        shortcut: 'Ctrl+Shift+G',
        run: pickSignatureAndPlace,
      },
      { id: 'pdf-image', title: 'Insert image…', section, run: pickImageAndPlace },
      { id: 'pdf-apply-redact', title: 'Apply redactions', section, run: applyRedactions },
      { id: 'pdf-search-redact', title: 'Find and redact text…', section, run: searchAndMark },
      { id: 'pdf-ocr', title: 'Recognise text (OCR)…', section, run: runOcr },
      { id: 'pdf-password', title: 'Password protection…', section, run: passwordDialog },
      {
        id: 'pdf-rotate-r',
        title: 'Rotate selected pages right',
        section,
        shortcut: 'Ctrl+]',
        run: () => pageOps.rotate(90),
      },
      {
        id: 'pdf-rotate-l',
        title: 'Rotate selected pages left',
        section,
        shortcut: 'Ctrl+[',
        run: () => pageOps.rotate(-90),
      },
      { id: 'pdf-delete-pages', title: 'Delete selected pages', section, run: pageOps.remove },
      {
        id: 'pdf-insert-blank',
        title: 'Insert blank page after selection',
        section,
        run: () => pageOps.insertBlank(true),
      },
      {
        id: 'pdf-insert-file',
        title: 'Insert pages from another PDF…',
        section,
        run: pageOps.insertFile,
      },
      {
        id: 'pdf-extract',
        title: 'Extract selected pages to a new document',
        section,
        run: pageOps.extract,
      },
      { id: 'pdf-split', title: 'Split document…', section, run: pageOps.split },
      { id: 'pdf-merge', title: 'Merge with other PDFs…', section, run: pageOps.merge },
      { id: 'pdf-to-docx', title: 'Convert to DOCX…', section, run: convertToDocx },
      {
        id: 'pdf-delete-item',
        title: 'Delete selected annotation',
        section,
        shortcut: 'Delete',
        run: deleteSelected,
        enabled: () => !!selected,
      },
    ]);
  }, [
    active,
    model,
    tab.id,
    pageOps,
    applyRedactions,
    searchAndMark,
    runOcr,
    passwordDialog,
    pickSignatureAndPlace,
    pickImageAndPlace,
    convertToDocx,
    deleteSelected,
    selected,
  ]);

  // Single-key tool shortcuts (only when not typing).
  useEffect(() => {
    if (!active) return;
    const map: Record<string, Tool> = {
      v: 'select',
      h: 'hand',
      e: 'editText',
      p: 'ink',
      r: 'rect',
      o: 'ellipse',
      l: 'line',
      a: 'arrow',
      t: 'text',
      n: 'note',
      s: 'stamp',
      x: 'redact',
    };
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (
        el.isContentEditable ||
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) ||
        document.querySelector('.backdrop')
      )
        return;
      if (e.ctrlKey || e.metaKey) return;
      if (e.altKey) {
        const alt: Record<string, Tool> = { h: 'highlight', u: 'underline', s: 'strike' };
        const tl = alt[e.key.toLowerCase()];
        if (tl) {
          e.preventDefault();
          setTool(tl);
        }
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selected) {
          e.preventDefault();
          deleteSelected();
        }
        return;
      }
      if (e.key === 'Escape') {
        setSelected(null);
        setTool('select');
        return;
      }
      if (selected && e.key.startsWith('Arrow')) {
        const f = findItem(cur(), selected);
        if (!f) return;
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowDown' ? -step : e.key === 'ArrowUp' ? step : 0;
        void commit(updateItem(cur(), f.page, f.item.id, translateItem(f.item, dx, dy)));
        return;
      }
      const tl = map[e.key.toLowerCase()];
      if (tl) setTool(tl);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, selected, deleteSelected, commit]);

  // Ctrl+wheel zoom.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setScale((s) => Math.max(0.2, Math.min(6, s * (e.deltaY < 0 ? 1.1 : 1 / 1.1))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [model]);

  const onVisible = useCallback((i: number, v: boolean) => {
    if (v) visiblePages.current.add(i);
    else visiblePages.current.delete(i);
    const first = Math.min(...visiblePages.current);
    if (Number.isFinite(first)) setCurrentPage(first);
  }, []);

  const onFieldChange = useCallback(
    (name: string, value: string | boolean) => {
      void commit({ ...cur(), fieldValues: { ...cur().fieldValues, [name]: value } });
    },
    [commit],
  );

  // ----- Render ----------------------------------------------------------------------
  if (error) {
    return (
      <div className="editor" hidden={!active} style={{ padding: 40 }}>
        <div className="notice warning" role="alert">
          <strong>PageMage could not open this PDF.</strong>
          <p>{error}</p>
          <p className="muted">
            The file may be damaged or use features PageMage does not support.
          </p>
        </div>
      </div>
    );
  }
  if (!model || !pdf) {
    return (
      <div
        className="editor"
        hidden={!active}
        style={{ display: active ? 'grid' : 'none', placeItems: 'center' }}
      >
        <div className="row">
          <div className="spinner" /> Opening PDF…
        </div>
      </div>
    );
  }

  const selItem = selected ? findItem(model, selected) : null;
  const pendingCount = model.overlays.reduce(
    (s, items) => s + items.filter((i) => i.type === 'redact').length,
    0,
  );

  const ToolBtn = ({ id, icon, label }: { id: Tool; icon: string; label: string }) => (
    <button
      className="icon-btn"
      aria-label={label}
      title={label}
      aria-pressed={tool === id}
      onClick={() => setTool(id)}
    >
      <Icon name={icon} />
    </button>
  );

  return (
    <div className="editor" hidden={!active}>
      <div className="ribbon-tabs" role="tablist" aria-label="Ribbon">
        {(
          [
            ['home', 'Home'],
            ['edit', 'Edit'],
            ['annotate', 'Annotate'],
            ['pages', 'Pages'],
            ['forms', 'Forms'],
            ['protect', 'Protect'],
          ] as [RibbonTab, string][]
        ).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={ribbon === k} onClick={() => setRibbon(k)}>
            {l}
          </button>
        ))}
      </div>
      <div className="ribbon" role="toolbar" aria-label="PDF tools">
        <button
          className="icon-btn"
          aria-label="Save (Ctrl+S)"
          title="Save (Ctrl+S)"
          onClick={() => void saveTab(tab.id)}
        >
          <Icon name="save" />
        </button>
        <button
          className="icon-btn"
          aria-label="Undo (Ctrl+Z)"
          title="Undo (Ctrl+Z)"
          disabled={!historyRef.current?.canUndo}
          onClick={() => void applyHistory('undo')}
        >
          <Icon name="undo" />
        </button>
        <button
          className="icon-btn"
          aria-label="Redo (Ctrl+Y)"
          title="Redo (Ctrl+Y)"
          disabled={!historyRef.current?.canRedo}
          onClick={() => void applyHistory('redo')}
        >
          <Icon name="redo" />
        </button>
        <span className="sep" />
        <ToolBtn id="select" icon="select" label="Select (V)" />
        <ToolBtn id="hand" icon="hand" label="Hand (H)" />
        <span className="sep" />
        {ribbon === 'home' ? (
          <>
            <button
              className="icon-btn"
              aria-label="Zoom out"
              title="Zoom out (Ctrl+-)"
              onClick={() => setScale((s) => Math.max(0.2, s / 1.15))}
            >
              <Icon name="zoomOut" />
            </button>
            <span style={{ minWidth: 44, textAlign: 'center' }}>{Math.round(scale * 100)}%</span>
            <button
              className="icon-btn"
              aria-label="Zoom in"
              title="Zoom in (Ctrl+=)"
              onClick={() => setScale((s) => Math.min(6, s * 1.15))}
            >
              <Icon name="zoomIn" />
            </button>
            <button
              className="icon-btn"
              aria-label="Fit width"
              title="Fit width (Ctrl+0)"
              onClick={() => zoomFit('width')}
            >
              <Icon name="fitWidth" />
            </button>
            <button
              className="icon-btn"
              aria-label="Fit page"
              title="Fit page"
              onClick={() => zoomFit('page')}
            >
              <Icon name="fitPage" />
            </button>
            <span className="sep" />
            <button
              className="icon-btn"
              aria-label="Find (Ctrl+F)"
              title="Find (Ctrl+F)"
              onClick={() => setFindOpen(true)}
            >
              <Icon name="search" />
            </button>
            <button
              className="icon-btn"
              aria-label="Print (Ctrl+P)"
              title="Print (Ctrl+P)"
              onClick={() => void printPdf()}
            >
              <Icon name="print" />
            </button>
            <button className="btn" onClick={() => void convertToDocx()}>
              Convert to DOCX…
            </button>
          </>
        ) : null}
        {ribbon === 'edit' ? (
          <>
            <ToolBtn id="editText" icon="edit" label="Edit existing text (E)" />
            <ToolBtn id="text" icon="text" label="Add text box (T)" />
            <button
              className="icon-btn"
              aria-label="Insert image"
              title="Insert image"
              aria-pressed={tool === 'image'}
              onClick={() => void pickImageAndPlace()}
            >
              <Icon name="image" />
            </button>
            <button
              className="icon-btn"
              aria-label="Add signature"
              title="Add signature or initials"
              aria-pressed={tool === 'signature'}
              onClick={() => void pickSignatureAndPlace()}
            >
              <Icon name="sign" />
            </button>
            <span className="sep" />
            <button className="btn" onClick={() => void runOcr()}>
              <Icon name="ocr" /> Recognise text (OCR)…
            </button>
          </>
        ) : null}
        {ribbon === 'annotate' ? (
          <>
            <ToolBtn id="highlight" icon="highlight" label="Highlight (Alt+H)" />
            <ToolBtn id="underline" icon="underline" label="Underline (Alt+U)" />
            <ToolBtn id="strike" icon="strike" label="Strikethrough (Alt+S)" />
            <ToolBtn id="ink" icon="pen" label="Draw (P)" />
            <ToolBtn id="rect" icon="rect" label="Rectangle (R)" />
            <ToolBtn id="ellipse" icon="ellipse" label="Ellipse (O)" />
            <ToolBtn id="line" icon="line" label="Line (L)" />
            <ToolBtn id="arrow" icon="arrow" label="Arrow (A)" />
            <ToolBtn id="text" icon="text" label="Text box (T)" />
            <ToolBtn id="note" icon="note" label="Sticky note (N)" />
            <ToolBtn id="stamp" icon="stamp" label="Stamp (S)" />
            <select
              aria-label="Stamp"
              value={opts.stamp}
              onChange={(e) => setOpts({ ...opts, stamp: e.target.value })}
            >
              {STAMPS.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </>
        ) : null}
        {ribbon === 'pages' ? (
          <>
            <button
              className="icon-btn"
              aria-label="Rotate left"
              title="Rotate left (Ctrl+[)"
              onClick={() => void pageOps.rotate(-90)}
            >
              <Icon name="rotateLeft" />
            </button>
            <button
              className="icon-btn"
              aria-label="Rotate right"
              title="Rotate right (Ctrl+])"
              onClick={() => void pageOps.rotate(90)}
            >
              <Icon name="rotate" />
            </button>
            <button
              className="icon-btn"
              aria-label="Delete pages"
              title="Delete selected pages"
              onClick={() => void pageOps.remove()}
            >
              <Icon name="trash" />
            </button>
            <button className="btn" onClick={() => void pageOps.insertBlank(true)}>
              Insert blank
            </button>
            <button className="btn" onClick={() => void pageOps.insertFile()}>
              Insert from file…
            </button>
            <button className="btn" onClick={() => void pageOps.extract()}>
              Extract
            </button>
            <button className="btn" onClick={() => void pageOps.split()}>
              Split…
            </button>
            <button className="btn" onClick={() => void pageOps.merge()}>
              Merge…
            </button>
            <span className="muted">Selected: {selPages.map((p) => p + 1).join(', ')}</span>
          </>
        ) : null}
        {ribbon === 'forms' ? (
          <>
            <span className="muted">
              {fields.length
                ? `${fields.length} fillable field(s) — type directly on the page.`
                : 'No fillable fields.'}
            </span>
            <span className="sep" />
            <ToolBtn id="fieldText" icon="form" label="New text field" />
            <ToolBtn id="fieldCheckbox" icon="checkbox" label="New checkbox" />
            <ToolBtn id="fieldRadio" icon="radio" label="New radio button" />
            <ToolBtn id="fieldDropdown" icon="dropdown" label="New dropdown" />
          </>
        ) : null}
        {ribbon === 'protect' ? (
          <>
            <ToolBtn id="redact" icon="redact" label="Mark area for redaction (X)" />
            <button className="btn" onClick={() => void searchAndMark()}>
              Find &amp; redact text…
            </button>
            <button
              className="btn danger"
              disabled={!pendingCount}
              onClick={() => void applyRedactions()}
            >
              Apply redactions ({pendingCount})
            </button>
            <span className="sep" />
            <button className="btn" onClick={() => void passwordDialog()}>
              <Icon name={model.password ? 'lock' : 'unlock'} />{' '}
              {model.password ? 'Password: on' : 'Password…'}
            </button>
          </>
        ) : null}
      </div>
      {findOpen ? (
        <PdfFind
          onClose={() => {
            setFindOpen(false);
            setFindHits(new Map());
          }}
          runFind={runFind}
          scrollToPage={scrollToPage}
        />
      ) : null}
      <div className="panes">
        <Thumbnails
          pdf={pdf}
          docVersion={docVersion}
          sizes={sizes}
          selected={selPages}
          current={currentPage}
          onSelect={(p, e) => {
            if (e.shiftKey && selPages.length) {
              const a = Math.min(selPages[0]!, p);
              const b = Math.max(selPages[0]!, p);
              setSelPages(Array.from({ length: b - a + 1 }, (_, i) => a + i));
            } else if (e.ctrlKey || e.metaKey) {
              setSelPages(
                selPages.includes(p) ? selPages.filter((x) => x !== p) : [...selPages, p],
              );
            } else {
              setSelPages([p]);
              scrollToPage(p);
            }
          }}
          onMove={(from, to) => {
            const order = moveBefore(sizes.length, from, to);
            if (order.every((v, i) => v === i)) return;
            void pageOps.move(order);
            setSelPages(from.map((_, i) => order.indexOf(from[i]!)));
          }}
        />
        <div className="viewport" ref={scrollRef} tabIndex={-1} aria-label="Document pages">
          <div className="pages">
            {sizes.map((s, i) => (
              <PageView
                key={i}
                index={i}
                pdf={pdf}
                docVersion={docVersion}
                scale={scale}
                size={s}
                items={model.overlays[i] ?? []}
                selectedId={selected}
                draft={draft && draft.page === i ? draft : null}
                cursor={cursorFor(tool)}
                fields={fields}
                fieldValues={model.fieldValues}
                onFieldChange={onFieldChange}
                textBlocks={tool === 'editText' ? (blocks.get(i) ?? null) : null}
                onEditBlock={(page, block) => setEditing({ page, block, text: block.text })}
                editing={
                  editing && editing.page === i
                    ? { block: editing.block, text: editing.text }
                    : null
                }
                onEditingChange={(text) => setEditing((e) => (e ? { ...e, text } : e))}
                onEditingCommit={() => void commitTextEdit()}
                onEditingCancel={() => setEditing(null)}
                findHits={findHits.get(i) ?? []}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onDoubleClick={onDoubleClick}
                onVisible={onVisible}
              />
            ))}
          </div>
        </div>
        <Properties
          tool={tool}
          opts={opts}
          setOpts={setOpts}
          item={selItem?.item ?? null}
          onChange={(patch) =>
            selItem && void commit(updateItem(model, selItem.page, selItem.item.id, patch))
          }
          onDelete={deleteSelected}
          password={!!model.password}
          editHint={tool === 'editText'}
        />
      </div>
      <div className="statusbar">
        <span>
          Page {currentPage + 1} of {sizes.length}
        </span>
        <span>{Math.round(scale * 100)}%</span>
        {pendingCount ? (
          <span style={{ color: 'var(--danger)' }}>
            {pendingCount} redaction mark(s) not applied
          </span>
        ) : null}
        {model.password ? <span>Password protected (AES-256)</span> : null}
        <span className="spacer" />
        <span>Tool: {tool}</span>
      </div>
    </div>
  );
}

async function findInRuns(runs: TextRun[], q: string): Promise<PdfRect[]> {
  const out: PdfRect[] = [];
  const needle = q.toLowerCase();
  for (const r of runs) {
    const s = r.str.toLowerCase();
    let i = s.indexOf(needle);
    const perChar = r.str.length ? r.width / r.str.length : 0;
    while (i >= 0) {
      out.push({
        x0: r.x + perChar * i,
        y0: r.y - r.fontSize * 0.22,
        x1: r.x + perChar * (i + needle.length),
        y1: r.y + r.fontSize * 0.85,
      });
      i = s.indexOf(needle, i + needle.length);
    }
  }
  return out;
}

function PdfFind({
  onClose,
  runFind,
  scrollToPage,
}: {
  onClose: () => void;
  runFind: (q: string) => Promise<{ page: number; rect: PdfRect }[]>;
  scrollToPage: (p: number) => void;
}) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<{ page: number; rect: PdfRect }[]>([]);
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => {
      void runFind(q).then((h) => {
        setHits(h);
        setIdx(0);
        if (h[0]) scrollToPage(h[0].page);
      });
    }, 250);
    return () => clearTimeout(t);
  }, [q, runFind, scrollToPage]);
  const go = (d: number) => {
    if (!hits.length) return;
    const n = (idx + d + hits.length) % hits.length;
    setIdx(n);
    scrollToPage(hits[n]!.page);
  };
  return (
    <div className="findbar" role="search">
      <input
        type="search"
        autoFocus
        placeholder="Find in document"
        aria-label="Find in document"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') go(e.shiftKey ? -1 : 1);
          if (e.key === 'Escape') onClose();
        }}
      />
      <span className="muted" aria-live="polite">
        {q ? `${hits.length ? idx + 1 : 0}/${hits.length}` : ''}
      </span>
      <button className="icon-btn" aria-label="Previous match" onClick={() => go(-1)}>
        <Icon name="undo" />
      </button>
      <button className="icon-btn" aria-label="Next match" onClick={() => go(1)}>
        <Icon name="redo" />
      </button>
      <span className="muted">Scanned pages need OCR before they can be searched.</span>
      <span className="spacer" />
      <button className="icon-btn" aria-label="Close find" onClick={onClose}>
        <Icon name="close" />
      </button>
    </div>
  );
}

function PasswordBody({ close }: { close: (v: string | null) => void }) {
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const ok = a.length >= 4 && a === b;
  return (
    <Dialog
      title="Protect with a password"
      onCancel={() => close(null)}
      footer={
        <>
          <button className="btn" onClick={() => close(null)}>
            Cancel
          </button>
          <button className="btn primary" disabled={!ok} onClick={() => close(a)}>
            Protect
          </button>
        </>
      }
    >
      <label className="field">
        Password
        <input type="password" autoFocus value={a} onChange={(e) => setA(e.target.value)} />
      </label>
      <label className="field">
        Confirm password
        <input type="password" value={b} onChange={(e) => setB(e.target.value)} />
      </label>
      {a && b && a !== b ? (
        <span style={{ color: 'var(--danger)' }}>The passwords do not match.</span>
      ) : null}
      <p className="muted" style={{ margin: 0 }}>
        The file is encrypted with AES-256 when you save. PageMage cannot recover a forgotten
        password.
      </p>
    </Dialog>
  );
}

function Properties({
  tool,
  opts,
  setOpts,
  item,
  onChange,
  onDelete,
  password,
  editHint,
}: {
  tool: Tool;
  opts: ToolOptions;
  setOpts: (o: ToolOptions) => void;
  item: OverlayItem | null;
  onChange: (patch: Partial<OverlayItem>) => void;
  onDelete: () => void;
  password: boolean;
  editHint: boolean;
}) {
  const colorOf = (it: OverlayItem): string | null => {
    if ('color' in it && Array.isArray(it.color)) return rgbToHex(it.color);
    if (it.type === 'shape') return rgbToHex(it.stroke);
    return null;
  };
  return (
    <aside className="props" aria-label="Properties">
      {item ? (
        <>
          <h3>Selected {item.type === 'image' && item.signature ? 'signature' : item.type}</h3>
          {colorOf(item) ? (
            <label className="field">
              Colour
              <input
                type="color"
                value={colorOf(item)!}
                onChange={(e) => {
                  const c = hexToRgb(e.target.value);
                  onChange(
                    item.type === 'shape'
                      ? ({ stroke: c, fill: item.fill ? c : null } as Partial<OverlayItem>)
                      : ({ color: c } as Partial<OverlayItem>),
                  );
                }}
              />
            </label>
          ) : null}
          <label className="field">
            Opacity {Math.round(item.opacity * 100)}%
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={item.opacity}
              onChange={(e) => onChange({ opacity: Number(e.target.value) })}
            />
          </label>
          {item.type === 'ink' || item.type === 'shape' ? (
            <label className="field">
              Line width
              <input
                type="range"
                min={0.5}
                max={20}
                step={0.5}
                value={item.width}
                onChange={(e) =>
                  onChange({ width: Number(e.target.value) } as Partial<OverlayItem>)
                }
              />
            </label>
          ) : null}
          {item.type === 'text' ? (
            <>
              <label className="field">
                Text
                <textarea
                  rows={3}
                  value={item.text}
                  onChange={(e) => onChange({ text: e.target.value } as Partial<OverlayItem>)}
                />
              </label>
              <label className="field">
                Font size
                <input
                  type="number"
                  min={4}
                  max={144}
                  value={item.fontSize}
                  onChange={(e) =>
                    onChange({ fontSize: Number(e.target.value) } as Partial<OverlayItem>)
                  }
                />
              </label>
              <label className="field">
                Font
                <select
                  value={item.font}
                  onChange={(e) =>
                    onChange({ font: e.target.value as StandardFontName } as Partial<OverlayItem>)
                  }
                >
                  <option>Helvetica</option>
                  <option>Times</option>
                  <option>Courier</option>
                </select>
              </label>
            </>
          ) : null}
          {item.type === 'note' ? (
            <label className="field">
              Note
              <textarea
                rows={4}
                value={item.text}
                onChange={(e) => onChange({ text: e.target.value } as Partial<OverlayItem>)}
              />
            </label>
          ) : null}
          {item.type === 'shape' && (item.kind === 'rect' || item.kind === 'ellipse') ? (
            <label className="row">
              <input
                type="checkbox"
                checked={!!item.fill}
                onChange={(e) =>
                  onChange({ fill: e.target.checked ? item.stroke : null } as Partial<OverlayItem>)
                }
              />{' '}
              Filled
            </label>
          ) : null}
          {item.type === 'image' ? (
            <label className="field">
              Rotation {item.rotation}°
              <input
                type="range"
                min={-180}
                max={180}
                value={item.rotation}
                onChange={(e) =>
                  onChange({ rotation: Number(e.target.value) } as Partial<OverlayItem>)
                }
              />
            </label>
          ) : null}
          {item.type === 'redact' ? (
            <p className="muted">
              Pending. Use Protect → Apply redactions to remove the content underneath for good.
            </p>
          ) : null}
          {item.type === 'field' ? (
            <p className="muted">
              New {item.kind} field “{item.name}”. It becomes a real form field when you save.
            </p>
          ) : null}
          <button className="btn danger" onClick={onDelete}>
            Delete
          </button>
          <p className="muted" style={{ margin: 0 }}>
            Drag to move, use the corner handles to resize, arrow keys to nudge.
          </p>
        </>
      ) : (
        <>
          <h3>Tool options</h3>
          <label className="field">
            Colour
            <input
              type="color"
              value={opts.color}
              onChange={(e) => setOpts({ ...opts, color: e.target.value })}
            />
          </label>
          <label className="field">
            Highlight colour
            <input
              type="color"
              value={opts.highlight}
              onChange={(e) => setOpts({ ...opts, highlight: e.target.value })}
            />
          </label>
          <label className="field">
            Line width {opts.width}
            <input
              type="range"
              min={0.5}
              max={20}
              step={0.5}
              value={opts.width}
              onChange={(e) => setOpts({ ...opts, width: Number(e.target.value) })}
            />
          </label>
          <label className="field">
            Opacity {Math.round(opts.opacity * 100)}%
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={opts.opacity}
              onChange={(e) => setOpts({ ...opts, opacity: Number(e.target.value) })}
            />
          </label>
          <label className="field">
            Text size
            <input
              type="number"
              min={4}
              max={144}
              value={opts.fontSize}
              onChange={(e) => setOpts({ ...opts, fontSize: Number(e.target.value) })}
            />
          </label>
          <label className="field">
            Text font
            <select
              value={opts.font}
              onChange={(e) => setOpts({ ...opts, font: e.target.value as StandardFontName })}
            >
              <option>Helvetica</option>
              <option>Times</option>
              <option>Courier</option>
            </select>
          </label>
          <label className="row">
            <input
              type="checkbox"
              checked={opts.fill}
              onChange={(e) => setOpts({ ...opts, fill: e.target.checked })}
            />{' '}
            Fill shapes
          </label>
          {editHint ? (
            <div className="notice warning">
              Click a text block to rewrite it. PageMage replaces the original glyphs and re-embeds
              the closest installed font. Exotic or subset fonts may change appearance; text colour
              is set to black.
            </div>
          ) : null}
          {password ? <div className="notice">This document is saved with a password.</div> : null}
          <p className="muted" style={{ margin: 0 }}>
            Tool: {tool}
          </p>
        </>
      )}
    </aside>
  );
}

function Thumbnails({
  pdf,
  docVersion,
  sizes,
  selected,
  current,
  onSelect,
  onMove,
}: {
  pdf: PDFDocumentProxy;
  docVersion: number;
  sizes: PageSize[];
  selected: number[];
  current: number;
  onSelect: (p: number, e: React.MouseEvent) => void;
  onMove: (from: number[], to: number) => void;
}) {
  const [dropAt, setDropAt] = useState<number | null>(null);
  return (
    <nav className="side" aria-label="Page thumbnails">
      <div className="thumbs" role="listbox" aria-multiselectable="true">
        {sizes.map((s, i) => (
          <Thumb
            key={i}
            index={i}
            pdf={pdf}
            docVersion={docVersion}
            size={s}
            selected={selected.includes(i)}
            current={current === i}
            dropBefore={dropAt === i}
            onClick={(e) => onSelect(i, e)}
            onDragStart={(e) => {
              const from = selected.includes(i) ? selected : [i];
              e.dataTransfer.setData('application/x-pagemage-pages', JSON.stringify(from));
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes('application/x-pagemage-pages')) return;
              e.preventDefault();
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setDropAt(e.clientY > r.top + r.height / 2 ? i + 1 : i);
            }}
            onDrop={(e) => {
              e.preventDefault();
              const raw = e.dataTransfer.getData('application/x-pagemage-pages');
              const to = dropAt ?? i;
              setDropAt(null);
              if (raw) onMove(JSON.parse(raw) as number[], to);
            }}
            onDragEnd={() => setDropAt(null)}
          />
        ))}
      </div>
    </nav>
  );
}

function Thumb(props: {
  index: number;
  pdf: PDFDocumentProxy;
  docVersion: number;
  size: PageSize;
  selected: boolean;
  current: boolean;
  dropBefore: boolean;
  onClick: (e: React.MouseEvent) => void;
  onDragStart: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
  onDragEnd: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const w = 150;
  const h = (props.size.height / props.size.width) * w;
  useEffect(() => {
    const io = new IntersectionObserver((e) => setVisible(e.some((x) => x.isIntersecting)), {
      rootMargin: '300px 0px',
    });
    if (ref.current) io.observe(ref.current);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null;
    void (async () => {
      const page = await props.pdf.getPage(props.index + 1);
      if (cancelled || !canvasRef.current) return;
      const vp = page.getViewport({
        scale: (w / props.size.width) * Math.min(2, window.devicePixelRatio || 1),
      });
      const c = canvasRef.current;
      c.width = vp.width;
      c.height = vp.height;
      task = page.render({ canvas: c, canvasContext: c.getContext('2d')!, viewport: vp });
      await task.promise.catch(() => {});
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [visible, props.pdf, props.index, props.docVersion, props.size.width, h]);
  return (
    <div
      ref={ref}
      className={`thumb${props.dropBefore ? ' drop-before' : ''}`}
      role="option"
      aria-selected={props.selected}
      aria-current={props.current ? 'page' : undefined}
      aria-label={`Page ${props.index + 1}`}
      tabIndex={0}
      draggable
      onClick={props.onClick}
      onKeyDown={(e) => e.key === 'Enter' && props.onClick(e as unknown as React.MouseEvent)}
      onDragStart={props.onDragStart}
      onDragOver={props.onDragOver}
      onDrop={props.onDrop}
      onDragEnd={props.onDragEnd}
    >
      <canvas ref={canvasRef} style={{ width: w, height: h }} aria-hidden="true" />
      <span>{props.index + 1}</span>
    </div>
  );
}
