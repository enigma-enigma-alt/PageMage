/** SVG rendering of overlay items in PDF coordinates. */
import { memo, useEffect, useMemo, useState } from 'react';
import { itemBounds, normRect, rgbCss, type OverlayItem } from './model';
import { wrapText } from './ops';

let measureCtx: CanvasRenderingContext2D | null = null;
export function measureHelvetica(
  text: string,
  size: number,
  family = 'Helvetica, Arial, sans-serif',
): number {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return text.length * size * 0.5;
  measureCtx.font = `${size}px ${family}`;
  return measureCtx.measureText(text).width;
}

const FAMILY: Record<string, string> = {
  Helvetica: 'Helvetica, Arial, sans-serif',
  Times: '"Times New Roman", Times, serif',
  Courier: '"Courier New", Courier, monospace',
};

function useObjectUrl(data: Uint8Array, mime: string): string {
  const url = useMemo(
    () => URL.createObjectURL(new Blob([data as BlobPart], { type: mime })),
    [data, mime],
  );
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return url;
}

function ImageEl({ it }: { it: Extract<OverlayItem, { type: 'image' }> }) {
  const url = useObjectUrl(it.data, it.mime);
  const r = normRect(it.rect);
  const cx = (r.x0 + r.x1) / 2;
  const cy = (r.y0 + r.y1) / 2;
  return (
    <g transform={`rotate(${-it.rotation} ${cx} ${cy})`} opacity={it.opacity}>
      <image
        href={url}
        x={r.x0}
        y={-r.y1}
        width={r.x1 - r.x0}
        height={r.y1 - r.y0}
        transform="scale(1 -1)"
        preserveAspectRatio="none"
      />
    </g>
  );
}

function TextLines({
  x,
  top,
  lines,
  size,
  family,
  fill,
  opacity,
  bold,
}: {
  x: number;
  top: number;
  lines: string[];
  size: number;
  family: string;
  fill: string;
  opacity: number;
  bold?: boolean;
}) {
  return (
    <g transform="scale(1 -1)" opacity={opacity}>
      {lines.map((l, i) => (
        <text
          key={i}
          x={x}
          y={-top + size * 0.9 + i * size * 1.2}
          fontSize={size}
          fontFamily={family}
          fill={fill}
          fontWeight={bold ? 700 : 400}
          style={{ whiteSpace: 'pre' }}
        >
          {l}
        </text>
      ))}
    </g>
  );
}

