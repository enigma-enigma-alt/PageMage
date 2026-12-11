/**
 * The editable PDF document model.
 *
 * `bytes` holds the current PDF (structural edits such as page operations,
 * in-place text edits and applied redactions are written into it right
 * away). Markup the user is still working on lives in `overlays`, in PDF
 * user-space coordinates of each page, and is written into the file on save.
 * The model is immutable: every edit creates a new model, which makes
 * undo/redo a simple stack of snapshots.
 */
import type { PdfRect } from '../platform/types';

export type { PdfRect };

export interface Pt {
  x: number;
  y: number;
}

export type Rgb = [number, number, number];

interface Base {
  id: string;
  opacity: number;
}

export interface MarkupItem extends Base {
  type: 'markup';
  kind: 'highlight' | 'underline' | 'strike';
  rects: PdfRect[];
  color: Rgb;
}

export interface InkItem extends Base {
  type: 'ink';
  strokes: Pt[][];
  color: Rgb;
  width: number;
}

export interface ShapeItem extends Base {
  type: 'shape';
  kind: 'rect' | 'ellipse' | 'line' | 'arrow';
  rect: PdfRect;
  /** For line/arrow: start (x0,y0) → end (x1,y1), not normalised. */
  stroke: Rgb;
  fill: Rgb | null;
  width: number;
}

export interface TextBoxItem extends Base {
  type: 'text';
  rect: PdfRect;
  text: string;
  fontSize: number;
  color: Rgb;
  font: StandardFontName;
}

export interface NoteItem extends Base {
  type: 'note';
  at: Pt;
  text: string;
  author: string;
  color: Rgb;
}

export interface StampItem extends Base {
  type: 'stamp';
  rect: PdfRect;
  label: string;
  color: Rgb;
}

export interface ImageItem extends Base {
  type: 'image';
  rect: PdfRect;
  /** PNG or JPEG bytes. */
  data: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
  /** Rotation in degrees, clockwise, around the rect centre. */
  rotation: number;
  /** True when the image is a signature or initials. */
  signature: boolean;
}

export interface RedactMarkItem extends Base {
  type: 'redact';
  rect: PdfRect;
}

export interface FieldItem extends Base {
  type: 'field';
  kind: 'text' | 'checkbox' | 'radio' | 'dropdown';
  name: string;
  rect: PdfRect;
  options: string[];
}

export type OverlayItem =
  | MarkupItem
  | InkItem
  | ShapeItem
  | TextBoxItem
  | NoteItem
  | StampItem
  | ImageItem
  | RedactMarkItem
  | FieldItem;

export type StandardFontName = 'Helvetica' | 'Times' | 'Courier';

export interface PdfModel {
  bytes: Uint8Array;
  /** Overlay items per page index. */
  overlays: OverlayItem[][];
  /** Pending AcroForm values by field name. */
  fieldValues: Record<string, string | boolean>;
  /** Password to apply on save, or null to save unprotected. */
  password: string | null;
}

export function createModel(bytes: Uint8Array, pageCount: number): PdfModel {
  return {
    bytes,
    overlays: Array.from({ length: pageCount }, () => []),
    fieldValues: {},
    password: null,
  };
}

let counter = 0;
export function newId(prefix = 'o'): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`;
}

export function normRect(r: PdfRect): PdfRect {
  return {
    x0: Math.min(r.x0, r.x1),
    y0: Math.min(r.y0, r.y1),
    x1: Math.max(r.x0, r.x1),
    y1: Math.max(r.y0, r.y1),
  };
}

export function addItem(m: PdfModel, page: number, item: OverlayItem): PdfModel {
  const overlays = m.overlays.slice();
  overlays[page] = [...(overlays[page] ?? []), item];
  return { ...m, overlays };
}

export function updateItem(
  m: PdfModel,
  page: number,
  id: string,
  patch: Partial<OverlayItem>,
): PdfModel {
  const overlays = m.overlays.slice();
  overlays[page] = (overlays[page] ?? []).map((it) =>
    it.id === id ? ({ ...it, ...patch } as OverlayItem) : it,
  );
  return { ...m, overlays };
}

export function removeItem(m: PdfModel, page: number, id: string): PdfModel {
  const overlays = m.overlays.slice();
  overlays[page] = (overlays[page] ?? []).filter((it) => it.id !== id);
  return { ...m, overlays };
}

export function findItem(m: PdfModel, id: string): { page: number; item: OverlayItem } | null {
  for (let p = 0; p < m.overlays.length; p++) {
    const it = m.overlays[p]?.find((i) => i.id === id);
    if (it) return { page: p, item: it };
  }
  return null;
}

/** Applies a page permutation (new index → old index) to the overlays. */
export function remapOverlays(
  overlays: OverlayItem[][],
  order: (number | null)[],
): OverlayItem[][] {
  return order.map((old) => (old === null ? [] : (overlays[old] ?? []).slice()));
}

/** Every rectangle-like bound of an item, used for hit testing and selection. */
export function itemBounds(it: OverlayItem): PdfRect {
  switch (it.type) {
    case 'markup': {
      const xs = it.rects.flatMap((r) => [r.x0, r.x1]);
      const ys = it.rects.flatMap((r) => [r.y0, r.y1]);
      return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    }
    case 'ink': {
      const pts = it.strokes.flat();
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      const pad = it.width / 2;
      return {
        x0: Math.min(...xs) - pad,
        y0: Math.min(...ys) - pad,
        x1: Math.max(...xs) + pad,
        y1: Math.max(...ys) + pad,
      };
    }
    case 'note':
      return { x0: it.at.x, y0: it.at.y - 20, x1: it.at.x + 20, y1: it.at.y };
    default:
      return normRect(it.rect);
  }
}

/** Moves an item by (dx, dy) in PDF units. */
export function translateItem(it: OverlayItem, dx: number, dy: number): OverlayItem {
  const mv = (r: PdfRect): PdfRect => ({
    x0: r.x0 + dx,
    y0: r.y0 + dy,
    x1: r.x1 + dx,
    y1: r.y1 + dy,
  });
  switch (it.type) {
    case 'markup':
      return { ...it, rects: it.rects.map(mv) };
    case 'ink':
      return {
        ...it,
        strokes: it.strokes.map((s) => s.map((p) => ({ x: p.x + dx, y: p.y + dy }))),
      };
    case 'note':
      return { ...it, at: { x: it.at.x + dx, y: it.at.y + dy } };
    default:
      return { ...it, rect: mv(it.rect) };
  }
}

/** Resizes a rect-based item to a new rect. */
export function resizeItem(it: OverlayItem, rect: PdfRect): OverlayItem {
  if (it.type === 'markup' || it.type === 'ink' || it.type === 'note') return it;
  return { ...it, rect };
}

export function hexToRgb(hex: string): Rgb {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/(.)/g, '$1$1') : h, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex(c: Rgb): string {
  return (
    '#' +
    c
      .map((v) =>
        Math.round(Math.max(0, Math.min(1, v)) * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}

export function rgbCss(c: Rgb, alpha = 1): string {
  return `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${alpha})`;
}
