require("dotenv").config();

const http = require("node:http");
const { Telegraf, Markup } = require("telegraf");
const { evaluate } = require("mathjs");
const { pool, initDb } = require("./db");

for (const k of ["BOT_TOKEN", "OWNER_ID", "DATABASE_URL"]) {
  if (!process.env[k]) throw Error("Missing " + k);
}

const bot = new Telegraf(process.env.BOT_TOKEN);
const OWNER = String(process.env.OWNER_ID);
const OWNERNAME = process.env.OWNER_USERNAME || "x7fan";
const BOTNAME = (process.env.BOT_USERNAME || "").replace(/^@/, "");

const pending = new Set();

const esc = s =>
  String(s ?? "").replace(/[&<>"]/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;"
  }[c]));

const link = (id, n) =>
  `<a href="tg://user?id=${id}">${esc(n || "A'zo")}</a>`;

const isOwner = c => String(c.from?.id) === OWNER;

async function saveUser(c) {
  if (!c.from) return;

  await pool.query(
    `INSERT INTO users_seen(user_id,username,first_name)
     VALUES($1,$2,$3)
     ON CONFLICT(user_id) DO UPDATE SET
     username=EXCLUDED.username,
     first_name=EXCLUDED.first_name`,
    [
      String(c.from.id),
      c.from.username || null,
      c.from.first_name || ""
    ]
  );
}

async function saveGroup(c) {
  if (c.chat?.type === "private") return;

  await pool.query(
    `INSERT INTO groups_seen(chat_id,title)
     VALUES($1,$2)
     ON CONFLICT(chat_id) DO UPDATE SET
     title=EXCLUDED.title,active=TRUE`,
    [String(c.chat.id), c.chat.title || "Guruh"]
  );
}

async function admin(c) {
  try {
    const x = await c.telegram.getChatMember(
      c.chat.id,
      c.from.id
    );

    return ["creator", "administrator"].includes(x.status);
  } catch {
    return false;
  }
}

async function botAdmin(c) {
  try {
    const x = await c.telegram.getChatMember(
      c.chat.id,
      c.botInfo.id
    );

    return ["creator", "administrator"].includes(x.status);
  } catch {
    return false;
  }
}

async function gate(c) {
  if (!await admin(c)) {
    await c.reply("⛔ Bu buyruq faqat adminlar uchun.");
    return false;
  }

  if (!await botAdmin(c)) {
    await c.reply(
      "⚠️ Meni administrator qiling va kerakli huquqlarni bering."
    );
    return false;
  }

  return true;
}

async function warnCount(chat, id) {
  const r = await pool.query(
    `SELECT COUNT(*)::int n
     FROM warnings
     WHERE chat_id=$1 AND user_id=$2`,
    [String(chat), String(id)]
  );

  return r.rows[0].n;
}

function target(c) {
  const reply = c.message?.reply_to_message;

  if (reply?.from) return reply.from;

  for (const e of c.message?.entities || []) {
    if (e.type === "text_mention" && e.user) return e.user;
  }

  const a = (c.message?.text || "")
    .trim()
    .split(/\s+/)
    .slice(1);

  const id = a.find(x => /^\d{5,}$/.test(x));

  if (id) {
    return {
      id: Number(id),
      first_name: "A'zo"
    };
  }

  const un = a.find(x => /^@?[A-Za-z0-9_]{5,32}$/.test(x));

  return un ? {
    username: un.replace(/^@/, "")
  } : null;
}

async function getTarget(c) {
  const t = target(c);

  if (!t) return null;
  if (t.id) return t;

  if (t.username) {
    const r = await pool.query(
      `SELECT user_id,username,first_name
       FROM user_cache
       WHERE chat_id=$1 AND LOWER(username)=LOWER($2)
       LIMIT 1`,
      [String(c.chat.id), t.username]
    );

    if (r.rows[0]) {
      return {
        id: Number(r.rows[0].user_id),
        username: r.rows[0].username,
        first_name: r.rows[0].first_name
      };
    }
  }

  return null;
}

