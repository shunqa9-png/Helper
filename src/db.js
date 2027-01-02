require("dotenv").config();
const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL environment variable is required");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === "false" ? false : { rejectUnauthorized: false },
  connectionTimeoutMillis: 15000,
  idleTimeoutMillis: 30000,
  max: 5
});

async function dbInit() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users_seen (
      user_id TEXT PRIMARY KEY,
      username TEXT,
      first_name TEXT,
      seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      private_started BOOLEAN NOT NULL DEFAULT FALSE
    );
    CREATE TABLE IF NOT EXISTS groups_seen (
      chat_id TEXT PRIMARY KEY,
      title TEXT,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS user_cache (
      chat_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      username TEXT,
      first_name TEXT,
      PRIMARY KEY(chat_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS warnings (
      id BIGSERIAL PRIMARY KEY,
      chat_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      reason TEXT DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS joins (
      chat_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(chat_id, user_id)
    );
    ALTER TABLE users_seen ADD COLUMN IF NOT EXISTS seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    ALTER TABLE users_seen ADD COLUMN IF NOT EXISTS private_started BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE TABLE IF NOT EXISTS member_events (
      id BIGSERIAL PRIMARY KEY, chat_id TEXT NOT NULL, user_id TEXT NOT NULL,
      event TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS speed_scores (
      id BIGSERIAL PRIMARY KEY, chat_id TEXT NOT NULL, user_id TEXT NOT NULL,
      username TEXT, first_name TEXT, word TEXT NOT NULL, elapsed_ms INTEGER NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS game_daily (
      chat_id TEXT NOT NULL, game_date DATE NOT NULL, slot TEXT NOT NULL,
      sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY(chat_id,game_date,slot)
    );
  `);
}

module.exports = { pool, dbInit };
