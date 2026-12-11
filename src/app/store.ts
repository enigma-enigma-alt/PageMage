/**
 * Application-level state: open tabs, the active tab and transient UI
 * messages. Document contents live in each editor; editors register an
 * `EditorHandle` so app-wide commands (save, undo, print…) can reach them.
 */
import { useSyncExternalStore } from 'react';

export type DocKind = 'pdf' | 'docx';

export interface Tab {
  id: string;
  kind: DocKind;
  name: string;
  path: string | null;
  dirty: boolean;
  /** Bytes the editor starts from. Released after the editor has loaded them. */
  initialBytes: Uint8Array | null;
  /** Set when restored from crash recovery. */
  recoveredFrom?: string;
}

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'warning' | 'error';
  text: string;
}

export interface AppState {
  tabs: Tab[];
  activeId: string | null;
  toasts: Toast[];
  busy: string | null;
}

export interface EditorHandle {
  kind: DocKind;
  /** Final file bytes for saving. May throw with a user-facing message. */
  exportBytes(): Promise<Uint8Array>;
  /** Cheap snapshot for crash recovery (may be the same as exportBytes). */
  snapshot(): Promise<Uint8Array>;
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  /** Called after a successful save so the editor can mark itself clean. */
  markSaved(): void;
  zoomIn?(): void;
  zoomOut?(): void;
  zoomFit?(mode: 'width' | 'page'): void;
  find?(): void;
  print?(): void;
}

type Listener = () => void;

let state: AppState = { tabs: [], activeId: null, toasts: [], busy: null };
const listeners = new Set<Listener>();
const handles = new Map<string, EditorHandle>();

function emit() {
  for (const l of listeners) l();
}

export function getState(): AppState {
  return state;
}

export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)): void {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  emit();
}

export function subscribe(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useAppState<T>(select: (s: AppState) => T): T {
  return useSyncExternalStore(
    subscribe,
    () => select(state),
    () => select(state),
  );
}

let tabCounter = 0;
export function newTabId(): string {
  tabCounter += 1;
  return `t${Date.now().toString(36)}${tabCounter}`;
}

export function addTab(tab: Tab): void {
  setState((s) => ({ tabs: [...s.tabs, tab], activeId: tab.id }));
}

export function updateTab(id: string, patch: Partial<Tab>): void {
  setState((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
}

export function removeTab(id: string): void {
  handles.delete(id);
  setState((s) => {
    const idx = s.tabs.findIndex((t) => t.id === id);
    const tabs = s.tabs.filter((t) => t.id !== id);
    let activeId = s.activeId;
    if (activeId === id) {
      const next = tabs[Math.min(idx, tabs.length - 1)];
      activeId = next ? next.id : null;
    }
    return { tabs, activeId };
  });
}

export function activateTab(id: string | null): void {
  setState({ activeId: id });
}

export function registerHandle(id: string, h: EditorHandle): () => void {
  handles.set(id, h);
  return () => {
    if (handles.get(id) === h) handles.delete(id);
  };
}

export function getHandle(id: string | null): EditorHandle | undefined {
  return id ? handles.get(id) : undefined;
}

export function activeTab(): Tab | undefined {
  return state.tabs.find((t) => t.id === state.activeId);
}

let toastCounter = 0;
export function toast(text: string, kind: Toast['kind'] = 'info', ms = 4500): void {
  toastCounter += 1;
  const t: Toast = { id: toastCounter, kind, text };
  setState((s) => ({ toasts: [...s.toasts, t] }));
  if (ms > 0) setTimeout(() => dismissToast(t.id), ms);
}

export function dismissToast(id: number): void {
  setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

export async function withBusy<T>(label: string, fn: () => Promise<T>): Promise<T> {
  setState({ busy: label });
  try {
    return await fn();
  } finally {
    setState({ busy: null });
  }
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  return 'Something went wrong.';
}
