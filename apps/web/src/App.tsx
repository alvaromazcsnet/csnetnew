import { useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useParams } from 'react-router';
import { api, whenSignedOut, type Organisation } from './api';
import { ToastProvider } from './components/Toast';
import { useLoad } from './components/useLoad';
import { ActivityPage } from './pages/ActivityPage';
import { ActivityTypesPage } from './pages/ActivityTypesPage';
import { InstrumentsPage } from './pages/InstrumentsPage';
import { ListsPage } from './pages/ListsPage';
import { ClientsPage } from './clients/ClientsPage';
import { MembersPage } from './pages/MembersPage';
import { SignIn } from './pages/SignIn';

type Me = { name: string; email: string };

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);

  useEffect(() => {
    whenSignedOut(() => setMe(null));
    api.me().then(setMe, () => setMe(null));
  }, []);

  if (me === undefined) return null;
  if (me === null) return <SignIn />;

  return (
    <ToastProvider>
      <Routes>
        <Route path="/o/:org/*" element={<Shell me={me} />} />
        <Route path="*" element={<FirstOrganisation />} />
      </Routes>
    </ToastProvider>
  );
}

function FirstOrganisation() {
  const { data, error } = useLoad(() => api.organisations(), 'all');
  if (error) return <p className="alert">{error}</p>;
  if (!data) return null;
  const first = data.organisations[0];
  if (!first) return <p className="empty">There are no organisations yet.</p>;
  return <Navigate to={`/o/${first.slug}/lists`} replace />;
}

function Shell({ me }: { me: Me }) {
  const { org = '' } = useParams();
  const [search, setSearch] = useState('');
  const organisations = useLoad(() => api.organisations(search.trim() || undefined), search);
  const current = useLoad(() => api.configuration(org), org);

  async function signOut() {
    await api.signOut().catch(() => undefined);
    window.location.assign('/');
  }

  return (
    <div className="app">
      <aside className="rail" aria-label="Organisations">
        <Link to="/" className="wordmark">
          CSnet <span>2.0</span>
        </Link>
        <label>
          <span className="visually-hidden">Find an organisation</span>
          <input type="search" placeholder="Find an organisation" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <ul className="org-list">
          {organisations.data?.organisations.map((o: Organisation) => (
            <li key={o.id}>
              <NavLink to={`/o/${o.slug}/lists`} aria-current={o.slug === org ? 'page' : undefined}>
                {o.name}
              </NavLink>
            </li>
          ))}
          {organisations.data?.organisations.length === 0 && <li className="muted small">No organisations match.</li>}
        </ul>
        <div className="who">
          <b>{me.name}</b>
          <span className="small muted">{me.email}</span>
          <button className="btn btn-quiet" style={{ justifySelf: 'start', paddingInline: 0 }} onClick={signOut}>
            Sign out
          </button>
        </div>
      </aside>

      <main className="main">
        {current.error && <p className="alert">{current.error}</p>}
        {/* Only show an organisation once its own configuration has loaded, never the previous one's. */}
        {current.data && current.data.organisation.slug === org && (
          <>
            <div className="org-head">
              <h1>{current.data.organisation.name}</h1>
              <nav className="tabs" aria-label="Sections">
                <NavLink to={`/o/${org}/clients`}>Clients</NavLink>
                <NavLink to={`/o/${org}/members`}>Members</NavLink>
                <NavLink to={`/o/${org}/lists`}>Lists</NavLink>
                <NavLink to={`/o/${org}/activity-types`}>Activity types</NavLink>
                <NavLink to={`/o/${org}/instruments`}>Measures</NavLink>
                <NavLink to={`/o/${org}/activity`}>Changes made</NavLink>
              </nav>
            </div>
            <Routes>
              <Route path="lists/:key?" element={<ListsPage configuration={current.data} onChanged={current.reload} />} />
              <Route path="activity-types" element={<ActivityTypesPage configuration={current.data} onChanged={current.reload} />} />
              <Route path="instruments/:key?" element={<InstrumentsPage organisation={current.data.organisation} />} />
              <Route path="activity" element={<ActivityPage org={org} />} />
              <Route path="members" element={<MembersPage organisation={current.data.organisation} />} />
              <Route path="clients/*" element={<ClientsPage organisation={current.data.organisation} />} />
              <Route path="*" element={<Navigate to="lists" replace />} />
            </Routes>
          </>
        )}
      </main>
    </div>
  );
}
