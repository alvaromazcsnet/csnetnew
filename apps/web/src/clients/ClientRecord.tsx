import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, type Case, type CaseAction, type Client, type ClientSummary, type Organisation, type Workspace } from '../api';
import { useToast } from '../components/Toast';
import { useLoad } from '../components/useLoad';
import { ClientForm } from './ClientForm';
import { day, fullName, statusLabel, today } from './format';

export function ClientRecord({ organisation, ws, clientId }: { organisation: Organisation; ws: Workspace; clientId: string }) {
  const loaded = useLoad(() => api.client(organisation.slug, clientId), clientId);
  const [client, setClient] = useState<Client | null>(null);
  const [editing, setEditing] = useState(false);
  const [opening, setOpening] = useState(false);
  const [merging, setMerging] = useState(false);

  useEffect(() => {
    if (loaded.data) setClient(loaded.data.client);
  }, [loaded.data]);

  if (loaded.error) return <p className="alert" role="alert">{loaded.error}</p>;
  if (!client) return null;
  if (editing) {
    return (
      <ClientForm
        organisation={organisation}
        ws={ws}
        client={client}
        onSaved={(c) => {
          setClient(c);
          setEditing(false);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }

  const fieldLabel = (key: string, value: unknown) => {
    const field = ws.fields.find((f) => f.key === key);
    if (!field) return String(value);
    if (field.type === 'yes_no') return value ? 'Yes' : 'No';
    if (field.type === 'choice') return field.options.find((o) => o.value === value)?.label ?? String(value);
    if (field.type === 'date') return day(String(value));
    return String(value);
  };
  const active = client.status === 'active';
  const openCases = client.cases.filter((k) => k.status !== 'closed');
  const closedCases = client.cases.filter((k) => k.status === 'closed');

  return (
    <article style={{ display: 'grid', gap: 18 }} aria-labelledby="client-name">
      <div className="panel-head" style={{ marginBottom: 0 }}>
        <div>
          <h2 id="client-name" style={{ fontSize: 'var(--t-lead, 1.4rem)' }}>
            {fullName(client)}
            {client.preferredName && <span className="muted" style={{ fontWeight: 500 }}> ({client.preferredName})</span>}
          </h2>
          <p className="small muted">
            <span className="key">{client.reference}</span>
            {client.dateOfBirth && `, born ${day(client.dateOfBirth)}${client.dateOfBirthEstimated ? ' (estimated)' : ''}`}
            {client.genderLabel && `, ${client.genderLabel}`}
            {client.restricted && <span className="tag" style={{ marginLeft: 8 }}>Restricted</span>}
          </p>
        </div>
        {active && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn" onClick={() => setEditing(true)}>
              Edit
            </button>
            {ws.member.role === 'admin' && (
              <button className="btn btn-quiet" onClick={() => setMerging((m) => !m)}>
                Merge duplicate
              </button>
            )}
          </div>
        )}
      </div>

      {!active && client.mergedInto && (
        <p className="alert" role="status">
          This record was merged into <Link to={`/o/${organisation.slug}/clients/${client.mergedInto.id}`}>{client.mergedInto.reference}</Link>. Use that record instead.
        </p>
      )}

      {merging && <MergePanel organisation={organisation} client={client} onDone={() => setMerging(false)} />}

      <section className="panel">
        <h3 className="section-title">Details</h3>
        <dl className="facts">
          {client.canSeeContactDetails ? (
            <>
              <dt>Mobile</dt>
              <dd>{client.mobile ?? <span className="muted">Not recorded</span>}</dd>
              <dt>Phone</dt>
              <dd>{client.phone ?? <span className="muted">Not recorded</span>}</dd>
              <dt>Email</dt>
              <dd>{client.email ?? <span className="muted">Not recorded</span>}</dd>
            </>
          ) : (
            <>
              <dt>Contact</dt>
              <dd className="muted">Your role doesn't include contact details.</dd>
            </>
          )}
          {ws.fields.map((f) => (
            <FieldRow key={f.key} label={f.label} value={client.custom[f.key] == null ? null : fieldLabel(f.key, client.custom[f.key])} />
          ))}
        </dl>
      </section>

      <section className="panel" aria-labelledby="cases-title">
        <div className="panel-head">
          <h3 id="cases-title" className="section-title">
            Cases
          </h3>
          {active && !opening && ws.activityTypes.length > 0 && (
            <button className="btn" onClick={() => setOpening(true)}>
              Open a case
            </button>
          )}
        </div>
        {opening && (
          <OpenCaseForm
            organisation={organisation}
            ws={ws}
            client={client}
            onDone={(k) => {
              setOpening(false);
              if (k) setClient({ ...client, cases: [k, ...client.cases] });
            }}
          />
        )}
        {client.cases.length === 0 && !opening && <p className="muted">No cases yet.</p>}
        {openCases.length > 0 && <CaseList title="Current" organisation={organisation} ws={ws} cases={openCases} onChanged={(k) => setClient(replaceCase(client, k))} />}
        {closedCases.length > 0 && <CaseList title="Closed" organisation={organisation} ws={ws} cases={closedCases} onChanged={(k) => setClient(replaceCase(client, k))} />}
      </section>
    </article>
  );
}

function FieldRow({ label, value }: { label: string; value: string | null }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value ?? <span className="muted">Not recorded</span>}</dd>
    </>
  );
}

