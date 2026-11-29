// Starts the server against a fresh database for end-to-end tests.
import { rmSync } from 'node:fs';

const file = process.env.DB_FILE ?? 'apps/api/data/e2e.db';
for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });
await import('./src/index.ts');
