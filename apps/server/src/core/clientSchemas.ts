import { z } from 'zod';

/** Input rules for client and case records, shared by the web API and (later) any AI tools. */

const name = z.string().trim().min(1, 'is required').max(100);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable();
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date like 2026-12-03')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'is not a real date');
const customValue = z.union([z.string().max(500), z.number().finite(), z.boolean(), z.null()]);

const clientFields = {
  firstName: name,
  lastName: name,
  preferredName: optionalText(100).optional(),
  dateOfBirth: isoDate.nullable().optional(),
  dateOfBirthEstimated: z.boolean().optional(),
  gender: z.string().max(60).nullable().optional(),
  phone: optionalText(40).optional(),
  mobile: optionalText(40).optional(),
  email: optionalText(200)
    .refine((v) => v === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'is not an email address')
    .optional(),
  custom: z.record(z.string().regex(/^[a-z][a-z0-9_]{1,59}$/), customValue).optional(),
  restricted: z.boolean().optional(),
};

export const newClientInput = z
  .object({
    ...clientFields,
    /** Set after the person has seen the possible duplicates and confirmed this is someone new. */
    confirmedNotDuplicate: z.boolean().optional(),
  })
  .strict();
export type NewClientInput = z.infer<typeof newClientInput>;

export const clientUpdateInput = z
  .object({
    version: z.number().int().positive(),
    firstName: name.optional(),
    lastName: name.optional(),
    preferredName: clientFields.preferredName,
    dateOfBirth: clientFields.dateOfBirth,
    dateOfBirthEstimated: clientFields.dateOfBirthEstimated,
    gender: clientFields.gender,
    phone: clientFields.phone,
    mobile: clientFields.mobile,
    email: clientFields.email,
    custom: clientFields.custom,
    restricted: clientFields.restricted,
  })
  .strict();
export type ClientUpdateInput = z.infer<typeof clientUpdateInput>;

export const mergeInput = z.object({ intoClientId: z.string().uuid() }).strict();

export const newCaseInput = z
  .object({
    activityTypeKey: z.string().regex(/^[a-z][a-z0-9_]{1,59}$/),
    status: z.enum(['waitlist', 'open']),
    openedOn: isoDate,
    workerMemberId: z.string().uuid().nullable().optional(),
  })
  .strict();
export type NewCaseInput = z.infer<typeof newCaseInput>;

export const caseUpdateInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('close'), version: z.number().int().positive(), closedOn: isoDate, reason: z.string().trim().min(1, 'is required').max(500) }).strict(),
  z.object({ action: z.literal('reopen'), version: z.number().int().positive() }).strict(),
  z.object({ action: z.literal('start'), version: z.number().int().positive() }).strict(),
  z.object({ action: z.literal('assign'), version: z.number().int().positive(), workerMemberId: z.string().uuid().nullable() }).strict(),
]);
export type CaseUpdateInput = z.infer<typeof caseUpdateInput>;

const dateTime = z.string().datetime({ offset: true, message: 'must be a date and time like 2026-12-03T10:30:00+11:00' });
const sessionFields = {
  startedAt: dateTime,
  durationMinutes: z.number().int().min(0).max(1440),
  contactMethod: z.string().max(60).nullable().optional(),
  status: z.enum(['attended', 'did_not_attend', 'cancelled']),
  workerMemberId: z.string().uuid().nullable().optional(),
};

export const newSessionInput = z
  .object({
    ...sessionFields,
    /** A case note written with the session, linked to it. */
    note: z.string().trim().max(20000).optional(),
  })
  .strict();
export type NewSessionInput = z.infer<typeof newSessionInput>;

export const sessionUpdateInput = z
  .object({
    version: z.number().int().positive(),
    startedAt: sessionFields.startedAt.optional(),
    durationMinutes: sessionFields.durationMinutes.optional(),
    contactMethod: sessionFields.contactMethod,
    status: sessionFields.status.optional(),
    workerMemberId: sessionFields.workerMemberId,
  })
  .strict();
export type SessionUpdateInput = z.infer<typeof sessionUpdateInput>;

export const newNoteInput = z
  .object({
    body: z.string().trim().min(1, 'is required').max(20000),
    sessionId: z.string().uuid().nullable().optional(),
    correctsNoteId: z.string().uuid().nullable().optional(),
  })
  .strict();
export type NewNoteInput = z.infer<typeof newNoteInput>;

export const newMemberInput = z
  .object({
    email: z.string().trim().toLowerCase().max(200).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'is not an email address'),
    displayName: z.string().trim().min(1, 'is required').max(200),
    role: z.enum(['worker', 'admin']),
    canSeeContactDetails: z.boolean(),
  })
  .strict();
export type NewMemberInput = z.infer<typeof newMemberInput>;

export const memberUpdateInput = z
  .object({
    version: z.number().int().positive(),
    displayName: z.string().trim().min(1).max(200).optional(),
    role: z.enum(['worker', 'admin']).optional(),
    canSeeContactDetails: z.boolean().optional(),
    active: z.boolean().optional(),
  })
  .strict();
export type MemberUpdateInput = z.infer<typeof memberUpdateInput>;