const help = `
<b>🛡 TENERO HELP BOT</b>

<b>Moderatsiya</b>

<code>.ban</code> — Ban
<code>.unban</code> — Unban
<code>.warn</code> — Ogohlantirish
<code>.unwarn</code> — Warnni olish
<code>.mute</code> — Muddatsiz mute
<code>.mute 1m</code> — 1 minut
<code>.mute 1h</code> — 1 soat
<code>.unmute</code> — Mute olish

<code>.pin</code> — Xabar qadash
<code>.unpin</code> — Pin olish
<code>.admin</code> — Admin qilish
<code>.admin x7</code> — Teg bilan admin
<code>.unadmin</code> — Adminlikni olish

<code>.del</code> — Xabarni o'chirish
<code>.del flut</code> — Sabab bilan o'chirish

<code>.info</code> — A'zo ma'lumoti
<code>.admins</code> — Adminlarni ogohlantirish
<code>@admins</code> — Yordam so'rash

<b>Kalkulyator</b>

<code>1+1</code>
<code>(20*5)/2</code>
<code>sqrt(144)</code>
<code>2^8</code>
`;

const startKeys = () =>
  Markup.inlineKeyboard([
    [
      Markup.button.url(
        "➕ Guruhga qo'shish",
        `https://t.me/${BOTNAME}?startgroup=true`
      )
    ],
    [
      Markup.button.callback("📚 Buyruqlar", "help")
    ],
    [
      Markup.button.callback("📰 Yangiliklar", "news"),
      Markup.button.url(
        "👨‍💻 Dasturchi",
        `https://t.me/${OWNERNAME}`
      )
    ]
  ]);

bot.start(async c => {
  await saveUser(c);

  await c.reply(
    `👋 <b>Salom! Men TENERO HELP BOT — guruh nazoratchisiman.</b>

Meni guruhingizga qo'shib, administrator huquqlarini bering.

Guruhingizni tartibda saqlash va boshqarishda yordam beraman.

👑 Owner: @${esc(OWNERNAME)}

👇 Tugmalardan foydalaning.`,
    {
      parse_mode: "HTML",
      ...startKeys()
    }
  );
});

bot.action("help", async c => {
  await c.answerCbQuery();
  await c.reply(help, { parse_mode: "HTML" });
});

bot.action("news", async c => {
  await c.answerCbQuery();

  await c.reply(
    "📰 Yangiliklar: https://t.me/itfoq_market"
  );
});

bot.command("help", c =>
  c.reply(help, { parse_mode: "HTML" })
);

bot.on("my_chat_member", async c => {
  if (c.chat.type === "private") return;

  const status = c.update.my_chat_member.new_chat_member.status;

  if (["member", "administrator"].includes(status)) {
    await saveGroup(c);

    if (status === "administrator") {
      await c.reply(
        "Assalomu alaykum! Men TENERO HELP BOT nazoratchisiman. Menga kerakli admin huquqlarini bering — ishni boshlayman."
      );
    }
  } else if (["left", "kicked"].includes(status)) {
    await pool.query(
      "UPDATE groups_seen SET active=FALSE WHERE chat_id=$1",
      [String(c.chat.id)]
    );
  }
});

bot.on("chat_member", async c => {
  const u = c.update.chat_member;

  if (
    ["left", "kicked"].includes(u.old_chat_member.status) &&
    ["member", "administrator", "restricted"].includes(
      u.new_chat_member.status
    )
  ) {
    await pool.query(
      `INSERT INTO joins(chat_id,user_id)
       VALUES($1,$2)
       ON CONFLICT(chat_id,user_id)
       DO UPDATE SET joined_at=NOW()`,
      [
        String(c.chat.id),
        String(u.new_chat_member.user.id)
      ]
    );
  }
});

