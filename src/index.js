require('dotenv').config();
const http = require('node:http');
const { Telegraf, Markup } = require('telegraf');
const { evaluate } = require('mathjs');
const { pool, initDb } = require('./db');

for (const key of ['BOT_TOKEN', 'OWNER_ID', 'DATABASE_URL']) {
  if (!process.env[key]) throw new Error(`Missing environment variable: ${key}`);
}

const bot = new Telegraf(process.env.BOT_TOKEN);
const OWNER_ID = String(process.env.OWNER_ID);
const OWNER_USERNAME = (process.env.OWNER_USERNAME || 'x7fan').replace(/^@/, '');
const BOT_USERNAME = (process.env.BOT_USERNAME || '').replace(/^@/, '');
const DEFAULT_NEWS_URL = process.env.NEWS_URL || 'https://t.me/itfoq_market';
const pendingBroadcast = new Set();
const pendingNews = new Set();

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));
const userLabel = u => u?.username ? `@${esc(u.username)}` : esc(u?.first_name || "A'zo");
const userLink = (id, name) => `<a href="tg://user?id=${Number(id)}">${esc(name || "A'zo")}</a>`;
const html = { parse_mode: 'HTML' };
const isOwner = ctx => String(ctx.from?.id) === OWNER_ID;
const isPrivate = ctx => ctx.chat?.type === 'private';

async function getSetting(key, fallback = '') {
  const r = await pool.query('SELECT value FROM settings WHERE key=$1', [key]);
  return r.rows[0]?.value ?? fallback;
}
async function setSetting(key, value) {
  await pool.query(`INSERT INTO settings(key,value) VALUES($1,$2)
    ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`, [key, String(value)]);
}
async function saveUser(ctx) {
  if (!ctx.from) return;
  await pool.query(`INSERT INTO users_seen(user_id,username,first_name,last_seen_at)
    VALUES($1,$2,$3,NOW())
    ON CONFLICT(user_id) DO UPDATE SET username=EXCLUDED.username,
      first_name=EXCLUDED.first_name,last_seen_at=NOW()`,
  [String(ctx.from.id), ctx.from.username || null, ctx.from.first_name || '']);
}
async function saveGroup(ctx) {
  if (!ctx.chat || isPrivate(ctx)) return;
  await pool.query(`INSERT INTO groups_seen(chat_id,title,active) VALUES($1,$2,TRUE)
    ON CONFLICT(chat_id) DO UPDATE SET title=EXCLUDED.title,active=TRUE`,
  [String(ctx.chat.id), ctx.chat.title || 'Guruh']);
}
async function cacheUser(chatId, user) {
  if (!user?.id) return;
  await pool.query(`INSERT INTO user_cache(chat_id,user_id,username,first_name)
    VALUES($1,$2,$3,$4) ON CONFLICT(chat_id,user_id) DO UPDATE SET
    username=EXCLUDED.username,first_name=EXCLUDED.first_name`,
  [String(chatId), String(user.id), user.username || null, user.first_name || '']);
}
async function member(ctx, chatId, userId) {
  try { return await ctx.telegram.getChatMember(chatId, userId); }
  catch { return null; }
}
async function isGroupAdmin(ctx, userId = ctx.from?.id) {
  const m = await member(ctx, ctx.chat.id, userId);
  return !!m && ['creator', 'administrator'].includes(m.status);
}
async function botIsAdmin(ctx) {
  const m = await member(ctx, ctx.chat.id, ctx.botInfo.id);
  return !!m && ['creator', 'administrator'].includes(m.status);
}
async function gate(ctx) {
  if (isPrivate(ctx)) return false;
  if (!await isGroupAdmin(ctx)) {
    await ctx.reply('⛔ Bu buyruq faqat guruh adminlari uchun.');
    return false;
  }
  if (!await botIsAdmin(ctx)) {
    await ctx.reply('⚠️ Botni administrator qiling va Ban, Restrict, Delete, Pin hamda Promote huquqlarini bering.');
    return false;
  }
  return true;
}
async function warningCount(chatId, userId) {
  const r = await pool.query('SELECT COUNT(*)::int AS n FROM warnings WHERE chat_id=$1 AND user_id=$2', [String(chatId), String(userId)]);
  return r.rows[0].n;
}
function parseTarget(ctx) {
  const replied = ctx.message?.reply_to_message?.from;
  if (replied) return replied;
  for (const e of ctx.message?.entities || []) if (e.type === 'text_mention' && e.user) return e.user;
  const args = String(ctx.message?.text || '').trim().split(/\s+/).slice(1);
  const id = args.find(x => /^\d{5,}$/.test(x));
  if (id) return { id: Number(id), first_name: "A'zo" };
  const username = args.find(x => /^@?[A-Za-z0-9_]{5,32}$/.test(x));
  return username ? { username: username.replace(/^@/, '') } : null;
}
async function getTarget(ctx) {
  const t = parseTarget(ctx);
  if (!t) return null;
  if (t.id) return t;
  const r = await pool.query(`SELECT user_id,username,first_name FROM user_cache
    WHERE chat_id=$1 AND LOWER(username)=LOWER($2) LIMIT 1`, [String(ctx.chat.id), t.username]);
  return r.rows[0] ? { id: Number(r.rows[0].user_id), username: r.rows[0].username, first_name: r.rows[0].first_name } : null;
}
function targetText(t, id) {
  const name = t.username ? `@${esc(t.username)}` : userLink(id, t.first_name || "A'zo");
  return `${name} [<code>${id}</code>]`;
}
function groupMessageUrl(chat, messageId) {
  if (chat.username) return `https://t.me/${chat.username}/${messageId}`;
  const raw = String(chat.id).replace(/^-100/, '');
  return `https://t.me/c/${raw}/${messageId}`;
}
const mutePermissions = {
  can_send_messages: false, can_send_audios: false, can_send_documents: false,
  can_send_photos: false, can_send_videos: false, can_send_video_notes: false,
  can_send_voice_notes: false, can_send_polls: false, can_send_other_messages: false,
  can_add_web_page_previews: false
};
const unmutePermissions = {
  can_send_messages: true, can_send_audios: true, can_send_documents: true,
  can_send_photos: true, can_send_videos: true, can_send_video_notes: true,
  can_send_voice_notes: true, can_send_polls: true, can_send_other_messages: true,
  can_add_web_page_previews: true
};
const adminPermissions = {
  can_manage_chat: true, can_delete_messages: true, can_manage_video_chats: true,
  can_restrict_members: true, can_promote_members: false, can_change_info: true,
  can_invite_users: true, can_pin_messages: true, can_manage_topics: true
};
const noAdminPermissions = Object.fromEntries(Object.keys(adminPermissions).map(k => [k, false]));

