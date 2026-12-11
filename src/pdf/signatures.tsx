/**
 * Visual signatures and initials: draw, type or upload, saved in a local
 * encrypted library (AES-256-GCM, key protected by Windows DPAPI).
 */
import { useEffect, useRef, useState } from 'react';
import '@fontsource/dancing-script/400.css';
import '@fontsource/great-vibes/400.css';
import '@fontsource/caveat/400.css';
import '@fontsource/sacramento/400.css';
import { getSettings } from '../app/settings';
import { errorMessage, toast } from '../app/store';
import { getBackend } from '../platform/backend';
import { Dialog, openDialog } from '../ui/dialogs';
import { Icon } from '../ui/Icon';
import { opaqueBounds, removeBackground, strokeWidth, tint } from './sigimage';

export interface SignatureItem {
  id: string;
  kind: 'signature' | 'initials';
  name: string;
  /** PNG data URL. */
  png: string;
  width: number;
  height: number;
  createdAt: number;
}

export interface PickedSignature {
  png: Uint8Array;
  width: number;
  height: number;
}

const SCRIPT_FONTS = ['Dancing Script', 'Great Vibes', 'Caveat', 'Sacramento'];
const INKS: Record<string, [number, number, number]> = {
  Black: [17, 17, 17],
  Blue: [20, 50, 160],
  'Dark blue': [10, 25, 90],
};

async function loadLibrary(): Promise<SignatureItem[]> {
  const backend = await getBackend();
  try {
    const parsed = JSON.parse(await backend.vaultLoad()) as { items?: SignatureItem[] };
    return Array.isArray(parsed.items) ? parsed.items : [];
  } catch (e) {
    toast(`Signature library could not be opened: ${errorMessage(e)}`, 'error');
    return [];
  }
}

async function saveLibrary(items: SignatureItem[]): Promise<void> {
  const backend = await getBackend();
  await backend.vaultSave(JSON.stringify({ items }));
}

