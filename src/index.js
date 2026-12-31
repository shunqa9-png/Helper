require("dotenv").config();

const http = require("node:http");
const { Telegraf, Markup } = require("telegraf");
const { Pool } = require("pg");
const { evaluate } = require("mathjs");

const REQUIRED = ["BOT_TOKEN", "OWNER_ID", "DATABASE_URL"];

for (const key of REQUIRED) {
  if (!process.env[key]) {
    throw new Error("Missing environment variable: " + key);
  }
}

const bot = new Telegraf(process.env.BOT_TOKEN);
const OWNER = String(process.env.OWNER_ID);
const OWNERNAME = (process.env.OWNER_USERNAME || "x7fan").replace(/^@/, "");
const BOTNAME = (process.env.BOT_USERNAME || "").replace(/^@/, "");
const NEWS_URL = process.env.NEWS_URL || "https://t.me/itfoq_market";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === "false"
    ? false
    : { rejectUnauthorized: false },
  connectionTimeoutMillis: 15000,
  idleTimeoutMillis: 30000
});

const pendingBroadcast = new Set();

const esc = value =>
  String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[ch]));

const mention = (id, name) =>
  `<a href="tg://user?id=${Number(id)}">${esc(name || "A'zo")}</a>`;

const isOwner = ctx => String(ctx.from?.id) === OWNER;

const chatIsGroup = ctx =>
  ["group", "supergroup"].includes(ctx.chat?.type);

async function dbInit() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users_seen (
      user_id TEXT PRIMARY KEY,
      username TEXT,
      first_name TEXT,
      seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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

    ALTER TABLE users_seen
      ADD COLUMN IF NOT EXISTS seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    ALTER TABLE groups_seen
      ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;

    ALTER TABLE groups_seen
      ADD COLUMN IF NOT EXISTS added_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    ALTER TABLE warnings
      ADD COLUMN IF NOT EXISTS reason TEXT DEFAULT '';

    ALTER TABLE warnings
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    ALTER TABLE joins
      ADD COLUMN IF NOT EXISTS joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  `);
}

async function saveUser(ctx) {
  if (!ctx.from) return;

  await pool.query(
    `INSERT INTO users_seen(user_id, username, first_name, seen_at)
     VALUES($1,$2,$3,NOW())
     ON CONFLICT(user_id) DO UPDATE SET
       username=EXCLUDED.username,
       first_name=EXCLUDED.first_name,
       seen_at=NOW()`,
    [
      String(ctx.from.id),
      ctx.from.username || null,
      ctx.from.first_name || ""
    ]
  );
}

async function saveGroup(ctx) {
  if (!chatIsGroup(ctx)) return;

  await pool.query(
    `INSERT INTO groups_seen(chat_id,title,active)
     VALUES($1,$2,TRUE)
     ON CONFLICT(chat_id) DO UPDATE SET
       title=EXCLUDED.title,
       active=TRUE`,
    [
      String(ctx.chat.id),
      ctx.chat.title || "Guruh"
    ]
  );
}

async function cacheMember(chatId, user) {
  if (!user?.id) return;

  await pool.query(
    `INSERT INTO user_cache(chat_id,user_id,username,first_name)
     VALUES($1,$2,$3,$4)
     ON CONFLICT(chat_id,user_id) DO UPDATE SET
       username=EXCLUDED.username,
       first_name=EXCLUDED.first_name`,
    [
      String(chatId),
      String(user.id),
      user.username || null,
      user.first_name || ""
    ]
  );
}

async function isGroupAdmin(ctx, userId = ctx.from?.id) {
  if (String(userId) === OWNER) return true;

  try {
    const member = await ctx.telegram.getChatMember(
      ctx.chat.id,
      userId
    );

    return ["creator", "administrator"].includes(member.status);
  } catch {
    return false;
  }
}

async function botIsAdmin(ctx) {
  try {
    const member = await ctx.telegram.getChatMember(
      ctx.chat.id,
      ctx.botInfo.id
    );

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
    await ctx.reply(
      "⚠️ Botni administrator qiling va kerakli huquqlarni bering."
    );
    return false;
  }

  return true;
}

async function countWarnings(chatId, userId) {
  const result = await pool.query(
    `SELECT COUNT(*)::int AS count
     FROM warnings
     WHERE chat_id=$1 AND user_id=$2`,
    [String(chatId), String(userId)]
  );

  return Math.min(result.rows[0].count, 3);
}

function parseTarget(ctx) {
  const msg = ctx.message || ctx.callbackQuery?.message;
  const replied = msg?.reply_to_message?.from;

  if (replied) return replied;

  const entities = msg?.entities || [];

  for (const entity of entities) {
    if (entity.type === "text_mention" && entity.user) {
      return entity.user;
    }
  }

  const parts = String(msg?.text || "")
    .trim()
    .split(/\s+/)
    .slice(1);

  const id = parts.find(part => /^\d{5,}$/.test(part));

  if (id) {
    return {
      id: Number(id),
      first_name: "A'zo"
    };
  }

  const username = parts.find(part =>
    /^@?[A-Za-z0-9_]{5,32}$/.test(part)
  );

  if (username) {
    return {
      username: username.replace(/^@/, "")
    };
  }

  return null;
}

async function resolveTarget(ctx) {
  const target = parseTarget(ctx);

  if (!target) return null;
  if (target.id) return target;

  const result = await pool.query(
    `SELECT user_id,username,first_name
     FROM user_cache
     WHERE chat_id=$1
       AND LOWER(username)=LOWER($2)
     LIMIT 1`,
    [
      String(ctx.chat.id),
      target.username
    ]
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

<code>@admins yordam kerak</code> — adminlar va ownerga xabar
<code>.admins</code> — adminlar haqida xabar

<b>Kalkulyator</b>

<code>1+1</code>
<code>(20*5)/2</code>
<code>sqrt(144)</code>

<i>Moderatsiya buyruqlarida nishon a'zoning xabariga reply qiling yoki avval guruhda yozgan @username/ID sini kiriting.</i>
`;

function startKeyboard() {
  const buttons = [];

  if (BOTNAME) {
    buttons.push([
      Markup.button.url(
        "➕ Guruhga qo'shish",
        `https://t.me/${BOTNAME}?startgroup=true`
      )
    ]);
  }

  buttons.push([
    Markup.button.callback("📚 Buyruqlar", "show_help")
  ]);

  buttons.push([
    Markup.button.url("📰 Yangiliklar", NEWS_URL),
    Markup.button.url(
      "👨‍💻 Dasturchi",
      `https://t.me/${OWNERNAME}`
    )
  ]);

  return Markup.inlineKeyboard(buttons);
}

bot.start(async ctx => {
  if (chatIsGroup(ctx)) return;

  await saveUser(ctx);

  await ctx.reply(
    `👋 <b>Salom! Men TENERO HELP BOT — guruh nazoratchisiman.</b>\n\n` +
    `Meni guruhingizga qo'shing va administrator huquqlarini bering. ` +
    `Guruhingizni tartibli boshqarishga yordam beraman.\n\n` +
    `👑 Owner: @${esc(OWNERNAME)}\n\n👇 Tugmalardan foydalaning.`,
    {
      parse_mode: "HTML",
      ...startKeyboard()
    }
  );
});

bot.action("show_help", async ctx => {
  await ctx.answerCbQuery();
  await ctx.reply(helpText, { parse_mode: "HTML" });
});

bot.command("help", ctx =>
  ctx.reply(helpText, { parse_mode: "HTML" })
);

bot.command("commands", ctx =>
  ctx.reply(helpText, { parse_mode: "HTML" })
);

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
    await pool.query(
      "UPDATE groups_seen SET active=FALSE WHERE chat_id=$1",
      [String(ctx.chat.id)]
    );
  }
});