const helpText = `<b>🛡 TENERO HELP BOT — BUYRUQLAR</b>

<b>Moderatsiya</b>
<code>.ban</code> — Ban qilish
<code>.unban</code> — Bandan chiqarish
<code>.kick</code> — Guruhdan haydash
<code>.warn</code> — Ogohlantirish (3 ta = 10 soat mute)
<code>.unwarn</code> — Oxirgi ogohlantirishni olish
<code>.mute</code> — Muddatsiz mute
<code>.mute 1m</code> / <code>.mute 1h</code> — Vaqtli mute
<code>.unmute</code> — Muteni olish
<code>.pin</code> / <code>.unpin</code> — Xabarni qadash/olish
<code>.admin</code> / <code>.admin x7</code> — Admin qilish
<code>.unadmin</code> — Bot tayinlagan adminlikni olish
<code>.del</code> / <code>.del flood</code> — Reply xabarni o‘chirish
<code>.info</code> — A’zo ma’lumoti
<code>@admins</code> — Adminlardan yordam so‘rash

<b>Kalkulyator</b>
<code>12*5</code>, <code>(20+4)/2</code>, <code>sqrt(144)</code>, <code>2^8</code>

<i>Moderatsiya buyruqlarida xabarga reply qiling yoki guruhda oldin yozgan @username/ID ni kiriting.</i>`;

async function startKeyboard() {
  const botName = BOT_USERNAME || (await bot.telegram.getMe()).username;
  const news = await getSetting('news_url', DEFAULT_NEWS_URL);
  return Markup.inlineKeyboard([
    [Markup.button.url('➕ Guruhga qo‘shish', `https://t.me/${botName}?startgroup=true`)],
    [Markup.button.callback('📚 Buyruqlar', 'help_private')],
    [Markup.button.url('📰 Yangiliklar', news), Markup.button.url('👨‍💻 Dasturchi', `https://t.me/${OWNER_USERNAME}`)]
  ]);
}

