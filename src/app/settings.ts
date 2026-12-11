/**
 * User preferences and recent files, stored locally in the webview's
 * localStorage. Nothing leaves the machine.
 */
import { useSyncExternalStore } from 'react';

export type ThemePref = 'dark' | 'light' | 'system';

export interface Settings {
  theme: ThemePref;
  signerName: string;
  authorName: string;
  autosaveSeconds: number;
  recent: RecentFile[];
}

export interface RecentFile {
  path: string;
  name: string;
  kind: 'pdf' | 'docx';
  openedAt: number;
}

const KEY = 'pagemage.settings.v1';
const MAX_RECENT = 15;

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  signerName: 'Enigma',
  authorName: 'Enigma',
  autosaveSeconds: 30,
  recent: [],
};

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      recent: Array.isArray(parsed.recent) ? parsed.recent : [],
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

let current: Settings = typeof localStorage === 'undefined' ? DEFAULT_SETTINGS : load();
const listeners = new Set<() => void>();

export function getSettings(): Settings {
  return current;
}

export function updateSettings(patch: Partial<Settings>): void {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* storage full or unavailable: keep in memory */
  }
  listeners.forEach((l) => l());
}

export function useSettings(): Settings {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => current,
  );
}

export function addRecent(entry: Omit<RecentFile, 'openedAt'>): void {
  const recent = [
    { ...entry, openedAt: Date.now() },
    ...current.recent.filter((r) => r.path.toLowerCase() !== entry.path.toLowerCase()),
  ].slice(0, MAX_RECENT);
  updateSettings({ recent });
}

export function removeRecent(path: string): void {
  updateSettings({ recent: current.recent.filter((r) => r.path !== path) });
}

export function resolvedTheme(pref: ThemePref): 'dark' | 'light' {
  if (pref !== 'system') return pref;
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: light)').matches
    ? 'light'
    : 'dark';
}
