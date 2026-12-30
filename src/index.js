require("dotenv").config();
const http = require("node:http");
const { Telegraf, Markup } = require("telegraf");
const { evaluate } = require("mathjs");
const cron = require("node-cron");
const { pool, initDb } = require("./db");
const { getMarket, parseMarket } = require("./market");

if (!process.env.BOT_TOKEN || !process.env.DATABASE_URL || !process.env.OWNER_ID) {
  throw new Error("Set BOT_TOKEN, DATABASE_URL and OWNER_ID in environment variables.");
}
const bot = new Telegraf(process.env.BOT_TOKEN);
const OWNER = String(process.env.OWNER_ID);
const username = process.env.OWNER_USERNAME || "x7fan";
const games = new Map();
const pendingBroadcast = new Set();

const mainKeyboard = Markup.inlineKeyboard([
  [Markup.button.url("➕ Guruhga qo'shish", `https://t.me/${process.env.BOT_USERNAME || "YOUR_BOT_USERNAME"}?startgroup=true`)],
  [Markup.button.callback("📚 Buyruqlar", "commands"), Markup.button.callback("📰 Yangilik", "news")],
  [Markup.button.url("👨‍💻 Dasturchi", `https://t.me/${username}`)]
]);
const helpText = `<b>📚 ZOHIR HELPER — BUYRUQLAR</b>

<b>Moderatsiya</b>
/ban — reply qilingan odamni bloklash
/kick — guruhdan chiqarish
/mute 10m — vaqtincha yozishni cheklash
/unmute — cheklovni olib tashlash
/warn — ogohlantirish
/warnings — ogohlantirishlar soni
/pin va /unpin — xabarni mahkamlash
/purge 10 — oxirgi xabarlarni o'chirish
/lock va /unlock — yozishni yopish/ochish
/slowmode 10 — sekin rejim

<b>Market va kalkulator</b>
1 ton | 10 usd | 50 stars | 100 rub
1+1 | (5*8)/2 | sqrt(144)

<b>O'yinlar</b>
/game — o'yin xonasi
/pollnow — qiziqarli so'rovnoma
/addsticker — sticker xabariga reply qilib saqlash

<i>Moderatsiya buyruqlarida ko'pincha foydalanuvchi xabariga reply qilish kerak.</i>`;

function isOwner(ctx) { return String(ctx.from?.id) === OWNER; }
async function isAdmin(ctx) {
  try {
    const m = await ctx.telegram.getChatMember(ctx.chat.id, ctx.from.id);
    return ["creator", "administrator"].includes(m.status);
  } catch { return false; }
}
async function requireAdmin(ctx) {
  if (!(await isAdmin(ctx))) { await ctx.reply("⛔ Bu buyruq faqat guruh adminlari uchun."); return false; }
  return true;
}
function targetId(ctx) { return ctx.message?.reply_to_message?.from?.id; }
function durationMs(s) {
  const m = String(s || "").match(/^(\d+)(m|h|d)$/i);
  if (!m) return null;
  return Number(m[1]) * ({m:60000,h:3600000,d:86400000}[m[2].toLowerCase()]);
}
function safeMath(s) {
  if (s.length > 100 || !/^[0-9+\-*/().,%^!\s√πe]+$/i.test(s)) return null;
  try {
    const result = evaluate(s.replace(/×/g,"*").replace(/÷/g,"/").replace(/,/g,"."));
    if (typeof result !== "number" || !Number.isFinite(result) || Math.abs(result) > 1e15) return null;
    return Number(result.toPrecision(12));
  } catch { return null; }
}

