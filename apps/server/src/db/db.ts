import pg from 'pg';

/**
 * A connection, or a transaction, that can run parameterised SQL.
 * Every query in the codebase goes through this, with $1, $2... parameters, never string-built values.
 */
export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Sql {
  /** Runs fn in one transaction: committed if it resolves, rolled back if it throws. */
  transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T>;
  /** Runs a script of several statements with no parameters (migrations only). */
  exec(script: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * The database role that organisation data is read and written as. It isn't a superuser and doesn't own the
 * tables, so Postgres row-level security applies to it: it only sees rows for the organisation set in app.org_id.
 */
export const APP_ROLE = 'csnet_app';

/**
 * Runs fn inside a transaction that can only see and change rows belonging to one organisation.
 * Postgres enforces this, so a bug in a query can't leak or change another organisation's data.
 */
export async function inOrganisation<T>(tx: Sql, organisationId: string, fn: () => Promise<T>): Promise<T> {
  await tx.query(`set local role ${APP_ROLE}`);
  await tx.query(`select set_config('app.org_id', $1, true)`, [organisationId]);
  // On failure the transaction is rolled back, which undoes both settings. On success they're cleared here,
  // so a transaction that works in several organisations in turn never carries one organisation's access into the next.
  const value = await fn();
  await tx.query(`select set_config('app.org_id', '', true)`);
  await tx.query('reset role');
  return value;
}

export function withOrganisation<T>(db: Db, organisationId: string, fn: (tx: Sql) => Promise<T>): Promise<T> {
  return db.transaction((tx) => inOrganisation(tx, organisationId, () => fn(tx)));
}

/** Production and dev against a real Postgres. */
export function createPgDb(connectionString: string, max = 5): Db {
  const pool = new pg.Pool({ connectionString, max, idleTimeoutMillis: 30_000 });
  return {
    async query(text, params) {
      const result = await pool.query(text, params as unknown[]);
      return result.rows;
    },
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const tx: Sql = {
          async query(text, params) {
            const result = await client.query(text, params as unknown[]);
            return result.rows;
          },
        };
        const value = await fn(tx);
        await client.query('commit');
        return value;
      } catch (error) {
        await client.query('rollback').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async exec(script) {
      await pool.query(script);
    },
    async close() {
      await pool.end();
    },
  };
}

/** Local development and tests: real Postgres compiled to WebAssembly, running in this process. */
export async function createPgliteDb(dataDir: string | 'memory'): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dataDir !== 'memory') {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(dataDir, { recursive: true });
  }
  const lite = dataDir === 'memory' ? new PGlite() : new PGlite(dataDir);
  await lite.waitReady;
  return {
    async query(text, params) {
      const result = await lite.query(text, params as unknown[]);
      return result.rows as never[];
    },
    async transaction(fn) {
      return lite.transaction(async (t) =>
        fn({
          async query(text, params) {
            const result = await t.query(text, params as unknown[]);
            return result.rows as never[];
          },
        }),
      );
    },
    async exec(script) {
      await lite.exec(script);
    },
    async close() {
      await lite.close();
    },
  };
}
