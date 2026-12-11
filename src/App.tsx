import { lazy, Suspense, useEffect, useState } from 'react';
import {
  autosaveNow,
  closeAll,
  closeTab,
  discardRecovered,
  newDocx,
  nextTab,
  openDocumentBytes,
  openPaths,
  openWithDialog,
  restoreRecovered,
  saveTab,
} from './app/actions';
import { eventShortcut, registerCommands, allCommands } from './app/commands';
import { getSettings, resolvedTheme, updateSettings, useSettings } from './app/settings';
import {
  BusyOverlay,
  CommandPalette,
  StartPage,
  TabStrip,
  Toasts,
  askRecovery,
  showAbout,
  showSettings,
} from './app/shell';
import { errorMessage, getHandle, getState, toast, useAppState } from './app/store';
import { getBackend } from './platform/backend';
import { DialogHost, anyDialogOpen, confirmDialog } from './ui/dialogs';

const PdfEditor = lazy(() => import('./pdf/PdfEditor'));
const DocxEditor = lazy(() => import('./docx/DocxEditor'));

function useTheme() {
  const { theme } = useSettings();
  useEffect(() => {
    const apply = () => document.documentElement.setAttribute('data-theme', resolvedTheme(theme));
    apply();
    if (theme !== 'system') return;
    const mq = matchMedia('(prefers-color-scheme: light)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
}

function useGlobalCommands(openPalette: () => void) {
  useEffect(
    () =>
      registerCommands('app', () => {
        const id = getState().activeId;
        const h = getHandle(id);
        const has = () => !!getState().activeId;
        return [
          { id: 'open', title: 'Open…', shortcut: 'Ctrl+O', section: 'File', run: openWithDialog },
          {
            id: 'new',
            title: 'New Word document',
            shortcut: 'Ctrl+N',
            section: 'File',
            run: newDocx,
          },
          {
            id: 'save',
            title: 'Save',
            shortcut: 'Ctrl+S',
            section: 'File',
            run: () => void saveTab(),
            enabled: has,
          },
          {
            id: 'saveAs',
            title: 'Save as…',
            shortcut: 'Ctrl+Shift+S',
            section: 'File',
            run: () => void saveTab(undefined, true),
            enabled: has,
          },
          {
            id: 'close',
            title: 'Close tab',
            shortcut: 'Ctrl+W',
            section: 'File',
            run: () => void closeTab(),
            enabled: has,
          },
          {
            id: 'print',
            title: 'Print',
            shortcut: 'Ctrl+P',
            section: 'File',
            run: () => (h?.print ? h.print() : window.print()),
            enabled: has,
          },
          {
            id: 'undo',
            title: 'Undo',
            shortcut: 'Ctrl+Z',
            section: 'Edit',
            run: () => h?.undo(),
            enabled: () => !!h?.canUndo(),
          },
          {
            id: 'redo',
            title: 'Redo',
            shortcut: 'Ctrl+Y',
            section: 'Edit',
            run: () => h?.redo(),
            enabled: () => !!h?.canRedo(),
          },
          {
            id: 'find',
            title: 'Find',
            shortcut: 'Ctrl+F',
            section: 'Edit',
            run: () => h?.find?.(),
            enabled: () => !!h?.find,
          },
          {
            id: 'zoomIn',
            title: 'Zoom in',
            shortcut: 'Ctrl+=',
            section: 'View',
            run: () => h?.zoomIn?.(),
            enabled: () => !!h?.zoomIn,
          },
          {
            id: 'zoomOut',
            title: 'Zoom out',
            shortcut: 'Ctrl+-',
            section: 'View',
            run: () => h?.zoomOut?.(),
            enabled: () => !!h?.zoomOut,
          },
          {
            id: 'fitWidth',
            title: 'Fit width',
            shortcut: 'Ctrl+0',
            section: 'View',
            run: () => h?.zoomFit?.('width'),
            enabled: () => !!h?.zoomFit,
          },
          {
            id: 'fitPage',
            title: 'Fit page',
            shortcut: 'Ctrl+Shift+0',
            section: 'View',
            run: () => h?.zoomFit?.('page'),
            enabled: () => !!h?.zoomFit,
          },
          {
            id: 'nextTab',
            title: 'Next tab',
            shortcut: 'Ctrl+Tab',
            section: 'View',
            run: () => nextTab(1),
          },
          {
            id: 'prevTab',
            title: 'Previous tab',
            shortcut: 'Ctrl+Shift+Tab',
            section: 'View',
            run: () => nextTab(-1),
          },
          {
            id: 'palette',
            title: 'Command palette',
            shortcut: 'Ctrl+K',
            section: 'View',
            run: openPalette,
          },
          {
            id: 'themeDark',
            title: 'Theme: dark',
            section: 'View',
            run: () => updateSettings({ theme: 'dark' }),
          },
          {
            id: 'themeLight',
            title: 'Theme: light',
            section: 'View',
            run: () => updateSettings({ theme: 'light' }),
          },
          {
            id: 'themeSystem',
            title: 'Theme: follow Windows',
            section: 'View',
            run: () => updateSettings({ theme: 'system' }),
          },
          {
            id: 'settings',
            title: 'Settings…',
            shortcut: 'Ctrl+,',
            section: 'App',
            run: showSettings,
          },
          {
            id: 'about',
            title: 'About PageMage and licence',
            shortcut: 'F1',
            section: 'App',
            run: showAbout,
          },
          {
            id: 'merge',
            title: 'Merge PDF files…',
            section: 'PDF',
            run: () => void import('./pdf/pageTools').then((m) => m.mergeFilesFlow()),
          },
          {
            id: 'convertFile',
            title: 'Convert a file (PDF ↔ DOCX)…',
            section: 'File',
            run: () => void import('./convert/flows').then((m) => m.convertFileFlow()),
          },
        ];
      }),
    [openPalette],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (anyDialogOpen() || e.defaultPrevented) return;
      const sc = eventShortcut(e);
      const target = e.target as HTMLElement | null;
      const inText =
        !!target &&
        (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
      // Let text fields handle their own undo/redo and select-all.
      if (
        inText &&
        ['Ctrl+Z', 'Ctrl+Y', 'Ctrl+Shift+Z', 'Ctrl+A', 'Ctrl+C', 'Ctrl+V', 'Ctrl+X'].includes(sc)
      )
        return;
      const alias: Record<string, string> = { 'Ctrl+Shift+Z': 'Ctrl+Y', 'Ctrl+Shift+=': 'Ctrl+=' };
      const key = alias[sc] ?? sc;
      const cmd = allCommands().find((c) => c.shortcut === key);
      if (cmd) {
        e.preventDefault();
        void cmd.run();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

function useFileDrop(): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      const backend = await getBackend();
      if (backend.native) {
        const { getCurrentWebview } = await import('@tauri-apps/api/webview');
        const off = await getCurrentWebview().onDragDropEvent((ev) => {
          const p = ev.payload;
          if (p.type === 'enter' || p.type === 'over') setOver(true);
          else if (p.type === 'leave') setOver(false);
          else if (p.type === 'drop') {
            setOver(false);
            const docs = p.paths.filter((x) => /\.(pdf|docx)$/i.test(x));
            if (docs.length) void openPaths(docs);
            else if (p.paths.length) toast('PageMage opens PDF and DOCX files.', 'warning');
          }
        });
        if (cancelled) off();
        else unlisten = off;
      } else {
        // Browser fallback (tests): read dropped File objects.
        const onOver = (e: DragEvent) => {
          e.preventDefault();
          setOver(true);
        };
        const onLeave = () => setOver(false);
        const onDrop = (e: DragEvent) => {
          e.preventDefault();
          setOver(false);
          for (const f of Array.from(e.dataTransfer?.files ?? [])) {
            void f.arrayBuffer().then((b) => openDocumentBytes(new Uint8Array(b), f.name, null));
          }
        };
        window.addEventListener('dragover', onOver);
        window.addEventListener('dragleave', onLeave);
        window.addEventListener('drop', onDrop);
        unlisten = () => {
          window.removeEventListener('dragover', onOver);
          window.removeEventListener('dragleave', onLeave);
          window.removeEventListener('drop', onDrop);
        };
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
  return over;
}

function useStartup() {
  useEffect(() => {
    let cancelled = false;
    const cleanups: (() => void)[] = [];
    // Registers a cleanup; if the effect was already torn down (React
    // StrictMode mounts effects twice in development) it runs immediately.
    const keep = (fn: () => void) => {
      if (cancelled) fn();
      else cleanups.push(fn);
    };
    void (async () => {
      const backend = await getBackend();
      if (cancelled) return;
      keep(await backend.onOpenFiles((paths) => void openPaths(paths)));
      if (backend.native) {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const win = getCurrentWindow();
        keep(
          await win.onCloseRequested(async (ev) => {
            if (!getState().tabs.some((t) => t.dirty)) return;
            ev.preventDefault();
            const r = await confirmDialog(
              'Unsaved changes',
              'Some documents have unsaved changes. Review them before closing?',
              { ok: 'Review', extra: 'Close without saving', cancel: 'Cancel' },
            );
            if (r === 'cancel') return;
            if (r === 'ok' && !(await closeAll())) return;
            for (const t of getState().tabs) await backend.recoveryClear(t.id).catch(() => {});
            await win.destroy();
          }),
        );
      }
      if (cancelled) return;
      try {
        const entries = await backend.recoveryList();
        if (entries.length && !cancelled) {
          const picked = await askRecovery(entries);
          if (picked && picked.length) await restoreRecovered(picked);
          if (picked)
            await discardRecovered(entries.map((e) => e.id).filter((id) => !picked.includes(id)));
        }
      } catch (e) {
        toast(`Crash recovery is unavailable: ${errorMessage(e)}`, 'warning');
      }
      if (cancelled) return;
      const pending = await backend.takePendingFiles();
      if (pending.length) await openPaths(pending);
    })();
    return () => {
      cancelled = true;
      cleanups.splice(0).forEach((fn) => fn());
    };
  }, []);

  const seconds = useSettings().autosaveSeconds;
  useEffect(() => {
    const t = setInterval(() => void autosaveNow(), Math.max(10, seconds) * 1000);
    return () => clearInterval(t);
  }, [seconds]);
}

export default function App() {
  const tabs = useAppState((s) => s.tabs);
  const activeId = useAppState((s) => s.activeId);
  const [palette, setPalette] = useState(false);
  useTheme();
  useGlobalCommands(() => setPalette(true));
  useStartup();
  const dropping = useFileDrop();

  useEffect(() => {
    const t = tabs.find((x) => x.id === activeId);
    void getBackend().then((b) =>
      b.setTitle(t ? `${t.dirty ? '• ' : ''}${t.name} — PageMage` : 'PageMage'),
    );
  }, [tabs, activeId]);

  return (
    <div className="app">
      <TabStrip onMenu={() => setPalette(true)} />
      <main className="workspace">
        {activeId === null ? <StartPage /> : null}
        <Suspense
          fallback={
            <div className="busy" style={{ position: 'absolute', background: 'transparent' }}>
              <div className="box">
                <div className="spinner" />
                Loading editor…
              </div>
            </div>
          }
        >
          {tabs.map((t) =>
            t.kind === 'pdf' ? (
              <PdfEditor key={t.id} tab={t} active={t.id === activeId} />
            ) : (
              <DocxEditor key={t.id} tab={t} active={t.id === activeId} />
            ),
          )}
        </Suspense>
      </main>
      {palette ? <CommandPalette onClose={() => setPalette(false)} /> : null}
      <DialogHost />
      <Toasts />
      <BusyOverlay />
      {dropping ? <div className="drop-hint">Drop PDF or DOCX files to open them</div> : null}
    </div>
  );
}

// Keep settings import used for side effects in tests.
void getSettings;
