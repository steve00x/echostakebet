// Starts the server against a fresh database for end-to-end tests.
import { rmSync } from 'node:fs';

const file = process.env.DB_FILE ?? 'apps/api/data/e2e.db';
for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });

// A new site starts with the sportsbook off; the browser tests cover it, so switch it on.
const { openDb } = await import('./src/db.ts');
const { updateSettings } = await import('./src/services/settings.ts');
const db = openDb(file);
updateSettings(db, { sportsbookEnabled: true });
db.close();
await import('./src/index.ts');