bot.on("chat_member", async ctx => {
  const update = ctx.update.chat_member;

  if (!update) return;

  const oldStatus = update.old_chat_member.status;
  const newStatus = update.new_chat_member.status;

  if (
    ["left", "kicked"].includes(oldStatus) &&
    ["member", "administrator", "restricted"].includes(newStatus)
  ) {
    await pool.query(
      `INSERT INTO joins(chat_id,user_id,joined_at)
       VALUES($1,$2,NOW())
       ON CONFLICT(chat_id,user_id)
       DO UPDATE SET joined_at=NOW()`,
      [
        String(ctx.chat.id),
        String(update.new_chat_member.user.id)
      ]
    );
  }

  await cacheMember(
    ctx.chat.id,
    update.new_chat_member.user
  );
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

  if (durationSeconds) {
    options.until_date =
      Math.floor(Date.now() / 1000) + durationSeconds;
  }

  await ctx.telegram.restrictChatMember(
    ctx.chat.id,
    userId,
    options
  );
}

async function unmuteUser(ctx, chatId, userId) {
  await ctx.telegram.restrictChatMember(
    chatId,
    userId,
    {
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
    }
  );
}

async function moderation(ctx, command) {
  if (!chatIsGroup(ctx)) return;

  if (!(await requireAdmin(ctx))) return;

  const target = await resolveTarget(ctx);

  if (!target?.id) {
    return ctx.reply(
      "⚠️ Nishon a'zoning xabariga reply qiling yoki avval guruhda yozgan @username/ID sini kiriting."
    );
  }

  const userId = Number(target.id);

  const display = mention(
    userId,
    target.first_name || target.username || "A'zo"
  );

  const args = String(ctx.message.text || "")
    .trim()
    .split(/\s+/)
    .slice(1);

  try {
    // BAN
    if (command === "ban") {
      await ctx.telegram.banChatMember(
        ctx.chat.id,
        userId
      );

      return ctx.reply(
        `${display} [<code>${userId}</code>] haydaldi.`,
        {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [[
              {
                text: "↩️ Bekor qilish",
                callback_data:
                  `unban_action:${ctx.chat.id}:${userId}`
              }
            ]]
          }
        }
      );
    }

    // KICK
    if (command === "kick") {
      await ctx.telegram.banChatMember(
        ctx.chat.id,
        userId
      );

      await ctx.telegram.unbanChatMember(
        ctx.chat.id,
        userId,
        { only_if_banned: true }
      );

      return ctx.reply(
        `${display} [<code>${userId}</code>] guruhdan haydaldi.`,
        {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [[
              {
                text: "↩️ Bekor qilish",
                callback_data:
                  `unkick_action:${ctx.chat.id}:${userId}`
              }
            ]]
          }
        }
      );
    }

    // UNBAN
    if (command === "unban") {
      await ctx.telegram.unbanChatMember(
        ctx.chat.id,
        userId,
        { only_if_banned: true }
      );

      return ctx.reply(
        `✅ ${display} ban'dan chiqarildi.`,
        { parse_mode: "HTML" }
      );
    }

    // MUTE
    if (command === "mute") {
      let seconds = null;

      if (args[0]) {
        const match = args[0].match(/^(\d+)(m|h|d)$/i);

        if (!match || Number(match[1]) < 1) {
          return ctx.reply(
            "Vaqt formati: .mute 1m, .mute 1h yoki .mute 1d"
          );
        }

        seconds =
          Number(match[1]) *
          ({
            m: 60,
            h: 3600,
            d: 86400
          }[match[2].toLowerCase()]);

        if (seconds > 366 * 86400) {
          return ctx.reply("Mute muddati juda uzun.");
        }
      }

      await muteUser(ctx, userId, seconds);

      return ctx.reply(
        `${display} [<code>${userId}</code>] yoza olmaslik rejimiga tushdi 🔇`,
        {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [[
              {
                text: "↩️ Bekor qilish",
                callback_data:
                  `unmute:${ctx.chat.id}:${userId}`
              }
            ]]
          }
        }
      );
    }

    // UNMUTE
    if (command === "unmute") {
      await unmuteUser(ctx, ctx.chat.id, userId);

      return ctx.reply(
        `${display} [<code>${userId}</code>] yana yozishi mumkin ✅`,
        { parse_mode: "HTML" }
      );
    }

    // WARN
    if (command === "warn") {
      const before = await countWarnings(
        ctx.chat.id,
        userId
      );

      if (before >= 3) {
        return ctx.reply(
          `${display} uchun ogohlantirish chegarasi 3/3 ga yetgan. Avval .unwarn qiling.`,
          { parse_mode: "HTML" }
        );
      }

      await pool.query(
        `INSERT INTO warnings(chat_id,user_id,reason)
         VALUES($1,$2,$3)`,
        [
          String(ctx.chat.id),
          String(userId),
          args.join(" ")
        ]
      );

      const count = await countWarnings(
        ctx.chat.id,
        userId
      );

      if (count === 3) {
        await muteUser(ctx, userId, 10 * 60 * 60);
      }

      return ctx.reply(
        `${display} [<code>${userId}</code>] ogohlantirildi (${count}/3).`,
        {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [[
              {
                text: "➕ +1",
                callback_data:
                  `warnplus:${ctx.chat.id}:${userId}`
              },
              {
                text: "↩️ Bekor qilish",
                callback_data:
                  `warnundo:${ctx.chat.id}:${userId}`
              }
            ]]
          }
        }
      );
    }

    // UNWARN
    if (command === "unwarn") {
      const result = await pool.query(
        `DELETE FROM warnings
         WHERE id=(
           SELECT id
           FROM warnings
           WHERE chat_id=$1 AND user_id=$2
           ORDER BY id DESC
           LIMIT 1
         )`,
        [
          String(ctx.chat.id),
          String(userId)
        ]
      );

      return ctx.reply(
        result.rowCount
          ? `✅ ${display} uchun oxirgi warn olib tashlandi.`
          : "Ogohlantirish topilmadi.",
        { parse_mode: "HTML" }
      );
    }

    // ADMIN / UNADMIN
    if (command === "admin" || command === "unadmin") {
      const botMember = await ctx.telegram.getChatMember(
        ctx.chat.id,
        ctx.botInfo.id
      );

      if (
        botMember.status !== "creator" &&
        !botMember.can_promote_members
      ) {
        return ctx.reply(
          "⚠️ Botga «Boshqa adminlarni qo'shish» huquqini bering."
        );
      }

      const promote = command === "admin";

      await ctx.telegram.promoteChatMember(
        ctx.chat.id,
        userId,
        {
          can_manage_chat: promote,
          can_delete_messages: promote,
          can_manage_video_chats: promote,
          can_restrict_members: promote,
          can_promote_members: false,
          can_change_info: false,
          can_invite_users: promote,
          can_pin_messages: promote,
          can_manage_topics: promote
        }
      );

      if (promote) {
        const title = args.join(" ").slice(0, 16);

        if (title) {
          try {
            await ctx.telegram.setChatAdministratorCustomTitle(
              ctx.chat.id,
              userId,
              title
            );
          } catch (error) {
            console.warn("Custom title:", error.message);
          }
        }

        return ctx.reply(
          `${display} [<code>${userId}</code>] 👮🏻‍♂️ Admin qilindi ✅`,
          {
            parse_mode: "HTML",
            reply_markup: {
              inline_keyboard: [[
                {
                  text: "🔐 Ruxsatnomalar",
                  callback_data:
                    `adminperms:${ctx.chat.id}:${userId}`
                },
                {
                  text: "↩️ Bekor qilish",
                  callback_data:
                    `unadmin:${ctx.chat.id}:${userId}`
                }
              ]]
            }
          }
        );
      }

      return ctx.reply(
        `✅ ${display} adminlikdan olindi.`,
        { parse_mode: "HTML" }
      );
    }

  } catch (error) {
    console.error("Moderation error:", command, error);

    return ctx.reply(
      "❌ Amal bajarilmadi. Bot huquqlari va nishon a'zoning adminlik darajasini tekshiring."
    );
  }
}

