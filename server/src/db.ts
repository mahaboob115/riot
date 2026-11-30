import pg from 'pg';
import { readFileSync } from 'node:fs';
import { config } from './config.js';

const needsSsl =
  process.env.DATABASE_SSL === 'true' ||
  config.databaseUrl.includes('render.com') ||
  config.databaseUrl.includes('railway.app') ||
  config.databaseUrl.includes('sslmode=require');

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
  ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
});

export async function migrate(): Promise<void> {
  const sql = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');
  await pool.query(sql);
}
