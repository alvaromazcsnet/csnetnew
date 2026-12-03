import { useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError, type Client, type ClientField, type ClientInput, type ClientSummary, type FieldValue, type Organisation, type Workspace } from '../api';
import { useToast } from '../components/Toast';
import { day, fullName, today } from './format';

type Props = { organisation: Organisation; ws: Workspace; client?: Client; onSaved: (client: Client) => void; onCancel: () => void };

type Duplicates = { matches: ClientSummary[]; hidden: number; message: string };

/** Adds a client, or edits one. New clients are checked for possible duplicates first. */
export function ClientForm({ organisation, ws, client, onSaved, onCancel }: Props) {
  const toast = useToast();
  const editing = Boolean(client);
  const contact = ws.member.canSeeContactDetails;
  const [firstName, setFirstName] = useState(client?.firstName ?? '');
  const [lastName, setLastName] = useState(client?.lastName ?? '');
  const [preferredName, setPreferredName] = useState(client?.preferredName ?? '');
  const [dateOfBirth, setDateOfBirth] = useState(client?.dateOfBirth ?? '');
  const [estimated, setEstimated] = useState(client?.dateOfBirthEstimated ?? false);
  const [gender, setGender] = useState(client?.gender ?? '');
  const [phone, setPhone] = useState(client?.phone ?? '');
  const [mobile, setMobile] = useState(client?.mobile ?? '');
  const [email, setEmail] = useState(client?.email ?? '');
  const [custom, setCustom] = useState<Record<string, FieldValue>>(client?.custom ?? {});
  const [restricted, setRestricted] = useState(client?.restricted ?? false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<Duplicates | null>(null);

  function input(): ClientInput {
    const value: ClientInput = {
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      preferredName: preferredName.trim() || null,
      dateOfBirth: dateOfBirth || null,
      dateOfBirthEstimated: estimated,
      gender: gender || null,
      custom,
    };
    if (contact) Object.assign(value, { phone: phone.trim() || null, mobile: mobile.trim() || null, email: email.trim() || null });
    if (ws.member.role === 'admin') value.restricted = restricted;
    return value;
  }

  async function save(confirmedNotDuplicate = false) {
    setProblem(null);
    if (!firstName.trim() || !lastName.trim()) return setProblem('Enter the first and last name.');
    if (dateOfBirth && dateOfBirth > today()) return setProblem("The date of birth can't be in the future.");
    const missing = ws.fields.find((f) => f.required && (custom[f.key] === undefined || custom[f.key] === null || custom[f.key] === ''));
    if (missing) return setProblem(`${missing.label} is required.`);
    setBusy(true);
    try {
      const saved = client
        ? await api.updateClient(organisation.slug, client.id, { ...input(), version: client.version })
        : await api.createClient(organisation.slug, { ...input(), ...(confirmedNotDuplicate ? { confirmedNotDuplicate: true } : {}) });
      toast(client ? 'Client saved' : `Client added as ${saved.client.reference}`);
      onSaved(saved.client);
    } catch (e) {
      if (e instanceof ApiError && e.body.code === 'possible_duplicates') {
        setDuplicates({ matches: (e.body.matches as ClientSummary[]) ?? [], hidden: Number(e.body.hidden ?? 0), message: e.message });
      } else {
        setProblem((e as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  if (duplicates) {
    const canAddAnyway = duplicates.hidden === 0 || ws.member.role === 'admin';
    return (
      <section className="panel" aria-labelledby="dupes-title" style={{ display: 'grid', gap: 14 }}>
        <h2 id="dupes-title">Is this someone already recorded?</h2>
        <p>{duplicates.message}</p>
        {duplicates.matches.length > 0 && (
          <ul className="index" aria-label="Possible matches">
            {duplicates.matches.map((m) => (
              <li key={m.id}>
                <Link to={`/o/${organisation.slug}/clients/${m.id}`}>
                  <span className="name">{fullName(m)}</span>
                  <span className="small muted">
                    {m.reference}
                    {m.dateOfBirth && `, born ${day(m.dateOfBirth)}`}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {duplicates.hidden > 0 && duplicates.matches.length > 0 && (
          <p className="small muted">
            {duplicates.hidden === 1 ? 'There is also a restricted record' : `There are also ${duplicates.hidden} restricted records`} you can't open that may match.
          </p>
        )}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {canAddAnyway && (
            <button className="btn btn-primary" disabled={busy} onClick={() => void save(true)}>
              None of these: add {firstName.trim()} {lastName.trim()} as new
            </button>
          )}
          <button className="btn btn-quiet" onClick={() => setDuplicates(null)}>
            Back to the form
          </button>
        </div>
      </section>
    );
  }

  return (
    <form
      className="panel client-form"
      aria-label={editing ? 'Edit client' : 'Add client'}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h2>{editing ? `Edit ${client!.reference}` : 'Add client'}</h2>
      <fieldset>
        <legend>Name and birth</legend>
        <div className="form-grid">
          <label>
            First name
            <input type="text" autoComplete="off" value={firstName} onChange={(e) => setFirstName(e.target.value)} />
          </label>
          <label>
            Last name
            <input type="text" autoComplete="off" value={lastName} onChange={(e) => setLastName(e.target.value)} />
          </label>
          <label>
            <span>
              Preferred name <span className="muted">(optional)</span>
            </span>
            <input type="text" autoComplete="off" value={preferredName} onChange={(e) => setPreferredName(e.target.value)} />
          </label>
          <label>
            Date of birth
            <input type="date" value={dateOfBirth} max={today()} onChange={(e) => setDateOfBirth(e.target.value)} />
          </label>
          <label className="check">
            <input type="checkbox" checked={estimated} onChange={(e) => setEstimated(e.target.checked)} />
            Date of birth is estimated
          </label>
          {ws.genders.length > 0 && (
            <label>
              Gender
              <select value={gender} onChange={(e) => setGender(e.target.value)}>
                <option value="">Not recorded</option>
                {ws.genders.map((g) => (
                  <option key={g.value} value={g.value}>
                    {g.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </fieldset>

      {contact ? (
        <fieldset>
          <legend>Contact</legend>
          <div className="form-grid">
            <label>
              Mobile
              <input type="tel" autoComplete="off" value={mobile} onChange={(e) => setMobile(e.target.value)} />
            </label>
            <label>
              Phone
              <input type="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </label>
            <label>
              Email
              <input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
          </div>
        </fieldset>
      ) : (
        <p className="small muted">Your role doesn't include contact details, so they aren't shown here.</p>
      )}

      {ws.fields.length > 0 && (
        <fieldset>
          <legend>{organisation.name.replace(/ \(test\)$/, '')} details</legend>
          <div className="form-grid">
            {ws.fields.map((f) => (
              <CustomField key={f.key} field={f} value={custom[f.key] ?? null} onChange={(v) => setCustom((c) => ({ ...c, [f.key]: v }))} />
            ))}
          </div>
        </fieldset>
      )}

      {ws.member.role === 'admin' && (
        <label className="check">
          <input type="checkbox" checked={restricted} onChange={(e) => setRestricted(e.target.checked)} />
          Restricted: only admins and workers on this client's cases can see them
        </label>
      )}

      {problem && (
        <p className="alert" role="alert">
          {problem}
        </p>
      )}
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? 'Saving…' : editing ? 'Save client' : 'Add client'}
        </button>
        <button className="btn btn-quiet" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function CustomField({ field, value, onChange }: { field: ClientField; value: FieldValue; onChange: (v: FieldValue) => void }) {
  const label = (
    <span>
      {field.label}
      {!field.required && <span className="muted"> (optional)</span>}
    </span>
  );
  switch (field.type) {
    case 'choice':
      return (
        <label>
          {label}
          <select value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || null)}>
            <option value="">{field.required ? 'Choose…' : 'Not recorded'}</option>
            {field.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      );
    case 'yes_no':
      return (
        <label>
          {label}
          <select value={value === true ? 'yes' : value === false ? 'no' : ''} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value === 'yes')}>
            <option value="">Not recorded</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </label>
      );
    case 'number':
      return (
        <label>
          {label}
          <input type="number" value={typeof value === 'number' ? value : ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />
        </label>
      );
    case 'date':
      return (
        <label>
          {label}
          <input type="date" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || null)} />
        </label>
      );
    default:
      return (
        <label>
          {label}
          <input type="text" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || null)} />
        </label>
      );
  }
}