const commandAliases = {
  ".ban": "ban",
  "/ban": "ban",

  ".unban": "unban",
  "/unban": "unban",

  ".kick": "kick",
  "/kick": "kick",

  ".warn": "warn",
  "/warn": "warn",

  ".unwarn": "unwarn",
  "/unwarn": "unwarn",

  ".mute": "mute",
  "/mute": "mute",

  ".unmute": "unmute",
  "/unmute": "unmute",

  ".admin": "admin",
  "/admin": "admin",

  ".unadmin": "unadmin",
  "/unadmin": "unadmin"
};

// BAN BEKOR QILISH
bot.action(
  /^unban_action:(-?\d+):(\d+)$/,
  async ctx => {
    const chatId = Number(ctx.match[1]);
    const userId = Number(ctx.match[2]);

    try {
      const caller = await ctx.telegram.getChatMember(
        chatId,
        ctx.from.id
      );

      if (
        !["creator", "administrator"].includes(caller.status)
      ) {
        return ctx.answerCbQuery(
          "Faqat adminlar.",
          { show_alert: true }
        );
      }

      await ctx.telegram.unbanChatMember(
        chatId,
        userId,
        { only_if_banned: true }
      );

      await ctx.editMessageText(
        "↩️ Ban bekor qilindi. Foydalanuvchidan taqiq olindi ✅"
      );

      return ctx.answerCbQuery("Ban bekor qilindi");

    } catch (error) {
      console.error(error);

      return ctx.answerCbQuery(
        "Bekor qilib bo'lmadi.",
        { show_alert: true }
      );
    }
  }
);

