/** App chrome: tab strip, start page, palette, toasts and small dialogs. */
import { useEffect, useMemo, useRef, useState } from 'react';
import eula from '../../LICENSE?raw';
import pkg from '../../package.json';
import { Icon } from '../ui/Icon';
import { Dialog, openDialog } from '../ui/dialogs';
import type { RecoveryEntry } from '../platform/types';
import { closeTab, newDocx, openPaths, openWithDialog } from './actions';
import { allCommands, fuzzyScore, type Command } from './commands';
import { updateSettings, useSettings, type ThemePref } from './settings';
import { activateTab, dismissToast, useAppState } from './store';

export const APP_VERSION: string = pkg.version;

export function TabStrip({ onMenu }: { onMenu: () => void }) {
  const tabs = useAppState((s) => s.tabs);
  const activeId = useAppState((s) => s.activeId);
  return (
    <div className="tabstrip">
      <div className="brand">
        <img src="/logo.svg" alt="" />
        <span>PageMage</span>
      </div>
      <div className="tabs" role="tablist" aria-label="Open documents">
        <button
          className="tab"
          role="tab"
          aria-selected={activeId === null}
          onClick={() => activateTab(null)}
          style={{ minWidth: 0 }}
          title="Start page"
        >
          <span className="name">Home</span>
        </button>
        {tabs.map((t) => (
          <div
            key={t.id}
            className="tab"
            role="tab"
            tabIndex={0}
            aria-selected={t.id === activeId}
            title={t.path ?? t.name}
            onClick={() => activateTab(t.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') activateTab(t.id);
            }}
            onAuxClick={(e) => {
              if (e.button === 1) void closeTab(t.id);
            }}
          >
            <span className={`kind ${t.kind}`}>{t.kind.toUpperCase()}</span>
            <span className="name">{t.name}</span>
            {t.dirty ? <span className="dot" aria-label="Unsaved changes" /> : null}
            <button
              className="icon-btn small"
              aria-label={`Close ${t.name}`}
              onClick={(e) => {
                e.stopPropagation();
                void closeTab(t.id);
              }}
            >
              <Icon name="close" />
            </button>
          </div>
        ))}
        <button
          className="icon-btn"
          aria-label="Open a file"
          title="Open (Ctrl+O)"
          onClick={() => void openWithDialog()}
        >
          <Icon name="plus" />
        </button>
      </div>
      <button
        className="icon-btn"
        aria-label="Command palette"
        title="Command palette (Ctrl+K)"
        onClick={onMenu}
      >
        <Icon name="palette" />
      </button>
      <button
        className="icon-btn"
        aria-label="Settings"
        title="Settings"
        onClick={() => void showSettings()}
      >
        <Icon name="settings" />
      </button>
    </div>
  );
}

