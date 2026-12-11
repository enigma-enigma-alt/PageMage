/**
 * Promise-based modal dialogs. `openDialog` renders any content into the
 * dialog host and resolves with whatever the content passes to `close`.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

type Entry = { id: number; node: ReactNode };
let entries: Entry[] = [];
const listeners = new Set<() => void>();
let seq = 0;

function emit() {
  listeners.forEach((l) => l());
}

export function openDialog<T>(render: (close: (value: T) => void) => ReactNode): Promise<T> {
  return new Promise<T>((resolve) => {
    seq += 1;
    const id = seq;
    const close = (v: T) => {
      entries = entries.filter((e) => e.id !== id);
      emit();
      resolve(v);
    };
    entries = [...entries, { id, node: render(close) }];
    emit();
  });
}

export function DialogHost() {
  const list = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => entries,
    () => entries,
  );
  return (
    <>
      {list.map((e) => (
        <div key={e.id}>{e.node}</div>
      ))}
    </>
  );
}

export function anyDialogOpen(): boolean {
  return entries.length > 0;
}

interface DialogProps {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onCancel: () => void;
  width?: number;
}

/** Modal shell with focus trapping, Escape to cancel and ARIA labelling. */
export function Dialog({ title, children, footer, onCancel, width }: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [titleId] = useState(() => `dlg${Math.random().toString(36).slice(2)}`);
  useEffect(() => {
    const el = ref.current;
    const prev = document.activeElement as HTMLElement | null;
    const first = el?.querySelector<HTMLElement>(
      '[autofocus], input, select, textarea, button.primary, button',
    );
    first?.focus();
    return () => prev?.focus?.();
  }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onCancel();
    } else if (e.key === 'Tab' && ref.current) {
      const items = [
        ...ref.current.querySelectorAll<HTMLElement>(
          'button, input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((n) => !n.hasAttribute('disabled'));
      if (!items.length) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div
        ref={ref}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={width ? { width } : undefined}
        onKeyDown={onKeyDown}
      >
        <header id={titleId}>{title}</header>
        <div className="body">{children}</div>
        {footer ? <footer>{footer}</footer> : null}
      </div>
    </div>
  );
}

export function confirmDialog(
  title: string,
  message: ReactNode,
  opts: { ok?: string; cancel?: string; danger?: boolean; extra?: string } = {},
): Promise<'ok' | 'cancel' | 'extra'> {
  return openDialog<'ok' | 'cancel' | 'extra'>((close) => (
    <Dialog
      title={title}
      onCancel={() => close('cancel')}
      footer={
        <>
          {opts.extra ? (
            <button className="btn" onClick={() => close('extra')}>
              {opts.extra}
            </button>
          ) : null}
          <span className="spacer" />
          <button className="btn" onClick={() => close('cancel')}>
            {opts.cancel ?? 'Cancel'}
          </button>
          <button
            className={`btn ${opts.danger ? 'danger' : 'primary'}`}
            onClick={() => close('ok')}
          >
            {opts.ok ?? 'OK'}
          </button>
        </>
      }
    >
      {typeof message === 'string' ? <p style={{ margin: 0 }}>{message}</p> : message}
    </Dialog>
  ));
}

export function alertDialog(title: string, message: ReactNode): Promise<void> {
  return openDialog<void>((close) => (
    <Dialog
      title={title}
      onCancel={() => close()}
      footer={
        <button className="btn primary" onClick={() => close()}>
          OK
        </button>
      }
    >
      {typeof message === 'string' ? <p style={{ margin: 0 }}>{message}</p> : message}
    </Dialog>
  ));
}

function PromptBody({
  label,
  initial,
  password,
  onDone,
  title,
  okLabel,
  hint,
}: {
  label: string;
  initial: string;
  password: boolean;
  title: string;
  okLabel: string;
  hint?: string;
  onDone: (v: string | null) => void;
}) {
  const [v, setV] = useState(initial);
  return (
    <Dialog
      title={title}
      onCancel={() => onDone(null)}
      footer={
        <>
          <button className="btn" onClick={() => onDone(null)}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => onDone(v)}>
            {okLabel}
          </button>
        </>
      }
    >
      <label className="field">
        {label}
        <input
          autoFocus
          type={password ? 'password' : 'text'}
          value={v}
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onDone(v);
          }}
        />
      </label>
      {hint ? (
        <p className="muted" style={{ margin: 0 }}>
          {hint}
        </p>
      ) : null}
    </Dialog>
  );
}

export function promptText(
  title: string,
  label: string,
  opts: { initial?: string; password?: boolean; ok?: string; hint?: string } = {},
): Promise<string | null> {
  return openDialog<string | null>((close) => (
    <PromptBody
      title={title}
      label={label}
      initial={opts.initial ?? ''}
      password={!!opts.password}
      okLabel={opts.ok ?? 'OK'}
      hint={opts.hint}
      onDone={close}
    />
  ));
}