// KICK BEKOR QILISH
bot.action(
  /^unkick_action:(-?\d+):(\d+)$/,
  async ctx => {
    try {
      await ctx.answerCbQuery(
        "Kick — foydalanuvchi qayta qo'shilishi mumkin."
      );
    } catch {}
  }
);

// WARN BEKOR QILISH
bot.action(
  /^warnundo:(-?\d+):(\d+)$/,
  async ctx => {
    const chatId = Number(ctx.match[1]);
    const userId = Number(ctx.match[2]);

    try {
      const caller = await ctx.telegram.getChatMember(
        chatId,
        ctx.from.id
      );

      if (
        !["creator", "administrator"].includes(caller.status)
      ) {
        return ctx.answerCbQuery(
          "Faqat adminlar.",
          { show_alert: true }
        );
      }

      const removed = await pool.query(
        `DELETE FROM warnings
         WHERE id=(
           SELECT id
           FROM warnings
           WHERE chat_id=$1 AND user_id=$2
           ORDER BY id DESC
           LIMIT 1
         )`,
        [
          String(chatId),
          String(userId)
        ]
      );

      const count = await countWarnings(
        chatId,
        userId
      );

      await ctx.editMessageText(
        removed.rowCount
          ? `↩️ Ogohlantirish bekor qilindi (${count}/3).`
          : "Ogohlantirish topilmadi."
      );

      return ctx.answerCbQuery(
        removed.rowCount
          ? "Warn bekor qilindi"
          : "Warn yo'q"
      );

    } catch (error) {
      console.error(error);

      return ctx.answerCbQuery(
        "Bekor qilib bo'lmadi.",
        { show_alert: true }
      );
    }
  }
);

