import { defineConfig, devices } from '@playwright/test';

const PORT = 4300;

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/warmup.ts',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 860 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    // Serves the built SPA + API from one origin with a throwaway database.
    command: 'npm run build && node apps/api/e2e-server.ts',
    url: `http://127.0.0.1:${PORT}/api/v1/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      PORT: String(PORT),
      DB_FILE: 'apps/api/data/e2e.db',
      WEB_DIST: 'apps/web/dist',
      CORS_ORIGIN: `http://127.0.0.1:${PORT}`,
      ADMIN_PHONES: '0799000001,0799000002,0799000003,0799000004',
      BACKUP_DIR: 'apps/api/data/e2e-backups',
      MPESA_C2B_SHORTCODE: '600987',
      // Every test registers from 127.0.0.1; the production default is 10/min.
      AUTH_RATE_LIMIT: '1000',
      API_RATE_LIMIT: '100000',
    },
  },
});