function replaceCase(client: Client, k: Case): Client {
  return { ...client, cases: client.cases.map((c) => (c.id === k.id ? k : c)) };
}

function CaseList({ title, organisation, ws, cases, onChanged }: { title: string; organisation: Organisation; ws: Workspace; cases: Case[]; onChanged: (k: Case) => void }) {
  return (
    <div style={{ display: 'grid', gap: 8, marginBottom: 12 }}>
      <h4 className="small muted" style={{ margin: 0 }}>
        {title}
      </h4>
      <ul className="cases">
        {cases.map((k) => (
          <CaseRow key={k.id} organisation={organisation} ws={ws} k={k} onChanged={onChanged} />
        ))}
      </ul>
    </div>
  );
}

function CaseRow({ organisation, ws, k, onChanged }: { organisation: Organisation; ws: Workspace; k: Case; onChanged: (k: Case) => void }) {
  const toast = useToast();
  const [closing, setClosing] = useState(false);
  const [closedOn, setClosedOn] = useState(today());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function act(action: CaseAction, done: string) {
    setBusy(true);
    setProblem(null);
    try {
      const { case: updated } = await api.updateCase(organisation.slug, k.id, action);
      onChanged(updated);
      setClosing(false);
      toast(done);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li aria-label={`${k.activityType.name} ${k.reference}`}>
      <div className="case-line">
        <div>
          <Link to={`/o/${organisation.slug}/clients/cases/${k.id}`}>
            <b>{k.activityType.name}</b>
          </Link>{' '}
          <span className="key">{k.reference}</span>
          <p className="small muted">
            {statusLabel[k.status]}, opened {day(k.openedOn)}
            {k.closedOn && `, closed ${day(k.closedOn)}: ${k.closureReason}`}
          </p>
        </div>
        <label className="small">
          <span className="visually-hidden">Worker for {k.reference}</span>
          <select
            value={k.worker?.id ?? ''}
            disabled={busy || k.status === 'closed'}
            onChange={(e) => void act({ action: 'assign', version: k.version, workerMemberId: e.target.value || null }, e.target.value ? 'Worker assigned' : 'Worker removed')}
          >
            <option value="">No worker</option>
            {ws.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <div style={{ display: 'flex', gap: 6 }}>
          {k.status === 'waitlist' && (
            <button className="btn btn-quiet" disabled={busy} onClick={() => void act({ action: 'start', version: k.version }, `${k.reference} started`)}>
              Start
            </button>
          )}
          {k.status !== 'closed' && !closing && (
            <button className="btn btn-quiet" disabled={busy} onClick={() => setClosing(true)}>
              Close
            </button>
          )}
          {k.status === 'closed' && (
            <button className="btn btn-quiet" disabled={busy} onClick={() => void act({ action: 'reopen', version: k.version }, `${k.reference} reopened`)}>
              Reopen
            </button>
          )}
        </div>
      </div>
      {closing && (
        <form
          className="inline-form"
          aria-label={`Close ${k.reference}`}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!reason.trim()) return setProblem('Give a reason for closing.');
            if (closedOn < k.openedOn) return setProblem(`The closing date can't be before the case opened (${day(k.openedOn)}).`);
            void act({ action: 'close', version: k.version, closedOn, reason: reason.trim() }, `${k.reference} closed`);
          }}
        >
          <label>
            Closed on
            <input type="date" value={closedOn} min={k.openedOn} max={today()} onChange={(e) => setClosedOn(e.target.value)} />
          </label>
          <label style={{ flex: 1 }}>
            Reason
            <input type="text" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            Close case
          </button>
          <button className="btn btn-quiet" type="button" onClick={() => setClosing(false)}>
            Cancel
          </button>
        </form>
      )}
      {problem && (
        <p className="alert" role="alert">
          {problem}
        </p>
      )}
    </li>
  );
}

