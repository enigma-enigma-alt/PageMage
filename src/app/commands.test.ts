import { describe, expect, it } from 'vitest';
import { allCommands, eventShortcut, fuzzyScore, registerCommands } from './commands';
import { sniffKind } from './actions';

describe('commands', () => {
  it('formats shortcuts', () => {
    const e = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, shiftKey: true });
    expect(eventShortcut(e)).toBe('Ctrl+Shift+S');
    expect(eventShortcut(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))).toBe('Ctrl+K');
  });

  it('ranks fuzzy matches', () => {
    expect(fuzzyScore('save', 'Save as…')).toBeGreaterThan(fuzzyScore('save', 'Rotate pages'));
    expect(fuzzyScore('rtp', 'Rotate pages')).toBeGreaterThan(0);
    expect(fuzzyScore('zzz', 'Open')).toBe(0);
  });

  it('collects enabled commands from providers', () => {
    const off = registerCommands('t', () => [
      { id: 'a', title: 'A', run: () => {} },
      { id: 'b', title: 'B', run: () => {}, enabled: () => false },
    ]);
    expect(allCommands().map((c) => c.id)).toEqual(['a']);
    off();
    expect(allCommands()).toEqual([]);
  });

  it('sniffs document kinds', () => {
    expect(sniffKind(new TextEncoder().encode('%PDF-1.7 ...'), 'x.bin')).toBe('pdf');
    expect(sniffKind(new Uint8Array([0x50, 0x4b, 3, 4]), 'x.bin')).toBe('docx');
    expect(sniffKind(new Uint8Array([1, 2]), 'x.txt')).toBe(null);
  });
});
