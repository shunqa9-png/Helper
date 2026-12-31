const { Pool } = require('pg');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is missing');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
  connectionTimeoutMillis: 15000,
  idleTimeoutMillis: 30000,
  max: 5
});
async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS groups_seen (
      chat_id TEXT PRIMARY KEY, title TEXT, active BOOLEAN NOT NULL DEFAULT TRUE,
      added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS users_seen (
      user_id TEXT PRIMARY KEY, username TEXT, first_name TEXT,
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS warnings (
      id BIGSERIAL PRIMARY KEY, chat_id TEXT NOT NULL, user_id TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS warn_idx ON warnings(chat_id,user_id);
    CREATE TABLE IF NOT EXISTS joins (
      chat_id TEXT NOT NULL, user_id TEXT NOT NULL, joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(chat_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS user_cache (
      chat_id TEXT NOT NULL, user_id TEXT NOT NULL, username TEXT, first_name TEXT,
      PRIMARY KEY(chat_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS bot_promoted_admins (
      chat_id TEXT NOT NULL, user_id TEXT NOT NULL, promoted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(chat_id,user_id)
    );
  `);
  // Safe migrations for existing PostgreSQL databases.
  await pool.query(`ALTER TABLE groups_seen ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE`);
  await pool.query(`ALTER TABLE groups_seen ADD COLUMN IF NOT EXISTS added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
  await pool.query(`ALTER TABLE users_seen ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
  await pool.query(`ALTER TABLE users_seen ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
  await pool.query(`ALTER TABLE warnings ADD COLUMN IF NOT EXISTS reason TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE warnings ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
}
module.exports = { pool, initDb };
