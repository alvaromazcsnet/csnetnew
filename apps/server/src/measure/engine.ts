/**
 * The CSnet Measure engine's core (definition format "csnet-measure/1"): checking, scoring and comparing.
 * Ported from CSnet Measure 1.2.0 (the shared engine behind the Measure Builder, the current CSnet's .NET scorer and
 * this app), so a definition scores identically everywhere. The browser form and builder use the same rules.
 *
 * Definitions are JSON written by people and by AI assistants, so every function here treats them as untrusted.
 */

export const SCHEMA = 'csnet-measure/1';

export type Option = { value: number | string; label: string };
export type Scale = { name?: string; options: Option[] };
export type Alert = { values?: (string | number)[]; min?: number | string; message?: string; level?: string };
export type Item = {
  id: string;
  n?: string;
  text?: string;
  type?: 'scale' | 'checkboxes' | 'yesno' | 'choice' | 'number' | 'date' | 'text' | 'info' | 'break';
  scale?: string;
  options?: Option[];
  reverse?: boolean;
  required?: boolean;
  help?: string;
  other?: boolean;
  alert?: Alert;
};
export type Section = { id: string; title?: string; instructions?: string; scale?: string; newPage?: boolean; items?: Item[] };
export type Band = { upTo?: number | string | null; label: string; level?: string };
export type ScoreDef = {
  id: string;
  label: string;
  items?: string[];
  from?: string[];
  method?: 'sum' | 'mean' | 'count';
  countValues?: (string | number)[];
  minAnswered?: number | string;
  prorate?: boolean;
  multiplier?: number | string;
  decimals?: number | string;
  bands?: Band[];
  direction?: 'higher-worse' | 'higher-better';
};
export type Definition = {
  schema: string;
  id: string;
  name: string;
  short?: string;
  version?: string;
  respondent?: string;
  recall?: string;
  instructions?: string;
  licence?: { status?: 'public-domain' | 'permission' | 'licensed' | 'own'; holder?: string; note?: string };
  header?: { id: string; label: string; type: string }[];
  scales?: Record<string, Scale>;
  sections?: Section[];
  scoring?: { showToRespondent?: boolean; scores?: ScoreDef[] };
};
export type Responses = Record<string, unknown>;
export type ScoreResult = {
  id: string;
  label: string;
  answered: number;
  needed: number;
  value: number | null;
  band: string | null;
  level: string | null;
  direction: string;
};
export type Result = {
  scores: ScoreResult[];
  alerts: { itemId?: string; scoreId?: string; n?: string; text?: string; answer: string; message: string; level: string }[];
  answered: number;
  total: number;
  complete: boolean;
};
export type Problem = { level: 'error' | 'warning'; message: string };

export const LICENCES = {
  'public-domain': 'Public domain',
  permission: "Used with the authors' permission",
  licensed: 'Licensed (the organisation must hold a licence)',
  own: 'Our own instrument',
} as const;

const ID_RX = /^[A-Za-z0-9_.:-]{1,80}$/;
const KEY_RX = /^[A-Za-z0-9_-]{1,40}$/;
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const safeId = (x: unknown): x is string => typeof x === 'string' && ID_RX.test(x) && !RESERVED.has(x);
const rid = (p = '') => p + Math.random().toString(36).slice(2, 8);

