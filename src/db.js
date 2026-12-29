const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DB_SSL === "true" ? { rejectUnauthorized: false } : false
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS warnings (
      chat_id TEXT NOT NULL, user_id TEXT NOT NULL, reason TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS stickers (
      file_id TEXT PRIMARY KEY, added_by TEXT, created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS settings (
      chat_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT,
      PRIMARY KEY(chat_id,key)
    );
    CREATE TABLE IF NOT EXISTS chat_stats (
      chat_id TEXT PRIMARY KEY, message_count BIGINT DEFAULT 0,
      last_sticker_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS known_chats (
      chat_id TEXT PRIMARY KEY, chat_type TEXT, title TEXT,
      added_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}
module.exports = { pool, initDb };
