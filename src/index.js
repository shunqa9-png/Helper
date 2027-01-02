require("dotenv").config();

const http = require("node:http");
const { Telegraf, Markup } = require("telegraf");
const { Pool } = require("pg");
const { evaluate } = require("mathjs");
const sharp = require("sharp");

const REQUIRED = ["BOT_TOKEN", "OWNER_ID", "DATABASE_URL"];
for (const key of REQUIRED) {
  if (!process.env[key]) throw new Error("Missing environment variable: " + key);
}

const bot = new Telegraf(process.env.BOT_TOKEN);
const OWNER = String(process.env.OWNER_ID);
const OWNERNAME = (process.env.OWNER_USERNAME || "x7fan").replace(/^@/, "");
const BOTNAME = (process.env.BOT_USERNAME || "").replace(/^@/, "");
const NEWS_URL = process.env.NEWS_URL || "https://t.me/itfoq_market";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === "false" ? false : { rejectUnauthorized: false },
  connectionTimeoutMillis: 15000,
  idleTimeoutMillis: 30000
});

const pendingBroadcast = new Map();
const activeGames = new Map();
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[ch]));

const mention = (id, name) =>
  `<a href="tg://user?id=${Number(id)}">${esc(name || "A'zo")}</a>`;

const isOwner = ctx => String(ctx.from?.id) === OWNER;
const chatIsGroup = ctx => ["group", "supergroup"].includes(ctx.chat?.type);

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

async function saveUser(ctx) {
  if (!ctx.from) return;
  await pool.query(
    `INSERT INTO users_seen(user_id, username, first_name, seen_at, private_started)
     VALUES($1,$2,$3,NOW(),$4)
     ON CONFLICT(user_id) DO UPDATE SET
       username=EXCLUDED.username,
       first_name=EXCLUDED.first_name,
       seen_at=NOW(),
       private_started=users_seen.private_started OR EXCLUDED.private_started`,
    [String(ctx.from.id), ctx.from.username || null, ctx.from.first_name || "", ctx.chat?.type === "private"]
  );
}

async function saveGroup(ctx) {
  if (!chatIsGroup(ctx)) return;
  await pool.query(
    `INSERT INTO groups_seen(chat_id,title,active)
     VALUES($1,$2,TRUE)
     ON CONFLICT(chat_id) DO UPDATE SET title=EXCLUDED.title,active=TRUE`,
    [String(ctx.chat.id), ctx.chat.title || "Guruh"]
  );
}

async function cacheMember(chatId, user) {
  if (!user?.id) return;
  await pool.query(
    `INSERT INTO user_cache(chat_id,user_id,username,first_name)
     VALUES($1,$2,$3,$4)
     ON CONFLICT(chat_id,user_id) DO UPDATE SET
       username=EXCLUDED.username, first_name=EXCLUDED.first_name`,
    [String(chatId), String(user.id), user.username || null, user.first_name || ""]
  );
}

async function isGroupAdmin(ctx, userId = ctx.from?.id) {
  try {
    const member = await ctx.telegram.getChatMember(ctx.chat.id, userId);
    return ["creator", "administrator"].includes(member.status);
  } catch {
    return false;
  }
}

async function botIsAdmin(ctx) {
  try {
    const member = await ctx.telegram.getChatMember(ctx.chat.id, ctx.botInfo.id);
    return ["creator", "administrator"].includes(member.status);
  } catch {
    return false;
  }
}

async function requireAdmin(ctx, needBot = true) {
  if (!(await isGroupAdmin(ctx))) {
    await ctx.reply("⛔ Bu buyruq faqat guruh adminlari uchun.");
    return false;
  }
  if (needBot && !(await botIsAdmin(ctx))) {
    await ctx.reply("⚠️ Botni administrator qiling va kerakli huquqlarni bering.");
    return false;
  }
  return true;
}

async function countWarnings(chatId, userId) {
  const result = await pool.query(
    "SELECT COUNT(*)::int AS count FROM warnings WHERE chat_id=$1 AND user_id=$2",
    [String(chatId), String(userId)]
  );
  return result.rows[0].count;
}

function parseTarget(ctx) {
  const msg = ctx.message || ctx.callbackQuery?.message;
  const replied = msg?.reply_to_message?.from;
  if (replied) return replied;

  const entities = msg?.entities || [];
  for (const entity of entities) {
    if (entity.type === "text_mention" && entity.user) return entity.user;
  }

  const parts = String(msg?.text || "").trim().split(/\s+/).slice(1);
  const id = parts.find(part => /^\d{5,}$/.test(part));
  if (id) return { id: Number(id), first_name: "A'zo" };

  const username = parts.find(part => /^@?[A-Za-z0-9_]{5,32}$/.test(part));
  if (username) return { username: username.replace(/^@/, "") };
  return null;
}

async function resolveTarget(ctx) {
  const target = parseTarget(ctx);
  if (!target) return null;
  if (target.id) return target;

  const result = await pool.query(
    `SELECT user_id,username,first_name FROM user_cache
     WHERE chat_id=$1 AND LOWER(username)=LOWER($2) LIMIT 1`,
    [String(ctx.chat.id), target.username]
  );
  if (!result.rows[0]) return null;
  return {
    id: Number(result.rows[0].user_id),
    username: result.rows[0].username,
    first_name: result.rows[0].first_name
  };
}