/** Renames unsafe scale keys and ids (updating every reference), so a hand-edited or hostile definition can't break anything. */
export function normalize(def: Definition): Definition {
  if (!def || typeof def !== 'object') return def;
  if (def.scales && typeof def.scales === 'object') {
    const renamed = new Map<string, string>();
    const out: Record<string, Scale> = Object.create(null);
    let n = 0;
    for (const [k, v] of Object.entries(def.scales)) {
      let key = k;
      if (!KEY_RX.test(k) || RESERVED.has(k)) {
        do key = `s${++n}x`;
        while (def.scales[key] || out[key]);
        renamed.set(k, key);
      }
      out[key] = v;
    }
    def.scales = Object.assign({}, out);
    if (renamed.size) {
      for (const s of def.sections ?? []) {
        if (s.scale && renamed.has(s.scale)) s.scale = renamed.get(s.scale);
        for (const it of s.items ?? []) if (it.scale && renamed.has(it.scale)) it.scale = renamed.get(it.scale);
      }
    }
  }
  const used = new Set<string>();
  // A Map, not an object: an id such as "__proto__" must be stored as a key, not change the object's prototype.
  const idRenamed = new Map<string, string>();
  for (const s of def.sections ?? []) {
    if (!safeId(s.id)) s.id = 'sec' + rid();
    for (const it of s.items ?? []) {
      if (!safeId(it.id) || used.has(it.id)) {
        const old = it.id;
        it.id = 'q' + rid();
        if (typeof old === 'string') idRenamed.set(old, it.id);
      }
      used.add(it.id);
    }
  }
  for (const h of def.header ?? []) if (!safeId(h.id)) h.id = 'f' + rid();
  for (const sc of def.scoring?.scores ?? []) {
    if (!safeId(sc.id)) sc.id = 'score' + rid();
    if (Array.isArray(sc.items)) sc.items = sc.items.map((x) => idRenamed.get(x) ?? x);
  }
  return def;
}

const isQuestion = (item: Item | undefined) => !['info', 'break'].includes(item?.type ?? '');
const isScored = (item: Item) => (item.type ?? 'scale') === 'scale';
const isEmpty = (r: unknown) => r === undefined || r === null || r === '' || (Array.isArray(r) && !r.length);
const num = (x: unknown): number | null => (x === undefined || x === null || x === '' ? null : Number.isFinite(Number(x)) ? Number(x) : null);
const round = (v: number | null, d: unknown) => {
  if (v === null) return null;
  const p = Math.pow(10, num(d) ?? 1);
  return Math.floor(v * p + 0.5) / p;
};

export function allItems(def: Definition): { item: Item; section: Section }[] {
  const out: { item: Item; section: Section }[] = [];
  for (const s of def?.sections ?? []) for (const it of s.items ?? []) out.push({ item: it, section: s });
  return out;
}

function itemById(def: Definition, id: string) {
  for (const s of def?.sections ?? []) for (const it of s.items ?? []) if (it.id === id) return { item: it, section: s };
  return null;
}

export function optionsFor(def: Definition, item: Item, section?: Section): Option[] {
  if (Array.isArray(item.options) && item.options.length) return item.options;
  const key = item.scale ?? section?.scale;
  return (key && def.scales?.[key]?.options) || [];
}

function rangeOf(opts: Option[]) {
  const v = opts.map((o) => Number(o.value)).filter(Number.isFinite);
  return v.length ? { min: Math.min(...v), max: Math.max(...v) } : { min: 0, max: 0 };
}

function scoredValue(def: Definition, id: string, raw: unknown): number | null {
  const found = itemById(def, id);
  if (!found || !isScored(found.item)) return null;
  if (raw === undefined || raw === null || raw === '' || raw === 'na') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  if (!found.item.reverse) return n;
  const r = rangeOf(optionsFor(def, found.item, found.section));
  return r.min + r.max - n;
}

function bandFor(bands: Band[] | undefined, v: number | null): Band | null {
  if (v === null || !Array.isArray(bands) || !bands.length) return null;
  const up = (b: Band) => num(b.upTo) ?? Infinity;
  const sorted = bands.slice().sort((a, b) => up(a) - up(b));
  return sorted.find((b) => v <= up(b)) ?? sorted[sorted.length - 1] ?? null;
}