// /start is intentionally private-chat only.
bot.start(async ctx => {
  if (!isPrivate(ctx)) return;
  await saveUser(ctx);
  const keyboard = await startKeyboard();
  await ctx.reply(`👋 <b>Salom! Men TENERO HELP BOT — guruh nazoratchisiman.</b>\n\nMeni guruhingizga qo‘shib, administrator huquqlarini bering. Guruhingizni tartibda saqlashga yordam beraman.\n\n👑 Owner: @${esc(OWNER_USERNAME)}\n\n👇 Tugmalardan foydalaning.`, { ...html, ...keyboard });
});
bot.command('help', async ctx => {
  if (isPrivate(ctx)) return ctx.reply(helpText, html);
  return;
});
bot.action('help_private', async ctx => {
  await ctx.answerCbQuery();
  if (isPrivate(ctx)) await ctx.reply(helpText, html);
});
bot.action('help_group', async ctx => { await ctx.answerCbQuery(); if (!isPrivate(ctx)) await ctx.reply(helpText, html); });

bot.on('my_chat_member', async ctx => {
  if (isPrivate(ctx)) return;
  const update = ctx.update.my_chat_member;
  const status = update.new_chat_member.status;
  if (['member', 'administrator'].includes(status)) {
    await saveGroup(ctx);
    if (status === 'administrator') await ctx.reply('Assalomu alaykum! Men TENERO HELP BOT nazoratchisiman. Kerakli admin huquqlarimni bering — ishni boshlayman. Buyruqlar: .help');
  } else if (['left', 'kicked'].includes(status)) {
    await pool.query('UPDATE groups_seen SET active=FALSE WHERE chat_id=$1', [String(ctx.chat.id)]);
  }
});
bot.on('chat_member', async ctx => {
  if (isPrivate(ctx)) return;
  const u = ctx.update.chat_member;
  if (['left', 'kicked'].includes(u.old_chat_member.status) && ['member', 'administrator', 'restricted'].includes(u.new_chat_member.status)) {
    await pool.query(`INSERT INTO joins(chat_id,user_id,joined_at) VALUES($1,$2,NOW())
      ON CONFLICT(chat_id,user_id) DO UPDATE SET joined_at=NOW()`, [String(ctx.chat.id), String(u.new_chat_member.user.id)]);
    await cacheUser(ctx.chat.id, u.new_chat_member.user);
  }
});