const helpText = `
<b>🛡 TENERO HELP BOT — BUYRUQLAR</b>

<b>Moderatsiya</b>
<code>.ban</code> — guruhdan bloklash
<code>.unban</code> — blokdan chiqarish
<code>.kick</code> — guruhdan chiqarish
<code>.warn</code> — ogohlantirish (3 ta = 10 soat mute)
<code>.unwarn</code> — oxirgi warnni olib tashlash
<code>.mute</code> — muddatsiz mute
<code>.mute 1m</code> — 1 minut mute
<code>.mute 1h</code> — 1 soat mute
<code>.unmute</code> — muteni bekor qilish
<code>.pin</code> / <code>.unpin</code> — xabarni qadash/olish
<code>.admin</code> — admin qilish
<code>.admin x7</code> — admin va maxsus teg
<code>.unadmin</code> — adminlikdan olish
<code>.del</code> — reply qilingan xabarni o'chirish
<code>.del flood</code> — sabab ko'rsatib o'chirish
<code>.info</code> — a'zo ma'lumoti

<b>Yordam</b>
<code>@admins yordam kerak</code> — guruh adminlari va ownerga xabar
<code>.admins</code> — adminlar haqida xabar

<b>Kalkulyator</b>
Guruhga <code>1+1</code>, <code>(20*5)/2</code>, <code>sqrt(144)</code> deb yozing.
Natijani xabaringizga reply qilib chiqaraman.

<i>Moderatsiya buyruqlarida nishon a'zoning xabariga reply qiling yoki avval guruhda yozgan @username/ID sini kiriting.</i>`;

function startKeyboard() {
  const buttons = [];
  if (BOTNAME) {
    buttons.push([Markup.button.url("➕ Guruhga qo'shish", `https://t.me/${BOTNAME}?startgroup=true`)]);
  }
  buttons.push([Markup.button.callback("📚 Buyruqlar", "show_help")]);
  buttons.push([
    Markup.button.url("📰 Yangiliklar", NEWS_URL),
    Markup.button.url("👨‍💻 Dasturchi", `https://t.me/${OWNERNAME}`)
  ]);
  return Markup.inlineKeyboard(buttons);
}

bot.start(async ctx => {
  if (ctx.chat.type !== "private") return;
  await saveUser(ctx);
  await ctx.reply(
    `👋 <b>Salom! Men TENERO HELP BOT — guruh nazoratchisiman.</b>\n\n` +
    `Meni guruhingizga qo'shing va administrator huquqlarini bering. ` +
    `Guruhingizni tartibli boshqarishga yordam beraman.\n\n` +
    `👑 Owner: @${esc(OWNERNAME)}\n\n👇 Tugmalardan foydalaning.`,
    { parse_mode: "HTML", ...startKeyboard() }
  );
});

bot.action("show_help", async ctx => {
  await ctx.answerCbQuery();
  await ctx.reply(helpText, { parse_mode: "HTML" });
});

bot.command("help", ctx => ctx.reply(helpText, { parse_mode: "HTML" }));
bot.command("commands", ctx => ctx.reply(helpText, { parse_mode: "HTML" }));

bot.on("my_chat_member", async ctx => {
  if (!chatIsGroup(ctx)) return;
  const update = ctx.update.my_chat_member;
  const status = update.new_chat_member.status;
  if (["member", "administrator"].includes(status)) {
    await saveGroup(ctx);
    if (status === "administrator") {
      await ctx.reply(
        "Assalomu alaykum! Men TENERO HELP BOT nazoratchisiman. " +
        "Kerakli admin huquqlarini bering — ishni boshlayman. /help"
      );
    }
  } else if (["left", "kicked"].includes(status)) {
    await pool.query("UPDATE groups_seen SET active=FALSE WHERE chat_id=$1", [String(ctx.chat.id)]);
  }
});

bot.on("chat_member", async ctx => {
  const update = ctx.update.chat_member;
  if (!update) return;
  const oldStatus = update.old_chat_member.status;
  const newStatus = update.new_chat_member.status;
  const user = update.new_chat_member.user || update.old_chat_member.user;
  if (!user || user.is_bot) return;
  const joined = ["left", "kicked"].includes(oldStatus) && ["member", "administrator", "restricted", "creator"].includes(newStatus);
  const left = !["left", "kicked"].includes(oldStatus) && ["left", "kicked"].includes(newStatus);
  if (joined) {
    await pool.query(
      `INSERT INTO joins(chat_id,user_id,joined_at) VALUES($1,$2,NOW())
       ON CONFLICT(chat_id,user_id) DO UPDATE SET joined_at=NOW()`,
      [String(ctx.chat.id), String(user.id)]
    );
  }
  if (joined || left) {
    await pool.query("INSERT INTO member_events(chat_id,user_id,event) VALUES($1,$2,$3)", [String(ctx.chat.id), String(user.id), joined ? "join" : "leave"]);
  }
  await cacheMember(ctx.chat.id, user);
});

async function muteUser(ctx, userId, durationSeconds = null) {
  const permissions = {
    can_send_messages: false,
    can_send_audios: false,
    can_send_documents: false,
    can_send_photos: false,
    can_send_videos: false,
    can_send_video_notes: false,
    can_send_voice_notes: false,
    can_send_polls: false,
    can_send_other_messages: false,
    can_add_web_page_previews: false
  };
  const options = { permissions };
  if (durationSeconds) options.until_date = Math.floor(Date.now() / 1000) + durationSeconds;
  await ctx.telegram.restrictChatMember(ctx.chat.id, userId, options);
}