bot.start(async ctx => {
  await ctx.reply(
    `👋 <b>Salom! Men Zohir Helper rasmiy botiman.</b>\n\nGuruhingizni tartibda saqlash, kurslarni bilish, hisob-kitob va birga o'yin o'ynash — hammasi bitta botda.\n\n👨‍💻 Owner: @${username}`,
    { parse_mode: "HTML", ...mainKeyboard }
  );
});
bot.action("commands", ctx => ctx.editMessageText(helpText, { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("⬅️ Orqaga", "home")]]) }));
bot.action("home", ctx => ctx.editMessageText("👋 Zohir Helper — barcha xizmatlar bir joyda.", mainKeyboard));
bot.action("news", async ctx => {
  const channel = process.env.NEWS_CHANNEL;
  await ctx.answerCbQuery();
  await ctx.reply(channel ? `📰 Yangiliklar: ${channel}` : "📰 Yangilik kanali hali sozlanmagan.");
});
bot.command("help", ctx => ctx.reply(helpText, { parse_mode: "HTML" }));
bot.command("panel", async ctx => {
  if (!isOwner(ctx)) return ctx.reply("⛔ Owner uchun.");
  return ctx.reply("⚙️ <b>OWNER PANEL</b>\n\nReklama yuborish uchun /broadcast buyrug'ini yuboring.\nYangilik kanalini o'zgartirish: /setnews @kanal yoki https://t.me/kanal\nSticker: guruhda stickerga reply qilib /addsticker.", { parse_mode: "HTML" });
});
bot.command("setnews", async ctx => {
  if (!isOwner(ctx)) return;
  const v = ctx.message.text.split(" ").slice(1).join(" ").trim();
  if (!v) return ctx.reply("Foydalanish: /setnews @kanal");
  await pool.query("INSERT INTO settings(chat_id,key,value) VALUES('global','news',$1) ON CONFLICT(chat_id,key) DO UPDATE SET value=$1",[v]);
  await ctx.reply("✅ Yangilik manzili saqlandi. Render env'dagi NEWS_CHANNEL ham ishlaydi.");
});
bot.command("broadcast", async ctx => {
  if (!isOwner(ctx)) return;
  pendingBroadcast.add(String(ctx.from.id));
  ctx.reply("📢 Keyingi yuborgan xabaringiz (matn, rasm, video, voice, GIF yoki sticker) bot bilan suhbat boshlagan foydalanuvchilarga va bot xabar yuborish huquqiga ega bo'lgan guruhlarga yuboriladi. Bekor qilish: /cancel.");
});
bot.command("cancel", ctx => { pendingBroadcast.delete(String(ctx.from.id)); ctx.reply("Bekor qilindi."); });

bot.command("addsticker", async ctx => {
  if (!ctx.chat || ctx.chat.type === "private" || !(await requireAdmin(ctx))) return;
  const s = ctx.message.reply_to_message?.sticker;
  if (!s) return ctx.reply("Sticker xabariga reply qilib /addsticker yuboring.");
  await pool.query("INSERT INTO stickers(file_id,added_by) VALUES($1,$2) ON CONFLICT DO NOTHING",[s.file_id,String(ctx.from.id)]);
  ctx.reply("✅ Sticker saqlandi.");
});