async function moderation(ctx, command) {
  if (isPrivate(ctx)) return;
  if (!await gate(ctx)) return;
  const t = await getTarget(ctx);
  if (!t?.id) return ctx.reply('⚠️ A’zoning xabariga reply qiling yoki guruhda oldin yozgan @username/ID sini kiriting.');
  const id = Number(t.id);
  const label = targetText(t, id);
  const args = String(ctx.message.text || '').trim().split(/\s+/);
  if (id === Number(OWNER_ID)) return ctx.reply('⛔ Ownerga bu amalni bajara olmayman.');
  const targetMember = await member(ctx, ctx.chat.id, id);
  // A banned user is not a current member, so .unban must work even when Telegram returns no member record.
  if (command !== 'unban' && !targetMember) return ctx.reply('❌ Foydalanuvchi guruhda topilmadi.');
  const targetIsAdmin = !!targetMember && ['creator', 'administrator'].includes(targetMember.status);
  if (targetIsAdmin && command !== 'unadmin') return ctx.reply('⛔ Siz adminni ban yoki mute qila olmaysiz.');
  try {
    if (command === 'ban') {
      await ctx.telegram.banChatMember(ctx.chat.id, id);
      return ctx.reply(`${label} haydaldi.`, {
        ...html, reply_markup: { inline_keyboard: [[{ text: '↩️ Bekor qilish', callback_data: `undo:ban:${ctx.chat.id}:${id}` }]] }
      });
    }
    if (command === 'kick') {
      await ctx.telegram.banChatMember(ctx.chat.id, id);
      await ctx.telegram.unbanChatMember(ctx.chat.id, id, { only_if_banned: true });
      return ctx.reply(`${label} guruhdan haydaldi.`, html);
    }
    if (command === 'unban') {
      await ctx.telegram.unbanChatMember(ctx.chat.id, id, { only_if_banned: true });
      return ctx.reply(`${label}\n\n~ Foydalanuvchidan taqiq olindi ✅`, html);
    }
    if (command === 'mute' || command === 'unmute') {
      let untilDate;
      if (command === 'mute' && args[1]) {
        const m = args[1].match(/^(\d+)(m|h|d)$/i);
        if (!m || Number(m[1]) < 1) return ctx.reply('Vaqt formati: .mute 1m, .mute 1h yoki .mute 1d');
        untilDate = Math.floor(Date.now() / 1000) + Number(m[1]) * ({ m: 60, h: 3600, d: 86400 }[m[2].toLowerCase()]);
      }
      if (command === 'unmute') {
        await ctx.telegram.restrictChatMember(ctx.chat.id, id, { permissions: unmutePermissions });
        return ctx.reply(`${label}\n\n~ Yana yozishi mumkin ✅`, html);
      }
      const opts = { permissions: mutePermissions };
      if (untilDate) opts.until_date = untilDate;
      await ctx.telegram.restrictChatMember(ctx.chat.id, id, opts);
      return ctx.reply(`${label} yoza olmaslik rejimiga tushdi 🔇`, {
        ...html, reply_markup: { inline_keyboard: [[{ text: '↩️ Bekor qilish', callback_data: `undo:mute:${ctx.chat.id}:${id}` }]] }
      });
    }
    if (command === 'warn') {
      await pool.query('INSERT INTO warnings(chat_id,user_id,reason) VALUES($1,$2,$3)', [String(ctx.chat.id), String(id), args.slice(1).join(' ')]);
      const count = await warningCount(ctx.chat.id, id);
      if (count >= 3) {
        await ctx.telegram.restrictChatMember(ctx.chat.id, id, { permissions: mutePermissions, until_date: Math.floor(Date.now() / 1000) + 36000 });
        return ctx.reply(`${label} ogohlantirildi (${count}/3).`, html);
      }
      return ctx.reply(`${label} ogohlantirildi (${count}/3).`, {
        ...html, reply_markup: { inline_keyboard: [[
          { text: '↩️ Bekor qilish', callback_data: `undo:warn:${ctx.chat.id}:${id}` },
          { text: '➕ +1', callback_data: `addwarn:${ctx.chat.id}:${id}` }
        ]] }
      });
    }
    if (command === 'unwarn') {
      const r = await pool.query(`DELETE FROM warnings WHERE id=(SELECT id FROM warnings WHERE chat_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT 1)`, [String(ctx.chat.id), String(id)]);
      return ctx.reply(r.rowCount ? `${label}\n\n~ Ogohlantirish olib tashlandi ✅` : 'Ogohlantirish topilmadi.', html);
    }
    if (command === 'admin' || command === 'unadmin') {
      const botMember = await member(ctx, ctx.chat.id, ctx.botInfo.id);
      if (!botMember || (botMember.status !== 'creator' && !botMember.can_promote_members)) return ctx.reply('⚠️ Botga Promote members / Add new admins huquqini bering.');
      if (command === 'unadmin') {
        const tracked = await pool.query('SELECT 1 FROM bot_promoted_admins WHERE chat_id=$1 AND user_id=$2', [String(ctx.chat.id), String(id)]);
        if (!tracked.rowCount) return ctx.reply('⛔ Faqat bot tayinlagan adminning huquqini olaman.');
        if (targetMember.status === 'creator') return ctx.reply('⛔ Guruh egasini adminlikdan olib bo‘lmaydi.');
        await ctx.telegram.promoteChatMember(ctx.chat.id, id, noAdminPermissions);
        await pool.query('DELETE FROM bot_promoted_admins WHERE chat_id=$1 AND user_id=$2', [String(ctx.chat.id), String(id)]);
        return ctx.reply(`${label}\n\n~ Adminlik bekor qilindi ✅`, html);
      }
      if (targetIsAdmin) return ctx.reply('Bu foydalanuvchi allaqachon admin.');
      await ctx.telegram.promoteChatMember(ctx.chat.id, id, adminPermissions);
      await pool.query(`INSERT INTO bot_promoted_admins(chat_id,user_id) VALUES($1,$2)
        ON CONFLICT(chat_id,user_id) DO NOTHING`, [String(ctx.chat.id), String(id)]);
      const title = args.slice(1).join(' ').replace(/^@/, '').slice(0, 16);
      if (title) await ctx.telegram.setChatAdministratorCustomTitle(ctx.chat.id, id, title).catch(() => {});
      return ctx.reply(`${label} 👮🏻‍♂️ Admin qilindi ✅`, {
        ...html, reply_markup: { inline_keyboard: [[
          { text: '🔐 Ruxsatnomalar', callback_data: `adminperms:${ctx.chat.id}:${id}` },
          { text: '↩️ Bekor qilish', callback_data: `undo:admin:${ctx.chat.id}:${id}` }
        ]] }
      });
    }
  } catch (err) {
    console.error(`Moderation ${command}:`, err);
    return ctx.reply(`❌ Amal bajarilmadi. Bot huquqlarini va Telegram xatosini tekshiring.\n<code>${esc(err.description || err.message || 'Telegram API xatosi')}</code>`, html);
  }
}

