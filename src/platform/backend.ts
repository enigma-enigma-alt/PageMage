/**
 * Bridge to the Rust backend. All file access goes through these functions.
 *
 * When PageMage runs outside Tauri (unit tests, the Playwright smoke tests
 * against the Vite build) an in-memory implementation is used instead, so
 * the same UI code can be exercised end to end without a native shell.
 */
import type { RecoveryEntry, RedactOptions, RedactReport, RedactRegion } from './types';

export type { RecoveryEntry, RedactOptions, RedactReport, RedactRegion } from './types';

export interface OpenDialogFilter {
  name: string;
  extensions: string[];
}

export interface Backend {
  readonly native: boolean;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
  pickOpen(filters: OpenDialogFilter[], multiple?: boolean): Promise<string[]>;
  pickSave(defaultPath: string, filters: OpenDialogFilter[]): Promise<string | null>;
  takePendingFiles(): Promise<string[]>;
  onOpenFiles(cb: (paths: string[]) => void): Promise<() => void>;
  redact(
    pdf: Uint8Array,
    regions: RedactRegion[],
    options: RedactOptions,
  ): Promise<{ bytes: Uint8Array; report: RedactReport }>;
  pdfIsEncrypted(pdf: Uint8Array): Promise<boolean>;
  pdfDecrypt(pdf: Uint8Array, password: string): Promise<Uint8Array>;
  pdfEncrypt(pdf: Uint8Array, password: string): Promise<Uint8Array>;
  systemFont(pdfFontName: string): Promise<Uint8Array | null>;
  vaultLoad(): Promise<string>;
  vaultSave(json: string): Promise<void>;
  recoverySave(entry: RecoveryEntry, bytes: Uint8Array): Promise<void>;
  recoveryList(): Promise<RecoveryEntry[]>;
  recoveryLoad(id: string): Promise<Uint8Array>;
  recoveryClear(id: string): Promise<void>;
  setTitle(title: string): Promise<void>;
  print(): Promise<void>;
}

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

let backend: Backend | null = null;

export async function getBackend(): Promise<Backend> {
  if (backend) return backend;
  if (isTauri()) {
    const { createTauriBackend } = await import('./tauriBackend');
    backend = createTauriBackend();
  } else {
    const { createMemoryBackend } = await import('./memoryBackend');
    backend = createMemoryBackend();
  }
  return backend;
}

/** For tests: install a specific backend. */
export function setBackend(b: Backend): void {
  backend = b;
}

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function extensionOf(path: string): string {
  const name = baseName(path);
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
}
