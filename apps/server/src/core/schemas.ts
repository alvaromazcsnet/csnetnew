import { z } from 'zod';
import { MAX_REPLICATION_TARGETS } from './replicate.js';

/**
 * Input rules shared by the web API and the MCP tools, so both accept exactly the same changes.
 */
export const organisationRef = z.string().trim().min(1).max(200).describe('The organisation to work in: its slug (for example "harbourside"), exact name, or id');
export const configKey = z.string().regex(/^[a-z][a-z0-9_]{1,59}$/, 'lowercase letters, digits and underscores, starting with a letter');
export const itemValue = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,59}$/, 'letters, digits, dot, dash or underscore');
export const label = z.string().trim().min(1).max(200);
export const description = z.string().trim().max(2000).nullable();
export const changeId = z.string().uuid();
const sortOrder = z.number().int().min(0).max(100000);

export const listChangeShape = {
  organisation: organisationRef,
  listKey: configKey.describe('The list key. A new key creates a new list.'),
  name: label.optional().describe('List name. Required for a new list.'),
  description: description.optional().describe('List description. null clears it.'),
  addItems: z.array(z.object({ value: itemValue, label, sortOrder: sortOrder.optional() }).strict()).max(100).optional(),
  updateItems: z
    .array(z.object({ value: itemValue, label: label.optional(), sortOrder: sortOrder.optional(), active: z.boolean().optional() }).strict())
    .max(100)
    .optional(),
};

export const activityTypeChangeShape = {
  organisation: organisationRef,
  key: configKey.describe('The activity type key. A new key creates a new activity type.'),
  name: label.optional().describe('Required for a new activity type.'),
  description: description.optional().describe('null clears it.'),
  active: z.boolean().optional(),
};

export const replicationShape = {
  fromOrganisation: organisationRef.describe('The organisation to copy from'),
  kind: z.enum(['list', 'activity_type', 'instrument']),
  key: configKey,
  toOrganisations: z.array(organisationRef).min(1).max(MAX_REPLICATION_TARGETS),
};

export const listChangeInput = z.object(listChangeShape).strict();
export const activityTypeChangeInput = z.object(activityTypeChangeShape).strict();
export const replicationInput = z.object(replicationShape).strict();

export const instrumentSaveShape = {
  organisation: organisationRef,
  definition: z.record(z.string(), z.unknown()).describe('The whole instrument in the csnet-measure/1 format (see csnet_instrument_format).'),
  key: configKey.optional().describe("CSnet key for the instrument. Defaults to one made from the definition's id."),
};
export const instrumentKeyShape = { organisation: organisationRef, key: configKey.describe('The instrument key') };
export const instrumentActiveShape = { ...instrumentKeyShape, active: z.boolean() };
export const instrumentTryShape = {
  ...instrumentKeyShape,
  responses: z.record(z.string(), z.unknown()).describe('Answers by question id, for example {"q1": 2, "q2": 0}'),
  version: z.enum(['draft', 'published']).default('draft'),
};
export const instrumentSaveInput = z.object(instrumentSaveShape).strict();
export const instrumentActiveInput = z.object(instrumentActiveShape).strict();
export const instrumentTryInput = z.object(instrumentTryShape).strict();
