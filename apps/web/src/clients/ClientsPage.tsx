import { useEffect, useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router';
import { api, type ClientSummary, type Organisation, type Workspace } from '../api';
import { useLoad } from '../components/useLoad';
import { ClientForm } from './ClientForm';
import { CasePage } from './CasePage';
import { ClientRecord } from './ClientRecord';
import { day, fullName } from './format';

/** Clients: search on the left, the chosen client (or the add form) on the right. Members of the organisation only. */
export function ClientsPage({ organisation }: { organisation: Organisation }) {
  const ws = useLoad(() => api.clientsWorkspace(organisation.slug), organisation.slug);
  if (ws.error) return <p className="empty">{ws.error}</p>;
  if (!ws.data) return null;
  return <Clients organisation={organisation} ws={ws.data} />;
}

function Clients({ organisation, ws }: { organisation: Organisation; ws: Workspace }) {
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<ClientSummary[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const navigate = useNavigate();
  const base = `/o/${organisation.slug}/clients`;

  useEffect(() => {
    const text = search.trim();
    if (text.length < 2) {
      setResults(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      api.searchClients(organisation.slug, text).then(
        (r) => current && (setResults(r.clients), setProblem(null)),
        (e: Error) => current && setProblem(e.message),
      );
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [search, organisation.slug]);

  return (
    <div className="split">
      <div style={{ display: 'grid', gap: 10 }}>
        <label>
          <span className="visually-hidden">Find a client</span>
          <input type="search" placeholder="Find a client by name or C-number" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Find a client" />
        </label>
        <Link to={`${base}/new`} className="btn" style={{ justifySelf: 'start' }}>
          Add client
        </Link>
        {problem && <p className="alert">{problem}</p>}
        {results && results.length === 0 && <p className="small muted">No clients match. Check the spelling, or add them.</p>}
        {results && results.length > 0 && <Results base={base} rows={results} />}
        {!results && <p className="small muted">Type at least two letters of a name, or a client number.</p>}
      </div>
      <Routes>
        <Route index element={<p className="empty">Find a client to open their record.</p>} />
        <Route path="new" element={<ClientForm organisation={organisation} ws={ws} onSaved={(c) => navigate(`${base}/${c.id}`)} onCancel={() => navigate(base)} />} />
        <Route path=":id" element={<RecordRoute organisation={organisation} ws={ws} />} />
        <Route path="cases/:caseId" element={<CaseRoute organisation={organisation} ws={ws} />} />
      </Routes>
    </div>
  );
}

function Results({ base, rows }: { base: string; rows: ClientSummary[] }) {
  const { '*': rest = '' } = useParams();
  return (
    <ul className="index" aria-label="Matching clients">
      {rows.map((c) => (
        <li key={c.id}>
          <Link to={`${base}/${c.id}`} aria-current={rest === c.id ? 'page' : undefined}>
            <span className="name">
              {fullName(c)}
              {c.preferredName && <span className="muted"> ({c.preferredName})</span>}
            </span>
            <span className="small muted">
              {c.reference}
              {c.dateOfBirth && `, born ${day(c.dateOfBirth)}`}
              {c.restricted && ', restricted'}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function RecordRoute({ organisation, ws }: { organisation: Organisation; ws: Workspace }) {
  const { id = '' } = useParams();
  return <ClientRecord key={id} organisation={organisation} ws={ws} clientId={id} />;
}

function CaseRoute({ organisation, ws }: { organisation: Organisation; ws: Workspace }) {
  const { caseId = '' } = useParams();
  return <CasePage key={caseId} organisation={organisation} ws={ws} caseId={caseId} />;
}