function dataUrlBytes(url: string): Uint8Array {
  const b64 = url.split(',')[1] ?? '';
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Crops a canvas to its visible pixels and returns a PNG data URL. */
function trimmedPng(src: HTMLCanvasElement): { png: string; width: number; height: number } | null {
  const ctx = src.getContext('2d')!;
  const img = ctx.getImageData(0, 0, src.width, src.height);
  const b = opaqueBounds({ width: img.width, height: img.height, data: img.data });
  if (!b) return null;
  const pad = 4;
  const out = document.createElement('canvas');
  out.width = b.w + pad * 2;
  out.height = b.h + pad * 2;
  out.getContext('2d')!.putImageData(ctx.getImageData(b.x, b.y, b.w, b.h), pad, pad);
  return { png: out.toDataURL('image/png'), width: out.width, height: out.height };
}

function DrawPad({
  ink,
  canvasRef,
}: {
  ink: [number, number, number];
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
}) {
  const last = useRef<{ x: number; y: number; t: number; w: number } | null>(null);
  useEffect(() => {
    const c = canvasRef.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = 560 * dpr;
    c.height = 200 * dpr;
    const ctx = c.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }, [canvasRef]);
  const pos = (e: React.PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  return (
    <canvas
      ref={canvasRef}
      className="sig-pad"
      style={{ width: 560, height: 200 }}
      aria-label="Signature drawing area. Draw with a mouse, pen or finger."
      onPointerDown={(e) => {
        (e.target as Element).setPointerCapture(e.pointerId);
        const p = pos(e);
        last.current = { ...p, t: e.timeStamp, w: strokeWidth(2.4, e.pressure, 0) };
      }}
      onPointerMove={(e) => {
        if (!last.current) return;
        const ctx = canvasRef.current!.getContext('2d')!;
        const events = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
        for (const ev of events) {
          const r = canvasRef.current!.getBoundingClientRect();
          const p = { x: ev.clientX - r.left, y: ev.clientY - r.top };
          const l: { x: number; y: number; t: number; w: number } = last.current!;
          const dt = Math.max(1, ev.timeStamp - l.t);
          const speed = Math.hypot(p.x - l.x, p.y - l.y) / dt;
          const w: number = l.w * 0.6 + strokeWidth(2.4, ev.pressure, speed) * 0.4;
          ctx.strokeStyle = `rgb(${ink.join(',')})`;
          ctx.lineWidth = w;
          ctx.beginPath();
          ctx.moveTo(l.x, l.y);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
          last.current = { ...p, t: ev.timeStamp, w };
        }
      }}
      onPointerUp={() => {
        last.current = null;
      }}
    />
  );
}

type Mode = 'draw' | 'type' | 'upload';

function CreateSignature({
  close,
}: {
  close: (v: { item: Omit<SignatureItem, 'id' | 'createdAt'>; save: boolean } | null) => void;
}) {
  const [mode, setMode] = useState<Mode>('draw');
  const [kind, setKind] = useState<SignatureItem['kind']>('signature');
  const [ink, setInk] = useState<keyof typeof INKS>('Black');
  const [text, setText] = useState(getSettings().signerName);
  const [font, setFont] = useState(SCRIPT_FONTS[0]!);
  const [threshold, setThreshold] = useState(200);
  const [upload, setUpload] = useState<HTMLImageElement | null>(null);
  const [save, setSave] = useState(true);
  const drawRef = useRef<HTMLCanvasElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (kind === 'initials') {
      const n = getSettings().signerName;
      setText(
        n
          .split(/\s+/)
          .map((w) => w[0] ?? '')
          .join('')
          .toUpperCase() || n.slice(0, 2),
      );
    } else setText(getSettings().signerName);
  }, [kind]);

  // Render typed or uploaded signature into the preview canvas.
  useEffect(() => {
    const c = previewRef.current;
    if (!c || mode === 'draw') return;
    let cancelled = false;
    void (async () => {
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      c.width = 1120;
      c.height = 400;
      ctx.clearRect(0, 0, c.width, c.height);
      if (mode === 'type') {
        const size = kind === 'initials' ? 170 : 130;
        await document.fonts.load(`${size}px "${font}"`).catch(() => {});
        if (cancelled) return;
        ctx.fillStyle = `rgb(${INKS[ink]!.join(',')})`;
        ctx.font = `${size}px "${font}"`;
        ctx.textBaseline = 'middle';
        const w = ctx.measureText(text).width;
        const scale = Math.min(1, (c.width - 60) / Math.max(1, w));
        ctx.save();
        ctx.translate(30, c.height / 2);
        ctx.scale(scale, scale);
        ctx.fillText(text, 0, 0);
        ctx.restore();
      } else if (upload) {
        const s = Math.min(c.width / upload.naturalWidth, c.height / upload.naturalHeight, 1);
        const w = upload.naturalWidth * s;
        const h = upload.naturalHeight * s;
        ctx.drawImage(upload, (c.width - w) / 2, (c.height - h) / 2, w, h);
        const img = ctx.getImageData(0, 0, c.width, c.height);
        let px = removeBackground(
          { width: img.width, height: img.height, data: img.data },
          threshold,
        );
        if (ink !== 'Black') px = tint(px, INKS[ink]!);
        ctx.putImageData(new ImageData(new Uint8ClampedArray(px.data), px.width, px.height), 0, 0);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, text, font, ink, upload, threshold, kind]);

  const finish = () => {
    const src = mode === 'draw' ? drawRef.current : previewRef.current;
    if (!src) return;
    const t = trimmedPng(src);
    if (!t) {
      toast('The signature is empty.', 'warning');
      return;
    }
    close({
      item: {
        kind,
        name: mode === 'type' ? text : kind === 'initials' ? 'Initials' : 'Signature',
        ...t,
      },
      save,
    });
  };

  return (
    <Dialog
      title="Create signature"
      width={640}
      onCancel={() => close(null)}
      footer={
        <>
          <label className="row">
            <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />{' '}
            Save to my library
          </label>
          <span className="spacer" />
          <button className="btn" onClick={() => close(null)}>
            Cancel
          </button>
          <button className="btn primary" onClick={finish}>
            Use
          </button>
        </>
      }
    >
      <div className="row">
        <div className="segmented" role="group" aria-label="Signature type">
          {(['signature', 'initials'] as const).map((k) => (
            <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {k === 'signature' ? 'Signature' : 'Initials'}
            </button>
          ))}
        </div>
        <div className="segmented" role="group" aria-label="Create by">
          {(['draw', 'type', 'upload'] as Mode[]).map((m) => (
            <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>
              {m[0]!.toUpperCase() + m.slice(1)}
            </button>
          ))}
        </div>
        <label className="row">
          Ink
          <select value={ink} onChange={(e) => setInk(e.target.value as keyof typeof INKS)}>
            {Object.keys(INKS).map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
      </div>
      {mode === 'draw' ? (
        <>
          <DrawPad ink={INKS[ink]!} canvasRef={drawRef} />
          <div className="row">
            <button
              className="btn"
              onClick={() => {
                const c = drawRef.current!;
                c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
              }}
            >
              Clear
            </button>
            <span className="muted">
              Draw with a mouse, touch screen or pen (pressure supported).
            </span>
          </div>
        </>
      ) : (
        <>
          {mode === 'type' ? (
            <div className="row">
              <input
                type="text"
                aria-label="Signature text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                style={{ flex: 1 }}
              />
              <select
                aria-label="Script font"
                value={font}
                onChange={(e) => setFont(e.target.value)}
              >
                {SCRIPT_FONTS.map((f) => (
                  <option key={f} value={f} style={{ fontFamily: f }}>
                    {f}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="row">
              <input
                type="file"
                accept="image/png,image/jpeg"
                aria-label="Signature image"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  const img = new Image();
                  img.onload = () => setUpload(img);
                  img.src = URL.createObjectURL(f);
                }}
              />
              <label className="row">
                Background removal
                <input
                  type="range"
                  min={120}
                  max={250}
                  value={threshold}
                  onChange={(e) => setThreshold(Number(e.target.value))}
                  aria-label="Background removal strength"
                />
              </label>
            </div>
          )}
          <canvas
            ref={previewRef}
            className="sig-pad"
            style={{ width: 560, height: 200, cursor: 'default' }}
            aria-label="Signature preview"
          />
        </>
      )}
    </Dialog>
  );
}

function Library({ close }: { close: (v: PickedSignature | null) => void }) {
  const [items, setItems] = useState<SignatureItem[] | null>(null);
  useEffect(() => {
    void loadLibrary().then(setItems);
  }, []);
  const choose = (it: { png: string; width: number; height: number }) =>
    close({ png: dataUrlBytes(it.png), width: it.width, height: it.height });
  const create = async () => {
    const r = await openDialog<{
      item: Omit<SignatureItem, 'id' | 'createdAt'>;
      save: boolean;
    } | null>((c) => <CreateSignature close={c} />);
    if (!r) return;
    if (r.save) {
      const next = [
        ...(items ?? []),
        { ...r.item, id: crypto.randomUUID(), createdAt: Date.now() },
      ];
      try {
        await saveLibrary(next);
        setItems(next);
      } catch (e) {
        toast(`Could not save the signature: ${errorMessage(e)}`, 'error');
      }
    }
    choose(r.item);
  };
  const remove = async (id: string) => {
    const next = (items ?? []).filter((i) => i.id !== id);
    await saveLibrary(next);
    setItems(next);
  };
  return (
    <Dialog
      title="Signatures & initials"
      width={620}
      onCancel={() => close(null)}
      footer={
        <>
          <span className="muted" style={{ flex: 1 }}>
            Stored only on this PC, encrypted.
          </span>
          <button className="btn" onClick={() => close(null)}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void create()}>
            Create new…
          </button>
        </>
      }
    >
      {items === null ? (
        <div className="row">
          <div className="spinner" /> Opening library…
        </div>
      ) : items.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          No saved signatures yet. Create one by drawing, typing or uploading.
        </p>
      ) : (
        <div className="sig-list">
          {items.map((it) => (
            <div
              key={it.id}
              className="sig-item"
              role="button"
              tabIndex={0}
              aria-label={`Use ${it.kind} ${it.name}`}
              onClick={() => choose(it)}
              onKeyDown={(e) => e.key === 'Enter' && choose(it)}
            >
              <img src={it.png} alt={it.name} />
              <button
                className="icon-btn small del"
                aria-label={`Delete ${it.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void remove(it.id);
                }}
              >
                <Icon name="trash" />
              </button>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}

/** Opens the library; resolves with the chosen signature image. */
export function pickSignature(): Promise<PickedSignature | null> {
  return openDialog<PickedSignature | null>((close) => <Library close={close} />);
}