const aliases = {
  '.ban': 'ban', '.unban': 'unban', '.kick': 'kick', '.warn': 'warn', '.unwarn': 'unwarn',
  '.mute': 'mute', '.unmute': 'unmute', '.admin': 'admin', '.unadmin': 'unadmin'
};

async function sendHelpRequest(ctx, details) {
  const payload = `🆘 <b>Yordam so‘rovi</b>\nGuruh: ${esc(ctx.chat.title)}\nKimdan: ${userLink(ctx.from.id, ctx.from.first_name)}\n\n${esc(details || 'Yordam kerak')}`;
  const url = groupMessageUrl(ctx.chat, ctx.message.message_id);
  const keyboard = Markup.inlineKeyboard([[Markup.button.url('💬 Guruhdagi xabarni ochish', url)]]);
  const admins = await ctx.getChatAdministrators().catch(() => []);
  const recipients = new Set([OWNER_ID, ...admins.filter(a => !a.user.is_bot).map(a => String(a.user.id))]);
  let delivered = 0;
  for (const userId of recipients) {
    try { await ctx.telegram.sendMessage(userId, payload, { ...html, ...keyboard }); delivered++; }
    catch (e) { console.warn(`Could not DM admin ${userId}:`, e.message); }
  }
  return delivered;
}

bot.on('message', async ctx => {
  try {
    const msg = ctx.message;
    if (!msg) return;
    await saveUser(ctx);

    if (isPrivate(ctx)) {
      if (isOwner(ctx) && pendingBroadcast.has(OWNER_ID) && !msg.text?.startsWith('/cancel')) {
        pendingBroadcast.delete(OWNER_ID);
        const groups = await pool.query('SELECT chat_id FROM groups_seen WHERE active=TRUE');
        const users = await pool.query('SELECT user_id FROM users_seen');
        const destinations = [...new Set([...groups.rows.map(x => x.chat_id), ...users.rows.map(x => x.user_id)])];
        let sent = 0;
        for (const id of destinations) {
          try { await ctx.telegram.copyMessage(id, ctx.chat.id, msg.message_id); sent++; }
          catch {}
        }
        return ctx.reply(`📣 Tarqatish tugadi. Yuborildi: ${sent}/${destinations.length}`);
      }
      if (isOwner(ctx) && pendingNews.has(OWNER_ID)) {
        pendingNews.delete(OWNER_ID);
        const value = String(msg.text || '').trim();
        if (!/^https:\/\/(t\.me|telegram\.me)\//i.test(value)) return ctx.reply('❌ Telegram kanalining https://t.me/... ko‘rinishidagi havolasini yuboring.');
        await setSetting('news_url', value);
        return ctx.reply(`✅ Yangiliklar havolasi yangilandi:\n${esc(value)}`);
      }
      return; // Group moderation commands never run in private chat.
    }

    await saveGroup(ctx);
    await cacheUser(ctx.chat.id, msg.from);
    if (msg.reply_to_message?.from) await cacheUser(ctx.chat.id, msg.reply_to_message.from);
    const text = msg.text || '';
    const first = (text.trim().split(/\s+/)[0] || '').toLowerCase();

    if (first === '.help' || first === '.commands') return ctx.reply(helpText, html);
    if (first === '/start' || first === '/help' || first === '/admin') return; // Private-only commands.

    if (first === '.pin') {
      if (!await gate(ctx)) return;
      if (!msg.reply_to_message) return ctx.reply('Qadamoqchi bo‘lgan xabarga reply qiling.');
      await ctx.telegram.pinChatMessage(ctx.chat.id, msg.reply_to_message.message_id);
      await ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(() => {});
      return ctx.reply('📌 Xabar qadaldi.');
    }
    if (first === '.unpin') {
      if (!await gate(ctx)) return;
      await ctx.telegram.unpinChatMessage(ctx.chat.id);
      await ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(() => {});
      return ctx.reply('📌 Qadalgan xabar olib tashlandi.');
    }
    if (first === '.del') {
      if (!await gate(ctx)) return;
      if (!msg.reply_to_message) return ctx.reply('O‘chirmoqchi bo‘lgan xabarga reply qiling: .del');
      const reason = text.trim().split(/\s+/).slice(1).join(' ');
      const victim = msg.reply_to_message.from?.first_name || "foydalanuvchi";
      await ctx.telegram.deleteMessage(ctx.chat.id, msg.reply_to_message.message_id);
      await ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(() => {});
      if (reason) return ctx.reply(`Hurmatli ${esc(victim)}, sizning xabaringiz o‘chirib tashlandi. Sababi: ${esc(reason)}.`, html);
      return;
    }
    if (first === '@admins' || text.toLowerCase().startsWith('@admins ')) {
      const details = text.replace(/^@admins\s*/i, '').trim() || 'Yordam kerak';
      const sent = await sendHelpRequest(ctx, details);
      return ctx.reply(sent ? '📢 Adminlar ogohlantirildi.' : '📢 Adminlar ogohlantirildi. (Shaxsiy xabar yetkazilmadi: adminlar botga /start bosishi kerak.)');
    }
    if (first === '.info') {
      if (!await gate(ctx)) return;
      const t = await getTarget(ctx);
      if (!t?.id) return ctx.reply('A’zoning xabariga reply qiling yoki ID kiriting.');
      const m = await member(ctx, ctx.chat.id, t.id);
      const n = await warningCount(ctx.chat.id, t.id);
      const j = await pool.query('SELECT joined_at FROM joins WHERE chat_id=$1 AND user_id=$2', [String(ctx.chat.id), String(t.id)]);
      const u = m?.user || t;
      const joined = j.rows[0]?.joined_at ? new Date(j.rows[0].joined_at).toLocaleString('uz-UZ', { timeZone: 'Asia/Tashkent', hour12: false }) : 'Kuzatuv yoqilganidan beri aniqlanmagan';
      return ctx.reply(`🆔 ID: <code>${t.id}</code> #id${t.id}\n👱 Ism: ${esc(u.first_name || "Noma'lum")}\n🌐 Username: ${u.username ? '@' + esc(u.username) : 'yo‘q'}\n👀 Holat: ${esc(m?.status || 'Noma’lum')}\n❕ Ogohlantirish: ${n}/3\n⤵️ Qo‘shilish: ${esc(joined)}`, {
        ...html, reply_markup: { inline_keyboard: [
          [{ text: '⚠️ 1 ta ogohlantirish', callback_data: `info:warn:${ctx.chat.id}:${t.id}` }],
          [{ text: '🔇 Mute', callback_data: `info:mute:${ctx.chat.id}:${t.id}` }],
          [{ text: '🚪 Guruhdan haydash', callback_data: `info:kick:${ctx.chat.id}:${t.id}` }]
        ] }
      });
    }
    if (aliases[first]) return moderation(ctx, aliases[first]);

    if (text.length < 100 && /^[0-9+\-*/().,%^!×÷\s]+$/.test(text.trim()) && /[+\-*/×÷^%]/.test(text)) {
      try {
        const value = evaluate(text.replace(/×/g, '*').replace(/÷/g, '/'));
        if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e15)
          return ctx.reply(`🧮 <b>Javob:</b> <code>${Number(value.toPrecision(12))}</code>`, { ...html, reply_to_message_id: msg.message_id });
      } catch {}
    }
  } catch (err) { console.error('Message handler error:', err); }
});

