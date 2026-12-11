/**
 * App-level actions: open, new, save, close, autosave and recovery.
 */
import { baseName, extensionOf, getBackend } from '../platform/backend';
import { confirmDialog, promptText } from '../ui/dialogs';
import { addRecent, getSettings, removeRecent } from './settings';
import {
  activeTab,
  addTab,
  errorMessage,
  getHandle,
  getState,
  newTabId,
  removeTab,
  toast,
  updateTab,
  withBusy,
  type DocKind,
  type Tab,
} from './store';

export const FILTERS = {
  all: [{ name: 'Documents', extensions: ['pdf', 'docx'] }],
  pdf: [{ name: 'PDF document', extensions: ['pdf'] }],
  docx: [{ name: 'Word document', extensions: ['docx'] }],
  images: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }],
};

export function sniffKind(bytes: Uint8Array, path: string): DocKind | null {
  const head = String.fromCharCode(...bytes.subarray(0, 1024));
  if (head.includes('%PDF-')) return 'pdf';
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return 'docx';
  const ext = extensionOf(path);
  if (ext === 'pdf' || ext === 'docx') return ext;
  return null;
}

/** Tab-level extra data for PDFs that were password protected. */
export const pdfPasswords = new Map<string, string>();

/** Removes encryption so the editor can work on the file; remembers the password. */
async function unlockPdf(
  bytes: Uint8Array,
  name: string,
): Promise<{ bytes: Uint8Array; password: string | null }> {
  const backend = await getBackend();
  if (!(await backend.pdfIsEncrypted(bytes))) return { bytes, password: null };
  // Files with only an owner password (restrictions) open without asking.
  try {
    return { bytes: await backend.pdfDecrypt(bytes, ''), password: null };
  } catch {
    /* needs a password */
  }
  let hint = '';
  for (;;) {
    const pw = await promptText(
      `Unlock ${name}`,
      'This PDF is password protected. Enter the password:',
      {
        password: true,
        ok: 'Unlock',
        hint:
          hint ||
          'PageMage removes the protection while you edit and asks before saving without it.',
      },
    );
    if (pw === null) throw new Error('cancelled');
    try {
      return { bytes: await backend.pdfDecrypt(bytes, pw), password: pw };
    } catch (e) {
      hint = errorMessage(e);
    }
  }
}

export async function openDocumentBytes(
  bytes: Uint8Array,
  name: string,
  path: string | null,
  opts: { dirty?: boolean; recoveredFrom?: string } = {},
): Promise<void> {
  const kind = sniffKind(bytes, name);
  if (!kind) throw new Error(`${name} is not a PDF or DOCX file.`);
  const id = newTabId();
  let data = bytes;
  if (kind === 'pdf') {
    const r = await unlockPdf(bytes, name);
    data = r.bytes;
    if (r.password) pdfPasswords.set(id, r.password);
  }
  const tab: Tab = {
    id,
    kind,
    name,
    path,
    dirty: !!opts.dirty,
    initialBytes: data,
    recoveredFrom: opts.recoveredFrom,
  };
  addTab(tab);
  if (path) addRecent({ path, name, kind });
}

const opening = new Set<string>();

export async function openPaths(paths: string[]): Promise<void> {
  const backend = await getBackend();
  for (const path of paths) {
    const key = path.toLowerCase();
    if (opening.has(key)) continue;
    const existing = getState().tabs.find((t) => t.path?.toLowerCase() === path.toLowerCase());
    if (existing) {
      updateTab(existing.id, {});
      const { activateTab } = await import('./store');
      activateTab(existing.id);
      continue;
    }
    opening.add(key);
    try {
      const bytes = await withBusy(`Opening ${baseName(path)}…`, () => backend.readFile(path));
      await openDocumentBytes(bytes, baseName(path), path);
    } catch (e) {
      const msg = errorMessage(e);
      if (msg === 'cancelled') continue;
      if (/not found|cannot find|os error 2/i.test(msg)) removeRecent(path);
      toast(`Could not open ${baseName(path)}: ${msg}`, 'error', 8000);
    } finally {
      opening.delete(key);
    }
  }
}

export async function openWithDialog(): Promise<void> {
  const backend = await getBackend();
  const paths = await backend.pickOpen(FILTERS.all, true);
  if (paths.length) await openPaths(paths);
}

