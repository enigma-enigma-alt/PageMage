/**
 * One page: canvas rendering (only while near the viewport), the overlay
 * SVG, form inputs, text-edit targets and pointer interaction.
 */
import { memo, useEffect, useRef, useState } from 'react';
import type { PageViewport } from 'pdfjs-dist';
import type { PDFDocumentProxy, TextBlock } from './pdfjs';
import type { FormFieldInfo } from './ops';
import { normRect, type OverlayItem, type PdfRect, type Pt } from './model';
import { DraftView, OverlayItemView, SelectionBox } from './Overlay';

export interface PageSize {
  width: number;
  height: number;
}

export interface Draft {
  kind: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  points?: Pt[];
}

export interface PointerInfo {
  page: number;
  pt: Pt;
  handle: string | null;
  itemId: string | null;
  shift: boolean;
}

interface Props {
  index: number;
  pdf: PDFDocumentProxy;
  docVersion: number;
  scale: number;
  size: PageSize;
  items: OverlayItem[];
  selectedId: string | null;
  draft: Draft | null;
  cursor: string;
  fields: FormFieldInfo[];
  fieldValues: Record<string, string | boolean>;
  onFieldChange: (name: string, value: string | boolean) => void;
  textBlocks: TextBlock[] | null;
  onEditBlock: (page: number, block: TextBlock) => void;
  editing: { block: TextBlock; text: string } | null;
  onEditingChange: (text: string) => void;
  onEditingCommit: () => void;
  onEditingCancel: () => void;
  findHits: PdfRect[];
  onPointerDown: (info: PointerInfo, e: React.PointerEvent) => void;
  onPointerMove: (info: PointerInfo, e: React.PointerEvent) => void;
  onPointerUp: (info: PointerInfo, e: React.PointerEvent) => void;
  onDoubleClick: (info: PointerInfo) => void;
  onVisible: (index: number, visible: boolean) => void;
}

