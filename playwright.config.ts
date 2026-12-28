import { defineConfig } from '@playwright/test';

const API_PORT = 3100;
const WEB_PORT = 5174;
const API_URL = `http://127.0.0.1:${String(API_PORT)}`;
const WEB_URL = `http://localhost:${String(WEB_PORT)}`;

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  retries: 0,
  use: {
    baseURL: WEB_URL,
    headless: true,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
  ],
  webServer: [
    {
      command: 'node apps/api/dist/main.js',
      url: `${API_URL}/health`,
      reuseExistingServer: false,
      timeout: 20_000,
      env: {
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: String(API_PORT),
        LOG_LEVEL: 'warn',
        DATABASE_FILE: ':memory:',
        DATABASE_AUTO_MIGRATE: 'true',
        CORS_ENABLED: 'true',
        CORS_ORIGINS: WEB_URL,
        AUTH_ENABLED: 'false',
        RATE_LIMIT_ENABLED: 'false',
      },
    },
    {
      command: `npx vite --config apps/web/vite.config.ts apps/web --port ${String(WEB_PORT)} --strictPort --bypass-lock`,
      url: WEB_URL,
      reuseExistingServer: false,
      timeout: 20_000,
      env: {
        VITE_API_BASE_URL: API_URL,
      },
    },
  ],
});