async function unmuteUser(ctx, chatId, userId) {
  await ctx.telegram.restrictChatMember(chatId, userId, {
    permissions: {
      can_send_messages: true,
      can_send_audios: true,
      can_send_documents: true,
      can_send_photos: true,
      can_send_videos: true,
      can_send_video_notes: true,
      can_send_voice_notes: true,
      can_send_polls: true,
      can_send_other_messages: true,
      can_add_web_page_previews: true
    }
  });
}

async function moderation(ctx, command) {
  if (!chatIsGroup(ctx)) return;
  if (!(await requireAdmin(ctx))) return;

  const target = await resolveTarget(ctx);
  if (!target?.id) {
    return ctx.reply("⚠️ Nishon a'zoning xabariga reply qiling yoki avval guruhda yozgan @username/ID sini kiriting.");
  }

  const userId = Number(target.id);
  const display = mention(userId, target.first_name || target.username || "A'zo");
  const args = String(ctx.message.text || "").trim().split(/\s+/).slice(1);

  try {
    const targetMember = await ctx.telegram.getChatMember(ctx.chat.id, userId).catch(() => null);
    const callerMember = await ctx.telegram.getChatMember(ctx.chat.id, ctx.from.id).catch(() => null);
    if (targetMember && ["creator", "administrator"].includes(targetMember.status)) {
      if (callerMember?.status !== "creator") return ctx.reply("⛔ Admin yoki guruh egasiga bu amalni bajara olmaysiz.");
      if (targetMember.status === "creator") return ctx.reply("⛔ Guruh egasiga amal bajarib bo'lmaydi.");
    }
    if (userId === Number(ctx.botInfo.id)) return ctx.reply("⛔ Botning o'ziga bu amalni bajarib bo'lmaydi.");
    if (command === "ban") {
      await ctx.telegram.banChatMember(ctx.chat.id, userId);
      return ctx.reply(`${display} [<code>${userId}</code>] haydaldi.`, { parse_mode: "HTML", reply_markup: { inline_keyboard: [[{text:"↩️ Bekor qilish",callback_data:`unban_action:${ctx.chat.id}:${userId}`}]] } });
    }

    if (command === "kick") {
      await ctx.telegram.banChatMember(ctx.chat.id, userId);
      await ctx.telegram.unbanChatMember(ctx.chat.id, userId, { only_if_banned: true });
      return ctx.reply(`${display} [<code>${userId}</code>] guruhdan haydaldi.`, { parse_mode: "HTML" });
    }

    if (command === "unban") {
      await ctx.telegram.unbanChatMember(ctx.chat.id, userId, { only_if_banned: true });
      return ctx.reply(`✅ ${display} ban'dan chiqarildi.`, { parse_mode: "HTML" });
    }

    if (command === "mute") {
      let seconds = null;
      if (args[0]) {
        const match = args[0].match(/^(\d+)(m|h|d)$/i);
        if (!match || Number(match[1]) < 1) return ctx.reply("Vaqt formati: .mute 1m, .mute 1h yoki .mute 1d");
        seconds = Number(match[1]) * ({ m: 60, h: 3600, d: 86400 }[match[2].toLowerCase()]);
        if (seconds > 366 * 86400) return ctx.reply("Mute muddati juda uzun.");
      }
      await muteUser(ctx, userId, seconds);
      return ctx.reply(
        `${display} [<code>${userId}</code>] yoza olmaslik rejimiga tushdi 🔇\n\n~ Yana yozishi mumkin ✅`,
        {
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [[{ text: "↩️ Bekor qilish", callback_data: `unmute:${ctx.chat.id}:${userId}` }]] }
        }
      );
    }

    if (command === "unmute") {
      await unmuteUser(ctx, ctx.chat.id, userId);
      return ctx.reply(`${display} [<code>${userId}</code>] mute bekor qilindi ✅`, { parse_mode: "HTML" });
    }

    if (command === "warn") {
      await pool.query(
        "INSERT INTO warnings(chat_id,user_id,reason) VALUES($1,$2,$3)",
        [String(ctx.chat.id), String(userId), args.join(" ")]
      );
      const count = await countWarnings(ctx.chat.id, userId);
      if (count >= 3) {
        await muteUser(ctx, userId, 10 * 60);
        await pool.query("DELETE FROM warnings WHERE chat_id=$1 AND user_id=$2", [String(ctx.chat.id), String(userId)]);
        return ctx.reply(
          `${display} [<code>${userId}</code>] ogohlantirildi (3/3).\n🔇 10 daqiqaga mute qilindi. Hisob 0/3 dan boshlandi.`,
          { parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "↩️ Bekor qilish", callback_data: `warnreset:${ctx.chat.id}:${userId}` }]] } }
        );
      }
      return ctx.reply(
        `${display} [<code>${userId}</code>] ogohlantirildi (${count}/3).`,
        {
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [[{ text: "↩️ Bekor qilish", callback_data: `warnreset:${ctx.chat.id}:${userId}` }]] }
        }
      );
    }

    if (command === "unwarn") {
      const result = await pool.query(
        `DELETE FROM warnings WHERE id=(
           SELECT id FROM warnings WHERE chat_id=$1 AND user_id=$2
           ORDER BY id DESC LIMIT 1
         )`,
        [String(ctx.chat.id), String(userId)]
      );
      return ctx.reply(result.rowCount ? `✅ ${display} uchun oxirgi warn olib tashlandi.` : "Ogohlantirish topilmadi.", { parse_mode: "HTML" });
    }

    if (command === "admin" || command === "unadmin") {
      const botMember = await ctx.telegram.getChatMember(ctx.chat.id, ctx.botInfo.id);
      if (botMember.status !== "creator" && !botMember.can_promote_members) {
        return ctx.reply("⚠️ Botga administrator huquqidan tashqari «Boshqa adminlarni qo'shish» huquqini ham bering.");
      }
      const promote = command === "admin";
      await ctx.telegram.promoteChatMember(ctx.chat.id, userId, {
        can_manage_chat: promote,
        can_delete_messages: promote,
        can_manage_video_chats: promote,
        can_restrict_members: promote,
        can_promote_members: false,
        can_change_info: false,
        can_invite_users: promote,
        can_pin_messages: promote,
        can_manage_topics: promote
      });
      if (promote) {
        const title = args.join(" ").slice(0, 16);
        if (title) {
          try { await ctx.telegram.setChatAdministratorCustomTitle(ctx.chat.id, userId, title); }
          catch (error) { console.warn("Custom title:", error.message); }
        }
        return ctx.reply(`${display} [<code>${userId}</code>] 👮🏻‍♂️ Admin qilindi ✅`, {
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [[{ text: "↩️ Bekor qilish", callback_data: `unadmin:${ctx.chat.id}:${userId}` }]] }
        });
      }
      return ctx.reply(`✅ ${display} adminlikdan olindi.`, { parse_mode: "HTML" });
    }
  } catch (error) {
    console.error("Moderation error:", command, error);
    return ctx.reply("❌ Amal bajarilmadi. Bot huquqlari va nishon a'zoning adminlik darajasini tekshiring.");
  }
}