export async function newDocx(): Promise<void> {
  const { DocxPackage } = await import('../docx/package');
  const { exportDocx } = await import('../docx/exporter');
  const { importDocx } = await import('../docx/importer');
  const pkg = await DocxPackage.blank(getSettings().authorName);
  const bytes = await exportDocx(pkg, await importDocx(pkg));
  const n =
    getState().tabs.filter((t) => t.path === null && t.name.startsWith('Document')).length + 1;
  addTab({
    id: newTabId(),
    kind: 'docx',
    name: `Document ${n}.docx`,
    path: null,
    dirty: true,
    initialBytes: bytes,
  });
}

export async function saveTab(
  tabId: string | null = getState().activeId,
  saveAs = false,
): Promise<boolean> {
  const tab = getState().tabs.find((t) => t.id === tabId);
  if (!tab) return false;
  const handle = getHandle(tab.id);
  if (!handle) return false;
  const backend = await getBackend();
  try {
    const bytes = await withBusy('Preparing document…', () => handle.exportBytes());
    let path = tab.path;
    if (!path || saveAs) {
      const suggested = tab.path ?? tab.name;
      path = await backend.pickSave(suggested, tab.kind === 'pdf' ? FILTERS.pdf : FILTERS.docx);
      if (!path) return false;
      if (extensionOf(path) !== tab.kind) path = `${path}.${tab.kind}`;
    }
    await withBusy('Saving…', () => backend.writeFile(path!, bytes));
    updateTab(tab.id, { path, name: baseName(path), dirty: false });
    handle.markSaved();
    addRecent({ path, name: baseName(path), kind: tab.kind });
    await backend.recoveryClear(tab.id).catch(() => {});
    toast(`Saved ${baseName(path)}`, 'success', 2500);
    return true;
  } catch (e) {
    const msg = errorMessage(e);
    if (msg !== 'cancelled') toast(`Could not save: ${msg}`, 'error', 9000);
    return false;
  }
}

export async function closeTab(tabId: string | null = getState().activeId): Promise<boolean> {
  const tab = getState().tabs.find((t) => t.id === tabId);
  if (!tab) return false;
  if (tab.dirty) {
    const r = await confirmDialog(
      'Save changes?',
      `Do you want to save the changes to ${tab.name}?`,
      {
        ok: 'Save',
        extra: "Don't save",
        cancel: 'Cancel',
      },
    );
    if (r === 'cancel') return false;
    if (r === 'ok' && !(await saveTab(tab.id))) return false;
  }
  removeTab(tab.id);
  pdfPasswords.delete(tab.id);
  const backend = await getBackend();
  await backend.recoveryClear(tab.id).catch(() => {});
  return true;
}

export async function closeAll(): Promise<boolean> {
  for (const t of [...getState().tabs]) {
    if (!(await closeTab(t.id))) return false;
  }
  return true;
}

/** Writes recovery snapshots for modified tabs. */
export async function autosaveNow(): Promise<void> {
  const backend = await getBackend();
  for (const tab of getState().tabs) {
    if (!tab.dirty) continue;
    const h = getHandle(tab.id);
    if (!h) continue;
    try {
      const bytes = await h.snapshot();
      await backend.recoverySave(
        { id: tab.id, name: tab.name, kind: tab.kind, originalPath: tab.path, savedAt: Date.now() },
        bytes,
      );
    } catch {
      /* best effort: never interrupt the user */
    }
  }
}

export async function restoreRecovered(ids: string[]): Promise<void> {
  const backend = await getBackend();
  const list = await backend.recoveryList();
  for (const id of ids) {
    const entry = list.find((e) => e.id === id);
    if (!entry) continue;
    try {
      const bytes = await backend.recoveryLoad(id);
      await openDocumentBytes(bytes, entry.name, entry.originalPath, {
        dirty: true,
        recoveredFrom: id,
      });
      await backend.recoveryClear(id);
    } catch (e) {
      toast(`Could not recover ${entry.name}: ${errorMessage(e)}`, 'error');
    }
  }
}

export async function discardRecovered(ids: string[]): Promise<void> {
  const backend = await getBackend();
  for (const id of ids) await backend.recoveryClear(id).catch(() => {});
}

export function nextTab(dir: 1 | -1): void {
  const { tabs, activeId } = getState();
  if (!tabs.length) return;
  const i = tabs.findIndex((t) => t.id === activeId);
  const next = tabs[(i + dir + tabs.length) % tabs.length]!;
  import('./store').then(({ activateTab }) => activateTab(next.id));
}

export function markDirty(tabId: string, dirty = true): void {
  const t = getState().tabs.find((x) => x.id === tabId);
  if (t && t.dirty !== dirty) updateTab(tabId, { dirty });
}

export { activeTab };