// ADMIN RUXSATNOMALARI
bot.action(
  /^adminperms:(-?\d+):(\d+)$/,
  async ctx => {
    const chatId = Number(ctx.match[1]);
    const userId = Number(ctx.match[2]);

    try {
      const caller = await ctx.telegram.getChatMember(
        chatId,
        ctx.from.id
      );

      if (
        !["creator", "administrator"].includes(caller.status) &&
        !isOwner(ctx)
      ) {
        return ctx.answerCbQuery(
          "Faqat adminlar.",
          { show_alert: true }
        );
      }

      const member = await ctx.telegram.getChatMember(
        chatId,
        userId
      );

      if (member.status !== "administrator") {
        return ctx.answerCbQuery(
          "Bu foydalanuvchi admin emas.",
          { show_alert: true }
        );
      }

      const p = member;
      const yes = value => value ? "✅" : "❌";

      const report =
        `🔐 <b>Admin ruxsatnomalari</b>\n\n` +
        `${yes(p.can_delete_messages)} Xabarlarni o'chirish\n` +
        `${yes(p.can_restrict_members)} Foydalanuvchilarni cheklash\n` +
        `${yes(p.can_invite_users)} A'zo qo'shish\n` +
        `${yes(p.can_pin_messages)} Xabarlarni qadash\n` +
        `${yes(p.can_manage_chat)} Guruh ma'lumotlarini boshqarish\n` +
        `${yes(p.can_change_info)} Guruh ma'lumotlarini o'zgartirish\n` +
        `${yes(p.can_promote_members)} Yangi admin qo'shish\n` +
        `${yes(p.is_anonymous)} Anonim admin`;

      await ctx.answerCbQuery();

      return ctx.reply(
        report,
        { parse_mode: "HTML" }
      );

    } catch (error) {
      console.error(error);

      return ctx.answerCbQuery(
        "Ruxsatnomalarni olib bo'lmadi.",
        { show_alert: true }
      );
    }
  }
);

// MUTE BEKOR QILISH
bot.action(
  /^unmute:(-?\d+):(\d+)$/,
  async ctx => {
    const chatId = Number(ctx.match[1]);
    const userId = Number(ctx.match[2]);

    try {
      const caller = await ctx.telegram.getChatMember(
        chatId,
        ctx.from.id
      );

      if (
        !["creator", "administrator"].includes(caller.status) &&
        !isOwner(ctx)
      ) {
        return ctx.answerCbQuery(
          "Faqat adminlar.",
          { show_alert: true }
        );
      }

      await unmuteUser(ctx, chatId, userId);

      await ctx.editMessageText(
        "↩️ Mute bekor qilindi."
      );

      await ctx.answerCbQuery(
        "Mute bekor qilindi"
      );

    } catch (error) {
      console.error(error);

      await ctx.answerCbQuery(
        "Xatolik: bot huquqlarini tekshiring.",
        { show_alert: true }
      );
    }
  }
);

// ADMINLIKNI BEKOR QILISH
bot.action(
  /^unadmin:(-?\d+):(\d+)$/,
  async ctx => {
    const chatId = Number(ctx.match[1]);
    const userId = Number(ctx.match[2]);

    try {
      const caller = await ctx.telegram.getChatMember(
        chatId,
        ctx.from.id
      );

      if (
        !["creator", "administrator"].includes(caller.status) &&
        !isOwner(ctx)
      ) {
        return ctx.answerCbQuery(
          "Faqat adminlar.",
          { show_alert: true }
        );
      }

      const botMember = await ctx.telegram.getChatMember(
        chatId,
        ctx.botInfo.id
      );

      if (
        botMember.status !== "creator" &&
        !botMember.can_promote_members
      ) {
        return ctx.answerCbQuery(
          "Botda admin boshqarish huquqi yo'q.",
          { show_alert: true }
        );
      }

      await ctx.telegram.promoteChatMember(
        chatId,
        userId,
        {
          can_manage_chat: false,
          can_delete_messages: false,
          can_manage_video_chats: false,
          can_restrict_members: false,
          can_promote_members: false,
          can_change_info: false,
          can_invite_users: false,
          can_pin_messages: false,
          can_manage_topics: false
        }
      );

      await ctx.editMessageText(
        "↩️ Adminlik bekor qilindi."
      );

      await ctx.answerCbQuery(
        "Adminlik olindi"
      );

    } catch (error) {
      console.error(error);

      await ctx.answerCbQuery(
        "Amal bajarilmadi.",
        { show_alert: true }
      );
    }
  }
);

