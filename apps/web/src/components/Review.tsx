import { useEffect, useRef, useState } from 'react';
import { api, type Preview, type PreviewLine } from '../api';
import { useToast } from './Toast';

type Props = {
  preview: Preview;
  /** Called after the change is applied, or when the panel closes without applying. */
  onDone: (applied: boolean) => void;
};

/**
 * Shows exactly what will change, organisation by organisation, before anything is saved.
 * Applying runs it all at once; if anything changed since the preview, nothing is applied.
 */
export function Review({ preview, onDone }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const applyRef = useRef<HTMLButtonElement>(null);
  const changeCount = preview.organisations.reduce((n, o) => n + o.changes.length, 0);

  useEffect(() => {
    applyRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function close() {
    if (preview.changeId) void api.cancel(preview.changeId).catch(() => undefined);
    onDone(false);
  }

  async function apply() {
    if (!preview.changeId) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.apply(preview.changeId);
      toast(`Applied ${result.applied} change${result.applied === 1 ? '' : 's'}`);
      onDone(true);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <div className="review-backdrop" onClick={close} />
      <section className="review" role="dialog" aria-modal="true" aria-labelledby="review-title">
        <header>
          <h2 id="review-title">Review changes</h2>
          <p className="muted">{preview.summary}</p>
          {preview.changeId && (
            <p className="small muted">Nothing has been saved yet. This preview can be applied until {time(preview.expiresAt)}.</p>
          )}
        </header>
        <div className="body">
          {preview.organisations.map((org) => (
            <div className="review-org" key={org.organisation}>
              <h3>{org.organisation}</h3>
              {org.changes.map((line, index) => (
                <Line key={index} line={line} />
              ))}
              {org.changes.length === 0 && <p className="muted small">No changes here.</p>}
              {org.notes.map((note, index) => (
                <p className="note" key={index}>
                  {note}
                </p>
              ))}
            </div>
          ))}
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer>
          <button className="btn btn-quiet" onClick={close} disabled={busy}>
            {preview.changeId ? 'Cancel' : 'Close'}
          </button>
          {preview.changeId && !error && (
            <button ref={applyRef} className="btn btn-apply" onClick={apply} disabled={busy}>
              {busy ? 'Applying…' : `Apply ${changeCount} change${changeCount === 1 ? '' : 's'}`}
            </button>
          )}
        </footer>
      </section>
    </>
  );
}

function Line({ line }: { line: PreviewLine }) {
  const before = (line.before ?? {}) as Record<string, unknown>;
  const after = (line.after ?? {}) as Record<string, unknown>;
  const fields = Object.keys(after).filter((k) => k !== 'items' && JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  const items = Array.isArray(after.items) ? (after.items as { label: string }[]) : [];

  return (
    <div className="change-line">
      <div className="what">
        <b>{line.action}</b>
        <span className="key">{line.target}</span>
      </div>
      {fields.length > 0 && (
        <dl className="diff">
          {fields.map((field) => (
            <FieldDiff key={field} field={field} before={before[field]} after={after[field]} isNew={!line.before} />
          ))}
        </dl>
      )}
      {items.length > 0 && <p className="small muted">Items: {items.map((i) => i.label).join(', ')}</p>}
    </div>
  );
}

const fieldNames: Record<string, string> = { label: 'Label', name: 'Name', description: 'Description', active: 'In use', sortOrder: 'Order' };

function FieldDiff({ field, before, after, isNew }: { field: string; before: unknown; after: unknown; isNew: boolean }) {
  return (
    <>
      <dt>{fieldNames[field] ?? field}</dt>
      <dd>
        {!isNew && (
          <>
            <del>{show(before)}</del>
            {' to '}
          </>
        )}
        <ins>{show(after)}</ins>
      </dd>
    </>
  );
}

function show(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'empty';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  return String(value);
}

function time(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