async function callbackAdmin(ctx, chatId) {
  const m = await member(ctx, chatId, ctx.from.id);
  if (!m || !['creator', 'administrator'].includes(m.status)) {
    await ctx.answerCbQuery('Bu tugma faqat guruh adminlari uchun.', { show_alert: true });
    return false;
  }
  const botM = await member(ctx, chatId, ctx.botInfo.id);
  if (!botM || !['creator', 'administrator'].includes(botM.status)) {
    await ctx.answerCbQuery('Bot admin emas.', { show_alert: true });
    return false;
  }
  return true;
}
bot.action(/^undo:(ban|mute|warn|admin):(-?\d+):(\d+)$/, async ctx => {
  const [, action, chatId, userId] = ctx.match;
  if (!await callbackAdmin(ctx, chatId)) return;
  try {
    const id = Number(userId);
    if (action === 'ban') {
      await ctx.telegram.unbanChatMember(chatId, id, { only_if_banned: true });
      const old = ctx.callbackQuery.message.text || '';
      await ctx.editMessageText(`${old}\n\n~ Foydalanuvchidan taqiq olindi ✅`, html);
    } else if (action === 'mute') {
      await ctx.telegram.restrictChatMember(chatId, id, { permissions: unmutePermissions });
      const old = ctx.callbackQuery.message.text || '';
      await ctx.editMessageText(`${old}\n\n~ Yana yozishi mumkin ✅`, html);
    } else if (action === 'warn') {
      await pool.query(`DELETE FROM warnings WHERE id=(SELECT id FROM warnings WHERE chat_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT 1)`, [String(chatId), String(userId)]);
      const old = ctx.callbackQuery.message.text || '';
      await ctx.editMessageText(`${old}\n\n~ Ogohlantirish bekor qilindi ✅`, html);
    } else if (action === 'admin') {
      await ctx.telegram.promoteChatMember(chatId, id, noAdminPermissions);
      await pool.query('DELETE FROM bot_promoted_admins WHERE chat_id=$1 AND user_id=$2', [String(chatId), String(userId)]);
      const old = ctx.callbackQuery.message.text || '';
      await ctx.editMessageText(`${old}\n\n~ Adminlik bekor qilindi ✅`, html);
    }
    await ctx.answerCbQuery('Bajarildi.');
  } catch (err) {
    console.error('Undo callback:', err);
    await ctx.answerCbQuery(`Xatolik: ${err.description || err.message}`, { show_alert: true }).catch(() => {});
  }
});
bot.action(/^addwarn:(-?\d+):(\d+)$/, async ctx => {
  const [, chatId, userId] = ctx.match;
  if (!await callbackAdmin(ctx, chatId)) return;
  try {
    await pool.query('INSERT INTO warnings(chat_id,user_id,reason) VALUES($1,$2,$3)', [String(chatId), String(userId), '']);
    const count = await warningCount(chatId, userId);
    if (count >= 3) await ctx.telegram.restrictChatMember(chatId, Number(userId), { permissions: mutePermissions, until_date: Math.floor(Date.now()/1000)+36000 });
    const old = ctx.callbackQuery.message.text || '';
    await ctx.editMessageText(old.replace(/ogohlantirildi \(\d+\/3\)\.?/, `ogohlantirildi (${count}/3).`) + (count >= 3 ? '\n🔇 10 soatga mute qilindi.' : ''), html);
    await ctx.answerCbQuery(`Warn: ${count}/3`);
  } catch (e) { await ctx.answerCbQuery(`Xatolik: ${e.description || e.message}`, { show_alert: true }); }
});
bot.action(/^adminperms:(-?\d+):(\d+)$/, async ctx => {
  const [, chatId] = ctx.match;
  if (!await callbackAdmin(ctx, chatId)) return;
  await ctx.answerCbQuery('Admin ruxsatnomalari ko‘rsatildi.');
  const old = ctx.callbackQuery.message.text || '';
  await ctx.editMessageText(`${old}\n\n🔐 <b>Ruxsatnomalar:</b>\n• Xabarlarni o‘chirish\n• A’zolarni cheklash\n• A’zolarni taklif qilish\n• Xabar qadash\n• Guruh ma’lumotlarini boshqarish\n• Videochat va mavzularni boshqarish`, {
    ...html, reply_markup: ctx.callbackQuery.message.reply_markup
  }).catch(() => {});
});
bot.action(/^info:(warn|mute|kick):(-?\d+):(\d+)$/, async ctx => {
  const [, action, chatId, userId] = ctx.match;
  if (!await callbackAdmin(ctx, chatId)) return;
  try {
    const id = Number(userId);
    const m = await member(ctx, chatId, id);
    if (!m || ['creator','administrator'].includes(m.status)) return ctx.answerCbQuery('Admin yoki topilmagan a’zoga amal qilib bo‘lmaydi.', { show_alert: true });
    if (action === 'warn') {
      await pool.query('INSERT INTO warnings(chat_id,user_id,reason) VALUES($1,$2,$3)', [String(chatId), String(userId), '']);
      const count = await warningCount(chatId, userId);
      if (count >= 3) await ctx.telegram.restrictChatMember(chatId, id, { permissions: mutePermissions, until_date: Math.floor(Date.now()/1000)+36000 });
      await ctx.answerCbQuery(`Warn ${count}/3 qo‘shildi.`);
    } else if (action === 'mute') {
      await ctx.telegram.restrictChatMember(chatId, id, { permissions: mutePermissions });
      await ctx.answerCbQuery('Mute qilindi.');
    } else {
      await ctx.telegram.banChatMember(chatId, id);
      await ctx.telegram.unbanChatMember(chatId, id, { only_if_banned: true });
      await ctx.answerCbQuery('Guruhdan haydaldi.');
    }
  } catch (e) { await ctx.answerCbQuery(`Xatolik: ${e.description || e.message}`, { show_alert: true }); }
});

