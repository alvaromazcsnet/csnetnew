import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests: the built web app served by the real server, on an in-memory database with made-up demo data.
 * Build the web app first (npm run build -w @csnet2/web); `npm run e2e` does both.
 */
const port = 3456;

export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: 'npx tsx apps/server/src/index.ts',
    url: `http://localhost:${port}/health`,
    reuseExistingServer: false,
    env: {
      NODE_ENV: 'test',
      PORT: String(port),
      PUBLIC_BASE_URL: `http://localhost:${port}`,
      PGLITE_DATA_DIR: 'memory',
      DEV_SIGNIN: 'true',
      SEED_DEMO_DATA: 'true',
    },
  },
});
