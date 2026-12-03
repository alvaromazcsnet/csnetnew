/** The server's JSON API (apps/server/src/http/api.ts). */

export type Organisation = { id: string; slug: string; name: string };
export type ListItem = { id: string; value: string; label: string; sortOrder: number; active: boolean; version: number };
export type ListSummary = { id: string; key: string; name: string; description: string | null; isSystem: boolean; itemCount: number; activeItemCount: number };
export type List = Omit<ListSummary, 'itemCount' | 'activeItemCount'> & { version: number; items: ListItem[] };
export type ActivityType = { id: string; key: string; name: string; description: string | null; active: boolean; version: number };
export type Configuration = { organisation: Organisation; lists: ListSummary[]; activityTypes: ActivityType[] };

export type PreviewLine = { action: string; target: string; before?: unknown; after?: unknown };
export type Preview = {
  changeId: string | null;
  expiresAt: string | null;
  summary: string;
  organisations: { organisation: string; changes: PreviewLine[]; notes: string[] }[];
};

export type ActivityEvent = {
  id: string;
  at: string;
  action: string;
  outcome: string;
  who: string | null;
  via: string | null;
  targetType: string | null;
  target: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};

export type ListChange = {
  organisation: string;
  listKey: string;
  name?: string;
  description?: string | null;
  addItems?: { value: string; label: string; sortOrder?: number }[];
  updateItems?: { value: string; label?: string; sortOrder?: number; active?: boolean }[];
};

export type ActivityTypeChange = { organisation: string; key: string; name?: string; description?: string | null; active?: boolean };
export type Replication = { fromOrganisation: string; kind: 'list' | 'activity_type' | 'instrument'; key: string; toOrganisations: string[] };

/** A measurement instrument in the csnet-measure/1 format (see the server's measure/format.ts). */
export type Option = { value: number | string; label: string };
export type Item = { id: string; n?: string; text?: string; type?: string; scale?: string; options?: Option[]; reverse?: boolean; required?: boolean; help?: string; alert?: { message?: string } };
export type Section = { id: string; title?: string; instructions?: string; scale?: string; items?: Item[] };
export type Definition = {
  schema: string;
  id: string;
  name: string;
  short?: string;
  instructions?: string;
  recall?: string;
  respondent?: string;
  licence?: { status?: string; holder?: string; note?: string };
  scales?: Record<string, { name?: string; options: Option[] }>;
  sections?: Section[];
  scoring?: { scores?: { id: string; label: string; items?: string[]; from?: string[]; method?: string; bands?: { upTo?: number | null; label: string; level?: string }[] }[] };
};
export type InstrumentSummary = {
  id: string;
  key: string;
  name: string;
  licenceStatus: string;
  publishedVersion: number | null;
  draftVersion: number;
  active: boolean;
  questionCount: number;
  unpublishedChanges: boolean;
};
export type Instrument = InstrumentSummary & { draft: Definition; published: Definition | null };
export type ScoreResult = {
  version: number | 'draft';
  scores: { id: string; label: string; value: number | null; band: string | null; level: string | null; answered: number; needed: number }[];
  alerts: { text?: string; answer: string; message: string; level: string }[];
  answered: number;
  total: number;
};

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

// ---------- clients and cases (members of the organisation only) ----------

