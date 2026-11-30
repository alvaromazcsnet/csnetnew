import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const entra = { ENTRA_TENANT_ID: 't', ENTRA_CLIENT_ID: 'c', ENTRA_CLIENT_SECRET: 's' };
const production = { NODE_ENV: 'production', PUBLIC_BASE_URL: 'https://api.csnet2.example', DATABASE_URL: 'postgres://x', ...entra };

describe('startup safety rules', () => {
  it('starts in production with a safe setup', () => {
    expect(() => loadConfig(production)).not.toThrow();
  });

  it.each([
    ['plain http', { PUBLIC_BASE_URL: 'http://api.csnet2.example' }, /https/],
    ['no database', { DATABASE_URL: '' }, /DATABASE_URL/],
    ['development sign-in', { DEV_SIGNIN: 'true' }, /DEV_SIGNIN/],
    ['demo data', { SEED_DEMO_DATA: 'true' }, /SEED_DEMO_DATA/],
    ['no Microsoft sign-in', { ENTRA_TENANT_ID: '', ENTRA_CLIENT_ID: '', ENTRA_CLIENT_SECRET: '' }, /Microsoft sign-in/],
  ])('refuses production with %s', (_name, change, message) => {
    expect(() => loadConfig({ ...production, ...change })).toThrow(message);
  });

  it('allows demo data on the dev and uat deployments only', () => {
    expect(() => loadConfig({ ...production, APP_ENVIRONMENT: 'dev', SEED_DEMO_DATA: 'true' })).not.toThrow();
    expect(() => loadConfig({ ...production, APP_ENVIRONMENT: 'production', SEED_DEMO_DATA: 'true' })).toThrow(/SEED_DEMO_DATA/);
  });

  it('refuses half-configured Microsoft sign-in', () => {
    expect(() => loadConfig({ DEV_SIGNIN: 'true', ENTRA_TENANT_ID: 't' })).toThrow(/all of ENTRA/);
  });

  it('refuses to start with no way to sign in', () => {
    expect(() => loadConfig({})).toThrow(/No way to sign in/);
  });
});
