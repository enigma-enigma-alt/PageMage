/**
 * In-memory backend used when PageMage runs in a plain browser (unit and
 * smoke tests). Files live in a Map; "dialogs" return paths queued by the
 * test harness through `window.__pagemageTest`.
 */
import type { Backend } from './backend';
import type { RecoveryEntry } from './types';

export interface MemoryHarness {
  files: Map<string, Uint8Array>;
  nextOpen: string[];
  nextSave: string | null;
}

declare global {
  interface Window {
    __pagemageTest?: MemoryHarness;
  }
}

export function createMemoryBackend(): Backend {
  const harness: MemoryHarness = (window.__pagemageTest ??= {
    files: new Map(),
    nextOpen: [],
    nextSave: null,
  });
  const recovery = new Map<string, { entry: RecoveryEntry; bytes: Uint8Array }>();
  let vault = '{"items":[]}';
  const notSupported = (what: string) =>
    Promise.reject(new Error(`${what} needs the desktop app.`));

  return {
    native: false,
    async readFile(path) {
      const f = harness.files.get(path);
      if (!f) throw new Error(`File not found: ${path}`);
      return f.slice();
    },
    async writeFile(path, bytes) {
      harness.files.set(path, bytes.slice());
    },
    async pickOpen() {
      const r = harness.nextOpen;
      harness.nextOpen = [];
      return r;
    },
    async pickSave(defaultPath) {
      const r = harness.nextSave ?? defaultPath;
      harness.nextSave = null;
      return r;
    },
    async takePendingFiles() {
      return [];
    },
    async onOpenFiles() {
      return () => {};
    },
    redact: () => notSupported('True redaction'),
    async pdfIsEncrypted(pdf) {
      const s = new TextDecoder('latin1').decode(pdf);
      return s.includes('/Encrypt');
    },
    pdfDecrypt: () => notSupported('Password removal'),
    pdfEncrypt: () => notSupported('Password protection'),
    async systemFont() {
      return null;
    },
    async vaultLoad() {
      return vault;
    },
    async vaultSave(json) {
      vault = json;
    },
    async recoverySave(entry, bytes) {
      recovery.set(entry.id, { entry, bytes });
    },
    async recoveryList() {
      return [...recovery.values()].map((r) => r.entry);
    },
    async recoveryLoad(id) {
      const r = recovery.get(id);
      if (!r) throw new Error('missing');
      return r.bytes;
    },
    async recoveryClear(id) {
      recovery.delete(id);
    },
    async setTitle(title) {
      document.title = title;
    },
    async print() {
      window.print();
    },
  };
}