const commandAliases = {
  ".ban": "ban", "/ban": "ban",
  ".unban": "unban", "/unban": "unban",
  ".kick": "kick", "/kick": "kick",
  ".warn": "warn", "/warn": "warn",
  ".unwarn": "unwarn", "/unwarn": "unwarn",
  ".mute": "mute", "/mute": "mute",
  ".unmute": "unmute", "/unmute": "unmute",
  ".admin": "admin", "/admin": "admin",
  ".unadmin": "unadmin", "/unadmin": "unadmin"
};

bot.action(/^unmute:(-?\d+):(\d+)$/, async ctx => {
  const chatId = Number(ctx.match[1]);
  const userId = Number(ctx.match[2]);
  try {
    const caller = await ctx.telegram.getChatMember(chatId, ctx.from.id);
    if (!["creator", "administrator"].includes(caller.status)) {
      return ctx.answerCbQuery("Faqat adminlar.", { show_alert: true });
    }
    await unmuteUser(ctx, chatId, userId);
    const member = await ctx.telegram.getChatMember(chatId, userId).catch(() => null);
    const name = member?.user?.first_name || member?.user?.username || "A'zo";
    await ctx.editMessageText(`${mention(userId, name)} [<code>${userId}</code>] yoza olmaslik rejimiga tushdi 🔇\n\n~ Yana yozishi mumkin ✅`, { parse_mode: "HTML" });
    await ctx.answerCbQuery("Mute bekor qilindi");
  } catch (error) {
    console.error(error);
    await ctx.answerCbQuery("Xatolik: bot huquqlarini tekshiring.", { show_alert: true });
  }
});

bot.action(/^unadmin:(-?\d+):(\d+)$/, async ctx => {
  const chatId = Number(ctx.match[1]);
  const userId = Number(ctx.match[2]);
  try {
    const caller = await ctx.telegram.getChatMember(chatId, ctx.from.id);
    if (!["creator", "administrator"].includes(caller.status)) {
      return ctx.answerCbQuery("Faqat adminlar.", { show_alert: true });
    }
    const botMember = await ctx.telegram.getChatMember(chatId, ctx.botInfo.id);
    if (botMember.status !== "creator" && !botMember.can_promote_members) {
      return ctx.answerCbQuery("Botda admin boshqarish huquqi yo'q.", { show_alert: true });
    }
    await ctx.telegram.promoteChatMember(chatId, userId, {
      can_manage_chat: false, can_delete_messages: false,
      can_manage_video_chats: false, can_restrict_members: false,
      can_promote_members: false, can_change_info: false,
      can_invite_users: false, can_pin_messages: false,
      can_manage_topics: false
    });
    const member = await ctx.telegram.getChatMember(chatId, userId).catch(() => null);
    const name = member?.user?.first_name || member?.user?.username || "A'zo";
    await ctx.editMessageText(`${mention(userId, name)} [<code>${userId}</code>] endi 👮🏻‍♂️ Admin emas.`, { parse_mode: "HTML" });
    await ctx.answerCbQuery("Adminlik olindi");
  } catch (error) {
    console.error(error);
    await ctx.answerCbQuery("Amal bajarilmadi.", { show_alert: true });
  }
});

