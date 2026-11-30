import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { log } from './core/audit.js';
import { createPgDb, createPgliteDb } from './db/db.js';
import { migrate } from './db/migrations.js';
import { seedDemoData } from './db/seed.js';
import { resolveSecrets } from './secrets.js';

const config = loadConfig(await resolveSecrets(process.env));
const db = config.databaseUrl ? createPgDb(config.databaseUrl, config.dbPoolMax) : await createPgliteDb(config.pgliteDataDir);
const ran = await migrate(db);
if (ran.length > 0) log({ type: 'startup', migrations: ran });
if (config.seedDemoData) await seedDemoData(db);

const { app } = createApp(config, db);
const server = app.listen(config.port, () => {
  log({
    type: 'startup',
    url: config.publicBaseUrl.href,
    port: config.port,
    database: config.databaseUrl ? 'postgres' : `pglite (${config.pgliteDataDir})`,
    microsoftSignIn: Boolean(config.entra),
    devSignIn: config.devSignIn,
  });
});


for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => void db.close().then(() => process.exit(0)));
  });
}
