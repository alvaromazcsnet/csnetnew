import { useState } from 'react';
import { api, type MemberRow, type MembersView, type Organisation } from '../api';
import { useToast } from '../components/Toast';
import { useLoad } from '../components/useLoad';

/** Who works in the organisation and what they can see. For organisation admins (and CSnet staff adding the first admin). */
export function MembersPage({ organisation }: { organisation: Organisation }) {
  const loaded = useLoad(() => api.members(organisation.slug), organisation.slug);
  const [view, setView] = useState<MembersView | null>(null);
  const current = view ?? loaded.data;
  if (loaded.error) return <p className="empty">{loaded.error}</p>;
  if (!current) return null;
  const active = current.members.filter((m) => m.active);
  const inactive = current.members.filter((m) => !m.active);

  return (
    <div style={{ display: 'grid', gap: 18, maxWidth: 980 }}>
      {current.needsFirstAdmin && (
        <p className="panel" role="status">
          {organisation.name} has no admin yet. Add its first admin: someone from the organisation who will then add everyone else. After that, only the
          organisation's admins can manage members.
        </p>
      )}
      <AddMember organisation={organisation} firstAdmin={current.needsFirstAdmin} onAdded={setView} />
      {active.length > 0 && <MemberTable title="Members" organisation={organisation} rows={active} onChanged={setView} />}
      {inactive.length > 0 && <MemberTable title="Switched off" organisation={organisation} rows={inactive} onChanged={setView} />}
    </div>
  );
}

function AddMember({ organisation, firstAdmin, onAdded }: { organisation: Organisation; firstAdmin: boolean; onAdded: (v: MembersView) => void }) {
  const toast = useToast();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'worker' | 'admin'>(firstAdmin ? 'admin' : 'worker');
  const [contact, setContact] = useState(firstAdmin);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  return (
    <form
      className="panel client-form"
      aria-label={firstAdmin ? 'Add the first admin' : 'Add a member'}
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        setProblem(null);
        if (!displayName.trim()) return setProblem('Enter their name.');
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setProblem('Enter their work email address.');
        setBusy(true);
        try {
          onAdded(await api.addMember(organisation.slug, { email: email.trim(), displayName: displayName.trim(), role: firstAdmin ? 'admin' : role, canSeeContactDetails: contact }));
          toast(`${displayName.trim()} added`);
          setDisplayName('');
          setEmail('');
        } catch (err) {
          setProblem((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>{firstAdmin ? 'Add the first admin' : 'Add a member'}</h2>
      <p className="small muted">They'll get access the first time they sign in to CSnet 2.0 with this email.</p>
      <div className="form-grid">
        <label>
          Name
          <input type="text" autoComplete="off" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </label>
        <label>
          Work email
          <input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {!firstAdmin && (
          <label>
            Role
            <select value={role} onChange={(e) => setRole(e.target.value as 'worker' | 'admin')}>
              <option value="worker">Worker</option>
              <option value="admin">Admin</option>
            </select>
          </label>
        )}
      </div>
      <label className="check">
        <input type="checkbox" checked={contact} onChange={(e) => setContact(e.target.checked)} />
        Can see clients' contact details
      </label>
      {problem && <p className="alert" role="alert">{problem}</p>}
      <div>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? 'Adding…' : firstAdmin ? 'Add admin' : 'Add member'}
        </button>
      </div>
    </form>
  );
}

function MemberTable({ title, organisation, rows, onChanged }: { title: string; organisation: Organisation; rows: MemberRow[]; onChanged: (v: MembersView) => void }) {
  const toast = useToast();
  const [problem, setProblem] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function change(m: MemberRow, input: { role?: 'worker' | 'admin'; canSeeContactDetails?: boolean; active?: boolean }, done: string) {
    setBusyId(m.id);
    setProblem(null);
    try {
      onChanged(await api.updateMember(organisation.slug, m.id, { version: m.version, ...input }));
      toast(done);
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="panel" aria-label={title}>
      <h3 className="section-title">{title}</h3>
      {problem && <p className="alert" role="alert">{problem}</p>}
      <ul className="member-list">
        {rows.map((m) => (
          <li key={m.id} aria-label={m.displayName}>
            <div>
              <b>{m.displayName}</b>
              <p className="small muted">
                {m.email ?? 'No email recorded'}
                {!m.signedIn && m.active && ", hasn't signed in yet"}
              </p>
            </div>
            {m.active ? (
              <>
                <label className="small">
                  <span className="visually-hidden">Role for {m.displayName}</span>
                  <select value={m.role} disabled={busyId === m.id} onChange={(e) => void change(m, { role: e.target.value as 'worker' | 'admin' }, `${m.displayName} is now ${e.target.value === 'admin' ? 'an admin' : 'a worker'}`)}>
                    <option value="worker">Worker</option>
                    <option value="admin">Admin</option>
                  </select>
                </label>
                <label className="check small">
                  <input
                    type="checkbox"
                    checked={m.canSeeContactDetails}
                    disabled={busyId === m.id}
                    onChange={(e) => void change(m, { canSeeContactDetails: e.target.checked }, `Contact details ${e.target.checked ? 'shown to' : 'hidden from'} ${m.displayName}`)}
                  />
                  Contact details
                </label>
                <button className="btn btn-quiet" disabled={busyId === m.id} onClick={() => void change(m, { active: false }, `${m.displayName} switched off`)}>
                  Switch off
                </button>
              </>
            ) : (
              <button className="btn btn-quiet" disabled={busyId === m.id} onClick={() => void change(m, { active: true }, `${m.displayName} switched back on`)}>
                Switch on
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