async function adminStats() {
  const [u, g, w, today, newGroups] = await Promise.all([
    pool.query('SELECT COUNT(*)::int n FROM users_seen'),
    pool.query('SELECT COUNT(*)::int n FROM groups_seen WHERE active=TRUE'),
    pool.query("SELECT COUNT(*)::int n FROM warnings WHERE created_at >= date_trunc('day', NOW())"),
    pool.query("SELECT COUNT(*)::int n FROM users_seen WHERE last_seen_at >= date_trunc('day', NOW())"),
    pool.query("SELECT COUNT(*)::int n FROM groups_seen WHERE added_at >= date_trunc('day', NOW())")
  ]);
  return `👑 <b>TENERO ADMIN PANEL</b>\n\n👤 Jami foydalanuvchilar: ${u.rows[0].n}\n🟢 Bugun aktiv foydalanuvchilar: ${today.rows[0].n}\n👥 Aktiv guruhlar: ${g.rows[0].n}\n🆕 Bugun qo‘shilgan guruhlar: ${newGroups.rows[0].n}\n⚠️ Bugungi ogohlantirishlar: ${w.rows[0].n}`;
}
function adminKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('📊 Statistika', 'panel:stats'), Markup.button.callback('👥 Guruhlar', 'panel:groups')],
    [Markup.button.callback('👤 Foydalanuvchilar', 'panel:users'), Markup.button.callback('📣 Reklama tarqatish', 'panel:broadcast')],
    [Markup.button.callback('📰 Yangiliklar kanalini sozlash', 'panel:news')]
  ]);
}
bot.command('admin', async ctx => {
  if (!isPrivate(ctx)) return;
  if (!isOwner(ctx)) return ctx.reply('⛔ Bu panel faqat owner uchun.');
  return ctx.reply(await adminStats(), { ...html, ...adminKeyboard() });
});
bot.action(/^panel:(stats|groups|users|broadcast|news)$/, async ctx => {
  if (!isOwner(ctx) || !isPrivate(ctx)) return ctx.answerCbQuery('Ruxsat yo‘q.', { show_alert: true });
  const action = ctx.match[1];
  await ctx.answerCbQuery();
  if (action === 'stats') return ctx.editMessageText(await adminStats(), { ...html, ...adminKeyboard() });
  if (action === 'groups') {
    const r = await pool.query('SELECT title,chat_id,added_at FROM groups_seen WHERE active=TRUE ORDER BY added_at DESC LIMIT 30');
    const lines = r.rows.map((x,i) => `${i+1}. ${esc(x.title)} <code>${esc(x.chat_id)}</code>`);
    return ctx.editMessageText(`<b>👥 Aktiv guruhlar (${r.rowCount})</b>\n\n${lines.join('\n') || 'Hozircha guruh yo‘q.'}`, { ...html, ...adminKeyboard() });
  }
  if (action === 'users') {
    const r = await pool.query('SELECT first_name,username,user_id,last_seen_at FROM users_seen ORDER BY last_seen_at DESC LIMIT 30');
    const lines = r.rows.map((x,i) => `${i+1}. ${esc(x.first_name)} ${x.username ? '@'+esc(x.username) : ''} <code>${esc(x.user_id)}</code>`);
    return ctx.editMessageText(`<b>👤 Oxirgi aktiv foydalanuvchilar</b>\n\n${lines.join('\n') || 'Hozircha foydalanuvchi yo‘q.'}`, { ...html, ...adminKeyboard() });
  }
  if (action === 'broadcast') {
    pendingBroadcast.add(OWNER_ID);
    return ctx.reply('📣 Reklama/xabarni yuboring. U barcha saqlangan foydalanuvchilar va aktiv guruhlarga nusxalanadi. Bekor qilish: /cancel');
  }
  if (action === 'news') {
    pendingNews.add(OWNER_ID);
    return ctx.reply(`📰 Yangi Telegram kanal havolasini yuboring. Hozirgi: ${esc(await getSetting('news_url', DEFAULT_NEWS_URL))}` , html);
  }
});
bot.command('cancel', async ctx => {
  if (!isPrivate(ctx) || !isOwner(ctx)) return;
  pendingBroadcast.delete(OWNER_ID); pendingNews.delete(OWNER_ID);
  return ctx.reply('✅ Bekor qilindi.');
});

bot.catch((err, ctx) => console.error('Telegraf error:', err, 'update:', ctx?.update?.update_id));
async function main() {
  await initDb();
  const port = Number(process.env.PORT || 3000);
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); res.end('TENERO HELP BOT is running'); });
  server.listen(port, '0.0.0.0', () => console.log(`HTTP health server listening on ${port}`));
  await bot.launch({ allowedUpdates: ['message', 'callback_query', 'my_chat_member', 'chat_member'] });
  console.log('TENERO HELP BOT started');
}
main().catch(err => { console.error('Startup failed:', err); process.exit(1); });
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
