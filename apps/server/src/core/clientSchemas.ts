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
