import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open, save } from '@tauri-apps/plugin-dialog';
import type { Backend } from './backend';
import type { RecoveryEntry, RedactReport } from './types';

function rawArgs(args: unknown): { headers: Record<string, string> } {
  return { headers: { 'x-args': encodeURIComponent(JSON.stringify(args)) } };
}

async function bytesCmd(cmd: string, body: Uint8Array, args: unknown = {}): Promise<Uint8Array> {
  const buf = await invoke<ArrayBuffer>(cmd, body, rawArgs(args));
  return new Uint8Array(buf);
}

export function createTauriBackend(): Backend {
  return {
    native: true,
    async readFile(path) {
      return new Uint8Array(await invoke<ArrayBuffer>('read_file', { path }));
    },
    async writeFile(path, bytes) {
      await invoke('write_file', bytes, rawArgs({ path }));
    },
    async pickOpen(filters, multiple = true) {
      const r = await open({ multiple, filters, directory: false });
      if (!r) return [];
      return Array.isArray(r) ? r : [r];
    },
    async pickSave(defaultPath, filters) {
      return (await save({ defaultPath, filters })) ?? null;
    },
    takePendingFiles: () => invoke<string[]>('take_pending_files'),
    async onOpenFiles(cb) {
      return listen<string[]>('open-files', (e) => cb(e.payload));
    },
    async redact(pdf, regions, options) {
      const out = await bytesCmd('pdf_redact', pdf, { regions, options });
      const len = new DataView(out.buffer, out.byteOffset, 4).getUint32(0, true);
      const report = JSON.parse(new TextDecoder().decode(out.subarray(4, 4 + len))) as RedactReport;
      return { report, bytes: out.slice(4 + len) };
    },
    pdfIsEncrypted: (pdf) => invoke<boolean>('pdf_is_encrypted', pdf, rawArgs({})),
    pdfDecrypt: (pdf, password) => bytesCmd('pdf_decrypt', pdf, { password }),
    pdfEncrypt: (pdf, password) => bytesCmd('pdf_encrypt', pdf, { password }),
    async systemFont(name) {
      const b = new Uint8Array(await invoke<ArrayBuffer>('system_font', { name }));
      return b.length ? b : null;
    },
    vaultLoad: () => invoke<string>('vault_load'),
    vaultSave: (json) => invoke('vault_save', { json }),
    async recoverySave(entry: RecoveryEntry, bytes) {
      await invoke('recovery_save', bytes, rawArgs(entry));
    },
    recoveryList: () => invoke<RecoveryEntry[]>('recovery_list'),
    async recoveryLoad(id) {
      return new Uint8Array(await invoke<ArrayBuffer>('recovery_load', { id }));
    },
    recoveryClear: (id) => invoke('recovery_clear', { id }),
    async setTitle(title) {
      await getCurrentWindow().setTitle(title);
    },
    async print() {
      window.print();
    },
  };
}
