import { useState } from 'react';
import { api, type ActivityType, type Configuration, type Preview } from '../api';
import { CopyDialog } from '../components/CopyDialog';
import { Review } from '../components/Review';
import { toValue } from './ListsPage';

type Props = { configuration: Configuration; onChanged: () => void };
type Edit = { name?: string; active?: boolean };

export function ActivityTypesPage({ configuration, onChanged }: Props) {
  const org = configuration.organisation;
  const types = configuration.activityTypes;
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [newName, setNewName] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [copying, setCopying] = useState<ActivityType | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const pending = types.filter((t) => edits[t.key] && Object.keys(edits[t.key]!).length > 0);

  const edit = (type: ActivityType, patch: Edit) =>
    setEdits((all) => {
      const next = { ...all[type.key], ...patch };
      const cleaned = Object.fromEntries(Object.entries(next).filter(([field, value]) => value !== (type as Record<string, unknown>)[field]));
      return { ...all, [type.key]: cleaned };
    });

  // One activity type per preview keeps each change small and easy to check.
  async function review(type: ActivityType) {
    setProblem(null);
    try {
      setPreview(await api.proposeActivityType({ organisation: org.slug, key: type.key, ...edits[type.key] }));
    } catch (e) {
      setProblem((e as Error).message);
    }
  }

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setProblem(null);
    const key = toValue(newName).replace(/^[^a-z]+/, '');
    try {
      setPreview(await api.proposeActivityType({ organisation: org.slug, key, name: newName.trim() }));
    } catch (e) {
      setProblem((e as Error).message);
    }
  }

  function done(applied: boolean) {
    setPreview(null);
    if (applied) {
      setEdits({});
      setNewName('');
      onChanged();
    }
  }

  return (
    <section className="panel" aria-labelledby="types-title">
      <div className="panel-head">
        <div>
          <h2 id="types-title">Activity types</h2>
          <p className="small muted">The kinds of work this organisation records, such as family support or tenancy advice.</p>
        </div>
      </div>

      {types.length === 0 ? (
        <p className="empty">No activity types yet. Add the first one below.</p>
      ) : (
        <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Key</th>
              <th scope="col">In use</th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {types.map((type) => {
              const patch = edits[type.key] ?? {};
              const active = patch.active ?? type.active;
              const changed = Object.keys(patch).length > 0;
              return (
                <tr key={type.id} className={`${changed ? 'edited' : ''} ${active ? '' : 'off'}`}>
                  <td>
                    <input type="text" aria-label={`Name of ${type.key}`} value={patch.name ?? type.name} onChange={(e) => edit(type, { name: e.target.value })} />
                  </td>
                  <td className="key">{type.key}</td>
                  <td>
                    <label className="switch">
                      <input type="checkbox" checked={active} onChange={(e) => edit(type, { active: e.target.checked })} />
                      <span className="visually-hidden">{type.name} </span>
                      {active ? 'In use' : 'Off'}
                    </label>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {changed ? (
                      <button className="btn btn-primary" onClick={() => review(type)}>
                        Review change
                      </button>
                    ) : (
                      <button className="btn btn-quiet" onClick={() => setCopying(type)}>
                        Copy to other organisations
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      )}

      <form onSubmit={create} style={{ display: 'flex', gap: 8, marginTop: 18, flexWrap: 'wrap', alignItems: 'end' }}>
        <label style={{ flex: '1 1 260px' }}>
          New activity type
          <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Tenancy support" />
        </label>
        <button className="btn" type="submit" disabled={!newName.trim()}>
          Review new activity type
        </button>
      </form>

      {problem && (
        <p className="alert" role="alert" style={{ marginTop: 12 }}>
          {problem}
        </p>
      )}
      {pending.length > 1 && <p className="small muted" style={{ marginTop: 10 }}>Each activity type is reviewed and applied separately.</p>}
      {preview && <Review preview={preview} onDone={done} />}
      {copying && (
        <CopyDialog
          from={org}
          kind="activity_type"
          itemKey={copying.key}
          itemName={copying.name}
          onClose={() => setCopying(null)}
          onPreview={(p) => {
            setCopying(null);
            setPreview(p);
          }}
        />
      )}
    </section>
  );
}