async function mod(c, cmd) {
  if (c.chat.type === "private") return;
  if (!await gate(c)) return;

  const t = await getTarget(c);

  if (!t?.id) {
    return c.reply(
      "⚠️ A'zoning xabariga reply qiling yoki guruhda oldin yozgan username'ini kiriting."
    );
  }

  const id = Number(t.id);
  const mention = link(id, t.first_name || "A'zo");

  const args = (c.message.text || "")
    .trim()
    .split(/\s+/);

  if (id === Number(OWNER)) {
    return c.reply("Ownerga bu amalni bajarmayman.");
  }

  try {
    if (cmd === "ban") {
      await c.telegram.banChatMember(c.chat.id, id);

      return c.reply(
        `${mention} guruhdan bloklandi. ⛔`,
        { parse_mode: "HTML" }
      );
    }

    if (cmd === "kick") {
      await c.telegram.banChatMember(c.chat.id, id);
      await c.telegram.unbanChatMember(c.chat.id, id);

      return c.reply(
        `🚪 ${mention} guruhdan haydaldi.`,
        { parse_mode: "HTML" }
      );
    }

    if (cmd === "unban") {
      await c.telegram.unbanChatMember(
        c.chat.id,
        id,
        { only_if_banned: true }
      );

      return c.reply(
        `${mention} ban'dan chiqarildi. ✅`,
        { parse_mode: "HTML" }
      );
    }

    if (cmd === "mute" || cmd === "unmute") {
      const allowed = cmd === "unmute";

      const permissions = {
        can_send_messages: allowed,
        can_send_audios: allowed,
        can_send_documents: allowed,
        can_send_photos: allowed,
        can_send_videos: allowed,
        can_send_video_notes: allowed,
        can_send_voice_notes: allowed,
        can_send_polls: allowed,
        can_send_other_messages: allowed,
        can_add_web_page_previews: allowed
      };

      let until;

      if (cmd === "mute" && args[1]) {
        const m = args[1].match(/^(\d+)(m|h|d)$/i);

        if (!m) {
          return c.reply("Vaqt: .mute 1m yoki .mute 1h");
        }

        const multiplier = {
          m: 60000,
          h: 3600000,
          d: 86400000
        };

        until = Math.floor(
          (Date.now() +
            Number(m[1]) *
            multiplier[m[2].toLowerCase()]) / 1000
        );
      }

      const options = { permissions };

      if (until) options.until_date = until;

      await c.telegram.restrictChatMember(
        c.chat.id,
        id,
        options
      );

      if (cmd === "unmute") {
        return c.reply(
          `${mention} yana yozishi mumkin. 🔊`,
          { parse_mode: "HTML" }
        );
      }

      return c.reply(
        `${mention} [<code>${id}</code>] yoza olmaslik rejimiga tushdi 🔇`,
        {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [[
              {
                text: "↩️ Bekor qilish",
                callback_data: `unmute:${c.chat.id}:${id}`
              }
            ]]
          }
        }
      );
    }

    if (cmd === "warn") {
      await pool.query(
        `INSERT INTO warnings(chat_id,user_id,reason)
         VALUES($1,$2,$3)`,
        [
          String(c.chat.id),
          String(id),
          args.slice(1).join(" ") || ""
        ]
      );

      const n = await warnCount(c.chat.id, id);

      if (n >= 3) {
        await c.telegram.restrictChatMember(
          c.chat.id,
          id,
          {
            permissions: {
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
            },
            until_date: Math.floor(Date.now() / 1000) + 36000
          }
        );

        return c.reply(
          `${mention} [<code>${id}</code>] ogohlantirildi (${n}/3).
🔇 10 soatga mute qilindi.`,
          { parse_mode: "HTML" }
        );
      }

      return c.reply(
        `${mention} [<code>${id}</code>] ogohlantirildi (${n}/3).`,
        {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [[
              {
                text: "➕ Yana 1 ta ogohlantirish",
                callback_data: `warnplus:${c.chat.id}:${id}`
              }
            ]]
          }
        }
      );
    }

    if (cmd === "unwarn") {
      const r = await pool.query(
        `DELETE FROM warnings
         WHERE id=(
           SELECT id FROM warnings
           WHERE chat_id=$1 AND user_id=$2
           ORDER BY id DESC LIMIT 1
         )`,
        [String(c.chat.id), String(id)]
      );

      return c.reply(
        r.rowCount
          ? "Oxirgi ogohlantirish bekor qilindi."
          : "Ogohlantirish topilmadi."
      );
    }

    if (cmd === "admin" || cmd === "unadmin") {
      const me = await c.telegram.getChatMember(
        c.chat.id,
        c.botInfo.id
      );

      if (
        me.status !== "creator" &&
        !me.can_promote_members
      ) {
        return c.reply(
          "Botga Promote members huquqini bering."
        );
      }

      const yes = cmd === "admin";

      await c.telegram.promoteChatMember(
        c.chat.id,
        id,
        {
          can_manage_chat: yes,
          can_delete_messages: yes,
          can_restrict_members: yes,
          can_invite_users: yes,
          can_pin_messages: yes,
          can_change_info: false,
          can_promote_members: false,
          can_manage_video_chats: false,
          can_manage_topics: false
        }
      );

      if (yes) {
        const title = args
          .slice(1)
          .join(" ")
          .replace(/^@/, "")
          .slice(0, 16);

        if (title) {
          await c.telegram
            .setChatAdministratorCustomTitle(
              c.chat.id,
              id,
              title
            )
            .catch(e => console.warn(e.message));
        }

        return c.reply(
          `${mention} 👮🏻‍♂️ Admin qilindi ✅`,
          {
            parse_mode: "HTML",
            reply_markup: {
              inline_keyboard: [[
                {
                  text: "↩️ Bekor qilish",
                  callback_data: `unadmin:${c.chat.id}:${id}`
                }
              ]]
            }
          }
        );
      }

      return c.reply(
        `${mention} adminlikdan olindi.`,
        { parse_mode: "HTML" }
      );
    }

  } catch (e) {
    console.error(cmd, e);

    return c.reply(
      "❌ Amal bajarilmadi. Bot huquqlarini va a'zoning adminlik darajasini tekshiring."
    );
  }
}

