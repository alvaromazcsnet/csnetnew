import type { Sql } from '../db/db.js';
import type { Actor } from './actor.js';

export type AuditEvent = {
  action: string;
  outcome: 'ok' | 'refused' | 'error';
  actor?: Pick<Actor, 'subject' | 'email' | 'clientId'> | undefined;
  orgId?: string | null | undefined;
  targetType?: string | undefined;
  targetId?: string | undefined;
  before?: unknown;
  after?: unknown;
  detail?: unknown;
  /** Client and case records: before and after values stay in the audit table and are left out of the log line. */
  personal?: boolean;
};

/**
 * Writes one audit event: to the append-only audit_events table, and as one JSON line on stdout for the log
 * service (CloudWatch on AWS). Pass the transaction when the event belongs to a change, so the change and its
 * audit record are committed together or not at all.
 */
export async function audit(sql: Sql, event: AuditEvent): Promise<void> {
  await sql.query(
    `insert into audit_events (actor_subject, actor_email, client_id, action, org_id, target_type, target_id, outcome, before, after, detail)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      event.actor?.subject ?? null,
      event.actor?.email ?? null,
      event.actor?.clientId ?? null,
      event.action,
      event.orgId ?? null,
      event.targetType ?? null,
      event.targetId ?? null,
      event.outcome,
      json(event.before),
      json(event.after),
      json(event.detail),
    ],
  );
  const { personal, ...rest } = event;
  const line = personal ? { ...rest, before: undefined, after: undefined, detail: undefined } : rest;
  log({ type: 'audit', ...line, actor: event.actor ? { subject: event.actor.subject, email: event.actor.email, clientId: event.actor.clientId } : undefined });
}

function json(value: unknown): string | null {
  return value === undefined || value === null ? null : JSON.stringify(value);
}

let logSink: (line: string) => void = (line) => process.stdout.write(line + '\n');

/** Tests capture log lines instead of printing them. */
export function setLogSink(sink: (line: string) => void): void {
  logSink = sink;
}

export function log(entry: Record<string, unknown>): void {
  logSink(JSON.stringify({ at: new Date().toISOString(), ...entry }));
}