export type FieldValue = string | number | boolean | null;
export type ClientField = { key: string; label: string; type: 'text' | 'number' | 'date' | 'yes_no' | 'choice'; required: boolean; options: { value: string; label: string }[] };
export type Member = { id: string; role: 'worker' | 'admin'; displayName: string; canSeeContactDetails: boolean };
export type Workspace = { member: Member; fields: ClientField[]; genders: { value: string; label: string }[]; contactMethods: { value: string; label: string }[]; activityTypes: { key: string; name: string }[]; members: { id: string; name: string }[] };
export type ClientSummary = { id: string; reference: string; firstName: string; lastName: string; preferredName: string | null; dateOfBirth: string | null; restricted: boolean };
export type Case = {
  id: string;
  reference: string;
  activityType: { key: string; name: string };
  status: 'waitlist' | 'open' | 'closed';
  openedOn: string;
  closedOn: string | null;
  closureReason: string | null;
  worker: { id: string; name: string } | null;
  version: number;
};
export type Client = ClientSummary & {
  dateOfBirthEstimated: boolean;
  gender: string | null;
  genderLabel: string | null;
  canSeeContactDetails: boolean;
  phone: string | null;
  mobile: string | null;
  email: string | null;
  custom: Record<string, FieldValue>;
  status: 'active' | 'merged';
  mergedInto: { id: string; reference: string } | null;
  version: number;
  cases: Case[];
};
export type ClientInput = {
  firstName?: string;
  lastName?: string;
  preferredName?: string | null;
  dateOfBirth?: string | null;
  dateOfBirthEstimated?: boolean;
  gender?: string | null;
  phone?: string | null;
  mobile?: string | null;
  email?: string | null;
  custom?: Record<string, FieldValue>;
  restricted?: boolean;
};
export type SessionStatus = 'attended' | 'did_not_attend' | 'cancelled';
export type Session = {
  id: string;
  startedAt: string;
  durationMinutes: number;
  contactMethod: string | null;
  contactMethodLabel: string | null;
  status: SessionStatus;
  worker: { id: string; name: string } | null;
  recordedBy: string;
  version: number;
};
export type CaseNote = { id: string; writtenAt: string; author: string; body: string; sessionId: string | null; correctsNoteId: string | null; correctedBy: string[] };
export type CaseDetail = { case: Case; client: ClientSummary & { status: 'active' | 'merged' }; sessions: Session[]; notes: CaseNote[] };
export type NewSession = { startedAt: string; durationMinutes: number; contactMethod?: string | null; status: SessionStatus; workerMemberId?: string | null; note?: string };
export type MemberRow = { id: string; displayName: string; email: string | null; role: 'worker' | 'admin'; canSeeContactDetails: boolean; active: boolean; signedIn: boolean; version: number };
export type MembersView = { canManage: boolean; needsFirstAdmin: boolean; members: MemberRow[] };

export type CaseAction =
  | { action: 'close'; version: number; closedOn: string; reason: string }
  | { action: 'reopen'; version: number }
  | { action: 'start'; version: number }
  | { action: 'assign'; version: number; workerMemberId: string | null };

/** Called when the session has ended, so the app can show the sign-in screen. */
let onSignedOut: () => void = () => undefined;
export function whenSignedOut(handler: () => void) {
  onSignedOut = handler;
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: method === 'GET' ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json', 'x-csnet-request': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as { error?: string };
  if (response.status === 401) onSignedOut();
  if (!response.ok) throw new ApiError(data.error ?? `Request failed (${response.status}).`, response.status, data as Record<string, unknown>);
  return data as T;
}

const org = (slug: string) => encodeURIComponent(slug);

