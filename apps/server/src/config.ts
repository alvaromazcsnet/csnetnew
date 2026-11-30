import { z } from 'zod';

/**
 * Settings, read from environment variables and checked at startup.
 * See .env.example for every variable.
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** Which deployment this is. Demo data is allowed on dev and uat, never on production. */
  APP_ENVIRONMENT: z.enum(['local', 'dev', 'uat', 'production']).optional(),
  /** Database connections per server instance. Keep it small on Lambda, where every instance has its own pool. */
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),

  /** The address people and MCP clients use to reach this server, for example https://api.dev.csnet2.example. */
  PUBLIC_BASE_URL: z.string().url().default('http://localhost:3000'),

  /** Postgres connection string. Leave empty in development to use a local embedded Postgres (PGlite). */
  DATABASE_URL: z.string().optional(),
  /** Where the embedded Postgres keeps its files in development. "memory" keeps nothing. */
  PGLITE_DATA_DIR: z.string().default('.data/pglite'),

  /** Microsoft Entra ID sign-in for CSnet staff. */
  ENTRA_TENANT_ID: z.string().optional(),
  ENTRA_CLIENT_ID: z.string().optional(),
  ENTRA_CLIENT_SECRET: z.string().optional(),
  /** Comma-separated Entra group object ids. When set, only members of one of these groups can sign in. */
  ENTRA_ALLOWED_GROUP_IDS: z.string().default(''),
  /** Only changed in tests, to point at a fake Microsoft. */
  ENTRA_AUTHORITY: z.string().url().default('https://login.microsoftonline.com'),

  /** Development only: sign in as a made-up test staff member, without Microsoft. */
  DEV_SIGNIN: z.enum(['true', 'false']).default('false'),
  /** Development only: load made-up demo organisations and configuration at startup. */
  SEED_DEMO_DATA: z.enum(['true', 'false']).default('false'),

  /** Hosts MCP clients may redirect back to after sign-in. */
  ALLOWED_REDIRECT_HOSTS: z.string().default('claude.ai,claude.com,localhost,127.0.0.1'),
  /** Browser origins allowed to call /mcp directly, comma-separated (for example a local MCP Inspector). */
  ALLOWED_ORIGINS: z.string().default(''),

  ACCESS_TOKEN_MINUTES: z.coerce.number().int().min(5).max(120).default(30),
  REFRESH_TOKEN_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(8),
  CHANGE_PREVIEW_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
});

export type Config = {
  nodeEnv: 'development' | 'test' | 'production';
  appEnvironment: 'local' | 'dev' | 'uat' | 'production';
  dbPoolMax: number;
  port: number;
  publicBaseUrl: URL;
  databaseUrl?: string;
  pgliteDataDir: string;
  entra?: {
    tenantId: string;
    clientId: string;
    clientSecret: string;
    allowedGroupIds: string[];
    authority: string;
  };
  devSignIn: boolean;
  seedDemoData: boolean;
  allowedRedirectHosts: string[];
  allowedOrigins: string[];
  accessTokenMinutes: number;
  refreshTokenHours: number;
  changePreviewMinutes: number;
};

const list = (value: string) =>
  value
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v.length > 0);

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid settings: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }

  const e = parsed.data;
  const entraParts = [e.ENTRA_TENANT_ID, e.ENTRA_CLIENT_ID, e.ENTRA_CLIENT_SECRET];
  if (entraParts.some(Boolean) && !entraParts.every(Boolean)) {
    throw new Error('Set all of ENTRA_TENANT_ID, ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET, or none of them.');
  }

  const config: Config = {
    nodeEnv: e.NODE_ENV,
    // Fails safe: a production build that doesn't say which deployment it is counts as production.
    appEnvironment: e.APP_ENVIRONMENT ?? (e.NODE_ENV === 'production' ? 'production' : 'local'),
    dbPoolMax: e.DB_POOL_MAX,
    port: e.PORT,
    publicBaseUrl: new URL(e.PUBLIC_BASE_URL.replace(/\/+$/, '')),
    databaseUrl: e.DATABASE_URL || undefined,
    pgliteDataDir: e.PGLITE_DATA_DIR,
    entra: e.ENTRA_TENANT_ID
      ? {
          tenantId: e.ENTRA_TENANT_ID,
          clientId: e.ENTRA_CLIENT_ID!,
          clientSecret: e.ENTRA_CLIENT_SECRET!,
          allowedGroupIds: list(e.ENTRA_ALLOWED_GROUP_IDS),
          authority: e.ENTRA_AUTHORITY.replace(/\/+$/, ''),
        }
      : undefined,
    devSignIn: e.DEV_SIGNIN === 'true',
    seedDemoData: e.SEED_DEMO_DATA === 'true',
    allowedRedirectHosts: list(e.ALLOWED_REDIRECT_HOSTS).map((h) => h.toLowerCase()),
    allowedOrigins: list(e.ALLOWED_ORIGINS),
    accessTokenMinutes: e.ACCESS_TOKEN_MINUTES,
    refreshTokenHours: e.REFRESH_TOKEN_HOURS,
    changePreviewMinutes: e.CHANGE_PREVIEW_MINUTES,
  };

  checkSafety(config);
  return config;
}

/**
 * Rules that stop an unsafe setup from starting.
 */
export function checkSafety(config: Config): void {
  if (config.nodeEnv === 'production') {
    const problems: string[] = [];
    if (config.publicBaseUrl.protocol !== 'https:') problems.push('PUBLIC_BASE_URL must use https');
    if (!config.databaseUrl) problems.push('DATABASE_URL is required');
    if (!config.entra) problems.push('Microsoft sign-in (ENTRA_*) is required');
    if (config.devSignIn) problems.push('DEV_SIGNIN must be false');
    if (config.seedDemoData && config.appEnvironment === 'production') problems.push('SEED_DEMO_DATA must be false');
    if (problems.length > 0) {
      throw new Error(`Refusing to start in production: ${problems.join('; ')}.`);
    }
  }

  if (!config.entra && !config.devSignIn) {
    throw new Error('No way to sign in: configure Microsoft sign-in (ENTRA_*) or, in development, set DEV_SIGNIN=true.');
  }
}
