const {Pool}=require("pg");
const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DB_SSL==="true"?{rejectUnauthorized:false}:false,connectionTimeoutMillis:12000});
async function initDb(){await pool.query(`
CREATE TABLE IF NOT EXISTS groups_seen(chat_id TEXT PRIMARY KEY,title TEXT,active BOOLEAN DEFAULT TRUE);
CREATE TABLE IF NOT EXISTS users_seen(user_id TEXT PRIMARY KEY,username TEXT,first_name TEXT,started_at TIMESTAMPTZ DEFAULT NOW());
CREATE TABLE IF NOT EXISTS warnings(id BIGSERIAL PRIMARY KEY,chat_id TEXT,user_id TEXT,reason TEXT,created_at TIMESTAMPTZ DEFAULT NOW());
CREATE INDEX IF NOT EXISTS warn_idx ON warnings(chat_id,user_id);
CREATE TABLE IF NOT EXISTS joins(chat_id TEXT,user_id TEXT,joined_at TIMESTAMPTZ DEFAULT NOW(),PRIMARY KEY(chat_id,user_id));
CREATE TABLE IF NOT EXISTS user_cache(chat_id TEXT,user_id TEXT,username TEXT,first_name TEXT,PRIMARY KEY(chat_id,user_id));
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT);
`)}
module.exports={pool,initDb};