/** Scores a set of answers: every score, its band, and any alerts (answers or scores that need following up today). */
export function score(def: Definition, responses: Responses | undefined): Result {
  const resp = responses ?? {};
  const out: Result = { scores: [], alerts: [], answered: 0, total: 0, complete: false };
  for (const { item } of allItems(def).filter((x) => isScored(x.item) && !x.item.other)) {
    out.total++;
    const r = resp[item.id];
    if (r !== undefined && r !== null && r !== '') out.answered++;
  }
  for (const { item, section } of allItems(def)) {
    const a = item.alert;
    const r = resp[item.id];
    if (!a || isEmpty(r) || r === 'na') continue;
    const vals = Array.isArray(a.values) ? a.values.map(String) : [];
    const min = num(a.min);
    const hits = (Array.isArray(r) ? r : [r]).filter((x) => {
      const n = Number(x);
      return (min !== null && x !== '' && x !== null && Number.isFinite(n) && n >= min) || vals.includes(String(x));
    });
    if (hits.length) {
      const opts = optionsFor(def, item, section);
      const lab = (x: unknown) => opts.find((o) => String(o.value) === String(x))?.label ?? (x === 'yes' ? 'Yes' : x === 'no' ? 'No' : String(x));
      out.alerts.push({ itemId: item.id, n: item.n ?? '', text: item.text, answer: hits.map(lab).join(', '), message: a.message || 'Follow up on this answer today', level: a.level || 'critical' });
    }
  }
  const done: Record<string, ScoreResult> = {};
  const defs = def.scoring?.scores ?? [];
  const calc = (sc: ScoreDef): ScoreResult => {
    if (done[sc.id]) return done[sc.id]!;
    // Guards against scores that refer to each other in a loop.
    done[sc.id] = { id: sc.id, label: sc.label, answered: 0, needed: 0, value: null, band: null, level: null, direction: sc.direction ?? 'higher-worse' };
    let res: { answered: number; needed: number; value: number | null };
    if (Array.isArray(sc.from) && sc.from.length) {
      const parts = sc.from.map((id) => defs.find((d) => d.id === id)).filter((d): d is ScoreDef => Boolean(d)).map(calc);
      const vals = parts.map((p) => p.value);
      const ok = vals.every((v) => v !== null);
      const sum = vals.reduce<number>((a, b) => a + (b ?? 0), 0);
      let v: number | null = ok ? (sc.method === 'mean' ? sum / vals.length : sum) : null;
      if (v !== null && num(sc.multiplier)) v *= num(sc.multiplier)!;
      res = { answered: parts.filter((p) => p.value !== null).length, needed: parts.length, value: round(v, sc.decimals) };
    } else {
      const ids = sc.items ?? [];
      let answered = 0;
      let sum = 0;
      let cnt = 0;
      const cv = (sc.countValues ?? []).map(String);
      for (const id of ids) {
        const raw = resp[id];
        if (raw === undefined || raw === null || raw === '' || raw === 'na') continue;
        answered++;
        if (sc.method === 'count') {
          if (cv.includes(String(raw))) cnt++;
        } else {
          const v = scoredValue(def, id, raw);
          if (v !== null) sum += v;
        }
      }
      const need = num(sc.minAnswered) ?? ids.length;
      let v: number | null = null;
      if (answered >= need && answered > 0) {
        v = sc.method === 'count' ? cnt : sc.method === 'mean' ? sum / answered : sc.prorate && answered < ids.length ? (sum * ids.length) / answered : sum;
        if (num(sc.multiplier)) v *= num(sc.multiplier)!;
      }
      res = { answered, needed: need, value: round(v, sc.decimals) };
    }
    const band = bandFor(sc.bands, res.value);
    const r: ScoreResult = { id: sc.id, label: sc.label, ...res, band: band?.label ?? null, level: band?.level ?? null, direction: sc.direction ?? 'higher-worse' };
    if (band && band.level === 'critical') out.alerts.push({ scoreId: sc.id, text: sc.label, answer: String(res.value), message: `${sc.label}: ${band.label}`, level: 'critical' });
    done[sc.id] = r;
    return r;
  };
  for (const sc of defs) out.scores.push(calc(sc));
  out.complete = out.answered === out.total;
  return out;
}