export const OverlayItemView = memo(function OverlayItemView({ it }: { it: OverlayItem }) {
  switch (it.type) {
    case 'markup':
      return (
        <g>
          {it.rects.map((r0, i) => {
            const r = normRect(r0);
            const h = r.y1 - r.y0;
            if (it.kind === 'highlight') {
              return (
                <rect
                  key={i}
                  x={r.x0}
                  y={r.y0}
                  width={r.x1 - r.x0}
                  height={h}
                  fill={rgbCss(it.color)}
                  opacity={it.opacity}
                  style={{ mixBlendMode: 'multiply' }}
                />
              );
            }
            const y = it.kind === 'underline' ? r.y0 + h * 0.08 : r.y0 + h * 0.45;
            return (
              <line
                key={i}
                x1={r.x0}
                x2={r.x1}
                y1={y}
                y2={y}
                stroke={rgbCss(it.color)}
                strokeWidth={Math.max(0.75, h * 0.07)}
                opacity={it.opacity}
              />
            );
          })}
        </g>
      );
    case 'ink':
      return (
        <g
          opacity={it.opacity}
          fill="none"
          stroke={rgbCss(it.color)}
          strokeWidth={it.width}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {it.strokes.map((s, i) =>
            s.length === 1 ? (
              <circle
                key={i}
                cx={s[0]!.x}
                cy={s[0]!.y}
                r={it.width / 2}
                fill={rgbCss(it.color)}
                stroke="none"
              />
            ) : (
              <polyline key={i} points={s.map((p) => `${p.x},${p.y}`).join(' ')} />
            ),
          )}
        </g>
      );
    case 'shape': {
      const r = normRect(it.rect);
      const common = {
        stroke: rgbCss(it.stroke),
        strokeWidth: it.width,
        fill: it.fill ? rgbCss(it.fill) : 'none',
        opacity: it.opacity,
      };
      if (it.kind === 'rect')
        return <rect x={r.x0} y={r.y0} width={r.x1 - r.x0} height={r.y1 - r.y0} {...common} />;
      if (it.kind === 'ellipse')
        return (
          <ellipse
            cx={(r.x0 + r.x1) / 2}
            cy={(r.y0 + r.y1) / 2}
            rx={(r.x1 - r.x0) / 2}
            ry={(r.y1 - r.y0) / 2}
            {...common}
          />
        );
      const { x0, y0, x1, y1 } = it.rect;
      const ang = Math.atan2(y1 - y0, x1 - x0);
      const len = Math.max(8, it.width * 4);
      return (
        <g {...common} fill="none" strokeLinecap="round">
          <line x1={x0} y1={y0} x2={x1} y2={y1} />
          {it.kind === 'arrow'
            ? [-1, 1].map((s) => {
                const a = ang + Math.PI - (s * Math.PI) / 7;
                return (
                  <line
                    key={s}
                    x1={x1}
                    y1={y1}
                    x2={x1 + Math.cos(a) * len}
                    y2={y1 + Math.sin(a) * len}
                  />
                );
              })
            : null}
        </g>
      );
    }
    case 'text': {
      const r = normRect(it.rect);
      const family = FAMILY[it.font] ?? FAMILY.Helvetica!;
      const lines = wrapText(
        it.text,
        (t) => measureHelvetica(t, it.fontSize, family),
        r.x1 - r.x0 - 4,
      );
      return (
        <TextLines
          x={r.x0 + 2}
          top={r.y1 - 2}
          lines={lines}
          size={it.fontSize}
          family={family}
          fill={rgbCss(it.color)}
          opacity={it.opacity}
        />
      );
    }
    case 'stamp': {
      const r = normRect(it.rect);
      const h = r.y1 - r.y0;
      const w = r.x1 - r.x0;
      let size = h * 0.5;
      const label = it.label.toUpperCase();
      const tw = measureHelvetica(label, size, 'Helvetica, Arial, sans-serif');
      if (tw > w * 0.9) size *= (w * 0.9) / tw;
      const color = rgbCss(it.color);
      return (
        <g opacity={it.opacity}>
          <rect
            x={r.x0}
            y={r.y0}
            width={w}
            height={h}
            fill="none"
            stroke={color}
            strokeWidth={Math.max(1.5, h * 0.06)}
          />
          <g transform="scale(1 -1)">
            <text
              x={(r.x0 + r.x1) / 2}
              y={-(r.y0 + (h - size * 0.7) / 2)}
              fontSize={size}
              fontWeight={700}
              textAnchor="middle"
              fontFamily="Helvetica, Arial, sans-serif"
              fill={color}
            >
              {label}
            </text>
          </g>
        </g>
      );
    }
    case 'image':
      return <ImageEl it={it} />;
    case 'note':
      return (
        <g transform={`translate(${it.at.x} ${it.at.y - 20})`}>
          <rect
            width={20}
            height={20}
            rx={3}
            fill={rgbCss(it.color)}
            stroke="rgba(0,0,0,0.5)"
            strokeWidth={0.8}
          />
          <path
            d="M4 14h12M4 10h12M4 6h8"
            stroke="rgba(0,0,0,0.6)"
            strokeWidth={1.2}
            transform="translate(0 0)"
          />
          <title>{`${it.author}: ${it.text}`}</title>
        </g>
      );
    case 'redact': {
      const r = normRect(it.rect);
      return (
        <rect
          x={r.x0}
          y={r.y0}
          width={r.x1 - r.x0}
          height={r.y1 - r.y0}
          fill="rgba(0,0,0,0.35)"
          stroke="#d00"
          strokeWidth={1}
          strokeDasharray="4 2"
        >
          <title>
            Pending redaction — use “Apply redactions” to remove the content permanently
          </title>
        </rect>
      );
    }
    case 'field': {
      const r = normRect(it.rect);
      return (
        <g>
          <rect
            x={r.x0}
            y={r.y0}
            width={r.x1 - r.x0}
            height={r.y1 - r.y0}
            fill="rgba(91,63,224,0.12)"
            stroke="rgba(91,63,224,0.8)"
            strokeWidth={1}
          />
          <g transform="scale(1 -1)">
            <text
              x={r.x0 + 2}
              y={-r.y1 + 9}
              fontSize={7}
              fill="rgba(60,40,160,0.9)"
              fontFamily="Segoe UI, sans-serif"
            >
              {it.kind}: {it.name}
            </text>
          </g>
        </g>
      );
    }
  }
});

