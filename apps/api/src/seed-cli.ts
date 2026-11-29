// Usage: npm run seed            (seeds an empty database)
//        npm run seed -- --reset (deletes the database file first)
import { rmSync } from 'node:fs';
import { config } from './config.ts';
import { openDb } from './db.ts';
import { seed } from './services/engine.ts';

if (process.argv.includes('--reset')) {
  for (const suffix of ['', '-wal', '-shm']) rmSync(config.dbFile + suffix, { force: true });
  console.log(`Removed ${config.dbFile}`);
}
const db = openDb(config.dbFile);
console.log(seed(db) ? 'Seeded demo data.' : 'Database already seeded (use --reset to start over).');
db.close();