// WARN +1
bot.action(
  /^warnplus:(-?\d+):(\d+)$/,
  async ctx => {
    const chatId = Number(ctx.match[1]);
    const userId = Number(ctx.match[2]);

    try {
      const caller = await ctx.telegram.getChatMember(
        chatId,
        ctx.from.id
      );

      if (
        !["creator", "administrator"].includes(caller.status) &&
        !isOwner(ctx)
      ) {
        return ctx.answerCbQuery(
          "Faqat adminlar.",
          { show_alert: true }
        );
      }

      const before = await countWarnings(
        chatId,
        userId
      );

      if (before >= 3) {
        return ctx.answerCbQuery(
          "Warn chegarasi 3/3 ga yetgan.",
          { show_alert: true }
        );
      }

      await pool.query(
        `INSERT INTO warnings(chat_id,user_id,reason)
         VALUES($1,$2,$3)`,
        [
          String(chatId),
          String(userId),
          "Qo'shimcha ogohlantirish"
        ]
      );

      const count = await countWarnings(
        chatId,
        userId
      );

      if (count === 3) {
        await muteUser(
          {
            telegram: ctx.telegram,
            chat: { id: chatId }
          },
          userId,
          10 * 3600
        );
      }

      await ctx.editMessageText(
        `⚠️ Ogohlantirildi (${count}/3).` +
        (count === 3 ? " 🔇 10 soatga mute qilindi." : "")
      );

      await ctx.answerCbQuery(
        "Warn qo'shildi"
      );

    } catch (error) {
      console.error(error);

      await ctx.answerCbQuery(
        "Xatolik yuz berdi.",
        { show_alert: true }
      );
    }
  }
);