async function moderate(ctx, action) {
  if (!ctx.chat || ctx.chat.type === "private" || !(await requireAdmin(ctx))) return;
  const uid = targetId(ctx);
  if (!uid) return ctx.reply("⚠️ Foydalanuvchining xabariga reply qiling.");
  if (String(uid) === OWNER) return ctx.reply("Ownerga bu amalni bajarmayman.");
  const me = await ctx.telegram.getChatMember(ctx.chat.id, ctx.botInfo.id);
  if (me.status !== "administrator") return ctx.reply("Botga admin huquqi bering.");
  try {
    if (action === "ban" || action === "kick") await ctx.telegram.banChatMember(ctx.chat.id, uid);
    if (action === "kick") await ctx.telegram.unbanChatMember(ctx.chat.id, uid);
    if (action === "unban") await ctx.telegram.unbanChatMember(ctx.chat.id, uid);
    if (action === "unmute") await ctx.telegram.restrictChatMember(ctx.chat.id, uid, { permissions: { can_send_messages:true, can_send_audios:true, can_send_documents:true, can_send_photos:true, can_send_videos:true, can_send_polls:true, can_send_other_messages:true, can_add_web_page_previews:true } });
    if (action === "mute") {
      const arg = ctx.message.text.split(" ")[1] || "10m", ms = durationMs(arg);
      if (!ms || ms > 30*86400000) return ctx.reply("Vaqt: 10m, 2h yoki 1d. Maksimum 30d.");
      await ctx.telegram.restrictChatMember(ctx.chat.id, uid, { permissions: { can_send_messages:false, can_send_audios:false, can_send_documents:false, can_send_photos:false, can_send_videos:false, can_send_polls:false, can_send_other_messages:false, can_add_web_page_previews:false }, until_date: Math.floor((Date.now()+ms)/1000) });
    }
    if (action === "warn") await pool.query("INSERT INTO warnings(chat_id,user_id,reason) VALUES($1,$2,$3)",[String(ctx.chat.id),String(uid),ctx.message.text.split(" ").slice(1).join(" ") || "Sababsiz"]);
    if (action === "warn") {
      const r = await pool.query("SELECT COUNT(*)::int n FROM warnings WHERE chat_id=$1 AND user_id=$2",[String(ctx.chat.id),String(uid)]);
      return ctx.reply(`⚠️ <a href="tg://user?id=${uid}">Foydalanuvchi</a> ogohlantirildi. Jami: ${r.rows[0].n}`,{parse_mode:"HTML"});
    }
    ctx.reply(action === "mute" ? `🔇 ${uid} vaqtincha mute qilindi.` : `✅ Amal bajarildi: ${action}`);
  } catch(e) { ctx.reply("❌ Amal bajarilmadi. Bot admin huquqi va target foydalanuvchi rolini tekshiring."); }
}
for (const a of ["ban","kick","unban","mute","unmute","warn"]) bot.command(a, ctx => moderate(ctx,a));
bot.command("warnings", async ctx => {
  const uid = targetId(ctx) || ctx.from.id;
  const r = await pool.query("SELECT COUNT(*)::int n FROM warnings WHERE chat_id=$1 AND user_id=$2",[String(ctx.chat.id),String(uid)]);
  ctx.reply(`⚠️ Ogohlantirishlar: ${r.rows[0].n}`);
});
bot.command("pin", async ctx => { if (await requireAdmin(ctx)) { if (!ctx.message.reply_to_message) return ctx.reply("Xabarga reply qiling."); try { await ctx.telegram.pinChatMessage(ctx.chat.id, ctx.message.reply_to_message.message_id); } catch { ctx.reply("Pin uchun botga huquq bering."); } } });
bot.command("unpin", async ctx => { if (await requireAdmin(ctx)) { try { await ctx.unpinChatMessage(); } catch { ctx.reply("Unpin bajarilmadi."); } } });
bot.command("purge", async ctx => {
  if (!(await requireAdmin(ctx))) return;
  const n = Math.min(100, Math.max(1, Number(ctx.message.text.split(" ")[1] || 10)));
  const start = ctx.message.message_id;
  let done = 0;
  for (let i=0;i<n;i++) { try { await ctx.deleteMessage(start-i); done++; } catch {} }
  ctx.reply(`🧹 ${done} ta xabar o'chirildi.`);
});
bot.command("lock", async ctx => { if (await requireAdmin(ctx)) try { await ctx.setChatPermissions({can_send_messages:false}); ctx.reply("🔒 Guruh yozish uchun yopildi."); } catch { ctx.reply("Botga kerakli huquq bering."); } });
bot.command("unlock", async ctx => { if (await requireAdmin(ctx)) try { await ctx.setChatPermissions({can_send_messages:true,can_send_audios:true,can_send_documents:true,can_send_photos:true,can_send_videos:true,can_send_polls:true,can_send_other_messages:true,can_add_web_page_previews:true}); ctx.reply("🔓 Guruh ochildi."); } catch { ctx.reply("Amal bajarilmadi."); } });