export const api = {
  me: () => request<{ name: string; email: string }>('GET', '/me'),
  signOut: () => request<{ signedOut: boolean }>('POST', '/auth/logout', {}),
  organisations: (search?: string) => request<{ organisations: Organisation[] }>('GET', `/organisations${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  configuration: (slug: string) => request<Configuration>('GET', `/organisations/${org(slug)}/configuration`),
  list: (slug: string, key: string) => request<{ organisation: Organisation; list: List }>('GET', `/organisations/${org(slug)}/lists/${encodeURIComponent(key)}`),
  activity: (slug: string) => request<{ organisation: Organisation; events: ActivityEvent[] }>('GET', `/organisations/${org(slug)}/activity?limit=100`),
  proposeList: (change: ListChange) => request<Preview>('POST', '/changes/list', change),
  proposeActivityType: (change: ActivityTypeChange) => request<Preview>('POST', '/changes/activity-type', change),
  proposeReplication: (change: Replication) => request<Preview>('POST', '/changes/replication', change),
  instruments: (slug: string) => request<{ instruments: InstrumentSummary[] }>('GET', `/organisations/${org(slug)}/instruments`),
  instrument: (slug: string, key: string) => request<{ instrument: Instrument }>('GET', `/organisations/${org(slug)}/instruments/${encodeURIComponent(key)}`),
  tryInstrument: (slug: string, key: string, responses: Record<string, unknown>, version: 'draft' | 'published') =>
    request<ScoreResult>('POST', `/organisations/${org(slug)}/instruments/${encodeURIComponent(key)}/try`, { responses, version }),
  instrumentExample: () => request<{ definition: Definition }>('GET', '/instrument-example'),
  proposeInstrument: (organisation: string, definition: unknown, key?: string) => request<Preview>('POST', '/changes/instrument', { organisation, definition, ...(key ? { key } : {}) }),
  proposePublish: (organisation: string, key: string) => request<Preview>('POST', '/changes/instrument-publish', { organisation, key }),
  proposeInstrumentActive: (organisation: string, key: string, active: boolean) => request<Preview>('POST', '/changes/instrument-active', { organisation, key, active }),
  apply: (changeId: string) => request<{ changeId: string; applied: number; summary: string }>('POST', `/changes/${changeId}/apply`, {}),
  clientsWorkspace: (slug: string) => request<Workspace>('GET', `/organisations/${org(slug)}/clients-workspace`),
  searchClients: (slug: string, search: string) => request<{ clients: ClientSummary[] }>('GET', `/organisations/${org(slug)}/clients?search=${encodeURIComponent(search)}`),
  client: (slug: string, id: string) => request<{ client: Client }>('GET', `/organisations/${org(slug)}/clients/${encodeURIComponent(id)}`),
  createClient: (slug: string, input: ClientInput & { confirmedNotDuplicate?: boolean }) => request<{ client: Client }>('POST', `/organisations/${org(slug)}/clients`, input),
  updateClient: (slug: string, id: string, input: ClientInput & { version: number }) => request<{ client: Client }>('POST', `/organisations/${org(slug)}/clients/${encodeURIComponent(id)}`, input),
  mergeClient: (slug: string, id: string, intoClientId: string) => request<{ client: Client }>('POST', `/organisations/${org(slug)}/clients/${encodeURIComponent(id)}/merge`, { intoClientId }),
  openCase: (slug: string, clientId: string, input: { activityTypeKey: string; status: 'waitlist' | 'open'; openedOn: string; workerMemberId?: string | null }) =>
    request<{ case: Case }>('POST', `/organisations/${org(slug)}/clients/${encodeURIComponent(clientId)}/cases`, input),
  updateCase: (slug: string, caseId: string, input: CaseAction) => request<{ case: Case }>('POST', `/organisations/${org(slug)}/cases/${encodeURIComponent(caseId)}`, input),
  caseDetail: (slug: string, caseId: string) => request<CaseDetail>('GET', `/organisations/${org(slug)}/cases/${encodeURIComponent(caseId)}`),
  recordSession: (slug: string, caseId: string, input: NewSession) => request<CaseDetail>('POST', `/organisations/${org(slug)}/cases/${encodeURIComponent(caseId)}/sessions`, input),
  updateSession: (slug: string, sessionId: string, input: Partial<NewSession> & { version: number }) =>
    request<CaseDetail>('POST', `/organisations/${org(slug)}/sessions/${encodeURIComponent(sessionId)}`, input),
  addNote: (slug: string, caseId: string, input: { body: string; sessionId?: string | null; correctsNoteId?: string | null }) =>
    request<CaseDetail>('POST', `/organisations/${org(slug)}/cases/${encodeURIComponent(caseId)}/notes`, input),
  members: (slug: string) => request<MembersView>('GET', `/organisations/${org(slug)}/members`),
  addMember: (slug: string, input: { email: string; displayName: string; role: 'worker' | 'admin'; canSeeContactDetails: boolean }) =>
    request<MembersView>('POST', `/organisations/${org(slug)}/members`, input),
  updateMember: (slug: string, id: string, input: { version: number; displayName?: string; role?: 'worker' | 'admin'; canSeeContactDetails?: boolean; active?: boolean }) =>
    request<MembersView>('POST', `/organisations/${org(slug)}/members/${encodeURIComponent(id)}`, input),
  cancel: (changeId: string) => request<{ cancelled: boolean }>('POST', `/changes/${changeId}/cancel`, {}),
};