bot.action(/^warnreset:(-?\d+):(\d+)$/, async ctx => {
  const chatId = Number(ctx.match[1]);
  const userId = Number(ctx.match[2]);
  try {
    const caller = await ctx.telegram.getChatMember(chatId, ctx.from.id);
    if (!["creator", "administrator"].includes(caller.status)) {
      return ctx.answerCbQuery("Faqat adminlar.", { show_alert: true });
    }
    await pool.query("DELETE FROM warnings WHERE chat_id=$1 AND user_id=$2", [String(chatId), String(userId)]);
    const member = await ctx.telegram.getChatMember(chatId, userId).catch(() => null);
    const name = member?.user?.first_name || member?.user?.username || "A'zo";
    await ctx.editMessageText(`${mention(userId,name)} [<code>${userId}</code>] ogohlantirish bekor qilindi (0/3).`, {parse_mode:"HTML"});
    await ctx.answerCbQuery("Warn 0/3 qilindi");
  } catch (error) {
    console.error(error);
    await ctx.answerCbQuery("Xatolik yuz berdi.", { show_alert: true });
  }
});

bot.action(/^unban_action:(-?\d+):(\d+)$/, async ctx => {
  const chatId = Number(ctx.match[1]);
  const userId = Number(ctx.match[2]);
  try {
    const caller = await ctx.telegram.getChatMember(chatId, ctx.from.id);
    if (!["creator", "administrator"].includes(caller.status)) {
      return ctx.answerCbQuery("Faqat adminlar.", { show_alert: true });
    }
    await ctx.telegram.unbanChatMember(chatId, userId, { only_if_banned: true });
    const member = await ctx.telegram.getChatMember(chatId, userId).catch(() => null);
    const name = member?.user?.first_name || member?.user?.username || "A'zo";
    await ctx.editMessageText(`${mention(userId,name)} [<code>${userId}</code>] haydaldi.\n\n~ Foydalanuvchidan taqiq olindi ✅`, {parse_mode:"HTML"});
    await ctx.answerCbQuery("Taqiq olindi");
  } catch (error) {
    console.error(error);
    await ctx.answerCbQuery("Ban bekor qilinmadi. Bot huquqlarini tekshiring.", { show_alert: true });
  }
});


