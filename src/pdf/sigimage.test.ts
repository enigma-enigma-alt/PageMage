import { describe, expect, it } from 'vitest';
import { opaqueBounds, removeBackground, strokeWidth, tint, type Pixels } from './sigimage';

function make(
  w: number,
  h: number,
  fill: (x: number, y: number) => [number, number, number],
): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fill(x, y);
      data.set([r, g, b, 255], (y * w + x) * 4);
    }
  return { width: w, height: h, data };
}

describe('signature image helpers', () => {
  it('removes a white background and keeps ink', () => {
    const img = make(10, 10, (x, y) =>
      x >= 3 && x <= 5 && y >= 4 && y <= 6 ? [20, 20, 60] : [250, 250, 248],
    );
    const out = removeBackground(img);
    expect(out.data[3]).toBe(0); // background transparent
    expect(out.data[(5 * 10 + 4) * 4 + 3]).toBe(255); // ink opaque
    expect(opaqueBounds(out)).toEqual({ x: 3, y: 4, w: 3, h: 3 });
  });

  it('returns null bounds for an empty image', () => {
    const out = removeBackground(make(4, 4, () => [255, 255, 255]));
    expect(opaqueBounds(out)).toBeNull();
  });

  it('tints visible pixels only', () => {
    const img = removeBackground(make(2, 1, (x) => (x === 0 ? [0, 0, 0] : [255, 255, 255])));
    const t = tint(img, [0, 0, 200]);
    expect([...t.data.slice(0, 4)]).toEqual([0, 0, 200, 255]);
    expect(t.data[7]).toBe(0);
  });

  it('varies pen width with pressure and speed', () => {
    expect(strokeWidth(2, 1, 0)).toBeGreaterThan(strokeWidth(2, 0.2, 0));
    expect(strokeWidth(2, 0.5, 3)).toBeLessThan(strokeWidth(2, 0.5, 0));
  });
});