bot.command("market", async ctx => {
  try { ctx.replyWithHTML(await getMarket(1,"ton")); } catch { ctx.reply("Market kursini olishda xatolik. Birozdan keyin urinib ko'ring."); }
});
bot.command("game", async ctx => {
  const id = `${ctx.chat.id}:${ctx.message.message_id}`;
  games.set(id,{chat:ctx.chat.id,owner:ctx.from.id,players:[ctx.from.id],stage:"join",created:Date.now()});
  ctx.reply("🎮 <b>O'yin xonasi ochildi!</b>\nTosh-qaychi-qog'oz — 4 kishigacha.\nIshtirok eting va boshlash tugmasini bosing.",{
    parse_mode:"HTML",
    ...Markup.inlineKeyboard([[Markup.button.callback("➕ Qo'shilish","join:"+id)],[Markup.button.callback("▶️ Boshlash","begin:"+id)]])
  });
});
bot.action(/^join:(.+)$/, async ctx => {
  const g=games.get(ctx.match[1]); if(!g || g.stage!=="join") return ctx.answerCbQuery("O'yin yopilgan.");
  if(!g.players.includes(ctx.from.id) && g.players.length<4) g.players.push(ctx.from.id);
  await ctx.answerCbQuery("Ro'yxatga qo'shildingiz.");
  await ctx.editMessageText(`🎮 O'yinchilar: ${g.players.length}/4\n${g.players.map((x,i)=>`${i+1}. <a href="tg://user?id=${x}">O'yinchi</a>`).join("\n")}`,{parse_mode:"HTML",...Markup.inlineKeyboard([[Markup.button.callback("➕ Qo'shilish","join:"+ctx.match[1])],[Markup.button.callback("▶️ Boshlash","begin:"+ctx.match[1])]])});
});
bot.action(/^begin:(.+)$/, async ctx => {
  const g=games.get(ctx.match[1]); if(!g || ctx.from.id!==g.owner) return ctx.answerCbQuery("Faqat xona egasi boshlaydi.");
  if(g.players.length<2) return ctx.answerCbQuery("Kamida 2 o'yinchi kerak.");
  g.stage="play"; g.choices={};
  await ctx.editMessageText("✊ Tosh-qaychi-qog'oz!\nHar bir o'yinchi o'z tanlovini bosing. Tanlovlar yashirin.",{...Markup.inlineKeyboard([[Markup.button.callback("✊ Tosh","rps:"+ctx.match[1]+":rock"),Markup.button.callback("✌️ Qaychi","rps:"+ctx.match[1]+":scissors"),Markup.button.callback("✋ Qog'oz","rps:"+ctx.match[1]+":paper")]])});
});
bot.action(/^rps:(.+):(rock|scissors|paper)$/, async ctx => {
  const g=games.get(ctx.match[1]); if(!g || g.stage!=="play" || !g.players.includes(ctx.from.id)) return ctx.answerCbQuery("Siz bu o'yinda emassiz.");
  g.choices[ctx.from.id]=ctx.match[2]; await ctx.answerCbQuery("Tanlov qabul qilindi.");
  if(g.players.every(p=>g.choices[p])) {
    const score={rock:0,scissors:0,paper:0};
    const vals=g.players.map(p=>g.choices[p]);
    const unique=[...new Set(vals)];
    let losers=[];
    if(unique.length===2) {
      const win=unique.includes("rock")&&unique.includes("scissors")?"rock":unique.includes("scissors")&&unique.includes("paper")?"scissors":"paper";
      losers=g.players.filter(p=>g.choices[p]!==win);
    }
    const result=unique.length===1?"Durrang!":`Yutqazgan(lar): ${losers.map(p=>`<a href="tg://user?id=${p}">o'yinchi</a>`).join(", ")}`;
    g.stage="done";
    await ctx.reply(`🏁 <b>O'yin tugadi!</b>\n${result}\n\nEndi guruh ovoz berib kulgili, ixtiyoriy topshiriq tanlashi mumkin.`,{parse_mode:"HTML",...Markup.inlineKeyboard([[Markup.button.callback("😂 Topshiriq tanlash","penalty:"+ctx.match[1])]])});
  }
});
bot.action(/^penalty:(.+)$/, async ctx => {
  const tasks=["Keyingi 3 xabarda faqat emoji ishlating 😂","Guruhga bitta kulgili maqol yozing.","1 daqiqa davomida o'zingizni sport sharhlovchisi deb tasavvur qiling.","Guruhdagi bir kishiga samimiy kompliment yozing."];
  const task=tasks[Math.floor(Math.random()*tasks.length)];
  await ctx.answerCbQuery("Topshiriq tanlandi!");
  await ctx.replyWithPoll("😂 O'yin topshirig'i: "+task,["Bajaraman 😎","Keyingi safar 😅"],{is_anonymous:false});
  games.delete(ctx.match[1]);
});
bot.command("pollnow", async ctx => {
  if (ctx.chat.type==="private") return;
  const qs=["Bugun kim eng ko'p kuldi?","Guruhda kim eng tez javob yozadi?","Bugun kayfiyat qanday?","Keyingi o'yin qaysi bo'lsin?"];
  const q=qs[Math.floor(Math.random()*qs.length)];
  ctx.replyWithPoll(q,["😂 Zo'r","😐 O'rtacha","🔥 Ajoyib"],{is_anonymous:false});
});

bot.on("message", async ctx => {
  const msg=ctx.message;
  if (ctx.chat.type==="private" && isOwner(ctx) && pendingBroadcast.has(String(ctx.from.id))) {
    pendingBroadcast.delete(String(ctx.from.id));
    const ids = await pool.query("SELECT chat_id FROM known_chats");
    const chats = ids.rows.map(r=>r.chat_id);
    let sent=0;
    for(const id of chats) try { await ctx.telegram.copyMessage(id,ctx.chat.id,msg.message_id); sent++; } catch {}
    return ctx.reply(`📢 Yuborildi: ${sent} ta chat. Bot faqat avvaldan ro'yxatga olingan chatlarga yubora oladi.`);
  }
  if (ctx.chat.type==="private") return;
  // Count group activity and register chat for owner broadcast.
  await pool.query("INSERT INTO chat_stats(chat_id,message_count) VALUES($1,1) ON CONFLICT(chat_id) DO UPDATE SET message_count=chat_stats.message_count+1",[String(ctx.chat.id)]);
  await pool.query("INSERT INTO known_chats(chat_id,chat_type,title) VALUES($1,$2,$3) ON CONFLICT(chat_id) DO UPDATE SET title=EXCLUDED.title",[String(ctx.chat.id),ctx.chat.type,ctx.chat.title || ""]);
  if (msg.sticker) {
    const r=await pool.query("SELECT file_id FROM stickers ORDER BY RANDOM() LIMIT 1");
    if(r.rows[0] && Math.random()<0.025) try { await ctx.replyWithSticker(r.rows[0].file_id); } catch {}
  }
  if (msg.text) {
    const market=parseMarket(msg.text);
    if(market) { try { return ctx.replyWithHTML(await getMarket(market.amount,market.unit),{reply_to_message_id:msg.message_id}); } catch { return ctx.reply("Kursni olishda xatolik.",{reply_to_message_id:msg.message_id}); } }
    const result=safeMath(msg.text);
    if(result!==null && /[0-9][+\-*/×÷^%()]/.test(msg.text)) return ctx.reply(`🧮 <b>Javob:</b> <code>${result}</code>`,{parse_mode:"HTML",reply_to_message_id:msg.message_id});
  }
});

bot.catch((err,ctx)=>{ console.error("Bot error",err); });
(async()=>{
  await initDb();

  // Render Web Service health endpoint. Keeps the HTTP port open
  // while the Telegram bot uses long polling.
  const port = Number(process.env.PORT || 10000);
  const healthServer = http.createServer((req, res) => {
    if (req.url === "/" || req.url === "/health") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("Zohir Helper is running");
    } else {
      res.writeHead(404);
      res.end("Not found");
    }
  });
  healthServer.listen(port, "0.0.0.0", () => {
    console.log(`Health server listening on ${port}`);
  });

  await bot.launch();
  console.log("Zohir Helper started.");
})();
process.once("SIGINT",()=>bot.stop("SIGINT"));
process.once("SIGTERM",()=>bot.stop("SIGTERM"));