/** Problems with a definition. Errors stop it being published; warnings are shown. */
export function validate(def: Definition): Problem[] {
  const out: Problem[] = [];
  const ids = new Set<string>();
  const add = (level: Problem['level'], message: string) => out.push({ level, message });
  if (!def || def.schema !== SCHEMA) add('error', "This isn't a CSnet measure definition.");
  if (def && !safeId(def.id)) add('error', 'The instrument id must be 1 to 80 letters, numbers, dots, colons, dashes or underscores.');
  for (const o of Object.values(def?.scales ?? {})) {
    const vs = (o.options ?? []).map((x) => Number(x.value));
    if (new Set(vs).size < vs.length) add('error', `The answer scale “${o.name ?? ''}” has two answers with the same score. Give each answer its own value.`);
  }
  if (!def?.name?.trim()) add('error', 'Give the instrument a name.');
  const items = def ? allItems(def) : [];
  if (!items.some((x) => isQuestion(x.item))) add('error', 'Add at least one question.');
  for (const { item, section } of items) {
    if (ids.has(item.id)) add('error', `Two questions share the id "${item.id}".`);
    ids.add(item.id);
    if (!safeId(item.id)) add('error', `Question ${item.n ?? ''} has an invalid id.`);
    if (Array.isArray(item.options)) {
      const vs = item.options.map((x) => Number(x.value));
      if (new Set(vs).size < vs.length) add('error', `Question ${item.n || item.id} has two answers with the same score. Give each answer its own value.`);
    }
    if (item.type === 'break') continue;
    if (item.type === 'info') {
      if (!String(item.text ?? '').trim()) add('warning', 'An instructions block is empty.');
      continue;
    }
    if (!String(item.text ?? '').trim()) add('error', `Question ${item.n || item.id} has no wording.`);
    if (isScored(item) && !optionsFor(def, item, section).length) add('error', `Question ${item.n || item.id} has no answer options.`);
    if (['choice', 'checkboxes'].includes(item.type ?? '') && !(item.options ?? []).filter((o) => String(o.label ?? '').trim()).length) {
      add('error', `Question ${item.n || item.id} needs some answers to choose from.`);
    }
  }
  const sids = new Set((def?.scoring?.scores ?? []).map((s) => s.id));
  for (const s of def?.scoring?.scores ?? []) {
    if (!s.label) add('warning', 'A score has no name.');
    for (const i of s.items ?? []) if (!ids.has(i)) add('error', `${s.label || 'A score'} uses a question that no longer exists.`);
    for (const f of s.from ?? []) if (!sids.has(f)) add('error', `${s.label || 'A score'} uses a score that no longer exists.`);
    if (!(s.items ?? []).length && !(s.from ?? []).length) add('warning', `${s.label || 'A score'} has no questions yet.`);
  }
  if (def?.licence?.status === 'licensed' && !def?.licence?.holder) add('warning', 'Record who holds the licence for this instrument.');
  return out;
}

/** JSON with object keys sorted, so two values compare equal however their keys were ordered (Postgres jsonb reorders them). */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v,
  );
}

export const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

/** A short, readable account of what differs between two versions of a definition, for previews. */
export function describeChanges(before: Definition | null, after: Definition): string[] {
  if (!before) {
    const questions = allItems(after).filter((x) => isQuestion(x.item)).length;
    return [`${questions} question${questions === 1 ? '' : 's'}, ${after.scoring?.scores?.length ?? 0} score${after.scoring?.scores?.length === 1 ? '' : 's'}`];
  }
  const lines: string[] = [];
  if (before.name !== after.name) lines.push(`Name: “${before.name}” to “${after.name}”`);
  if ((before.instructions ?? '') !== (after.instructions ?? '')) lines.push('Instructions changed');
  const b = new Map(allItems(before).map((x) => [x.item.id, x.item]));
  const a = new Map(allItems(after).map((x) => [x.item.id, x.item]));
  const label = (it: Item) => `${it.n ? `${it.n}. ` : ''}${String(it.text ?? it.type ?? '').slice(0, 80)}`;
  for (const [id, it] of a) if (!b.has(id)) lines.push(`Added: ${label(it)}`);
  for (const [id, it] of b) if (!a.has(id)) lines.push(`Removed: ${label(it)}`);
  for (const [id, it] of a) {
    const old = b.get(id);
    if (old && !same(old, it)) lines.push(`Changed: ${label(it)}`);
  }
  if (!same(before.scales ?? {}, after.scales ?? {})) lines.push('Answer scales changed');
  if (!same(before.scoring ?? {}, after.scoring ?? {})) lines.push('Scoring changed');
  if (!same(before.licence ?? {}, after.licence ?? {})) lines.push('Licence details changed');
  const order = (d: Definition) => allItems(d).map((x) => x.item.id).join(',');
  if (lines.length === 0 && order(before) !== order(after)) lines.push('Questions reordered');
  return lines;
}
