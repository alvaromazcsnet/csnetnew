import { useEffect, useRef, useState } from 'react';
import { api, type Organisation, type Preview } from '../api';
import { useLoad } from './useLoad';

type Props = {
  from: Organisation;
  kind: 'list' | 'activity_type' | 'instrument';
  itemKey: string;
  itemName: string;
  onPreview: (preview: Preview) => void;
  onClose: () => void;
};

/** Chooses the organisations to copy a list or activity type to, then asks the server for a preview. */
export function CopyDialog({ from, kind, itemKey, itemName, onPreview, onClose }: Props) {
  const organisations = useLoad(() => api.organisations(), 'copy');
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  const others = organisations.data?.organisations.filter((o) => o.id !== from.id) ?? [];

  useEffect(() => {
    first.current?.focus();
  }, [organisations.data]);

  async function preview() {
    setBusy(true);
    setError(null);
    try {
      onPreview(await api.proposeReplication({ fromOrganisation: from.slug, kind, key: itemKey, toOrganisations: chosen }));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const toggle = (slug: string) => setChosen((list) => (list.includes(slug) ? list.filter((s) => s !== slug) : [...list, slug]));

  return (
    <>
      <div className="review-backdrop" onClick={onClose} />
      <section className="review" role="dialog" aria-modal="true" aria-labelledby="copy-title" style={{ borderImage: 'none', borderLeftColor: 'var(--line)' }}>
        <header>
          <h2 id="copy-title">Copy “{itemName}” to other organisations</h2>
          <p className="muted small">
            Anything missing is added. Anything that already exists with different details is left as it is, and you'll see it in the preview.
          </p>
        </header>
        <div className="body">
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="small" style={{ fontWeight: 600, marginBottom: 6 }}>
              Copy to
            </legend>
            <div className="checklist">
              {others.map((o, index) => (
                <label key={o.id}>
                  <input ref={index === 0 ? first : undefined} type="checkbox" checked={chosen.includes(o.slug)} onChange={() => toggle(o.slug)} />
                  {o.name}
                </label>
              ))}
            </div>
          </fieldset>
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer>
          <button className="btn btn-quiet" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={preview} disabled={busy || chosen.length === 0}>
            {busy ? 'Preparing preview…' : 'Preview copy'}
          </button>
        </footer>
      </section>
    </>
  );
}