bot.on("message", async ctx => {
  try {
    await saveUser(ctx);

    if (ctx.chat.type === "private") {
      if (isOwner(ctx) && pendingBroadcast.get(OWNER) === "await_content") {
        pendingBroadcast.set(OWNER, { fromChat: ctx.chat.id, messageId: ctx.message.message_id });
        return ctx.reply("Reklama qayerga yuborilsin?", { reply_markup: { inline_keyboard: [
          [{text:"👥 Guruhlarga",callback_data:"broadcast_groups"}],
          [{text:"✉️ Shaxsiy chatlarga (LC)",callback_data:"broadcast_private"}],
          [{text:"❌ Bekor qilish",callback_data:"broadcast_cancel"}]
        ]}});
      }
      return;
    }

    if (!chatIsGroup(ctx)) return;
    await saveGroup(ctx);

    const msg = ctx.message;
    if (msg.from) await cacheMember(ctx.chat.id, msg.from);
    if (msg.reply_to_message?.from) await cacheMember(ctx.chat.id, msg.reply_to_message.from);

    const text = msg.text || msg.caption || "";
    const first = (text.trim().split(/\s+/)[0] || "").toLowerCase();

    if ([".help", "/help", ".commands", "/commands"].includes(first)) {
      return ctx.reply(helpText, { parse_mode: "HTML" });
    }

    if (first === ".admins" || first === "/admins") {
      return ctx.reply("📢 Guruh adminlari xabardor qilindi.");
    }

    if (first === ".game" || first === "/game") {
      if (!(await requireAdmin(ctx,false))) return;
      await beginSpeedGame(ctx.chat.id,"manual-"+Date.now());
      return ctx.reply("⚡ Tezlik o'yini boshlandi!");
    }

    if (first === ".pin" || first === "/pin") {
      if (!(await requireAdmin(ctx))) return;
      if (!msg.reply_to_message) return ctx.reply("📌 Qadash uchun xabarga reply qiling.");
      await ctx.telegram.pinChatMessage(ctx.chat.id, msg.reply_to_message.message_id);
      return ctx.reply("📌 Xabar qadaldi.");
    }

    if (first === ".unpin" || first === "/unpin") {
      if (!(await requireAdmin(ctx))) return;
      await ctx.telegram.unpinChatMessage(ctx.chat.id);
      return ctx.reply("📌 Qadalgan xabar olib tashlandi.");
    }

    if (first === ".del") {
      if (!(await requireAdmin(ctx))) return;
      if (!msg.reply_to_message) return ctx.reply("O'chirmoqchi bo'lgan xabarga reply qiling: .del");
      const reason = text.trim().split(/\s+/).slice(1).join(" ");
      const victim = msg.reply_to_message.from?.first_name || "foydalanuvchi";
      await ctx.telegram.deleteMessage(ctx.chat.id, msg.reply_to_message.message_id);
      await ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(() => {});
      if (reason) {
        await ctx.reply(`Hurmatli ${esc(victim)}, sizning xabaringiz o‘chirib tashlandi. Sababi: ${esc(reason)}.`, { parse_mode: "HTML" });
      }
      return;
    }

    if (first === "@admins" || text.toLowerCase().startsWith("@admins ")) {
      const detail = text.replace(/^@admins\s*/i, "").trim() || "Yordam kerak";
      const payload = `🆘 <b>Yordam so'rovi</b>\nGuruh: ${esc(ctx.chat.title)}\nKimdan: ${mention(ctx.from.id, ctx.from.first_name)}\n\n${esc(detail)}`;
      const admins = await ctx.getChatAdministrators().catch(() => []);
      let sent = 0;
      for (const item of admins) {
        if (item.user.is_bot) continue;
        try {
          await ctx.telegram.sendMessage(item.user.id, payload, { parse_mode: "HTML" });
          sent++;
        } catch {}
      }
      try {
        await ctx.telegram.sendMessage(OWNER, payload, { parse_mode: "HTML" });
        sent++;
      } catch {}
      return ctx.reply(sent ? "🆘 Yordam so'rovi adminlarga yuborildi." : "🆘 Adminlar va owner botga shaxsiy chatda /start bosishi kerak.");
    }

    if (first === ".info" || first === "/info") {
      const target = await resolveTarget(ctx);
      if (!target?.id) return ctx.reply("A'zoning xabariga reply qiling yoki ID yozing.");
      const member = await ctx.telegram.getChatMember(ctx.chat.id, target.id).catch(() => null);
      const warnings = await countWarnings(ctx.chat.id, target.id);
      const joined = await pool.query("SELECT joined_at FROM joins WHERE chat_id=$1 AND user_id=$2", [String(ctx.chat.id), String(target.id)]);
      const user = member?.user || target;
      const joinedAt = joined.rows[0]?.joined_at
        ? new Date(joined.rows[0].joined_at).toLocaleString("uz-UZ", { timeZone: "Asia/Tashkent", hour12: false })
        : "Bot kuzatuvi mavjud emas";
      return ctx.reply(
        `🆔 ID: <code>${target.id}</code> #id${target.id}\n` +
        `👱 Ism: ${esc(user.first_name || "Noma'lum")}\n` +
        `🌐 Username: ${user.username ? "@" + esc(user.username) : "yo'q"}\n` +
        `👀 Holat: ${esc(member?.status || "Noma'lum")}\n` +
        `❕ Ogohlantirish: ${warnings}/3\n` +
        `⤵️ Qo'shilish: ${esc(joinedAt)}`,
        {
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [
            [{ text: "⚠️ 1 ta ogohlantirish", callback_data: `infowarn:${ctx.chat.id}:${target.id}` }],
            [{ text: "🔇 Mute", callback_data: `infomute:${ctx.chat.id}:${target.id}` }],
            [{ text: "🚪 Guruhdan haydash", callback_data: `infokick:${ctx.chat.id}:${target.id}` }]
          ]}
        }
      );
    }

    if (commandAliases[first]) return moderation(ctx, commandAliases[first]);


    const round=activeGames.get(String(ctx.chat.id));
    if(round && msg.text && msg.from && !msg.from.is_bot && msg.text.trim().toLocaleUpperCase("uz-UZ")===round.word){
      activeGames.delete(String(ctx.chat.id));
      const ms=Date.now()-round.started;
      await pool.query("INSERT INTO speed_scores(chat_id,user_id,first_name,elapsed_ms) VALUES($1,$2,$3,$4)",[String(ctx.chat.id),String(msg.from.id),msg.from.first_name||"",ms]);
      const rank=await pool.query("SELECT COUNT(*)::int n FROM (SELECT user_id,MIN(elapsed_ms) best FROM speed_scores WHERE chat_id=$1 GROUP BY user_id) x WHERE best < $2",[String(ctx.chat.id),ms]);
      await ctx.telegram.setMessageReaction(ctx.chat.id,round.messageId,[{type:"emoji",emoji:"⚡"}]).catch(()=>{});
      return ctx.reply(`${mention(msg.from.id,msg.from.first_name)} birinchi topdi! 🏆\\n⚡ Tezligi: ${(ms/1000).toFixed(2)} sekund\\n📊 Guruh reytingida: ${rank.rows[0].n+1}-o'rin`,{parse_mode:"HTML",reply_to_message_id:msg.message_id});
    }
    // Calculator: arithmetic only, no assignment or access to variables/functions.
    if (msg.text && msg.text.length <= 100 &&
        /^[0-9+\-*/().,%^!×÷\s]+$/.test(msg.text.trim()) &&
        /[+\-*/×÷^%]/.test(msg.text)) {
      try {
        const result = evaluate(msg.text.replace(/×/g, "*").replace(/÷/g, "/"));
        if (typeof result === "number" && Number.isFinite(result) && Math.abs(result) < 1e15) {
          return ctx.reply(`🧮 Javob: <code>${Number(result.toPrecision(12))}</code>`, {
            parse_mode: "HTML",
            reply_to_message_id: msg.message_id
          });
        }
      } catch {}
    }
  } catch (error) {
    console.error("Message handler error:", error);
  }
});

