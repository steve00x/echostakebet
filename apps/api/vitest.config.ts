import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Each test builds a fresh in-memory world (teams, squads, a season of history),
  // so allow more than the 5s default on slower machines.
  test: { environment: 'node', include: ['test/**/*.test.ts'], testTimeout: 30_000, env: { ADMIN_2FA_REQUIRED: 'false' } },
});
