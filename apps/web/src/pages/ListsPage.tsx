import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, type Configuration, type List, type ListChange, type ListItem, type Preview } from '../api';
import { CopyDialog } from '../components/CopyDialog';
import { Review } from '../components/Review';
import { useLoad } from '../components/useLoad';

type Props = { configuration: Configuration; onChanged: () => void };

export function ListsPage({ configuration, onChanged }: Props) {
  const { key } = useParams();
  const navigate = useNavigate();
  const org = configuration.organisation;
  const lists = configuration.lists;
  const selected = key ?? lists[0]?.key;

  // Open the first list when none is chosen. replace keeps the back button working.
  useEffect(() => {
    if (!key && lists[0]) navigate(`/o/${org.slug}/lists/${lists[0].key}`, { replace: true });
  }, [key, lists, navigate, org.slug]);

  return (
    <div className="split">
      <nav aria-label="Lists">
        <ul className="index">
          {lists.map((l) => (
            <li key={l.id}>
              <Link to={`/o/${org.slug}/lists/${l.key}`} aria-current={l.key === selected ? 'page' : undefined}>
                <span className="name">{l.name}</span>
                <span className="small muted">
                  {l.activeItemCount} in use{l.isSystem ? ' · system list' : ''}
                </span>
              </Link>
            </li>
          ))}
          <li>
            <Link to={`/o/${org.slug}/lists/new`} aria-current={selected === 'new' ? 'page' : undefined}>
              <span className="name">New list</span>
            </Link>
          </li>
        </ul>
      </nav>
      <div>
        {selected === 'new' ? (
          <NewList configuration={configuration} onChanged={onChanged} />
        ) : selected ? (
          <ListEditor key={`${org.slug}/${selected}`} configuration={configuration} listKey={selected} onChanged={onChanged} />
        ) : (
          <p className="empty">This organisation has no lists yet. Create one to get started.</p>
        )}
      </div>
    </div>
  );
}

type ItemEdit = { label?: string; sortOrder?: number; active?: boolean };
type NewItem = { label: string; value: string; valueTouched: boolean };