async function infoAction(ctx, type) {
  const chatId = Number(ctx.match[1]);
  const userId = Number(ctx.match[2]);
  try {
    const caller = await ctx.telegram.getChatMember(chatId, ctx.from.id);
    if (!["creator", "administrator"].includes(caller.status)) {
      return ctx.answerCbQuery("Faqat adminlar.", { show_alert: true });
    }
    if (type === "warn") {
      await pool.query("INSERT INTO warnings(chat_id,user_id,reason) VALUES($1,$2,$3)", [String(chatId), String(userId), "Info tugmasi orqali"]);
      const count = await countWarnings(chatId, userId);
      if (count >= 3) await muteUser({ telegram: ctx.telegram, chat: { id: chatId } }, userId, 36000);
      await ctx.answerCbQuery(`Warn berildi (${count}/3)`);
    } else if (type === "mute") {
      await muteUser({ telegram: ctx.telegram, chat: { id: chatId } }, userId);
      await ctx.answerCbQuery("Mute qilindi");
    } else {
      await ctx.telegram.banChatMember(chatId, userId);
      await ctx.telegram.unbanChatMember(chatId, userId, { only_if_banned: true });
      await ctx.answerCbQuery("Guruhdan chiqarildi");
    }
  } catch (error) {
    console.error("Info action:", error);
    await ctx.answerCbQuery("Amal bajarilmadi.", { show_alert: true });
  }
}

bot.action(/^infowarn:(-?\d+):(\d+)$/, ctx => infoAction(ctx, "warn"));
bot.action(/^infomute:(-?\d+):(\d+)$/, ctx => infoAction(ctx, "mute"));
bot.action(/^infokick:(-?\d+):(\d+)$/, ctx => infoAction(ctx, "kick"));


async function adminStats() {
  const [u,priv,g,l,j,w,sc] = await Promise.all([
    pool.query("SELECT COUNT(*)::int n FROM users_seen"),
    pool.query("SELECT COUNT(*)::int n FROM users_seen WHERE private_started=TRUE"),
    pool.query("SELECT COUNT(*)::int n FROM groups_seen WHERE active=TRUE"),
    pool.query("SELECT COUNT(DISTINCT user_id)::int n FROM member_events WHERE event='leave'"),
    pool.query("SELECT COUNT(DISTINCT user_id)::int n FROM member_events WHERE event='join' AND created_at::date=CURRENT_DATE"),
    pool.query("SELECT COUNT(*)::int n FROM warnings"),
    pool.query("SELECT COUNT(*)::int n FROM speed_scores")
  ]);
  return `👑 <b>TENERO ADMIN PANEL</b>\n\n👤 Jami tanilgan odamlar: <b>${u.rows[0].n}</b>\n✉️ Botni shaxsiy chatda ochganlar: <b>${priv.rows[0].n}</b>\n🚪 Chiqib ketganlar: <b>${l.rows[0].n}</b>\n👥 Bot bor guruhlar: <b>${g.rows[0].n}</b>\n🆕 Bugun kirganlar: <b>${j.rows[0].n}</b>\n⚠️ Jami warnlar: <b>${w.rows[0].n}</b>\n⚡ O'yin javoblari: <b>${sc.rows[0].n}</b>`;
}
bot.command("admin", async ctx => {
  if (!isOwner(ctx)) return;
  return ctx.reply(await adminStats(), {parse_mode:"HTML",reply_markup:{inline_keyboard:[
    [{text:"📊 Statistikani yangilash",callback_data:"admin_stats"}],
    [{text:"📣 Reklama yuborish",callback_data:"broadcast_start"}],
    [{text:"🏆 Tezlik reytingi",callback_data:"admin_top"}]
  ]}});
});
bot.action("admin_stats", async ctx => {
  if (!isOwner(ctx)) return ctx.answerCbQuery("Owner uchun.");
  await ctx.answerCbQuery();
  return ctx.reply(await adminStats(),{parse_mode:"HTML"});
});
bot.action("admin_top", async ctx => {
  if (!isOwner(ctx)) return ctx.answerCbQuery("Owner uchun.");
  const r=await pool.query("SELECT first_name,MIN(elapsed_ms) best,COUNT(*) n FROM speed_scores GROUP BY user_id,first_name ORDER BY best LIMIT 10");
  await ctx.answerCbQuery();
  return ctx.reply("🏆 <b>Tezlik reytingi</b>\n"+(r.rows.map((x,i)=>`${i+1}. ${esc(x.first_name||"A'zo")} — ${(x.best/1000).toFixed(2)} s`).join("\n")||"Hali natija yo'q."),{parse_mode:"HTML"});
});
bot.action("broadcast_start", async ctx => {
  if (!isOwner(ctx)) return ctx.answerCbQuery("Owner uchun.");
  pendingBroadcast.set(OWNER,"await_content");
  await ctx.answerCbQuery();
  return ctx.reply("📣 Reklama xabarini yuboring (matn, rasm, video, dumaloq video, GIF, sticker, voice, audio yoki fayl). Keyin qayerga yuborishni tanlaysiz.");
});