export function StartPage() {
  const settings = useSettings();
  return (
    <div className="start">
      <h1>
        <img src="/logo.svg" alt="" />
        PageMage
      </h1>
      <p className="muted">Edit PDF and Word documents — entirely offline.</p>
      <div className="actions">
        <button className="card" onClick={() => void openWithDialog()}>
          <Icon name="open" />
          <strong>Open a document</strong>
          <span>PDF or DOCX · Ctrl+O</span>
        </button>
        <button className="card" onClick={() => void newDocx()}>
          <Icon name="new" />
          <strong>New Word document</strong>
          <span>Blank DOCX · Ctrl+N</span>
        </button>
        <button
          className="card"
          onClick={() => void import('../pdf/pageTools').then((m) => m.mergeFilesFlow())}
        >
          <Icon name="merge" />
          <strong>Merge PDFs</strong>
          <span>Combine files into one</span>
        </button>
        <button
          className="card"
          onClick={() => void import('../convert/flows').then((m) => m.convertFileFlow())}
        >
          <Icon name="convert" />
          <strong>Convert</strong>
          <span>PDF ↔ DOCX</span>
        </button>
      </div>
      <section className="recent" aria-labelledby="recent-h">
        <h2 id="recent-h" style={{ fontSize: 15, fontWeight: 600 }}>
          Recent files
        </h2>
        {settings.recent.length === 0 ? (
          <p className="muted">
            Files you open appear here. You can also drop files onto this window.
          </p>
        ) : (
          <ul>
            {settings.recent.map((r) => (
              <li key={r.path}>
                <button className="item" onClick={() => void openPaths([r.path])}>
                  <span className={`kind ${r.kind}`} style={{ fontWeight: 700, fontSize: 11 }}>
                    {r.kind.toUpperCase()}
                  </span>
                  <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                    <span>{r.name}</span>
                    <span className="path">{r.path}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const commands = useMemo(() => allCommands(), []);
  const list = useMemo(
    () =>
      commands
        .map((c) => ({ c, s: fuzzyScore(q, `${c.section ?? ''} ${c.title}`) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .map((x) => x.c)
        .slice(0, 60),
    [commands, q],
  );
  const run = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    setTimeout(() => void c.run(), 0);
  };
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);
  return (
    <div
      className="backdrop"
      style={{ background: 'rgba(0,0,0,0.25)' }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="palette" role="dialog" aria-label="Command palette">
        <input
          autoFocus
          placeholder="Type a command…"
          value={q}
          aria-label="Search commands"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSel((s) => Math.min(list.length - 1, s + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === 'Enter') run(list[sel]);
          }}
        />
        <ul id="palette-list" role="listbox" ref={listRef}>
          {list.map((c, i) => (
            <li
              key={c.id}
              role="option"
              aria-selected={i === sel}
              onMouseEnter={() => setSel(i)}
              onClick={() => run(c)}
            >
              <span>
                {c.section ? <span className="muted">{c.section}: </span> : null}
                {c.title}
              </span>
              {c.shortcut ? <kbd>{c.shortcut}</kbd> : null}
            </li>
          ))}
          {list.length === 0 ? <li className="muted">No matching commands</li> : null}
        </ul>
      </div>
    </div>
  );
}

export function Toasts() {
  const toasts = useAppState((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span style={{ flex: 1 }}>{t.text}</span>
          <button
            className="icon-btn small"
            aria-label="Dismiss"
            onClick={() => dismissToast(t.id)}
          >
            <Icon name="close" />
          </button>
        </div>
      ))}
    </div>
  );
}

export function BusyOverlay() {
  const busy = useAppState((s) => s.busy);
  if (!busy) return null;
  return (
    <div className="busy" role="alert" aria-busy="true">
      <div className="box">
        <div className="spinner" />
        <span>{busy}</span>
      </div>
    </div>
  );
}

export function showAbout(): Promise<void> {
  return openDialog<void>((close) => (
    <Dialog
      title="About PageMage"
      onCancel={() => close()}
      width={640}
      footer={
        <button className="btn primary" onClick={() => close()}>
          Close
        </button>
      }
    >
      <div className="row">
        <img src="/logo.svg" alt="" width={48} height={48} />
        <div>
          <div style={{ fontSize: 16, fontWeight: 600 }}>PageMage {APP_VERSION}</div>
          <div className="muted">Copyright © 2026 Enigma. All rights reserved.</div>
          <div className="muted">
            Works 100% offline. No telemetry, no analytics, no network access.
          </div>
        </div>
      </div>
      <h3 style={{ margin: '8px 0 0', fontSize: 13 }}>Licence agreement</h3>
      <div className="eula" tabIndex={0}>
        {eula}
      </div>
      <p className="muted" style={{ margin: 0 }}>
        Third-party components and their licences are listed in THIRD_PARTY_NOTICES.md, installed
        next to PageMage.
      </p>
    </Dialog>
  ));
}

function SettingsBody({ close }: { close: () => void }) {
  const s = useSettings();
  const [signer, setSigner] = useState(s.signerName);
  const [author, setAuthor] = useState(s.authorName);
  const [autosave, setAutosave] = useState(s.autosaveSeconds);
  const save = () => {
    updateSettings({
      signerName: signer.trim() || 'Enigma',
      authorName: author.trim() || 'Enigma',
      autosaveSeconds: Math.max(10, Math.min(600, autosave || 30)),
    });
    close();
  };
  return (
    <Dialog
      title="Settings"
      onCancel={close}
      footer={
        <>
          <button className="btn" onClick={() => void showAbout()}>
            About
          </button>
          <span className="spacer" />
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" onClick={save}>
            Save
          </button>
        </>
      }
    >
      <label className="field">
        Theme
        <select
          value={s.theme}
          onChange={(e) => updateSettings({ theme: e.target.value as ThemePref })}
          aria-label="Theme"
        >
          <option value="dark">Dark</option>
          <option value="light">Light</option>
          <option value="system">Follow Windows</option>
        </select>
      </label>
      <label className="field">
        Signer name (used for signatures, notes and stamps)
        <input type="text" value={signer} onChange={(e) => setSigner(e.target.value)} />
      </label>
      <label className="field">
        Author name written into saved documents
        <input type="text" value={author} onChange={(e) => setAuthor(e.target.value)} />
      </label>
      <label className="field">
        Autosave for crash recovery every (seconds)
        <input
          type="number"
          min={10}
          max={600}
          value={autosave}
          onChange={(e) => setAutosave(Number(e.target.value))}
        />
      </label>
      <button className="btn" onClick={() => updateSettings({ recent: [] })}>
        Clear recent files
      </button>
      <p className="muted" style={{ margin: 0 }}>
        Settings and the recent-files list are stored only on this computer.
      </p>
    </Dialog>
  );
}

export function showSettings(): Promise<void> {
  return openDialog<void>((close) => <SettingsBody close={() => close()} />);
}

function RecoveryBody({
  entries,
  close,
}: {
  entries: RecoveryEntry[];
  close: (ids: string[] | null) => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set(entries.map((e) => e.id)));
  return (
    <Dialog
      title="Recover unsaved work"
      onCancel={() => close(null)}
      footer={
        <>
          <button className="btn" onClick={() => close([])}>
            Discard all
          </button>
          <span className="spacer" />
          <button className="btn" onClick={() => close(null)}>
            Decide later
          </button>
          <button
            className="btn primary"
            disabled={!picked.size}
            onClick={() => close([...picked])}
          >
            Recover selected
          </button>
        </>
      }
    >
      <p style={{ margin: 0 }}>PageMage closed before these documents were saved. Recover them?</p>
      {entries.map((e) => (
        <label key={e.id} className="row">
          <input
            type="checkbox"
            checked={picked.has(e.id)}
            onChange={(ev) => {
              const next = new Set(picked);
              if (ev.target.checked) next.add(e.id);
              else next.delete(e.id);
              setPicked(next);
            }}
          />
          <span>
            {e.name} <span className="muted">— {new Date(e.savedAt).toLocaleString()}</span>
          </span>
        </label>
      ))}
    </Dialog>
  );
}

export function askRecovery(entries: RecoveryEntry[]): Promise<string[] | null> {
  return openDialog<string[] | null>((close) => <RecoveryBody entries={entries} close={close} />);
}
