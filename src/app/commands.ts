/** Command registry shared by keyboard shortcuts and the command palette. */
export interface Command {
  id: string;
  title: string;
  shortcut?: string;
  section?: string;
  run: () => void | Promise<void>;
  enabled?: () => boolean;
}

const providers = new Map<string, () => Command[]>();

export function registerCommands(key: string, provider: () => Command[]): () => void {
  providers.set(key, provider);
  return () => {
    if (providers.get(key) === provider) providers.delete(key);
  };
}

export function allCommands(): Command[] {
  const out: Command[] = [];
  for (const p of providers.values()) out.push(...p());
  return out.filter((c) => !c.enabled || c.enabled());
}

/** Normalises a KeyboardEvent into a string like "Ctrl+Shift+S". */
export function eventShortcut(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  let k = e.key;
  if (k === ' ') k = 'Space';
  if (k.length === 1) k = k.toUpperCase();
  if (k === '+') k = '=';
  if (!['Control', 'Shift', 'Alt', 'Meta'].includes(k)) parts.push(k);
  return parts.join('+');
}

export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase().trim();
  const t = text.toLowerCase();
  if (!q) return 1;
  if (t.includes(q)) return 100 - t.indexOf(q);
  let qi = 0;
  let score = 0;
  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] === q[qi]) {
      score += 1;
      qi++;
    }
  }
  return qi === q.length ? score : 0;
}