async function sendBroadcast(ctx, mode) {
  const item=pendingBroadcast.get(OWNER);
  if (!item || typeof item!=="object") return ctx.answerCbQuery("Avval reklama xabarini yuboring.",{show_alert:true});
  pendingBroadcast.delete(OWNER);
  let ids=[];
  if(mode==="groups"){
    const r=await pool.query("SELECT chat_id FROM groups_seen WHERE active=TRUE"); ids=r.rows.map(x=>x.chat_id);
  } else if(mode==="private") {
    const r=await pool.query("SELECT user_id FROM users_seen WHERE private_started=TRUE");
    ids=r.rows.map(x=>x.user_id);
  }
  await ctx.answerCbQuery("Tarqatish boshlandi");
  let sent=0,failed=0;
  for(const id of ids){try{await ctx.telegram.copyMessage(id,item.fromChat,item.messageId);sent++;}catch{failed++;} await new Promise(r=>setTimeout(r,35));}
  return ctx.reply(`📣 Tarqatish tugadi\\n🎯 ${mode==="groups"?"Guruhlar":"Shaxsiy chatlar (LC)"}\\n✅ ${sent}\\n❌ ${failed}`);
}
bot.action("broadcast_groups",ctx=>isOwner(ctx)?sendBroadcast(ctx,"groups"):ctx.answerCbQuery("Owner uchun."));
bot.action("broadcast_private",ctx=>isOwner(ctx)?sendBroadcast(ctx,"private"):ctx.answerCbQuery("Owner uchun."));
bot.action("broadcast_cancel",async ctx=>{if(!isOwner(ctx))return ctx.answerCbQuery("Owner uchun.");pendingBroadcast.delete(OWNER);await ctx.answerCbQuery("Bekor qilindi");return ctx.editMessageText("❎ Reklama bekor qilindi.");});



const SPEED_WORDS=["ASTANA","SAMARQAND","TOSHKENT","BUXORO","XIVA","NAVOIY","ANDIJON","FARGONA","NAMANGAN","QARSHI","TERMIZ","JIZZAX","GULISTON","NUKUS","URGANCH","KITOB","DAFTAR","QALAM","DERAZA","OSMON","YULDUZ","BULUT","DARYO","TOG","BAHOR","QISH","YOZ","KUZ","ANOR","OLMA","SHAFTOLI","GILOS","UZUM","QOVUN","TARVUZ","CHIROQ","TELEFON","KOMPYUTER","DASTURCHI","DIZAYN","VELOSIPED","SAMOLYOT","MASHINA","DO'STLIK","MEHR"];
async function speedImage(word){
 const safe=word.replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
 const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="650"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#101827"/><stop offset="1" stop-color="#254b75"/></linearGradient></defs><rect width="1000" height="650" rx="45" fill="url(#g)"/><circle cx="500" cy="300" r="220" fill="#fff" opacity=".07"/><text x="500" y="350" text-anchor="middle" font-family="Arial" font-size="105" font-weight="bold" letter-spacing="12" fill="white">${safe}</text><text x="500" y="565" text-anchor="middle" font-family="Arial" font-size="34" fill="#dbeafe">⚡ TEZLIK SINOVI</text></svg>`;
 return sharp(Buffer.from(svg)).png().toBuffer();
}
async function beginSpeedGame(chatId,slot){
 const day=new Date().toLocaleDateString("en-CA",{timeZone:"Asia/Tashkent"});
 const q=await pool.query("SELECT 1 FROM game_daily WHERE chat_id=$1 AND game_date=$2 AND slot=$3",[String(chatId),day,slot]);
 if(q.rowCount)return;
 const word=SPEED_WORDS[Math.floor(Math.random()*SPEED_WORDS.length)];
 const photo=await speedImage(word);
 const sent=await bot.telegram.sendPhoto(chatId,{source:photo},{has_spoiler:true,caption:"🧠 Rasmni oching va undagi so'zni guruhga birinchi bo'lib yozing!\n\n⏳ 10 daqiqa vaqt. Tez yozgan g'olib bo'ladi."});
 activeGames.set(String(chatId),{word,started:Date.now(),messageId:sent.message_id});
 await pool.query("INSERT INTO game_daily(chat_id,game_date,slot) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[String(chatId),day,slot]);
 setTimeout(()=>{const g=activeGames.get(String(chatId));if(g&&g.messageId===sent.message_id)activeGames.delete(String(chatId));},600000);
}
async function speedScheduler(){
 const now=new Date(new Date().toLocaleString("en-US",{timeZone:"Asia/Tashkent"}));
 if(now.getMinutes()!==0 || ![10,15,20].includes(now.getHours()))return;
 const slot=String(now.getHours())+":00";
 const groups=await pool.query("SELECT chat_id FROM groups_seen WHERE active=TRUE");
 for(const g of groups.rows){try{await beginSpeedGame(g.chat_id,slot);}catch(e){console.error("game send",e.message);}}
}
setInterval(()=>speedScheduler().catch(e=>console.error("scheduler",e)),60000);

bot.catch((error, ctx) => {
  console.error("Telegraf error:", error, "update:", ctx?.update?.update_id);
});

const PORT = Number(process.env.PORT || 3000);
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("TENERO HELP BOT ONLINE ✅");
});
server.listen(PORT, "0.0.0.0", () => console.log("HTTP server listening on", PORT));

(async () => {
  try {
    await dbInit();
    await bot.launch({ allowedUpdates: ["message", "callback_query", "chat_member", "my_chat_member"] });
    console.log("TENERO HELP BOT started successfully");
  } catch (error) {
    console.error("STARTUP ERROR:", error);
    process.exit(1);
  }
})();

process.once("SIGINT", () => {
  bot.stop("SIGINT");
  server.close();
  pool.end();
});
process.once("SIGTERM", () => {
  bot.stop("SIGTERM");
  server.close();
  pool.end();
});
