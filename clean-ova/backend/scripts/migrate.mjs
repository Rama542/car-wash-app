// Applies database/*.sql in order and records each file, so every deploy can run it safely.
// Usage: npm run migrate            (uses DB_* from the environment / .env)
//        npm run migrate -- --status
import 'dotenv/config';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import mysql from 'mysql2/promise';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'database');
// schema.sql already contains 002's columns, so 002 is never run on its own.
const SKIP = new Set(['002_add_booking_location.sql']);

const files = ['schema.sql', 'seed.sql', ...(await readdir(dir)).filter(name => /^\d{3}_.+\.sql$/.test(name) && !SKIP.has(name)).sort()];

const connection = await mysql.createConnection({
  host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
  // DB_SSL_CA: the provider's CA certificate (Aiven: "CA certificate" on the service page), so the server is verified.
  ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false', ...(process.env.DB_SSL_CA ? { ca: process.env.DB_SSL_CA.replace(/\\n/g, '\n') } : {}) } : undefined,
  multipleStatements: true
});

try {
  await connection.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name VARCHAR(190) PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  const [rows] = await connection.query('SELECT name FROM schema_migrations');
  const applied = new Set(rows.map(row => row.name));

  if (process.argv.includes('--status')) {
    for (const file of files) console.log(`${applied.has(file) ? 'applied' : 'pending'}  ${file}`);
  } else {
    let count = 0;
    for (const file of files) {
      if (applied.has(file)) continue;
      process.stdout.write(`applying ${file} ... `);
      await connection.query(await readFile(path.join(dir, file), 'utf8'));
      await connection.query('INSERT INTO schema_migrations(name) VALUES (?)', [file]);
      console.log('done');
      count += 1;
    }
    console.log(count ? `${count} migration(s) applied.` : 'Database is up to date.');
  }
} finally {
  await connection.end();
}