function OpenCaseForm({ organisation, ws, client, onDone }: { organisation: Organisation; ws: Workspace; client: Client; onDone: (k: Case | null) => void }) {
  const toast = useToast();
  const [type, setType] = useState(ws.activityTypes.length === 1 ? ws.activityTypes[0]!.key : '');
  const [status, setStatus] = useState<'open' | 'waitlist'>('open');
  const [openedOn, setOpenedOn] = useState(today());
  const [worker, setWorker] = useState(ws.member.id);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  return (
    <form
      className="inline-form"
      aria-label="Open a case"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (!type) return setProblem('Choose the type of case.');
        setBusy(true);
        setProblem(null);
        try {
          const { case: k } = await api.openCase(organisation.slug, client.id, { activityTypeKey: type, status, openedOn, workerMemberId: worker || null });
          toast(`Case ${k.reference} opened`);
          onDone(k);
        } catch (err) {
          setProblem((err as Error).message);
          setBusy(false);
        }
      }}
    >
      <label>
        Type
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">Choose…</option>
          {ws.activityTypes.map((t) => (
            <option key={t.key} value={t.key}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Status
        <select value={status} onChange={(e) => setStatus(e.target.value as 'open' | 'waitlist')}>
          <option value="open">Open</option>
          <option value="waitlist">Waitlist</option>
        </select>
      </label>
      <label>
        Opened on
        <input type="date" value={openedOn} max={today()} onChange={(e) => setOpenedOn(e.target.value)} />
      </label>
      <label>
        Worker
        <select value={worker} onChange={(e) => setWorker(e.target.value)}>
          <option value="">No worker</option>
          {ws.members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      <button className="btn btn-primary" type="submit" disabled={busy}>
        Open case
      </button>
      <button className="btn btn-quiet" type="button" onClick={() => onDone(null)}>
        Cancel
      </button>
      {problem && (
        <p className="alert" role="alert" style={{ flexBasis: '100%' }}>
          {problem}
        </p>
      )}
    </form>
  );
}

/** Merge this record (the duplicate) into another one, which is kept. */
function MergePanel({ organisation, client, onDone }: { organisation: Organisation; client: Client; onDone: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [search, setSearch] = useState(`${client.firstName} ${client.lastName}`);
  const [results, setResults] = useState<ClientSummary[]>([]);
  const [chosen, setChosen] = useState<ClientSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (search.trim().length < 2) return setResults([]);
    let current = true;
    const timer = setTimeout(() => {
      api.searchClients(organisation.slug, search.trim()).then((r) => current && setResults(r.clients.filter((c) => c.id !== client.id)), () => undefined);
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [search, organisation.slug, client.id]);

  return (
    <section className="panel" aria-labelledby="merge-title" style={{ display: 'grid', gap: 12, borderColor: 'var(--line-strong)' }}>
      <h3 id="merge-title" className="section-title">
        Merge {client.reference} into another record
      </h3>
      <p className="small muted">Use this when {client.reference} is the same person as another record. The other record is kept; this one's cases move to it, and this one is marked as merged. This can't be undone here.</p>
      {!chosen ? (
        <>
          <label>
            Find the record to keep
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <ul className="index" aria-label="Records to keep">
            {results.map((r) => (
              <li key={r.id}>
                <button className="link-row" onClick={() => setChosen(r)}>
                  <span className="name">{fullName(r)}</span>
                  <span className="small muted">
                    {r.reference}
                    {r.dateOfBirth && `, born ${day(r.dateOfBirth)}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <p>
            Merge <b>{client.reference}</b> ({fullName(client)}, {client.cases.length} {client.cases.length === 1 ? 'case' : 'cases'}) into <b>{chosen.reference}</b> ({fullName(chosen)})?
          </p>
          {problem && <p className="alert" role="alert">{problem}</p>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await api.mergeClient(organisation.slug, client.id, chosen.id);
                  toast(`${client.reference} merged into ${chosen.reference}`);
                  navigate(`/o/${organisation.slug}/clients/${chosen.id}`);
                } catch (e) {
                  setProblem((e as Error).message);
                  setBusy(false);
                }
              }}
            >
              Merge into {chosen.reference}
            </button>
            <button className="btn btn-quiet" onClick={() => setChosen(null)}>
              Choose another
            </button>
          </div>
        </>
      )}
      <button className="btn btn-quiet" style={{ justifySelf: 'start' }} onClick={onDone}>
        Cancel merge
      </button>
    </section>
  );
}