// ASOSIY MESSAGE HANDLER
bot.on("message", async ctx => {
  try {
    await saveUser(ctx);

    // SHAXSIY CHAT
    if (ctx.chat.type === "private") {
      const privateText = String(
        ctx.message?.text || ""
      ).trim();

      // ADMIN PANEL
      if (
        privateText === "/admin" ||
        privateText.startsWith("/admin@")
      ) {
        if (!isOwner(ctx)) {
          return ctx.reply(
            "⛔ Bu panel faqat bot egasi uchun."
          );
        }

        const [users, groups, warns] =
          await Promise.all([
            pool.query(
              "SELECT COUNT(*)::int AS n FROM users_seen"
            ),
            pool.query(
              "SELECT COUNT(*)::int AS n FROM groups_seen WHERE active=TRUE"
            ),
            pool.query(
              "SELECT COUNT(*)::int AS n FROM warnings"
            )
          ]);

        return ctx.reply(
          `👑 <b>TENERO ADMIN PANEL</b>\n\n` +
          `👤 Foydalanuvchilar: ${users.rows[0].n}\n` +
          `👥 Faol guruhlar: ${groups.rows[0].n}\n` +
          `⚠️ Jami warnlar: ${warns.rows[0].n}`,
          {
            parse_mode: "HTML",
            ...Markup.inlineKeyboard([
              [
                Markup.button.callback(
                  "📊 Statistika",
                  "admin_stats"
                )
              ],
              [
                Markup.button.callback(
                  "📣 Reklama yuborish",
                  "broadcast_start"
                )
              ]
            ])
          }
        );
      }

      // REKLAMA BEKOR QILISH
      if (privateText === "/cancel") {
        if (isOwner(ctx)) {
          pendingBroadcast.delete(OWNER);
        }

        return ctx.reply("❎ Bekor qilindi.");
      }

      // REKLAMA YUBORISH
      if (
        isOwner(ctx) &&
        pendingBroadcast.has(OWNER)
      ) {
        pendingBroadcast.delete(OWNER);

        const groups = await pool.query(
          "SELECT chat_id FROM groups_seen WHERE active=TRUE"
        );

        const users = await pool.query(
          "SELECT user_id FROM users_seen"
        );

        let sent = 0;
        let failed = 0;

        for (const row of [
          ...groups.rows,
          ...users.rows
        ]) {
          const destination =
            row.chat_id || row.user_id;

          try {
            await ctx.telegram.copyMessage(
              destination,
              ctx.chat.id,
              ctx.message.message_id
            );

            sent++;
          } catch {
            failed++;
          }
        }

        return ctx.reply(
          `📣 Tarqatish yakunlandi.\n` +
          `✅ Yuborildi: ${sent}\n` +
          `❌ Yuborilmadi: ${failed}`
        );
      }

      return;
    }

    // GURUH CHAT
    if (!chatIsGroup(ctx)) return;

    await saveGroup(ctx);

    const msg = ctx.message;

    if (msg.from) {
      await cacheMember(ctx.chat.id, msg.from);
    }

    if (msg.reply_to_message?.from) {
      await cacheMember(
        ctx.chat.id,
        msg.reply_to_message.from
      );
    }

    const text = msg.text || msg.caption || "";

    const first = (
      text.trim().split(/\s+/)[0] || ""
    ).toLowerCase();

    // HELP
    if (
      [".help", "/help", ".commands", "/commands"].includes(first)
    ) {
      return ctx.reply(
        helpText,
        { parse_mode: "HTML" }
      );
    }

    // ADMINS
    if (
      first === ".admins" ||
      first === "/admins"
    ) {
      return ctx.reply(
        "📢 Guruh adminlari xabardor qilindi."
      );
    }

    // PIN
    if (
      first === ".pin" ||
      first === "/pin"
    ) {
      if (!(await requireAdmin(ctx))) return;

      if (!msg.reply_to_message) {
        return ctx.reply(
          "📌 Qadash uchun xabarga reply qiling."
        );
      }

      await ctx.telegram.pinChatMessage(
        ctx.chat.id,
        msg.reply_to_message.message_id
      );

      await ctx.telegram.deleteMessage(
        ctx.chat.id,
        msg.message_id
      ).catch(() => {});

      return ctx.reply("📌 Xabar qadaldi.");
    }

    // UNPIN
    if (
      first === ".unpin" ||
      first === "/unpin"
    ) {
      if (!(await requireAdmin(ctx))) return;

      await ctx.telegram.unpinChatMessage(
        ctx.chat.id
      );

      return ctx.reply(
        "📌 Qadalgan xabar olib tashlandi."
      );
    }

    // DEL
    if (first === ".del") {
      if (!(await requireAdmin(ctx))) return;

      if (!msg.reply_to_message) {
        return ctx.reply(
          "O'chirmoqchi bo'lgan xabarga reply qiling: .del"
        );
      }

      const reason = text
        .trim()
        .split(/\s+/)
        .slice(1)
        .join(" ");

      const victim =
        msg.reply_to_message.from?.first_name ||
        "foydalanuvchi";

      await ctx.telegram.deleteMessage(
        ctx.chat.id,
        msg.reply_to_message.message_id
      );

      await ctx.telegram.deleteMessage(
        ctx.chat.id,
        msg.message_id
      ).catch(() => {});

      if (reason) {
        await ctx.reply(
          `Hurmatli ${esc(victim)}, sizning xabaringiz o‘chirib tashlandi. Sababi: ${esc(reason)}.`,
          { parse_mode: "HTML" }
        );
      }

      return;
    }

    // @ADMINS YORDAM
    if (
      first === "@admins" ||
      text.toLowerCase().startsWith("@admins ")
    ) {
      const detail = text
        .replace(/^@admins\s*/i, "")
        .trim() || "Yordam kerak";

      const payload =
        `🆘 <b>Yordam so'rovi</b>\n` +
        `Guruh: ${esc(ctx.chat.title)}\n` +
        `Kimdan: ${mention(ctx.from.id, ctx.from.first_name)}\n\n` +
        `${esc(detail)}`;

      const admins = await ctx
        .getChatAdministrators()
        .catch(() => []);

      let sent = 0;

      for (const item of admins) {
        if (item.user.is_bot) continue;

        try {
          await ctx.telegram.sendMessage(
            item.user.id,
            payload,
            { parse_mode: "HTML" }
          );

          sent++;
        } catch {}
      }

      try {
        await ctx.telegram.sendMessage(
          OWNER,
          payload,
          { parse_mode: "HTML" }
        );

        sent++;
      } catch {}

      return ctx.reply(
        sent
          ? "🆘 Yordam so'rovi adminlarga yuborildi."
          : "🆘 Adminlar va owner botga shaxsiy chatda /start bosishi kerak."
      );
    }

    // INFO
    if (
      first === ".info" ||
      first === "/info"
    ) {
      const target = await resolveTarget(ctx);

      if (!target?.id) {
        return ctx.reply(
          "A'zoning xabariga reply qiling yoki ID yozing."
        );
      }

      const member = await ctx.telegram
        .getChatMember(ctx.chat.id, target.id)
        .catch(() => null);

      const warnings = await countWarnings(
        ctx.chat.id,
        target.id
      );

      const joined = await pool.query(
        `SELECT joined_at FROM joins
         WHERE chat_id=$1 AND user_id=$2`,
        [
          String(ctx.chat.id),
          String(target.id)
        ]
      );

      const user = member?.user || target;

      const joinedAt = joined.rows[0]?.joined_at
        ? new Date(joined.rows[0].joined_at)
            .toLocaleString("uz-UZ", {
              timeZone: "Asia/Tashkent",
              hour12: false
            })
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
          reply_markup: {
            inline_keyboard: [
              [{
                text: "⚠️ 1 ta ogohlantirish",
                callback_data:
                  `infowarn:${ctx.chat.id}:${target.id}`
              }],
              [{
                text: "🔇 Mute",
                callback_data:
                  `infomute:${ctx.chat.id}:${target.id}`
              }],
              [{
                text: "🚪 Guruhdan haydash",
                callback_data:
                  `infokick:${ctx.chat.id}:${target.id}`
              }]
            ]
          }
        }
      );
    }

    // MODERATION COMMANDS
    if (commandAliases[first]) {
      return moderation(
        ctx,
        commandAliases[first]
      );
    }

    // CALCULATOR
    if (
      msg.text &&
      msg.text.length <= 100 &&
      /^[0-9+\-*/().,%^!×÷\s]+$/.test(msg.text.trim()) &&
      /[+\-*/×÷^%]/.test(msg.text)
    ) {
      try {
        const result = evaluate(
          msg.text
            .replace(/×/g, "*")
            .replace(/÷/g, "/")
        );

        if (
          typeof result === "number" &&
          Number.isFinite(result) &&
          Math.abs(result) < 1e15
        ) {
          return ctx.reply(
            `🧮 Javob: <code>${Number(result.toPrecision(12))}</code>`,
            {
              parse_mode: "HTML",
              reply_to_message_id: msg.message_id
            }
          );
        }
      } catch {}
    }

  } catch (error) {
    console.error(
      "Message handler error:",
      error
    );
  }
});

