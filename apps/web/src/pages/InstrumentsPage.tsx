import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, type Definition, type Instrument, type Item, type Option, type Organisation, type Preview, type ScoreResult, type Section } from '../api';
import { CopyDialog } from '../components/CopyDialog';
import { Review } from '../components/Review';
import { useLoad } from '../components/useLoad';

const licenceNames: Record<string, string> = {
  'public-domain': 'Public domain',
  permission: "Used with the authors' permission",
  licensed: 'Licensed',
  own: 'Our own',
};

/** Measurement instruments (questionnaires): view, try, edit, publish and copy. */
export function InstrumentsPage({ organisation }: { organisation: Organisation }) {
  const { key } = useParams();
  const navigate = useNavigate();
  const { data, error, reload } = useLoad(() => api.instruments(organisation.slug), organisation.slug);
  const instruments = data?.instruments ?? [];

  useEffect(() => {
    if (!key && instruments[0]) navigate(`/o/${organisation.slug}/instruments/${instruments[0].key}`, { replace: true });
  }, [key, instruments, navigate, organisation.slug]);

  if (error) return <p className="alert">{error}</p>;
  if (!data) return null;

  return (
    <div className="split">
      <nav aria-label="Measures">
        <ul className="index">
          {instruments.map((i) => (
            <li key={i.id}>
              <Link to={`/o/${organisation.slug}/instruments/${i.key}`} aria-current={i.key === key ? 'page' : undefined}>
                <span className="name">{i.name}</span>
                <span className="small muted">
                  {!i.active ? 'Switched off' : i.publishedVersion ? `Version ${i.publishedVersion}${i.unpublishedChanges ? ', draft has changes' : ''}` : 'Draft, not published'}
                </span>
              </Link>
            </li>
          ))}
          <li>
            <Link to={`/o/${organisation.slug}/instruments/new`} aria-current={key === 'new' ? 'page' : undefined}>
              <span className="name">New measure</span>
            </Link>
          </li>
        </ul>
      </nav>
      <div>
        {key === 'new' ? (
          <NewInstrument organisation={organisation} onCreated={(k) => { reload(); navigate(`/o/${organisation.slug}/instruments/${k}`); }} />
        ) : key ? (
          <InstrumentView key={`${organisation.slug}/${key}`} organisation={organisation} instrumentKey={key} onChanged={reload} />
        ) : (
          <p className="empty">No measures yet. Create one, copy one from another organisation, or ask Claude to build one from a questionnaire document.</p>
        )}
      </div>
    </div>
  );
}

type Tab = 'questions' | 'try' | 'edit';

