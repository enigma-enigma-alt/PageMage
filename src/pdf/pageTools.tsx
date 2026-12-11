/** Page-level flows that involve files: merge, split, insert, extract. */
import { useState } from 'react';
import { FILTERS } from '../app/actions';
import { addTab, errorMessage, newTabId, toast, withBusy } from '../app/store';
import { baseName, getBackend } from '../platform/backend';
import { Dialog, openDialog } from '../ui/dialogs';
import { Icon } from '../ui/Icon';
import { mergePdfs, parseRanges, splitPdf } from './ops';

function MergeBody({ initial, close }: { initial: string[]; close: (v: string[] | null) => void }) {
  const [files, setFiles] = useState(initial);
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= files.length) return;
    const next = files.slice();
    [next[i], next[j]] = [next[j]!, next[i]!];
    setFiles(next);
  };
  return (
    <Dialog
      title="Merge PDF files"
      onCancel={() => close(null)}
      footer={
        <>
          <button
            className="btn"
            onClick={async () => {
              const more = await (await getBackend()).pickOpen(FILTERS.pdf, true);
              setFiles([...files, ...more]);
            }}
          >
            Add files…
          </button>
          <span className="spacer" />
          <button className="btn" onClick={() => close(null)}>
            Cancel
          </button>
          <button className="btn primary" disabled={files.length < 2} onClick={() => close(files)}>
            Merge
          </button>
        </>
      }
    >
      <p className="muted" style={{ margin: 0 }}>
        Files are joined in this order.
      </p>
      <ol style={{ margin: 0, paddingLeft: 20 }}>
        {files.map((f, i) => (
          <li key={`${f}-${i}`} className="row" style={{ justifyContent: 'space-between' }}>
            <span title={f}>{baseName(f)}</span>
            <span className="row">
              <button className="icon-btn small" aria-label="Move up" onClick={() => move(i, -1)}>
                ↑
              </button>
              <button className="icon-btn small" aria-label="Move down" onClick={() => move(i, 1)}>
                ↓
              </button>
              <button
                className="icon-btn small"
                aria-label="Remove"
                onClick={() => setFiles(files.filter((_, k) => k !== i))}
              >
                <Icon name="close" />
              </button>
            </span>
          </li>
        ))}
      </ol>
    </Dialog>
  );
}

export async function mergeFilesFlow(initialBytes?: {
  name: string;
  bytes: Uint8Array;
}): Promise<void> {
  const backend = await getBackend();
  const picked = await backend.pickOpen(FILTERS.pdf, true);
  if (!picked.length && !initialBytes) return;
  const order = await openDialog<string[] | null>((close) => (
    <MergeBody initial={initialBytes ? ['(current document)', ...picked] : picked} close={close} />
  ));
  if (!order) return;
  try {
    const out = await withBusy('Merging…', async () => {
      const list: Uint8Array[] = [];
      for (const p of order)
        list.push(
          p === '(current document)' && initialBytes
            ? initialBytes.bytes
            : await backend.readFile(p),
        );
      return mergePdfs(list);
    });
    addTab({
      id: newTabId(),
      kind: 'pdf',
      name: 'Merged.pdf',
      path: null,
      dirty: true,
      initialBytes: out,
    });
    toast(`Merged ${order.length} files. Save to keep the result.`, 'success');
  } catch (e) {
    toast(`Merge failed: ${errorMessage(e)}`, 'error');
  }
}

function SplitBody({
  pageCount,
  close,
}: {
  pageCount: number;
  close: (v: number[][] | null) => void;
}) {
  const [mode, setMode] = useState<'ranges' | 'every'>('every');
  const [expr, setExpr] = useState(
    `1-${Math.ceil(pageCount / 2)}, ${Math.ceil(pageCount / 2) + 1}-${pageCount}`,
  );
  const [every, setEvery] = useState(1);
  const [err, setErr] = useState('');
  const go = () => {
    try {
      if (mode === 'every') {
        const n = Math.max(1, every);
        const groups: number[][] = [];
        for (let i = 0; i < pageCount; i += n)
          groups.push(Array.from({ length: Math.min(n, pageCount - i) }, (_, k) => i + k));
        close(groups);
      } else close(parseRanges(expr, pageCount));
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <Dialog
      title="Split PDF"
      onCancel={() => close(null)}
      footer={
        <>
          <button className="btn" onClick={() => close(null)}>
            Cancel
          </button>
          <button className="btn primary" onClick={go}>
            Split
          </button>
        </>
      }
    >
      <label className="row">
        <input type="radio" checked={mode === 'every'} onChange={() => setMode('every')} /> Every
        <input
          type="number"
          min={1}
          max={pageCount}
          value={every}
          onChange={(e) => setEvery(Number(e.target.value))}
          style={{ width: 70 }}
          aria-label="Pages per file"
        />
        page(s)
      </label>
      <label className="row">
        <input type="radio" checked={mode === 'ranges'} onChange={() => setMode('ranges')} /> Ranges
        <input
          type="text"
          value={expr}
          onChange={(e) => setExpr(e.target.value)}
          style={{ flex: 1 }}
          aria-label="Page ranges"
        />
      </label>
      <p className="muted" style={{ margin: 0 }}>
        Example: 1-3, 4, 5-{pageCount}. Each range becomes a file.
      </p>
      {err ? <div className="notice warning">{err}</div> : null}
    </Dialog>
  );
}

export async function splitFlow(bytes: Uint8Array, name: string, pageCount: number): Promise<void> {
  const groups = await openDialog<number[][] | null>((close) => (
    <SplitBody pageCount={pageCount} close={close} />
  ));
  if (!groups) return;
  const backend = await getBackend();
  try {
    const parts = await withBusy('Splitting…', () => splitPdf(bytes, groups));
    const stem = name.replace(/\.pdf$/i, '');
    if (backend.native) {
      const first = await backend.pickSave(`${stem}-part1.pdf`, FILTERS.pdf);
      if (!first) return;
      const base = first.replace(/(-part)?\d*\.pdf$/i, '');
      for (let i = 0; i < parts.length; i++) {
        await backend.writeFile(`${base}-part${i + 1}.pdf`, parts[i]!);
      }
      toast(`Saved ${parts.length} files next to ${baseName(first)}.`, 'success', 6000);
    } else {
      parts.forEach((p, i) =>
        addTab({
          id: newTabId(),
          kind: 'pdf',
          name: `${stem}-part${i + 1}.pdf`,
          path: null,
          dirty: true,
          initialBytes: p,
        }),
      );
    }
  } catch (e) {
    toast(`Split failed: ${errorMessage(e)}`, 'error');
  }
}
