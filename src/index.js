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
const NEWS_URL = process.env.NEWS_URL || 'https://t.me/itfoq_market';
const pendingBroadcast = new Set();

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[ch]));
const userLink = (id, name) => `<a href="tg://user?id=${Number(id)}">${esc(name || "A'zo")}</a>`;
const isOwner = (ctx) => String(ctx.from?.id) === OWNER_ID;
const html = { parse_mode: 'HTML' };

async function saveUser(ctx) {
  if (!ctx.from) return;
  await pool.query(`
    INSERT INTO users_seen(user_id, username, first_name)
    VALUES($1,$2,$3)
    ON CONFLICT(user_id) DO UPDATE SET username=EXCLUDED.username, first_name=EXCLUDED.first_name
  `, [String(ctx.from.id), ctx.from.username || null, ctx.from.first_name || '']);
}
async function saveGroup(ctx) {
  if (!ctx.chat || ctx.chat.type === 'private') return;
  await pool.query(`
    INSERT INTO groups_seen(chat_id,title,active) VALUES($1,$2,TRUE)
    ON CONFLICT(chat_id) DO UPDATE SET title=EXCLUDED.title, active=TRUE
  `, [String(ctx.chat.id), ctx.chat.title || 'Guruh']);
}
async function cacheUser(chatId, user) {
  if (!user?.id) return;
  await pool.query(`
    INSERT INTO user_cache(chat_id,user_id,username,first_name) VALUES($1,$2,$3,$4)
    ON CONFLICT(chat_id,user_id) DO UPDATE SET username=EXCLUDED.username, first_name=EXCLUDED.first_name
  `, [String(chatId), String(user.id), user.username || null, user.first_name || '']);
}
async function isGroupAdmin(ctx, userId = ctx.from?.id) {
  try {
    const m = await ctx.telegram.getChatMember(ctx.chat.id, userId);
    return ['creator', 'administrator'].includes(m.status);
  } catch { return false; }
}
async function botIsAdmin(ctx) {
  try {
    const m = await ctx.telegram.getChatMember(ctx.chat.id, ctx.botInfo.id);
    return ['creator', 'administrator'].includes(m.status);
  } catch { return false; }
}
async function gate(ctx) {
  if (!await isGroupAdmin(ctx)) {
    await ctx.reply('⛔ Bu buyruq faqat guruh adminlari uchun.');
    return false;
  }
  if (!await botIsAdmin(ctx)) {
    await ctx.reply('⚠️ Botni administrator qiling va kerakli huquqlarni bering: xabar o‘chirish, a’zolarni cheklash, ban qilish va admin tayinlash.');
    return false;
  }
  return true;
}
async function warningCount(chatId, userId) {
  const r = await pool.query('SELECT COUNT(*)::int AS n FROM warnings WHERE chat_id=$1 AND user_id=$2', [String(chatId), String(userId)]);
  return r.rows[0].n;
}
function parseTarget(ctx) {
  const replyUser = ctx.message?.reply_to_message?.from;
  if (replyUser) return replyUser;
  const entities = ctx.message?.entities || [];
  for (const ent of entities) if (ent.type === 'text_mention' && ent.user) return ent.user;
  const args = String(ctx.message?.text || '').trim().split(/\s+/).slice(1);
  const id = args.find(x => /^\d{5,}$/.test(x));
  if (id) return { id: Number(id), first_name: "A'zo" };
  const username = args.find(x => /^@?[A-Za-z0-9_]{5,32}$/.test(x));
  return username ? { username: username.replace(/^@/, '') } : null;
}
async function getTarget(ctx) {
  const target = parseTarget(ctx);
  if (!target) return null;
  if (target.id) return target;
  if (target.username) {
    const r = await pool.query(`SELECT user_id,username,first_name FROM user_cache WHERE chat_id=$1 AND LOWER(username)=LOWER($2) LIMIT 1`, [String(ctx.chat.id), target.username]);
    if (r.rows[0]) return { id: Number(r.rows[0].user_id), username: r.rows[0].username, first_name: r.rows[0].first_name };
  }
  return null;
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

const helpText = `
<b>🛡 TENERO HELP BOT — BUYRUQLAR</b>

<b>Moderatsiya</b>
<code>.ban</code> — Guruhdan bloklash
<code>.unban</code> — Bandan chiqarish
<code>.kick</code> — Guruhdan haydash
<code>.warn</code> — Ogohlantirish (3 ta = 10 soat mute)
<code>.unwarn</code> — Oxirgi ogohlantirishni olish
<code>.mute</code> — Muddatsiz mute
<code>.mute 1m</code> / <code>.mute 1h</code> — Vaqtli mute
<code>.unmute</code> — Muteni bekor qilish
<code>.pin</code> / <code>.unpin</code> — Xabarni qadash/olish
<code>.admin</code> / <code>.admin x7</code> — Admin qilish
<code>.unadmin</code> — Adminlikni olish
<code>.del</code> / <code>.del flood</code> — Reply qilingan xabarni o‘chirish
<code>.info</code> — A’zo ma’lumoti
<code>@admins</code> — Adminlardan yordam so‘rash

<b>Kalkulyator</b>
<code>12*5</code>, <code>(20+4)/2</code>, <code>sqrt(144)</code>, <code>2^8</code>

<i>Moderatsiya buyruqlarida nishon foydalanuvchining xabariga reply qiling yoki uning ID/oldin yozgan @username'ini kiriting.</i>`;

function startKeyboard() {
  const addUrl = BOT_USERNAME ? `https://t.me/${BOT_USERNAME}?startgroup=true` : 'https://t.me/BotFather';
  return Markup.inlineKeyboard([
    [Markup.button.url('➕ Guruhga qo‘shish', addUrl)],
    [Markup.button.callback('📚 Buyruqlar', 'help')],
    [Markup.button.url('📰 Yangiliklar', NEWS_URL), Markup.button.url('👨‍💻 Dasturchi', `https://t.me/${OWNER_USERNAME}`)]
  ]);
}

bot.start(async ctx => {
  await saveUser(ctx);
  await ctx.reply(`👋 <b>Salom! Men TENERO HELP BOT — guruh nazoratchisiman.</b>\n\nMeni guruhingizga qo‘shib, administrator huquqlarini bering. Guruhingizni tartibda saqlashga yordam beraman.\n\n👑 Owner: @${esc(OWNER_USERNAME)}\n\n👇 Tugmalardan foydalaning.`, { ...html, ...startKeyboard() });
});
bot.command('help', ctx => ctx.reply(helpText, html));
bot.action('help', async ctx => { await ctx.answerCbQuery(); await ctx.reply(helpText, html); });
bot.action('news', async ctx => { await ctx.answerCbQuery(); await ctx.reply(`📰 Yangiliklar: ${NEWS_URL}`); });

bot.on('my_chat_member', async ctx => {
  const update = ctx.update.my_chat_member;
  const status = update.new_chat_member.status;
  if (['member', 'administrator'].includes(status)) {
    await saveGroup(ctx);
    if (status === 'administrator') await ctx.reply('Assalomu alaykum! Men TENERO HELP BOT nazoratchisiman. Kerakli administrator huquqlarim berilsa, ishni boshlayman. Buyruqlar: .help');
  } else if (['left', 'kicked'].includes(status)) {
    await pool.query('UPDATE groups_seen SET active=FALSE WHERE chat_id=$1', [String(ctx.chat.id)]);
  }
});
bot.on('chat_member', async ctx => {
  const u = ctx.update.chat_member;
  const oldStatus = u.old_chat_member.status;
  const newStatus = u.new_chat_member.status;
  if (['left', 'kicked'].includes(oldStatus) && ['member', 'administrator', 'restricted'].includes(newStatus)) {
    await pool.query(`INSERT INTO joins(chat_id,user_id,joined_at) VALUES($1,$2,NOW()) ON CONFLICT(chat_id,user_id) DO UPDATE SET joined_at=NOW()`, [String(ctx.chat.id), String(u.new_chat_member.user.id)]);
  }
});

async function moderation(ctx, command) {
  if (ctx.chat.type === 'private') return;
  if (!await gate(ctx)) return;
  const target = await getTarget(ctx);
  if (!target?.id) return ctx.reply('⚠️ A’zoning xabariga reply qiling yoki guruhda oldin yozgan @username/ID sini kiriting.');
  const id = Number(target.id);
  const mention = userLink(id, target.first_name || target.username || "A'zo");
  const args = String(ctx.message.text || '').trim().split(/\s+/);
  if (id === Number(OWNER_ID)) return ctx.reply('Ownerga bu amalni bajarmayman.');
  try {
    if (command === 'ban' || command === 'kick') {
      await ctx.telegram.banChatMember(ctx.chat.id, id);
      if (command === 'kick') await ctx.telegram.unbanChatMember(ctx.chat.id, id, { only_if_banned: true });
      return ctx.reply(command === 'ban' ? `⛔ ${mention} guruhdan bloklandi.` : `🚪 ${mention} guruhdan haydaldi.`, html);
    }
    if (command === 'unban') {
      await ctx.telegram.unbanChatMember(ctx.chat.id, id, { only_if_banned: true });
      return ctx.reply(`✅ ${mention} ban'dan chiqarildi.`, html);
    }
    if (command === 'mute' || command === 'unmute') {
      let untilDate;
      if (command === 'mute' && args[1]) {
        const match = args[1].match(/^(\d+)(m|h|d)$/i);
        if (!match || Number(match[1]) < 1) return ctx.reply('Vaqt formati: .mute 1m, .mute 1h yoki .mute 1d');
        const factor = { m: 60, h: 3600, d: 86400 }[match[2].toLowerCase()];
        untilDate = Math.floor(Date.now() / 1000) + Number(match[1]) * factor;
      }
      const options = { permissions: command === 'mute' ? mutePermissions : unmutePermissions };
      if (untilDate) options.until_date = untilDate;
      await ctx.telegram.restrictChatMember(ctx.chat.id, id, options);
      if (command === 'unmute') return ctx.reply(`✅ Mute bekor qilindi: ${mention}`, html);
      return ctx.reply(`${mention} [<code>${id}</code>] yoza olmaslik rejimiga tushdi 🔇`, {
        ...html,
        reply_markup: { inline_keyboard: [[{ text: '↩️ Bekor qilish', callback_data: `unmute:${ctx.chat.id}:${id}` }]] }
      });
    }
    if (command === 'warn') {
      await pool.query('INSERT INTO warnings(chat_id,user_id,reason) VALUES($1,$2,$3)', [String(ctx.chat.id), String(id), args.slice(1).join(' ')]);
      const count = await warningCount(ctx.chat.id, id);
      if (count >= 3) {
        await ctx.telegram.restrictChatMember(ctx.chat.id, id, { permissions: mutePermissions, until_date: Math.floor(Date.now() / 1000) + 36000 });
        return ctx.reply(`${mention} [<code>${id}</code>] ogohlantirildi (${count}/3).\n🔇 10 soatga mute qilindi.`, html);
      }
      return ctx.reply(`${mention} [<code>${id}</code>] ogohlantirildi (${count}/3).`, {
        ...html,
        reply_markup: { inline_keyboard: [[{ text: '↩️ Bekor qilish', callback_data: `unwarn:${ctx.chat.id}:${id}` }, { text: '➕ +1', callback_data: `warnplus:${ctx.chat.id}:${id}` }]] }
      });
    }
    if (command === 'unwarn') {
      const r = await pool.query(`DELETE FROM warnings WHERE id=(SELECT id FROM warnings WHERE chat_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT 1)`, [String(ctx.chat.id), String(id)]);
      return ctx.reply(r.rowCount ? `✅ Ogohlantirish bekor qilindi. (${await warningCount(ctx.chat.id, id)}/3)` : 'Ogohlantirish topilmadi.');
    }
    if (command === 'admin' || command === 'unadmin') {
      const me = await ctx.telegram.getChatMember(ctx.chat.id, ctx.botInfo.id);
      if (me.status !== 'creator' && !me.can_promote_members) return ctx.reply('⚠️ Botga “Add new admins / Promote members” huquqini bering.');
      const promote = command === 'admin';
      await ctx.telegram.promoteChatMember(ctx.chat.id, id, {
        can_manage_chat: promote, can_delete_messages: promote, can_manage_video_chats: false,
        can_restrict_members: promote, can_promote_members: false, can_change_info: false,
        can_invite_users: promote, can_pin_messages: promote, can_manage_topics: false
      });
      if (promote) {
        const title = args.slice(1).join(' ').replace(/^@/, '').slice(0, 16);
        if (title) await ctx.telegram.setChatAdministratorCustomTitle(ctx.chat.id, id, title).catch(() => {});
        return ctx.reply(`${mention} 👮🏻‍♂️ Admin qilindi ✅`, {
          ...html,
          reply_markup: { inline_keyboard: [[{ text: '↩️ Bekor qilish', callback_data: `unadmin:${ctx.chat.id}:${id}` }]] }
        });
      }
      return ctx.reply(`✅ ${mention} adminlikdan olindi.`, html);
    }
  } catch (err) {
    console.error(`Moderation ${command}:`, err);
    return ctx.reply(`❌ Amal bajarilmadi. Bot huquqlari va nishon foydalanuvchining admin emasligini tekshiring.\n<code>${esc(err.description || err.message || 'Telegram API xatosi')}</code>`, html);
  }
}

const commandAliases = {
  '.ban': 'ban', '/ban': 'ban', '.unban': 'unban', '/unban': 'unban',
  '.kick': 'kick', '/kick': 'kick', '.warn': 'warn', '/warn': 'warn',
  '.unwarn': 'unwarn', '/unwarn': 'unwarn', '.mute': 'mute', '/mute': 'mute',
  '.unmute': 'unmute', '/unmute': 'unmute', '.admin': 'admin', '.unadmin': 'unadmin'
};

bot.on('message', async ctx => {
  try {
    await saveUser(ctx);
    const msg = ctx.message;
    if (!msg) return;
    if (ctx.chat.type === 'private') {
      if (isOwner(ctx) && pendingBroadcast.has(OWNER_ID)) {
        pendingBroadcast.delete(OWNER_ID);
        const groups = await pool.query('SELECT chat_id FROM groups_seen WHERE active=TRUE');
        const users = await pool.query('SELECT user_id FROM users_seen');
        let sent = 0;
        for (const row of [...groups.rows.map(x => x.chat_id), ...users.rows.map(x => x.user_id)]) {
          try { await ctx.telegram.copyMessage(row, ctx.chat.id, msg.message_id); sent++; } catch {}
        }
        return ctx.reply(`Tarqatish yakunlandi: ${sent} ta chatga yuborildi.`);
      }
      return;
    }
    await saveGroup(ctx);
    const text = msg.text || '';
    await cacheUser(ctx.chat.id, msg.from);
    if (msg.reply_to_message?.from) await cacheUser(ctx.chat.id, msg.reply_to_message.from);
    const first = (text.trim().split(/\s+/)[0] || '').toLowerCase();

    if (['.help', '/help', '.commands'].includes(first)) return ctx.reply(helpText, html);
    if (first === '.admins' || first === '/admins') return ctx.reply('📢 Guruh administratorlari ogohlantirildi.');

    if (first === '.pin' || first === '/pin') {
      if (!await gate(ctx)) return;
      if (!msg.reply_to_message) return ctx.reply('Qadamoqchi bo‘lgan xabarga reply qiling.');
      await ctx.telegram.pinChatMessage(ctx.chat.id, msg.reply_to_message.message_id);
      return ctx.reply('📌 Xabar qadaldi.');
    }
    if (first === '.unpin' || first === '/unpin') {
      if (!await gate(ctx)) return;
      await ctx.telegram.unpinChatMessage(ctx.chat.id);
      return ctx.reply('📌 Qadalgan xabar olib tashlandi.');
    }
    if (first === '.del') {
      if (!await gate(ctx)) return;
      if (!msg.reply_to_message) return ctx.reply('O‘chirmoqchi bo‘lgan xabarga reply qiling: .del');
      const reason = text.trim().split(/\s+/).slice(1).join(' ');
      const victim = msg.reply_to_message.from?.first_name || "A'zo";
      await ctx.telegram.deleteMessage(ctx.chat.id, msg.reply_to_message.message_id);
      await ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(() => {});
      if (reason) await ctx.reply(`Hurmatli ${esc(victim)}, sizning xabaringiz o‘chirib tashlandi. Sababi: ${esc(reason)}.`, html);
      return;
    }
    if (first === '@admins' || text.toLowerCase().startsWith('@admins ')) {
      const details = text.replace(/^@admins\s*/i, '').trim() || 'Yordam kerak';
      const payload = `🆘 <b>Yordam so‘rovi</b>\nGuruh: ${esc(ctx.chat.title)}\nKimdan: ${userLink(ctx.from.id, ctx.from.first_name)}\n\n${esc(details)}`;
      let sent = 0;
      const admins = await ctx.getChatAdministrators().catch(() => []);
      for (const a of admins) {
        if (a.user.is_bot) continue;
        try { await ctx.telegram.sendMessage(a.user.id, payload, html); sent++; } catch {}
      }
      try { await ctx.telegram.sendMessage(OWNER_ID, payload, html); sent++; } catch {}
      return ctx.reply(sent ? '🆘 Yordam so‘rovi admin va ownerga yuborildi.' : '🆘 Adminlar va owner botga avval /start bosishi kerak.');
    }
    if (first === '.info' || first === '/info') {
      const target = await getTarget(ctx);
      if (!target?.id) return ctx.reply('A’zoning xabariga reply qiling yoki ID kiriting.');
      const member = await ctx.telegram.getChatMember(ctx.chat.id, target.id).catch(() => null);
      const count = await warningCount(ctx.chat.id, target.id);
      const joined = await pool.query('SELECT joined_at FROM joins WHERE chat_id=$1 AND user_id=$2', [String(ctx.chat.id), String(target.id)]);
      const user = member?.user || target;
      const joinedText = joined.rows[0]?.joined_at ? new Date(joined.rows[0].joined_at).toLocaleString('uz-UZ', { timeZone: 'Asia/Tashkent', hour12: false }) : 'Bot kuzatuvi yoqilganidan keyin aniqlanadi';
      return ctx.reply(`🆔 ID: <code>${target.id}</code> #id${target.id}\n👱 Ism: ${esc(user.first_name || "Noma'lum")}\n🌐 Username: ${user.username ? '@' + esc(user.username) : 'yo‘q'}\n👀 Holat: ${esc(member?.status || 'Noma’lum')}\n❕ Ogohlantirish: ${count}/3\n⤵️ Qo‘shilish: ${esc(joinedText)}`, {
        ...html,
        reply_markup: { inline_keyboard: [
          [{ text: '⚠️ 1 ta ogohlantirish', callback_data: `infowarn:${ctx.chat.id}:${target.id}` }],
          [{ text: '🔇 Mute', callback_data: `infomute:${ctx.chat.id}:${target.id}` }],
          [{ text: '🚪 Guruhdan haydash', callback_data: `infokick:${ctx.chat.id}:${target.id}` }]
        ] }
      });
    }
    if (commandAliases[first]) return moderation(ctx, commandAliases[first]);

    // Safe arithmetic-only calculator. It does not evaluate names or arbitrary code.
    if (text.length < 100 && /^[0-9+\-*/().,%^!×÷\s]+$/.test(text.trim()) && /[+\-*/×÷^%]/.test(text)) {
      try {
        const result = evaluate(text.replace(/×/g, '*').replace(/÷/g, '/'));
        if (typeof result === 'number' && Number.isFinite(result) && Math.abs(result) < 1e15) {
          return ctx.reply(`🧮 <b>Javob:</b> <code>${Number(result.toPrecision(12))}</code>`, { ...html, reply_to_message_id: msg.message_id });
        }
      } catch {}
    }
  } catch (err) {
    console.error('Message handler error:', err);
  }
});

async function callbackGate(ctx, chatId) {
  try {
    const m = await ctx.telegram.getChatMember(chatId, ctx.from.id);
    if (!['creator', 'administrator'].includes(m.status)) {
      await ctx.answerCbQuery('Bu tugma faqat adminlar uchun.', { show_alert: true });
      return false;
    }
    return true;
  } catch {
    await ctx.answerCbQuery('Amalni tekshirib bo‘lmadi.', { show_alert: true });
    return false;
  }
}
bot.action(/^(unmute|unadmin|unwarn|warnplus|infowarn|infomute|infokick):(-?\d+):(\d+)$/, async ctx => {
  const [, action, chatId, userId] = ctx.match;
  if (!await callbackGate(ctx, chatId)) return;
  try {
    if (action === 'unmute') {
      await ctx.telegram.restrictChatMember(chatId, Number(userId), { permissions: unmutePermissions });
      await ctx.editMessageText('✅ Mute bekor qilindi.').catch(() => {});
    } else if (action === 'unadmin') {
      await ctx.telegram.promoteChatMember(chatId, Number(userId), { can_manage_chat: false, can_delete_messages: false, can_manage_video_chats: false, can_restrict_members: false, can_promote_members: false, can_change_info: false, can_invite_users: false, can_pin_messages: false, can_manage_topics: false });
      await ctx.editMessageText('✅ Adminlik bekor qilindi.').catch(() => {});
    } else if (action === 'unwarn') {
      await pool.query(`DELETE FROM warnings WHERE id=(SELECT id FROM warnings WHERE chat_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT 1)`, [String(chatId), String(userId)]);
      await ctx.editMessageText(`✅ Ogohlantirish bekor qilindi. (${await warningCount(chatId, userId)}/3)`).catch(() => {});
    } else if (action === 'warnplus' || action === 'infowarn') {
      await pool.query('INSERT INTO warnings(chat_id,user_id,reason) VALUES($1,$2,$3)', [String(chatId), String(userId), '']);
      const count = await warningCount(chatId, userId);
      if (count >= 3) await ctx.telegram.restrictChatMember(chatId, Number(userId), { permissions: mutePermissions, until_date: Math.floor(Date.now() / 1000) + 36000 });
      await ctx.editMessageText(`⚠️ Ogohlantirish qo‘shildi (${count}/3).${count >= 3 ? '\n🔇 10 soatga mute qilindi.' : ''}`).catch(() => {});
    } else if (action === 'infomute') {
      await ctx.telegram.restrictChatMember(chatId, Number(userId), { permissions: mutePermissions });
      await ctx.editMessageText('🔇 Mute qilindi.').catch(() => {});
    } else if (action === 'infokick') {
      await ctx.telegram.banChatMember(chatId, Number(userId));
      await ctx.telegram.unbanChatMember(chatId, Number(userId), { only_if_banned: true });
      await ctx.editMessageText('🚪 A’zo guruhdan haydaldi.').catch(() => {});
    }
    await ctx.answerCbQuery('Bajarildi.');
  } catch (err) {
    console.error('Callback error:', err);
    await ctx.answerCbQuery('Xatolik: bot huquqlarini tekshiring.', { show_alert: true }).catch(() => {});
  }
});

bot.command('admin', async ctx => {
  if (!isOwner(ctx)) return ctx.reply('⛔ Bu panel faqat owner uchun.');
  const [users, groups, warns] = await Promise.all([
    pool.query('SELECT COUNT(*)::int n FROM users_seen'),
    pool.query('SELECT COUNT(*)::int n FROM groups_seen WHERE active=TRUE'),
    pool.query("SELECT COUNT(*)::int n FROM warnings WHERE created_at >= date_trunc('day', NOW())")
  ]);
  const today = await pool.query("SELECT COUNT(*)::int n FROM users_seen WHERE started_at >= date_trunc('day', NOW())");
  const message = `👑 <b>TENERO ADMIN PANEL</b>\n\n👤 Jami foydalanuvchilar: ${users.rows[0].n}\n🆕 Bugun botga kirganlar: ${today.rows[0].n}\n👥 Aktiv guruhlar: ${groups.rows[0].n}\n⚠️ Bugungi ogohlantirishlar: ${warns.rows[0].n}\n\nYangiliklar kanali: ${esc(NEWS_URL)}`;
  return ctx.reply(message, { ...html, reply_markup: { inline_keyboard: [[{ text: '📣 Xabar tarqatish', callback_data: 'broadcast_start' }], [{ text: '🔄 Statistikani yangilash', callback_data: 'admin_stats' }]] } });
});
bot.action('admin_stats', async ctx => {
  if (!isOwner(ctx)) return ctx.answerCbQuery('Ruxsat yo‘q.', { show_alert: true });
  await ctx.answerCbQuery();
  const [u,g,w] = await Promise.all([
    pool.query('SELECT COUNT(*)::int n FROM users_seen'),
    pool.query('SELECT COUNT(*)::int n FROM groups_seen WHERE active=TRUE'),
    pool.query("SELECT COUNT(*)::int n FROM warnings WHERE created_at >= date_trunc('day', NOW())")
  ]);
  await ctx.reply(`📊 Statistika\n👤 Foydalanuvchilar: ${u.rows[0].n}\n👥 Aktiv guruhlar: ${g.rows[0].n}\n⚠️ Bugungi warnlar: ${w.rows[0].n}`);
});
bot.action('broadcast_start', async ctx => {
  if (!isOwner(ctx)) return ctx.answerCbQuery('Ruxsat yo‘q.', { show_alert: true });
  pendingBroadcast.add(OWNER_ID);
  await ctx.answerCbQuery();
  await ctx.reply('📣 Tarqatiladigan xabarni yuboring. Bot uni barcha saqlangan foydalanuvchi va aktiv guruhlarga nusxalaydi. Bekor qilish: /cancel');
});
bot.command('cancel', async ctx => {
  if (!isOwner(ctx)) return;
  pendingBroadcast.delete(OWNER_ID);
  return ctx.reply('Bekor qilindi.');
});

bot.catch((err, ctx) => console.error('Telegraf error:', err, 'update:', ctx?.update?.update_id));

async function main() {
  await initDb();
  const port = Number(process.env.PORT || 3000);
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('TENERO HELP BOT is running');
  });
  server.listen(port, '0.0.0.0', () => console.log(`HTTP health server listening on ${port}`));
  await bot.launch({ allowedUpdates: ['message', 'callback_query', 'my_chat_member', 'chat_member'] });
  console.log('TENERO HELP BOT started');
}
main().catch(err => { console.error('Startup failed:', err); process.exit(1); });
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