export const PageView = memo(function PageView(p: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [viewport, setViewport] = useState<PageViewport | null>(null);
  const [rendered, setRendered] = useState(false);
  const w = p.size.width * p.scale;
  const h = p.size.height * p.scale;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        const v = entries.some((e) => e.isIntersecting);
        setVisible(v);
        p.onVisible(p.index, v);
      },
      { rootMargin: '600px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.index]);

  // Viewport for coordinate conversion (cheap; independent of rendering).
  useEffect(() => {
    let cancelled = false;
    void p.pdf.getPage(p.index + 1).then((page) => {
      if (!cancelled) setViewport(page.getViewport({ scale: p.scale }));
    });
    return () => {
      cancelled = true;
    };
  }, [p.pdf, p.index, p.scale]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null;
    setRendered(false);
    void (async () => {
      const page = await p.pdf.getPage(p.index + 1);
      if (cancelled) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const vp = page.getViewport({ scale: p.scale * dpr });
      const canvas = canvasRef.current;
      if (!canvas) return;
      // Render into an offscreen canvas first so the old image stays until ready.
      const off = document.createElement('canvas');
      off.width = Math.ceil(vp.width);
      off.height = Math.ceil(vp.height);
      const ctx = off.getContext('2d', { alpha: false })!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, off.width, off.height);
      task = page.render({ canvas: off, canvasContext: ctx, viewport: vp, annotationMode: 2 });
      try {
        await task.promise;
      } catch {
        return;
      }
      if (cancelled) return;
      canvas.width = off.width;
      canvas.height = off.height;
      canvas.getContext('2d')!.drawImage(off, 0, 0);
      off.width = off.height = 0;
      setRendered(true);
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [visible, p.pdf, p.index, p.scale, p.docVersion]);

  // Free canvas memory for pages far away.
  useEffect(() => {
    if (visible) return;
    const t = setTimeout(() => {
      const c = canvasRef.current;
      if (c) {
        c.width = 0;
        c.height = 0;
        setRendered(false);
      }
    }, 4000);
    return () => clearTimeout(t);
  }, [visible]);

  const toPdf = (e: React.PointerEvent | React.MouseEvent): Pt => {
    const r = wrapRef.current!.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (!viewport) return { x: x / p.scale, y: p.size.height - y / p.scale };
    const [px, py] = viewport.convertToPdfPoint(x, y) as [number, number];
    return { x: px, y: py };
  };

  const info = (e: React.PointerEvent | React.MouseEvent): PointerInfo => {
    const t = e.target as Element;
    return {
      page: p.index,
      pt: toPdf(e),
      handle: t.getAttribute?.('data-handle') ?? null,
      itemId: t.closest?.('[data-item]')?.getAttribute('data-item') ?? null,
      shift: e.shiftKey,
    };
  };

  /** CSS box for a PDF rect (axis-aligned bounds after rotation). */
  const cssRect = (r0: PdfRect) => {
    if (!viewport) return { left: 0, top: 0, width: 0, height: 0 };
    const r = normRect(r0);
    const [ax, ay] = viewport.convertToViewportPoint(r.x0, r.y0) as [number, number];
    const [bx, by] = viewport.convertToViewportPoint(r.x1, r.y1) as [number, number];
    return {
      left: Math.min(ax, bx),
      top: Math.min(ay, by),
      width: Math.abs(bx - ax),
      height: Math.abs(by - ay),
    };
  };

  const selected = p.items.find((i) => i.id === p.selectedId) ?? null;
  const transform = viewport ? `matrix(${viewport.transform.join(' ')})` : undefined;

  return (
    <>
      <div
        ref={wrapRef}
        className="page"
        style={{ width: w, height: h, cursor: p.cursor }}
        role="img"
        aria-label={`Page ${p.index + 1}`}
        data-page={p.index}
      >
        <canvas ref={canvasRef} aria-hidden="true" />
        {!rendered ? <div className="loading">Rendering page {p.index + 1}…</div> : null}
        <svg
          className="overlay"
          width={w}
          height={h}
          onPointerDown={(e) => p.onPointerDown(info(e), e)}
          onPointerMove={(e) => p.onPointerMove(info(e), e)}
          onPointerUp={(e) => p.onPointerUp(info(e), e)}
          onDoubleClick={(e) => p.onDoubleClick(info(e))}
          style={{ touchAction: 'none' }}
        >
          <rect x={0} y={0} width={w} height={h} fill="transparent" />
          {transform ? (
            <g transform={transform}>
              {p.findHits.map((r, i) => (
                <rect
                  key={`f${i}`}
                  x={r.x0}
                  y={r.y0}
                  width={r.x1 - r.x0}
                  height={r.y1 - r.y0}
                  fill="rgba(255,200,0,0.45)"
                />
              ))}
              {p.items.map((it) => (
                <g
                  key={it.id}
                  data-item={it.id}
                  style={{ cursor: p.cursor === 'default' ? 'move' : undefined }}
                >
                  <OverlayItemView it={it} />
                </g>
              ))}
              {selected ? <SelectionBox it={selected} scale={p.scale} /> : null}
              <DraftView draft={p.draft} />
            </g>
          ) : null}
        </svg>
        {viewport
          ? p.fields.map((f) =>
              f.widgets
                .filter((wd) => wd.page === p.index)
                .map((wd, i) => {
                  const box = cssRect(wd.rect);
                  const value = p.fieldValues[f.name] ?? f.value;
                  const style: React.CSSProperties = {
                    ...box,
                    fontSize: Math.max(8, Math.min(box.height * 0.65, 16 * p.scale)),
                  };
                  const label = `Form field ${f.name}`;
                  if (f.kind === 'checkbox') {
                    return (
                      <input
                        key={`${f.name}${i}`}
                        type="checkbox"
                        className="form-input"
                        aria-label={label}
                        disabled={f.readOnly}
                        style={style}
                        checked={!!value}
                        onChange={(e) => p.onFieldChange(f.name, e.target.checked)}
                      />
                    );
                  }
                  if (f.kind === 'radio') {
                    const opt = f.options[i] ?? String(i);
                    return (
                      <input
                        key={`${f.name}${i}`}
                        type="radio"
                        className="form-input"
                        aria-label={`${label}: ${opt}`}
                        disabled={f.readOnly}
                        style={style}
                        name={`${f.name}-${p.index}`}
                        checked={value === opt}
                        onChange={() => p.onFieldChange(f.name, opt)}
                      />
                    );
                  }
                  if (f.kind === 'dropdown' || f.kind === 'list') {
                    return (
                      <select
                        key={`${f.name}${i}`}
                        className="form-input"
                        aria-label={label}
                        disabled={f.readOnly}
                        style={style}
                        value={String(value)}
                        onChange={(e) => p.onFieldChange(f.name, e.target.value)}
                      >
                        <option value="" />
                        {f.options.map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))}
                      </select>
                    );
                  }
                  if (f.kind === 'text') {
                    return f.multiline ? (
                      <textarea
                        key={`${f.name}${i}`}
                        className="form-input"
                        aria-label={label}
                        disabled={f.readOnly}
                        style={style}
                        value={String(value)}
                        onChange={(e) => p.onFieldChange(f.name, e.target.value)}
                      />
                    ) : (
                      <input
                        key={`${f.name}${i}`}
                        type="text"
                        className="form-input"
                        aria-label={label}
                        disabled={f.readOnly}
                        style={style}
                        value={String(value)}
                        onChange={(e) => p.onFieldChange(f.name, e.target.value)}
                      />
                    );
                  }
                  return null;
                }),
            )
          : null}
        {viewport && p.textBlocks
          ? p.textBlocks.map((b, i) =>
              p.editing?.block === b ? null : (
                <div
                  key={i}
                  className="text-block"
                  style={cssRect(b.rect)}
                  role="button"
                  tabIndex={0}
                  aria-label={`Edit text: ${b.text.slice(0, 60)}`}
                  title="Click to edit this text"
                  onClick={() => p.onEditBlock(p.index, b)}
                  onKeyDown={(e) => e.key === 'Enter' && p.onEditBlock(p.index, b)}
                />
              ),
            )
          : null}
        {viewport && p.editing ? (
          <textarea
            className="text-editor"
            autoFocus
            aria-label="Edit text"
            style={{
              ...cssRect({ ...p.editing.block.rect, x1: p.editing.block.rect.x1 + 4 }),
              minHeight: p.editing.block.fontSize * p.scale * 1.4,
              fontSize: p.editing.block.fontSize * p.scale,
              lineHeight: `${p.editing.block.lineHeight * p.scale}px`,
              fontFamily: /times|serif|georgia|garamond|cambria/i.test(p.editing.block.pdfFontName)
                ? '"Times New Roman", serif'
                : /courier|mono/i.test(p.editing.block.pdfFontName)
                  ? '"Courier New", monospace'
                  : 'Arial, Helvetica, sans-serif',
              fontWeight: /bold|black|heavy/i.test(p.editing.block.pdfFontName) ? 700 : 400,
              fontStyle: /italic|oblique/i.test(p.editing.block.pdfFontName) ? 'italic' : 'normal',
            }}
            value={p.editing.text}
            onChange={(e) => p.onEditingChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') p.onEditingCancel();
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) p.onEditingCommit();
              e.stopPropagation();
            }}
            onBlur={() => p.onEditingCommit()}
          />
        ) : null}
      </div>
      <div className="page-label" aria-hidden="true">
        {p.index + 1}
      </div>
    </>
  );
});