// INFO TUGMALARI
async function infoAction(ctx, type) {
  const chatId = Number(ctx.match[1]);
  const userId = Number(ctx.match[2]);

  try {
    const caller = await ctx.telegram.getChatMember(
      chatId,
      ctx.from.id
    );

    if (
      !["creator", "administrator"].includes(caller.status) &&
      !isOwner(ctx)
    ) {
      return ctx.answerCbQuery(
        "Faqat adminlar.",
        { show_alert: true }
      );
    }

    if (type === "warn") {
      const before = await countWarnings(
        chatId,
        userId
      );

      if (before >= 3) {
        return ctx.answerCbQuery(
          "Warn chegarasi 3/3 ga yetgan.",
          { show_alert: true }
        );
      }

      await pool.query(
        `INSERT INTO warnings(chat_id,user_id,reason)
         VALUES($1,$2,$3)`,
        [
          String(chatId),
          String(userId),
          "Info tugmasi orqali"
        ]
      );

      const count = await countWarnings(
        chatId,
        userId
      );

      if (count === 3) {
        await muteUser(
          {
            telegram: ctx.telegram,
            chat: { id: chatId }
          },
          userId,
          36000
        );
      }

      await ctx.answerCbQuery(
        `Warn berildi (${count}/3)`
      );

    } else if (type === "mute") {
      await muteUser(
        {
          telegram: ctx.telegram,
          chat: { id: chatId }
        },
        userId
      );

      await ctx.answerCbQuery("Mute qilindi");

    } else {
      await ctx.telegram.banChatMember(
        chatId,
        userId
      );

      await ctx.telegram.unbanChatMember(
        chatId,
        userId,
        { only_if_banned: true }
      );

      await ctx.answerCbQuery(
        "Guruhdan chiqarildi"
      );
    }

  } catch (error) {
    console.error("Info action:", error);

    await ctx.answerCbQuery(
      "Amal bajarilmadi.",
      { show_alert: true }
    );
  }
}

bot.action(
  /^infowarn:(-?\d+):(\d+)$/,
  ctx => infoAction(ctx, "warn")
);

bot.action(
  /^infomute:(-?\d+):(\d+)$/,
  ctx => infoAction(ctx, "mute")
);

bot.action(
  /^infokick:(-?\d+):(\d+)$/,
  ctx => infoAction(ctx, "kick")
);

// ADMIN PANEL STATISTIKA
bot.action("admin_stats", async ctx => {
  if (!isOwner(ctx)) {
    return ctx.answerCbQuery("Owner uchun.");
  }

  const [users, groups, warns] =
    await Promise.all([
      pool.query(
        "SELECT COUNT(*)::int n FROM users_seen"
      ),
      pool.query(
        "SELECT COUNT(*)::int n FROM groups_seen WHERE active=TRUE"
      ),
      pool.query(
        "SELECT COUNT(*)::int n FROM warnings"
      )
    ]);

  await ctx.answerCbQuery();

  return ctx.reply(
    `📊 Statistika\n` +
    `👤 Odamlar: ${users.rows[0].n}\n` +
    `👥 Faol guruhlar: ${groups.rows[0].n}\n` +
    `⚠️ Warnlar: ${warns.rows[0].n}`
  );
});

// REKLAMA BOSHLASH
bot.action("broadcast_start", async ctx => {
  if (!isOwner(ctx)) {
    return ctx.answerCbQuery("Owner uchun.");
  }

  pendingBroadcast.add(OWNER);

  await ctx.answerCbQuery();

  return ctx.reply(
    "📣 Tarqatmoqchi bo'lgan xabar, rasm, video, voice yoki stikerni yuboring. Bekor qilish uchun /cancel."
  );
});

// GLOBAL XATOLIK
bot.catch((error, ctx) => {
  console.error(
    "Telegraf error:",
    error,
    "update:",
    ctx?.update?.update_id
  );
});

// RENDER WEB SERVER
const PORT = Number(process.env.PORT || 3000);

const server = http.createServer((req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/plain; charset=utf-8"
  });

  res.end("TENERO HELP BOT ONLINE ✅");
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(
    "HTTP server listening on",
    PORT
  );
});

// ISHGA TUSHIRISH
(async () => {
  try {
    await dbInit();

    await bot.launch();

    console.log(
      "TENERO HELP BOT started successfully"
    );

  } catch (error) {
    console.error(
      "STARTUP ERROR:",
      error
    );

    process.exit(1);
  }
})();

// SERVERNI TO'XTATISH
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
