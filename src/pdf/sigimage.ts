/** Pure image helpers for signatures (testable without a canvas). */

export interface Pixels {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel. */
  data: Uint8ClampedArray;
}

/**
 * Makes a light background transparent. Pixels brighter than `threshold`
 * become fully transparent; darker pixels keep their colour, with a soft
 * edge over `feather` luminance levels for anti-aliasing.
 */
export function removeBackground(img: Pixels, threshold = 200, feather = 40): Pixels {
  const out = new Uint8ClampedArray(img.data);
  for (let i = 0; i < out.length; i += 4) {
    const lum = 0.299 * out[i]! + 0.587 * out[i + 1]! + 0.114 * out[i + 2]!;
    let alpha: number;
    if (lum >= threshold) alpha = 0;
    else if (lum <= threshold - feather) alpha = 1;
    else alpha = (threshold - lum) / feather;
    out[i + 3] = Math.round(out[i + 3]! * alpha);
  }
  return { width: img.width, height: img.height, data: out };
}

/** Bounding box of pixels with alpha above `minAlpha`, or null if empty. */
export function opaqueBounds(
  img: Pixels,
  minAlpha = 8,
): { x: number; y: number; w: number; h: number } | null {
  let x0 = img.width;
  let y0 = img.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (img.data[(y * img.width + x) * 4 + 3]! > minAlpha) {
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Recolours all visible pixels (e.g. to make a scanned signature blue). */
export function tint(img: Pixels, rgb: [number, number, number]): Pixels {
  const out = new Uint8ClampedArray(img.data);
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3]! > 0) {
      out[i] = rgb[0];
      out[i + 1] = rgb[1];
      out[i + 2] = rgb[2];
    }
  }
  return { width: img.width, height: img.height, data: out };
}

/** Stroke width for a pen sample, from pressure (0..1) and speed (px/ms). */
export function strokeWidth(base: number, pressure: number, speed: number): number {
  const p = pressure > 0 && pressure < 1 ? pressure : 0.5;
  const speedFactor = Math.max(0.45, 1 - Math.min(speed, 3) * 0.18);
  return Math.max(0.6, base * (0.55 + p) * speedFactor);
}