const aliases = {
  ".ban": "ban",
  "/ban": "ban",
  ".unban": "unban",
  "/unban": "unban",
  ".warn": "warn",
  "/warn": "warn",
  ".unwarn": "unwarn",
  "/unwarn": "unwarn",
  ".mute": "mute",
  "/mute": "mute",
  ".unmute": "unmute",
  "/unmute": "unmute",
  ".admin": "admin",
  ".unadmin": "unadmin",
  ".kick": "kick"
};

bot.on("message", async c => {
  try {
    await saveUser(c);

    if (c.chat.type === "private") {
      if (isOwner(c) && pending.has(OWNER)) {
        pending.delete(OWNER);

        const g = await pool.query(
          "SELECT chat_id FROM groups_seen WHERE active=TRUE"
        );

        const u = await pool.query(
          "SELECT user_id FROM users_seen"
        );

        let ok = 0;

        for (const x of [...g.rows, ...u.rows]) {
          try {
            await c.telegram.copyMessage(
              x.chat_id || x.user_id,
              c.chat.id,
              c.message.message_id
            );
            ok++;
          } catch {}
        }

        return c.reply(`Tarqatildi: ${ok} ta chat`);
      }

      return;
    }

    await saveGroup(c);

    const msg = c.message;
    const text = msg.text || "";

    const first = (
      text.trim().split(/\s+/)[0] || ""
    ).toLowerCase();

    for (const user of [
      msg.from,
      msg.reply_to_message?.from
    ]) {
      if (user?.id) {
        await pool.query(
          `INSERT INTO user_cache
           (chat_id,user_id,username,first_name)
           VALUES($1,$2,$3,$4)
           ON CONFLICT(chat_id,user_id)
           DO UPDATE SET
           username=EXCLUDED.username,
           first_name=EXCLUDED.first_name`,
          [
            String(c.chat.id),
            String(user.id),
            user.username || null,
            user.first_name || ""
          ]
        );
      }
    }

    if (
      first === ".help" ||
      first === "/help" ||
      first === ".commands"
    ) {
      return c.reply(help, { parse_mode: "HTML" });
    }

    if (first === ".admins" || first === "/admins") {
      return c.reply(
        "📢 Guruh administratorlari ogohlantirildi."
      );
    }

    if (first === ".pin" || first === "/pin") {
      if (!await gate(c)) return;

      if (!msg.reply_to_message) {
        return c.reply("Xabarga reply qiling.");
      }

      await c.telegram.pinChatMessage(
        c.chat.id,
        msg.reply_to_message.message_id
      );

      return c.reply("📌 Xabar qadaldi.");
    }

    if (first === ".unpin" || first === "/unpin") {
      if (!await gate(c)) return;

      await c.telegram.unpinChatMessage(c.chat.id);

      return c.reply("📌 Qadalgan xabar olib tashlandi.");
    }

    if (first === ".del") {
      if (!await gate(c)) return;

      if (!msg.reply_to_message) {
        return c.reply(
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

      await c.telegram.deleteMessage(
        c.chat.id,
        msg.reply_to_message.message_id
      );

      await c.telegram.deleteMessage(
        c.chat.id,
        msg.message_id
      ).catch(() => {});

      if (reason) {
        await c.reply(
          `Hurmatli ${esc(victim)}, sizning xabaringiz o‘chirib tashlandi. Sababi: ${esc(reason)}.`,
          { parse_mode: "HTML" }
        );
      }

      return;
    }

    if (
      first === "@admins" ||
      text.toLowerCase().startsWith("@admins ")
    ) {
      const details =
        text.replace(/^@admins\s*/i, "").trim() ||
        "Yordam kerak";

      const payload =
        `🆘 Guruh: ${esc(c.chat.title)}
Kimdan: ${link(c.from.id, c.from.first_name)}
${esc(details)}`;

      let sent = 0;

      const admins = await c
        .getChatAdministrators()
        .catch(() => []);

      for (const a of admins) {
        if (a.user.is_bot) continue;

        try {
          await c.telegram.sendMessage(
            a.user.id,
            payload,
            { parse_mode: "HTML" }
          );

          sent++;
        } catch {}
      }

      try {
        await c.telegram.sendMessage(
          OWNER,
          payload,
          { parse_mode: "HTML" }
        );

        sent++;
      } catch {}

      return c.reply(
        sent
          ? "🆘 Yordam so'rovi yuborildi."
          : "🆘 Adminlar botga avval /start bosishi kerak."
      );
    }

    if (first === ".info" || first === "/info") {
      const t = await getTarget(c);

      if (!t?.id) {
        return c.reply(
          "A'zoga reply qiling yoki ID yozing."
        );
      }

      const m = await c.telegram
        .getChatMember(c.chat.id, t.id)
        .catch(() => null);

      const n = await warnCount(c.chat.id, t.id);

      const j = await pool.query(
        `SELECT joined_at FROM joins
         WHERE chat_id=$1 AND user_id=$2`,
        [String(c.chat.id), String(t.id)]
      );

      const u = m?.user || t;

      return c.reply(
        `🆔 ID: <code>${t.id}</code> #id${t.id}
👱 Ism: ${esc(u.first_name || "Noma'lum")}
🌐 Username: ${u.username ? "@" + esc(u.username) : "yo'q"}
👀 Holat: ${m?.status || "Noma'lum"}
❕ Ogohlantirish: ${n}/3
⤵️ Qo'shilish: ${
          j.rows[0]?.joined_at
            ? new Date(j.rows[0].joined_at)
                .toLocaleString("uz-UZ", {
                  timeZone: "Asia/Tashkent",
                  hour12: false
                })
            : "Bot kuzatuvi mavjud emas"
        }`,
        {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [
              [{
                text: "⚠️ Warn",
                callback_data: `info:warn:${t.id}`
              }],
              [{
                text: "🔇 Mute",
                callback_data: `info:mute:${t.id}`
              }],
              [{
                text: "🚪 Kick",
                callback_data: `info:kick:${t.id}`
              }]
            ]
          }
        }
      );
    }

    if (aliases[first]) {
      return mod(c, aliases[first]);
    }

    // MATEMATIK KALKULYATOR

    if (
      msg.text &&
      msg.text.length < 100 &&
      /^[0-9+\-*/().,%^!×÷\s]+$/.test(msg.text.trim()) &&
      /[+\-*/×÷^%]/.test(msg.text)
    ) {
      try {
        const v = evaluate(
          msg.text
            .replace(/×/g, "*")
            .replace(/÷/g, "/")
        );

        if (
          typeof v === "number" &&
          Number.isFinite(v) &&
          Math.abs(v) < 1e15
        ) {
          return c.reply(
            `🧮 <b>Javob:</b> <code>${Number(v.toPrecision(12))}</code>`,
            {
              parse_mode: "HTML",
              reply_to_message_id: msg.message_