function InstrumentView({ organisation, instrumentKey, onChanged }: { organisation: Organisation; instrumentKey: string; onChanged: () => void }) {
  const { data, error, reload } = useLoad(() => api.instrument(organisation.slug, instrumentKey), `${organisation.slug}/${instrumentKey}`);
  const [tab, setTab] = useState<Tab>('questions');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [copying, setCopying] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const instrument = data?.instrument;

  if (error) return <p className="alert">{error}</p>;
  if (!instrument) return null;

  const propose = async (make: () => Promise<Preview>) => {
    setProblem(null);
    try {
      setPreview(await make());
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  const done = (applied: boolean) => {
    setPreview(null);
    if (applied) {
      reload();
      onChanged();
      setTab('questions');
    }
  };

  const def = instrument.draft;
  return (
    <section className="panel" aria-labelledby="instrument-title">
      <div className="panel-head">
        <div>
          <h2 id="instrument-title">{instrument.name}</h2>
          <p className="small muted">
            <span className="key">{instrument.key}</span>
            {' · '}
            {status(instrument)}
            {' · '}
            {licenceNames[instrument.licenceStatus] ?? instrument.licenceStatus}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {instrument.active && instrument.unpublishedChanges && (
            <button className="btn btn-primary" onClick={() => propose(() => api.proposePublish(organisation.slug, instrument.key))}>
              Publish draft
            </button>
          )}
          {instrument.publishedVersion && (
            <button className="btn" onClick={() => setCopying(true)}>
              Copy to other organisations
            </button>
          )}
          <button className="btn btn-quiet" onClick={() => propose(() => api.proposeInstrumentActive(organisation.slug, instrument.key, !instrument.active))}>
            {instrument.active ? 'Switch off' : 'Switch on'}
          </button>
        </div>
      </div>

      {instrument.licenceStatus === 'licensed' && (
        <p className="note" style={{ marginBottom: 14 }}>
          Licensed questionnaire: only use it if {organisation.name} holds a licence to use it electronically
          {def.licence?.holder ? ` (recorded holder: ${def.licence.holder})` : ''}.
        </p>
      )}
      {problem && tab !== 'edit' && (
        <p className="alert" role="alert" style={{ marginBottom: 14 }}>
          {problem}
        </p>
      )}

      <div className="tabs" role="tablist" style={{ marginBottom: 18 }}>
        {(
          [
            ['questions', 'Questions and scoring'],
            ['try', 'Try it'],
            ['edit', 'Edit'],
          ] as [Tab, string][]
        ).map(([id, label]) => (
          <a
            key={id}
            href={`#${id}`}
            role="tab"
            aria-selected={tab === id}
            aria-current={tab === id ? 'page' : undefined}
            onClick={(e) => {
              e.preventDefault();
              setTab(id);
            }}
          >
            {label}
          </a>
        ))}
      </div>

      {tab === 'questions' && <Questions definition={def} />}
      {tab === 'try' && <TryIt organisation={organisation} instrument={instrument} />}
      {tab === 'edit' && (
        <EditDefinition
          definition={def}
          problem={problem}
          onProblem={setProblem}
          onReview={(next) => propose(() => api.proposeInstrument(organisation.slug, next, instrument.key))}
        />
      )}

      {preview && <Review preview={preview} onDone={done} />}
      {copying && (
        <CopyDialog
          from={organisation}
          kind="instrument"
          itemKey={instrument.key}
          itemName={instrument.name}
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

function status(i: Instrument): string {
  if (!i.active) return 'Switched off';
  if (!i.publishedVersion) return 'Draft, not published yet';
  return i.unpublishedChanges ? `Version ${i.publishedVersion} published; the draft has changes` : `Version ${i.publishedVersion} published`;
}

function optionsFor(def: Definition, item: Item, section: Section): Option[] {
  if (item.options?.length) return item.options;
  const key = item.scale ?? section.scale;
  return (key && def.scales?.[key]?.options) || [];
}

/** The questionnaire as people will see it, with how it's scored. */
function Questions({ definition: def }: { definition: Definition }) {
  return (
    <div style={{ display: 'grid', gap: 22 }}>
      {(def.instructions || def.recall) && (
        <p>
          {def.instructions}
          {def.recall && <span className="muted"> (Recall period: {def.recall}.)</span>}
        </p>
      )}
      {(def.sections ?? []).map((section) => (
        <div key={section.id} style={{ display: 'grid', gap: 10 }}>
          {section.title && <h3>{section.title}</h3>}
          {section.instructions && <p className="muted">{section.instructions}</p>}
          <ol className="questions">
            {(section.items ?? []).map((item) =>
              item.type === 'info' ? (
                <li key={item.id} className="info">
                  {item.text}
                </li>
              ) : item.type === 'break' ? (
                <li key={item.id} className="break" aria-label="Page break" />
              ) : (
                <li key={item.id}>
                  <span>
                    {item.n && <b className="qn">{item.n}.</b>} {item.text}
                  </span>
                  <span className="small muted">
                    {answerSummary(def, item, section)}
                    {item.reverse ? ' · scored in reverse' : ''}
                    {item.alert ? ` · flags: ${item.alert.message ?? 'follow up'}` : ''}
                  </span>
                </li>
              ),
            )}
          </ol>
        </div>
      ))}
      {(def.scoring?.scores ?? []).length > 0 && (
        <div style={{ display: 'grid', gap: 8 }}>
          <h3>Scores</h3>
          <ul className="scores">
            {def.scoring!.scores!.map((s) => (
              <li key={s.id}>
                <b>{s.label}</b>
                <span className="small muted">
                  {s.from?.length ? `Total of ${s.from.length} scores` : `${s.method ?? 'sum'} of ${s.items?.length ?? 0} questions`}
                  {s.bands?.length ? ` · ${s.bands.map((b) => `${b.label}${b.upTo !== null && b.upTo !== undefined ? ` up to ${b.upTo}` : ''}`).join(', ')}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function answerSummary(def: Definition, item: Item, section: Section): string {
  const type = item.type ?? 'scale';
  if (type === 'scale' || type === 'choice' || type === 'checkboxes') {
    const options = optionsFor(def, item, section);
    return options.map((o) => (type === 'scale' ? `${o.label} (${o.value})` : o.label)).join(' / ');
  }
  return { yesno: 'Yes / No', number: 'A number', date: 'A date', text: 'Written answer' }[type] ?? type;
}

/** Fill in made-up answers and see the scores, bands and alerts. Nothing is saved. */
function TryIt({ organisation, instrument }: { organisation: Organisation; instrument: Instrument }) {
  const [which, setWhich] = useState<'draft' | 'published'>(instrument.publishedVersion ? 'published' : 'draft');
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [result, setResult] = useState<ScoreResult | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const def = which === 'published' && instrument.published ? instrument.published : instrument.draft;
  const set = (id: string, value: unknown) => setAnswers((a) => ({ ...a, [id]: value }));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setProblem(null);
    try {
      setResult(await api.tryInstrument(organisation.slug, instrument.key, answers, which));
    } catch (e) {
      setProblem((e as Error).message);
    }
  }

  return (
    <form onSubmit={submit} style={{ display: 'grid', gap: 18 }}>
      <p className="note">Use made-up answers to check the scoring. Nothing is saved, so never enter a real client's answers here.</p>
      {instrument.publishedVersion && (
        <fieldset className="inline-choice">
          <legend className="small">Try</legend>
          <label>
            <input type="radio" checked={which === 'published'} onChange={() => setWhich('published')} /> Version {instrument.publishedVersion}
          </label>
          <label>
            <input type="radio" checked={which === 'draft'} onChange={() => setWhich('draft')} /> The draft
          </label>
        </fieldset>
      )}
      {(def.sections ?? []).map((section) => (
        <fieldset key={section.id} className="try-section">
          {section.title && <legend>{section.title}</legend>}
          {(section.items ?? []).map((item) => (
            <Answer key={item.id} def={def} item={item} section={section} value={answers[item.id]} onChange={(v) => set(item.id, v)} />
          ))}
        </fieldset>
      ))}
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn btn-primary" type="submit">
          Score these answers
        </button>
        <button className="btn btn-quiet" type="button" onClick={() => { setAnswers({}); setResult(null); }}>
          Clear
        </button>
      </div>
      {problem && (
        <p className="alert" role="alert">
          {problem}
        </p>
      )}
      {result && (
        <div className="result" role="status" aria-live="polite">
          <h3>Result</h3>
          <p className="small muted">
            {result.answered} of {result.total} scored questions answered.
          </p>
          <ul className="scores">
            {result.scores.map((s) => (
              <li key={s.id} data-level={s.level ?? undefined}>
                <b>{s.label}</b>
                <span>{s.value === null ? `Not enough answers (needs ${s.needed})` : `${s.value}${s.band ? ` · ${s.band}` : ''}`}</span>
              </li>
            ))}
          </ul>
          {result.alerts.map((a, i) => (
            <p className="alert" key={i}>
              {a.message}
              {a.text ? ` (${a.text}: ${a.answer})` : ''}
            </p>
          ))}
        </div>
      )}
    </form>
  );
}

function Answer({ def, item, section, value, onChange }: { def: Definition; item: Item; section: Section; value: unknown; onChange: (v: unknown) => void }) {
  const type = item.type ?? 'scale';
  if (type === 'info') return <p className="muted">{item.text}</p>;
  if (type === 'break') return <hr />;
  const label = `${item.n ? `${item.n}. ` : ''}${item.text ?? ''}`;
  if (type === 'scale' || type === 'choice' || type === 'yesno') {
    const options: Option[] = type === 'yesno' ? [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] : optionsFor(def, item, section);
    return (
      <fieldset className="question">
        <legend>{label}</legend>
        <div className="options">
          {options.map((o) => (
            <label key={String(o.value)}>
              <input type="radio" name={item.id} checked={String(value) === String(o.value)} onChange={() => onChange(o.value)} />
              {o.label}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  if (type === 'checkboxes') {
    const chosen = Array.isArray(value) ? (value as unknown[]).map(String) : [];
    return (
      <fieldset className="question">
        <legend>{label}</legend>
        <div className="options">
          {(item.options ?? []).map((o) => (
            <label key={String(o.value)}>
              <input
                type="checkbox"
                checked={chosen.includes(String(o.value))}
                onChange={(e) => onChange(e.target.checked ? [...chosen, String(o.value)] : chosen.filter((c) => c !== String(o.value)))}
              />
              {o.label}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  return (
    <label className="question">
      {label}
      <input type={type === 'number' ? 'number' : type === 'date' ? 'date' : 'text'} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** Edits the definition as JSON. Saving shows a preview of what changed; problems are explained before anything is saved. */
function EditDefinition({
  definition,
  problem,
  onProblem,
  onReview,
}: {
  definition: Definition;
  problem: string | null;
  onProblem: (message: string | null) => void;
  onReview: (next: unknown) => void;
}) {
  const [text, setText] = useState(() => JSON.stringify(definition, null, 2));

  function review() {
    let next: unknown;
    try {
      next = JSON.parse(text);
    } catch (e) {
      onProblem(`This isn't valid JSON: ${(e as Error).message}`);
      return;
    }
    onReview(next);
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <p className="small muted">
        The full definition in the csnet-measure/1 format. You can also ask Claude to make changes, or to build a measure from the original questionnaire document.
      </p>
      <label>
        <span className="visually-hidden">Definition</span>
        <textarea className="code" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} rows={24} />
      </label>
      {problem && (
        <p className="alert" role="alert">
          {problem}
        </p>
      )}
      <div>
        <button className="btn btn-primary" onClick={review}>
          Review changes
        </button>
      </div>
    </div>
  );
}

function NewInstrument({ organisation, onCreated }: { organisation: Organisation; onCreated: (key: string) => void }) {
  const [name, setName] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function start(event: React.FormEvent) {
    event.preventDefault();
    setProblem(null);
    try {
      // Start from the example's structure, with the new name.
      const { definition } = await api.instrumentExample();
      const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'new-measure';
      const draft = { ...definition, id, name: name.trim(), short: '', licence: { status: 'own', holder: '', note: '' } };
      setPreview(await api.proposeInstrument(organisation.slug, draft));
    } catch (e) {
      setProblem((e as Error).message);
    }
  }

  return (
    <form className="panel" onSubmit={start} style={{ display: 'grid', gap: 14, maxWidth: 560 }}>
      <h2>New measure</h2>
      <p className="muted small">
        This creates a draft from a starter template, which you then edit and publish. To turn an existing questionnaire (PDF or Word) into a measure, ask Claude: it can read the document and propose the measure for you to review here.
      </p>
      <label>
        Name
        <input type="text" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Client wellbeing check" />
      </label>
      {problem && (
        <p className="alert" role="alert">
          {problem}
        </p>
      )}
      <div>
        <button className="btn btn-primary" type="submit" disabled={!name.trim()}>
          Review new measure
        </button>
      </div>
      {preview && (
        <Review
          preview={preview}
          onDone={(applied) => {
            setPreview(null);
            // The preview names the key the server chose for the new measure.
            if (applied) onCreated(preview.organisations[0]?.changes[0]?.target ?? '');
          }}
        />
      )}
    </form>
  );
}