function ListEditor({ configuration, listKey, onChanged }: { configuration: Configuration; listKey: string; onChanged: () => void }) {
  const org = configuration.organisation;
  const { data, error, reload } = useLoad(() => api.list(org.slug, listKey), `${org.slug}/${listKey}`);
  const [edits, setEdits] = useState<Record<string, ItemEdit>>({});
  const [added, setAdded] = useState<NewItem[]>([]);
  const [name, setName] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [copying, setCopying] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const list = data?.list;

  const change = useMemo(() => (list ? buildChange(org.slug, list, edits, added, name) : null), [list, org.slug, edits, added, name]);
  const count = (change?.updateItems?.length ?? 0) + (change?.addItems?.length ?? 0) + (change?.name ? 1 : 0);

  function reset() {
    setEdits({});
    setAdded([]);
    setName(null);
    setProblem(null);
  }

  async function review() {
    if (!change) return;
    setProblem(null);
    try {
      setPreview(await api.proposeList(change));
    } catch (e) {
      setProblem((e as Error).message);
    }
  }

  function done(applied: boolean) {
    setPreview(null);
    if (applied) {
      reset();
      reload();
      onChanged();
    }
  }

  if (error) return <p className="alert">{error}</p>;
  if (!list) return null;

  const edit = (item: ListItem, patch: ItemEdit) =>
    setEdits((all) => {
      const next = { ...all[item.value], ...patch };
      const cleaned = Object.fromEntries(Object.entries(next).filter(([field, value]) => value !== (item as Record<string, unknown>)[field]));
      return { ...all, [item.value]: cleaned };
    });

  return (
    <section className="panel" aria-labelledby="list-title">
      <div className="panel-head">
        <div style={{ display: 'grid', gap: 6, flex: '1 1 260px' }}>
          {list.isSystem ? (
            <h2 id="list-title">{list.name}</h2>
          ) : (
            <label>
              <span className="visually-hidden">List name</span>
              <input
                id="list-title"
                type="text"
                value={name ?? list.name}
                onChange={(e) => setName(e.target.value)}
                style={{ fontFamily: 'var(--font-head)', fontSize: 'var(--t-h2)', fontWeight: 620, fontStretch: '87.5%', border: '1px solid transparent', paddingInline: 6, marginLeft: -7 }}
              />
            </label>
          )}
          <p className="small muted">
            <span className="key">{list.key}</span>
            {list.description ? ` · ${list.description}` : ''}
          </p>
        </div>
        {list.isSystem ? (
          <span className="tag">System list: can't be changed</span>
        ) : (
          <button className="btn" onClick={() => setCopying(true)}>
            Copy to other organisations
          </button>
        )}
      </div>

      <div className="table-wrap">
        <table>
        <thead>
          <tr>
            <th scope="col">Label</th>
            <th scope="col">Value</th>
            <th scope="col">Order</th>
            <th scope="col">In use</th>
          </tr>
        </thead>
        <tbody>
          {list.items.map((item) => {
            const pending = edits[item.value] ?? {};
            const active = pending.active ?? item.active;
            return (
              <tr key={item.id} className={`${Object.keys(pending).length ? 'edited' : ''} ${active ? '' : 'off'}`}>
                <td>
                  {list.isSystem ? (
                    item.label
                  ) : (
                    <input type="text" aria-label={`Label for ${item.value}`} value={pending.label ?? item.label} onChange={(e) => edit(item, { label: e.target.value })} />
                  )}
                </td>
                <td className="key">{item.value}</td>
                <td className="num">
                  {list.isSystem ? (
                    item.sortOrder
                  ) : (
                    <input
                      type="number"
                      min={0}
                      aria-label={`Order for ${item.value}`}
                      value={pending.sortOrder ?? item.sortOrder}
                      onChange={(e) => edit(item, { sortOrder: Number(e.target.value) })}
                    />
                  )}
                </td>
                <td>
                  <label className="switch">
                    <input type="checkbox" checked={active} disabled={list.isSystem} onChange={(e) => edit(item, { active: e.target.checked })} />
                    <span className="visually-hidden">{item.label} </span>
                    {active ? 'In use' : 'Off'}
                  </label>
                </td>
              </tr>
            );
          })}
          {added.map((row, index) => (
            <tr key={`new-${index}`} className="edited">
              <td>
                <input
                  type="text"
                  autoFocus
                  aria-label="New item label"
                  placeholder="Label"
                  value={row.label}
                  onChange={(e) =>
                    setAdded((rows) => rows.map((r, i) => (i === index ? { ...r, label: e.target.value, value: r.valueTouched ? r.value : toValue(e.target.value) } : r)))
                  }
                />
              </td>
              <td>
                <input
                  type="text"
                  aria-label="New item value"
                  value={row.value}
                  onChange={(e) => setAdded((rows) => rows.map((r, i) => (i === index ? { ...r, value: e.target.value, valueTouched: true } : r)))}
                />
              </td>
              <td className="muted small">At the end</td>
              <td>
                <button className="btn btn-quiet" onClick={() => setAdded((rows) => rows.filter((_, i) => i !== index))}>
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
        </div>

      {!list.isSystem && (
        <button className="btn" style={{ marginTop: 14 }} onClick={() => setAdded((rows) => [...rows, { label: '', value: '', valueTouched: false }])}>
          Add item
        </button>
      )}
      {!list.isSystem && <p className="small muted" style={{ marginTop: 10 }}>Items are switched off rather than deleted, so past records keep their values.</p>}

      {count > 0 && (
        <div className="stage-bar" role="region" aria-label="Changes not yet saved">
          {problem && (
            <p className="alert" role="alert">
              {problem}
            </p>
          )}
          <span>
            <b>
              {count} change{count === 1 ? '' : 's'}
            </b>{' '}
            to {list.name}, not saved yet.
          </span>
          <span style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-quiet" onClick={reset}>
              Discard
            </button>
            <button className="btn btn-primary" onClick={review}>
              Review changes
            </button>
          </span>
        </div>
      )}

      {preview && <Review preview={preview} onDone={done} />}
      {copying && (
        <CopyDialog
          from={org}
          kind="list"
          itemKey={list.key}
          itemName={list.name}
          onClose={() => setCopying(false)}
          onPreview={(p) => {
            setCopying(false);
            setPreview(p);
          }}
        />
      )}
    </section>
  );
}

function buildChange(org: string, list: List, edits: Record<string, ItemEdit>, added: NewItem[], name: string | null): ListChange | null {
  const updateItems = Object.entries(edits)
    .filter(([, patch]) => Object.keys(patch).length > 0)
    .map(([value, patch]) => ({ value, ...patch }));
  const addItems = added.filter((r) => r.label.trim() && r.value.trim()).map((r) => ({ value: r.value.trim(), label: r.label.trim() }));
  const newName = name !== null && name.trim() && name.trim() !== list.name ? name.trim() : undefined;
  if (!updateItems.length && !addItems.length && !newName) return null;
  return {
    organisation: org,
    listKey: list.key,
    ...(newName ? { name: newName } : {}),
    ...(updateItems.length ? { updateItems } : {}),
    ...(addItems.length ? { addItems } : {}),
  };
}

/** A value made from a label: "GP / doctor" becomes "gp_doctor". */
export function toValue(label: string): string {
  return label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
}

function NewList({ configuration, onChanged }: { configuration: Configuration; onChanged: () => void }) {
  const org = configuration.organisation;
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyTouched, setKeyTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [items, setItems] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const listKey = keyTouched ? key : toValue(name).replace(/^[^a-z]+/, '');

  async function review(event: React.FormEvent) {
    event.preventDefault();
    setProblem(null);
    const labels = items
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    try {
      setPreview(
        await api.proposeList({
          organisation: org.slug,
          listKey,
          name: name.trim(),
          ...(description.trim() ? { description: description.trim() } : {}),
          addItems: labels.map((label) => ({ label, value: toValue(label) || label })),
        }),
      );
    } catch (e) {
      setProblem((e as Error).message);
    }
  }

  return (
    <form className="panel" onSubmit={review} style={{ display: 'grid', gap: 16, maxWidth: 560 }}>
      <h2>New list</h2>
      <label>
        Name
        <input type="text" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Housing status" />
      </label>
      <label>
        Key
        <input
          type="text"
          required
          pattern="[a-z][a-z0-9_]{1,59}"
          aria-describedby="key-hint"
          value={listKey}
          onChange={(e) => {
            setKey(e.target.value);
            setKeyTouched(true);
          }}
        />
      </label>
      <p id="key-hint" className="small muted" style={{ marginTop: -10 }}>
        Used by reports and integrations. Lowercase letters, numbers and underscores. It can't be changed later.
      </p>
      <label>
        Description (optional)
        <input type="text" value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <label>
        Items, one per line
        <textarea value={items} onChange={(e) => setItems(e.target.value)} placeholder={'Renting\nOwn home\nTemporary accommodation'} rows={6} />
      </label>
      {problem && (
        <p className="alert" role="alert">
          {problem}
        </p>
      )}
      <div>
        <button className="btn btn-primary" type="submit" disabled={!name.trim() || !listKey}>
          Review new list
        </button>
      </div>
      {preview && (
        <Review
          preview={preview}
          onDone={(applied) => {
            setPreview(null);
            if (applied) {
              onChanged();
              navigate(`/o/${org.slug}/lists/${listKey}`);
            }
          }}
        />
      )}
    </form>
  );
}
