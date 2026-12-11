import { describe, expect, it, vi } from 'vitest';

vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, PasswordResponses: {} }));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '' }));

import { groupBlocks, type TextRun } from './pdfjs';

const run = (str: string, x: number, y: number, size = 12): TextRun => ({
  str,
  x,
  y,
  width: str.length * size * 0.5,
  height: size,
  fontSize: size,
  fontName: 'sans-serif',
  pdfFontName: 'Helvetica',
  angle: 0,
});

describe('groupBlocks', () => {
  it('joins runs on a line and lines into a paragraph', () => {
    const blocks = groupBlocks([
      run('Hello', 72, 700),
      run('world', 72 + 30 + 4, 700),
      run('second line', 72, 686),
      run('Heading', 72, 760, 24),
    ]);
    expect(blocks).toHaveLength(2);
    const para = blocks.find((b) => b.fontSize === 12)!;
    expect(para.text).toBe('Hello world second line');
    expect(para.lineHeight).toBeCloseTo(14);
    expect(para.baseline).toBe(700);
  });

  it('keeps distant columns apart', () => {
    const blocks = groupBlocks([run('Left', 72, 700), run('Right', 400, 700)]);
    expect(blocks).toHaveLength(2);
  });
});
