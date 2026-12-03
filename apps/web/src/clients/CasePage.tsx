import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api, type CaseDetail, type CaseNote, type NewSession, type Organisation, type Session, type SessionStatus, type Workspace } from '../api';
import { useToast } from '../components/Toast';
import { useLoad } from '../components/useLoad';
import { day, fullName, statusLabel } from './format';

const sessionStatus: Record<SessionStatus, string> = { attended: 'Attended', did_not_attend: 'Did not attend', cancelled: 'Cancelled' };
const when = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

function dateTime(iso: string) {
  return when.format(new Date(iso));
}

/** Now, in the person's time zone, as a datetime-local value rounded down to five minutes. */
function nowLocal() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - (d.getMinutes() % 5), 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** One case: its sessions and its case notes. */
export function CasePage({ organisation, ws, caseId }: { organisation: Organisation; ws: Workspace; caseId: string }) {
  const loaded = useLoad(() => api.caseDetail(organisation.slug, caseId), caseId);
  const [detail, setDetail] = useState<CaseDetail | null>(null);
  const [recording, setRecording] = useState(false);

  useEffect(() => {
    if (loaded.data) setDetail(loaded.data);
  }, [loaded.data]);

  if (loaded.error) return <p className="alert" role="alert">{loaded.error}</p>;
  if (!detail) return null;
  const k = detail.case;
  const clientLink = `/o/${organisation.slug}/clients/${detail.client.id}`;
  const canRecord = k.status !== 'closed' && detail.client.status === 'active';

  return (
    <article style={{ display: 'grid', gap: 18 }} aria-labelledby="case-title">
      <div>
        <Link to={clientLink} className="small">
          Back to {fullName(detail.client)}
        </Link>
        <h2 id="case-title" style={{ fontSize: 'var(--t-lead, 1.4rem)', marginTop: 6 }}>
          {k.activityType.name} <span className="key">{k.reference}</span>
        </h2>
        <p className="small muted">
          {fullName(detail.client)} ({detail.client.reference}). {statusLabel[k.status]}, opened {day(k.openedOn)}
          {k.closedOn && `, closed ${day(k.closedOn)}`}
          {k.worker && `. Worker: ${k.worker.name}`}
        </p>
      </div>

      <section className="panel" aria-labelledby="sessions-title">
        <div className="panel-head">
          <h3 id="sessions-title" className="section-title">
            Sessions
          </h3>
          {canRecord && !recording && (
            <button className="btn" onClick={() => setRecording(true)}>
              Record a session
            </button>
          )}
        </div>
        {!canRecord && k.status === 'closed' && <p className="small muted">This case is closed. Reopen it from the client's record to record a session.</p>}
        {recording && (
          <SessionForm
            organisation={organisation}
            ws={ws}
            caseId={k.id}
            onDone={(next) => {
              setRecording(false);
              if (next) setDetail(next);
            }}
          />
        )}
        {detail.sessions.length === 0 && !recording && <p className="muted">No sessions yet.</p>}
        {detail.sessions.length > 0 && (
          <ul className="sessions">
            {detail.sessions.map((s) => (
              <SessionRow key={s.id} organisation={organisation} session={s} onChanged={setDetail} noteCount={detail.notes.filter((n) => n.sessionId === s.id).length} />
            ))}
          </ul>
        )}
      </section>

      <Notes organisation={organisation} detail={detail} onChanged={setDetail} />
    </article>
  );
}

function SessionRow({ organisation, session, noteCount, onChanged }: { organisation: Organisation; session: Session; noteCount: number; onChanged: (d: CaseDetail) => void }) {
  const toast = useToast();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const label = dateTime(session.startedAt);
  return (
    <li aria-label={`Session ${label}`}>
      <div className="session-line">
        <div>
          <b>{label}</b>
          <p className="small muted">
            {session.durationMinutes} min{session.contactMethodLabel && `, ${session.contactMethodLabel}`}
            {session.worker && `, ${session.worker.name}`}
            {noteCount > 0 && `, ${noteCount} note${noteCount === 1 ? '' : 's'}`}
          </p>
        </div>
        <label className="small">
          <span className="visually-hidden">Outcome of session {label}</span>
          <select
            value={session.status}
            disabled={busy}
            onChange={async (e) => {
              setBusy(true);
              setProblem(null);
              try {
                onChanged(await api.updateSession(organisation.slug, session.id, { version: session.version, status: e.target.value as SessionStatus }));
                toast('Session updated');
              } catch (err) {
                setProblem((err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {Object.entries(sessionStatus).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
      </div>
      {problem && <p className="alert" role="alert">{problem}</p>}
    </li>
  );
}

function SessionForm({ organisation, ws, caseId, onDone }: { organisation: Organisation; ws: Workspace; caseId: string; onDone: (d: CaseDetail | null) => void }) {
  const toast = useToast();
  const [startedAt, setStartedAt] = useState(nowLocal);
  const [minutes, setMinutes] = useState('60');
  const [method, setMethod] = useState(ws.contactMethods[0]?.value ?? '');
  const [status, setStatus] = useState<SessionStatus>('attended');
  const [worker, setWorker] = useState(ws.member.id);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setProblem(null);
    const start = new Date(startedAt);
    const mins = Number(minutes);
    if (!startedAt || Number.isNaN(start.getTime())) return setProblem('Enter when the session started.');
    if (start.getTime() > Date.now() + 10 * 60_000) return setProblem("A session can't be recorded for a time in the future.");
    if (!Number.isInteger(mins) || mins < 0 || mins > 1440) return setProblem('Length must be a whole number of minutes, up to 24 hours.');
    const input: NewSession = { startedAt: start.toISOString(), durationMinutes: mins, contactMethod: method || null, status, workerMemberId: worker || null };
    if (note.trim()) input.note = note.trim();
    setBusy(true);
    try {
      const next = await api.recordSession(organisation.slug, caseId, input);
      toast(note.trim() ? 'Session and note saved' : 'Session saved');
      onDone(next);
    } catch (err) {
      setProblem((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form className="inline-form session-form" aria-label="Record a session" noValidate onSubmit={save}>
      <label>
        Started
        <input type="datetime-local" value={startedAt} onChange={(e) => setStartedAt(e.target.value)} />
      </label>
      <label>
        Length (minutes)
        <input type="number" inputMode="numeric" min={0} max={1440} value={minutes} onChange={(e) => setMinutes(e.target.value)} />
      </label>
      {ws.contactMethods.length > 0 && (
        <label>
          Contact method
          <select value={method} onChange={(e) => setMethod(e.target.value)}>
            {ws.contactMethods.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Outcome
        <select value={status} onChange={(e) => setStatus(e.target.value as SessionStatus)}>
          {Object.entries(sessionStatus).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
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
      <label style={{ flexBasis: '100%' }}>
        <span>
          Case note <span className="muted">(optional)</span>
        </span>
        <textarea rows={4} value={note} maxLength={20000} onChange={(e) => setNote(e.target.value)} />
      </label>
      {problem && (
        <p className="alert" role="alert" style={{ flexBasis: '100%' }}>
          {problem}
        </p>
      )}
      <button className="btn btn-primary" type="submit" disabled={busy}>
        {busy ? 'Saving…' : 'Save session'}
      </button>
      <button className="btn btn-quiet" type="button" onClick={() => onDone(null)}>
        Cancel
      </button>
    </form>
  );
}

function Notes({ organisation, detail, onChanged }: { organisation: Organisation; detail: CaseDetail; onChanged: (d: CaseDetail) => void }) {
  const toast = useToast();
  const [body, setBody] = useState('');
  const [correcting, setCorrecting] = useState<CaseNote | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const byId = new Map(detail.notes.map((n) => [n.id, n]));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setProblem(null);
    if (!body.trim()) {
      box.current?.focus();
      return setProblem(correcting ? 'Write the correction.' : 'Write the note.');
    }
    setBusy(true);
    try {
      onChanged(await api.addNote(organisation.slug, detail.case.id, { body: body.trim(), correctsNoteId: correcting?.id ?? null }));
      toast(correcting ? 'Correction saved' : 'Note saved');
      setBody('');
      setCorrecting(null);
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="notes-title">
      <h3 id="notes-title" className="section-title">
        Case notes
      </h3>
      <form className="note-form" aria-label={correcting ? 'Correct a note' : 'Write a note'} noValidate onSubmit={save}>
        {correcting && (
          <p className="small">
            Correcting the note from {dateTime(correcting.writtenAt)} by {correcting.author}. The original stays on the record; your correction is added after it.{' '}
            <button type="button" className="link-button" onClick={() => setCorrecting(null)}>
              Cancel correction
            </button>
          </p>
        )}
        <label>
          <span className="visually-hidden">{correcting ? 'Correction' : 'New note'}</span>
          <textarea ref={box} rows={4} value={body} maxLength={20000} placeholder={correcting ? 'What should the note have said?' : 'Write a case note'} onChange={(e) => setBody(e.target.value)} />
        </label>
        {problem && <p className="alert" role="alert">{problem}</p>}
        <div>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Saving…' : correcting ? 'Save correction' : 'Save note'}
          </button>
        </div>
        <p className="small muted">Notes can't be edited or deleted once saved. To fix one, add a correction.</p>
      </form>

      {detail.notes.length === 0 ? (
        <p className="muted">No case notes yet.</p>
      ) : (
        <ol className="note-list" aria-label="Notes, newest first">
          {detail.notes.map((n) => {
            const corrects = n.correctsNoteId ? byId.get(n.correctsNoteId) : undefined;
            return (
              <li key={n.id} className={n.correctedBy.length ? 'corrected' : undefined}>
                <p className="small muted">
                  <b>{n.author}</b>, {dateTime(n.writtenAt)}
                  {n.sessionId && ', with a session'}
                  {corrects && `. Corrects the note from ${dateTime(corrects.writtenAt)}`}
                </p>
                <p className="note-body">{n.body}</p>
                {n.correctedBy.length > 0 && <p className="small corrected-flag">This note has a correction.</p>}
                <button
                  type="button"
                  className="link-button small"
                  onClick={() => {
                    setCorrecting(n);
                    setBody('');
                    box.current?.focus();
                    box.current?.scrollIntoView({ block: 'center' });
                  }}
                >
                  Correct this note
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