export function SelectionBox({ it, scale }: { it: OverlayItem; scale: number }) {
  const b = itemBounds(it);
  const hs = 5 / scale;
  const resizable = !(it.type === 'markup' || it.type === 'ink' || it.type === 'note');
  const corners = [
    ['sw', b.x0, b.y0],
    ['se', b.x1, b.y0],
    ['nw', b.x0, b.y1],
    ['ne', b.x1, b.y1],
  ] as const;
  return (
    <g>
      <rect
        x={b.x0}
        y={b.y0}
        width={b.x1 - b.x0}
        height={b.y1 - b.y0}
        fill="none"
        stroke="#8b6cff"
        strokeWidth={1.2 / scale}
        strokeDasharray={`${4 / scale} ${3 / scale}`}
      />
      {resizable
        ? corners.map(([k, x, y]) => (
            <rect
              key={k}
              data-handle={k}
              x={x - hs}
              y={y - hs}
              width={hs * 2}
              height={hs * 2}
              fill="#fff"
              stroke="#8b6cff"
              strokeWidth={1 / scale}
              style={{ cursor: k === 'nw' || k === 'se' ? 'nwse-resize' : 'nesw-resize' }}
            />
          ))
        : null}
      {it.type === 'image' ? (
        <circle
          data-handle="rotate"
          cx={(b.x0 + b.x1) / 2}
          cy={b.y1 + 18 / scale}
          r={hs}
          fill="#8b6cff"
          style={{ cursor: 'grab' }}
        >
          <title>Rotate</title>
        </circle>
      ) : null}
    </g>
  );
}

/** Temporary shape while dragging. */
export function DraftView({
  draft,
}: {
  draft: {
    kind: string;
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    points?: { x: number; y: number }[];
  } | null;
}) {
  const [, force] = useState(0);
  void force;
  if (!draft) return null;
  const r = normRect(draft);
  if (draft.points) {
    return (
      <polyline
        points={draft.points.map((p) => `${p.x},${p.y}`).join(' ')}
        fill="none"
        stroke="#8b6cff"
        strokeWidth={2}
        strokeLinecap="round"
      />
    );
  }
  if (draft.kind === 'line' || draft.kind === 'arrow') {
    return (
      <line
        x1={draft.x0}
        y1={draft.y0}
        x2={draft.x1}
        y2={draft.y1}
        stroke="#8b6cff"
        strokeWidth={1.5}
      />
    );
  }
  if (draft.kind === 'ellipse') {
    return (
      <ellipse
        cx={(r.x0 + r.x1) / 2}
        cy={(r.y0 + r.y1) / 2}
        rx={(r.x1 - r.x0) / 2}
        ry={(r.y1 - r.y0) / 2}
        fill="rgba(139,108,255,0.1)"
        stroke="#8b6cff"
        strokeWidth={1}
      />
    );
  }
  return (
    <rect
      x={r.x0}
      y={r.y0}
      width={r.x1 - r.x0}
      height={r.y1 - r.y0}
      fill="rgba(139,108,255,0.12)"
      stroke="#8b6cff"
      strokeWidth={1}
      strokeDasharray="3 2"
    />
  );
}
