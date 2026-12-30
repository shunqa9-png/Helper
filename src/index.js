require("dotenv").config();
const http=require("node:http");
const {Telegraf,Markup}=require("telegraf");
const {evaluate}=require("mathjs");
const {pool,initDb}=require("./db");
for(const k of ["BOT_TOKEN","OWNER_ID","DATABASE_URL"])if(!process.env[k])throw Error("Missing "+k);
const bot=new Telegraf(process.env.BOT_TOKEN), OWNER=String(process.env.OWNER_ID), OWNERNAME=process.env.OWNER_USERNAME||"x7fan", BOTNAME=(process.env.BOT_USERNAME||"").replace(/^@/,"");
const pending=new Set();
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const link=(id,n)=>`<a href="tg://user?id=${id}">${esc(n||"A'zo")}</a>`;
const isOwner=c=>String(c.from?.id)===OWNER;
async function saveUser(c){if(c.from)await pool.query("INSERT INTO users_seen(user_id,username,first_name) VALUES($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET username=EXCLUDED.username,first_name=EXCLUDED.first_name",[String(c.from.id),c.from.username||null,c.from.first_name||""])}
async function saveGroup(c){if(c.chat?.type!=="private")await pool.query("INSERT INTO groups_seen(chat_id,title) VALUES($1,$2) ON CONFLICT(chat_id) DO UPDATE SET title=EXCLUDED.title,active=TRUE",[String(c.chat.id),c.chat.title||"Guruh"])}
async function admin(c){try{let x=await c.telegram.getChatMember(c.chat.id,c.from.id);return ["creator","administrator"].includes(x.status)}catch{return false}}
async function botAdmin(c){try{let x=await c.telegram.getChatMember(c.chat.id,c.botInfo.id);return ["creator","administrator"].includes(x.status)}catch{return false}}
async function gate(c){if(!await admin(c)){await c.reply("⛔ Bu buyruq faqat adminlar uchun.");return false}if(!await botAdmin(c)){await c.reply("⚠️ Meni administrator qiling va kerakli huquqlarni bering.");return false}return true}
async function warnCount(chat,id){let r=await pool.query("SELECT COUNT(*)::int n FROM warnings WHERE chat_id=$1 AND user_id=$2",[String(chat),String(id)]);return r.rows[0].n}
function target(c){let r=c.message?.reply_to_message;if(r?.from)return r.from;for(let e of c.message?.entities||[])if(e.type==="text_mention"&&e.user)return e.user;let a=(c.message?.text||"").trim().split(/\s+/).slice(1);let id=a.find(x=>/^\d{5,}$/.test(x));return id?{id:Number(id),first_name:"A'zo"}:null}
async function getTarget(c){let t=target(c);if(!t)return null;if(t.id)return t;return null}
const help=`<b>🛡 TENERO HELP BOT — BUYRUQLAR</b>

<b>Moderatsiya</b>
<code>.ban</code> — reply qilingan a'zoni ban
<code>.unban</code> — ban'dan chiqarish
<code>.warn</code> — ogohlantirish; 3 ta = 10 soat mute
<code>.unwarn</code> — oxirgi warn'ni bekor qilish
<code>.mute</code> — muddatsiz mute
<code>.mute 1m</code> / <code>.mute 1h</code> — vaqtli mute
<code>.unmute</code> — mute'ni olish
<code>.pin</code> / <code>.unpin</code> — xabarni qadash/olish
<code>.admin</code> / <code>.unadmin</code> — adminlik
<code>.admins</code> — adminlarni belgilash
<code>.info</code> — a'zo ma'lumoti
<code>.report</code> — ownerga yordam so'rovi

<b>Kalkulyator</b>
<code>1+1</code>, <code>(20*5)/2</code>, <code>sqrt(144)</code>, <code>2^8</code>
Natija xabarga reply bo'ladi.`;
const startKeys=()=>Markup.inlineKeyboard([
[Markup.button.url("➕ Guruhga qo'shish",`https://t.me/${BOTNAME}?startgroup=true`)],
[Markup.button.callback("📚 Buyruqlar","help")],
[Markup.button.callback("📰 Yangiliklar","news"),Markup.button.url("👨‍💻 Dasturchi",`https://t.me/${OWNERNAME}`)]
]);
bot.start(async c=>{await saveUser(c);await c.reply(`👋 <b>Salom! Men TENERO HELP BOT — guruh nazoratchisiman.</b>\n\nMeni guruhingizga qo'shib, administrator huquqlarini bering. Guruhingizni tartibda saqlash va hisob-kitob qilishda yordam beraman.\n\n👑 Owner: @${esc(OWNERNAME)}\n👇 Tugmalardan foydalaning.`,{parse_mode:"HTML",...startKeys()})});
bot.action("help",async c=>{await c.answerCbQuery();await c.reply(help,{parse_mode:"HTML"})});
bot.action("news",async c=>{await c.answerCbQuery();let r=await pool.query("SELECT value FROM settings WHERE key='news'");let n=r.rows[0]?.value||process.env.NEWS_CHANNEL;await c.reply(n?`📰 Yangiliklar: ${esc(n)}`:"Yangilik kanali hali sozlanmagan.",{parse_mode:"HTML"})});
bot.command("help",c=>c.reply(help,{parse_mode:"HTML"}));
bot.on("my_chat_member",async c=>{if(c.chat.type==="private")return;let s=c.update.my_chat_member.new_chat_member.status;if(["member","administrator"].includes(s)){await saveGroup(c);if(s==="administrator")await c.reply("Assalomu alaykum! Men TENERO HELP BOT nazoratchisiman. Menga kerakli admin huquqlarini bering — ishni boshlayman.")}else if(["left","kicked"].includes(s))await pool.query("UPDATE groups_seen SET active=FALSE WHERE chat_id=$1",[String(c.chat.id)])});
bot.on("chat_member",async c=>{let u=c.update.chat_member;if(["left","kicked"].includes(u.old_chat_member.status)&&["member","administrator","restricted"].includes(u.new_chat_member.status))await pool.query("INSERT INTO joins(chat_id,user_id) VALUES($1,$2) ON CONFLICT(chat_id,user_id) DO UPDATE SET joined_at=NOW()",[String(c.chat.id),String(u.new_chat_member.user.id)])});
async function mod(c,cmd){
 if(c.chat.type==="private"||!await gate(c))return;
 let t=await getTarget(c);if(!t?.id)return c.reply("⚠️ A'zoning xabariga reply qiling yoki raqamli ID yozing.");
 let id=Number(t.id),name=t.first_name||"A'zo",mention=link(id,name),args=(c.message.text||"").trim().split(/\s+/);
 if(id===Number(OWNER))return c.reply("Ownerga bu amalni bajarmayman.");
 try{
 if(cmd==="ban"){await c.telegram.banChatMember(c.chat.id,id);return c.reply(`${mention} [<code>${id}</code>] ban qilindi. ⛔`,{parse_mode:"HTML"})}
 if(cmd==="unban"){await c.telegram.unbanChatMember(c.chat.id,id,{only_if_banned:true});return c.reply(`${mention} ban'dan chiqarildi. ✅`,{parse_mode:"HTML"})}
 if(cmd==="mute"||cmd==="unmute"){
 let perms={can_send_messages:cmd==="unmute",can_send_audios:cmd==="unmute",can_send_documents:cmd==="unmute",can_send_photos:cmd==="unmute",can_send_videos:cmd==="unmute",can_send_video_notes:cmd==="unmute",can_send_voice_notes:cmd==="unmute",can_send_polls:cmd==="unmute",can_send_other_messages:cmd==="unmute",can_add_web_page_previews:cmd==="unmute"};
 let until; if(cmd==="mute"&&args[1]){let m=args[1].match(/^(\d+)(m|h|d)$/i);if(!m)return c.reply("Vaqt: .mute 1m yoki .mute 1h");until=Math.floor((Date.now()+Number(m[1])*({m:60000,h:3600000,d:86400000}[m[2].toLowerCase()]))/1000)}
 let opt={permissions:perms};if(until)opt.until_date=until;await c.telegram.restrictChatMember(c.chat.id,id,opt);
 if(cmd==="unmute")return c.reply(`${mention} yana yozishi mumkin. 🔊`,{parse_mode:"HTML"});
 return c.reply(`${mention} [<code>${id}</code>] yoza olmaslik rejimiga tushdi 🔇\n\n~ Yana yozishi mumkin:`,{parse_mode:"HTML",reply_markup:{inline_keyboard:[[{text:"↩️ Bekor qilish",callback_data:`unmute:${c.chat.id}:${id}`}]]}});
 }
 if(cmd==="warn"){await pool.query("INSERT INTO warnings(chat_id,user_id,reason) VALUES($1,$2,$3)",[String(c.chat.id),String(id),args.slice(1).join(" ")||""]);let n=await warnCount(c.chat.id,id);if(n>=3){await c.telegram.restrictChatMember(c.chat.id,id,{permissions:{can_send_messages:false,can_send_audios:false,can_send_documents:false,can_send_photos:false,can_send_videos:false,can_send_video_notes:false,can_send_voice_notes:false,can_send_polls:false,can_send_other_messages:false,can_add_web_page_previews:false},until_date:Math.floor(Date.now()/1000)+36000});return c.reply(`${mention} [<code>${id}</code>] ogohlantirildi (${n}/3).\n🔇 10 soatga mute qilindi.`,{parse_mode:"HTML"})}return c.reply(`${mention} [<code>${id}</code>] ogohlantirildi (${n}/3).`,{parse_mode:"HTML"})}
 if(cmd==="unwarn"){let r=await pool.query("DELETE FROM warnings WHERE id=(SELECT id FROM warnings WHERE chat_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT 1)",[String(c.chat.id),String(id)]);return c.reply(r.rowCount?"Oxirgi ogohlantirish bekor qilindi.":"Ogohlantirish topilmadi.")}
 if(cmd==="admin"||cmd==="unadmin"){let me=await c.telegram.getChatMember(c.chat.id,c.botInfo.id);if(me.status!=="creator"&&!me.can_promote_members)return c.reply("Botga Promote members huquqini bering.");let yes=cmd==="admin";await c.telegram.promoteChatMember(c.chat.id,id,{can_manage_chat:yes,can_delete_messages:yes,can_restrict_members:yes,can_invite_users:yes,can_pin_messages:yes,can_change_info:false,can_promote_members:false,can_manage_video_chats:false,can_manage_topics:false});return c.reply(yes?`${mention} administrator qilindi. 🛡`:`${mention} adminlikdan olindi.`,{parse_mode:"HTML"})}
 }catch(e){console.error(cmd,e);return c.reply("❌ Amal bajarilmadi. Bot huquqlari va target a'zoning adminlik darajasini tekshiring.")}
}
const aliases={".ban":"ban","/ban":"ban",".unban":"unban","/unban":"unban",".warn":"warn","/warn":"warn",".unwarn":"unwarn","/unwarn":"unwarn",".mute":"mute","/mute":"mute",".unmute":"unmute","/unmute":"unmute",".admin":"admin",".unadmin":"unadmin"};
bot.on("message",async c=>{
 try{
 await saveUser(c);
 if(c.chat.type==="private"){
  if(isOwner(c)&&pending.has(OWNER)){pending.delete(OWNER);let g=await pool.query("SELECT chat_id FROM groups_seen WHERE active=TRUE"),u=await pool.query("SELECT user_id FROM users_seen");let ok=0;for(let x of [...g.rows,...u.rows])try{await c.telegram.copyMessage(x.chat_id||x.user_id,c.chat.id,c.message.message_id);ok++}catch{}return c.reply(`Tarqatildi: ${ok} ta chat`)}
  return;
 }
 await saveGroup(c);
 let msg=c.message,text=msg.text||"",first=(text.trim().split(/\s+/)[0]||"").toLowerCase();
 for(let user of [msg.from,msg.reply_to_message?.from])if(user?.id)await pool.query("INSERT INTO user_cache(chat_id,user_id,username,first_name) VALUES($1,$2,$3,$4) ON CONFLICT(chat_id,user_id) DO UPDATE SET username=EXCLUDED.username,first_name=EXCLUDED.first_name",[String(c.chat.id),String(user.id),user.username||null,user.first_name||""]);
 if(first===".help"||first==="/help"||first===".commands")return c.reply(help,{parse_mode:"HTML"});
 if(first===".admins"||first==="/admins"||first==="@admins"){let a=await c.getChatAdministrators();return c.reply("📢 "+a.filter(x=>!x.user.is_bot).map(x=>link(x.user.id,x.user.first_name)).join(" "),{parse_mode:"HTML"})}
 if(first===".pin"||first==="/pin"){if(!await gate(c))return;if(!msg.reply_to_message)return c.reply("Xabarga reply qiling.");await c.telegram.pinChatMessage(c.chat.id,msg.reply_to_message.message_id);return c.reply("📌 Xabar qadab qo'yildi.")}
 if(first===".unpin"||first==="/unpin"){if(!await gate(c))return;await c.telegram.unpinChatMessage(c.chat.id);return c.reply("📌 Pin olindi.")}
 if(first===".info"||first==="/info"){let t=await getTarget(c);if(!t?.id)return c.reply("A'zoga reply qiling yoki ID yozing.");let m=await c.telegram.getChatMember(c.chat.id,t.id).catch(()=>null),n=await warnCount(c.chat.id,t.id),j=await pool.query("SELECT joined_at FROM joins WHERE chat_id=$1 AND user_id=$2",[String(c.chat.id),String(t.id)]),u=m?.user||t;return c.reply(`🆔 ID: <code>${t.id}</code> #id${t.id}\n👱 Ism: ${esc(u.first_name||"Noma'lum")}\n🌐 Username: ${u.username?"@"+esc(u.username):"yo'q"}\n👀 Holat: ${m?.status||"Noma'lum"}\n❕ Ogohlantirish: ${n}/3\n⤵️ Qo'shilish: ${j.rows[0]?.joined_at?new Date(j.rows[0].joined_at).toLocaleString("uz-UZ"):"Bot kuzatuvi mavjud emas"}`,{parse_mode:"HTML",reply_markup:{inline_keyboard:[[{text:"⚠️ Warn",callback_data:`info:warn:${t.id}`}],[{text:"🔇 Mute",callback_data:`info:mute:${t.id}`}],[{text:"🚪 Kick",callback_data:`info:kick:${t.id}`}]]}})}
 if(first===".report"||first==="/report"){let details=text.split(/\s+/).slice(1).join(" ")||"Yordam kerak";await c.telegram.sendMessage(OWNER,`🆘 Guruh: ${esc(c.chat.title)}\nKimdan: ${link(c.from.id,c.from.first_name)}\n${esc(details)}`,{parse_mode:"HTML"}).catch(()=>{});let a=await c.getChatAdministrators();return c.reply("🆘 Ownerga yordam so'rovi yuborildi.\n"+a.filter(x=>!x.user.is_bot).map(x=>link(x.user.id,x.user.first_name)).join(" "),{parse_mode:"HTML"})}
 if(aliases[first])return mod(c,aliases[first]);
 if(msg.text&&msg.text.length<100&&/^[0-9+\-*/().,%^!×÷\s]+$/.test(msg.text.trim())&&/[+\-*/×÷^%]/.test(msg.text)){try{let v=evaluate(msg.text.replace(/×/g,"*").replace(/÷/g,"/"));if(typeof v==="number"&&Number.isFinite(v)&&Math.abs(v)<1e15)return c.reply(`🧮 <b>Javob:</b> <code>${Number(v.toPrecision(12))}</code>`,{parse_mode:"HTML",reply_to_message_id:msg.message_id})}catch{}}
 }catch(e){console.error("message error",e)}
});
bot.action(/^unmute:(-?\d+):(\d+)$/,async c=>{let chat=c.match[1],id=Number(c.match[2]);try{let m=await c.telegram.getChatMember(chat,c.from.id);if(!["creator","administrator"].includes(m.status))return c.answerCbQuery("Faqat admin.",{show_alert:true});await c.telegram.restrictChatMember(chat,id,{permissions:{can_send_messages:true,can_send_audios:true,can_send_documents:true,can_send_photos:true,can_send_videos:true,can_send_video_notes:true,can_send_voice_notes:true,can_send_polls:true,can_send_other_messages:true,can_add_web_page_previews:true}});await c.editMessageText(c.callbackQuery.message.text+"\n\n✅ Mute bekor qilindi.");await c.answerCbQuery("Bekor qilindi.")}catch{c.answerCbQuery("Amal bajarilmadi.",{show_alert:true})}});
bot.action(/^info:(warn|mute|kick):(\d+)$/,async c=>{await c.answerCbQuery();let action=c.match[1],id=Number(c.match[2]);let fake={chat:c.callbackQuery.message.chat,from:c.from,message:{text:action,reply_to_message:{from:{id,first_name:"A'zo"}}},telegram:c.telegram,botInfo:c.botInfo,reply:(...x)=>c.reply(...x)};if(!await admin(fake))return c.reply("Faqat adminlar.");if(action==="kick"){await c.telegram.banChatMember(fake.chat.id,id).then(()=>c.telegram.unbanChatMember(fake.chat.id,id)).catch(()=>{});return c.reply("🚪 Guruhdan chiqarish amali bajarildi.")}return mod(fake,action)});
bot.command("Admin",async c=>{if(!isOwner(c))return c.reply("Owner uchun.");let g=await pool.query("SELECT COUNT(*)::int n FROM groups_seen WHERE active=TRUE"),u=await pool.query("SELECT COUNT(*)::int n FROM users_seen"),w=await pool.query("SELECT COUNT(*)::int n FROM warnings");return c.reply(`👑 TENERO OWNER PANEL\n\nFaol guruhlar: ${g.rows[0].n}\nBotni boshlaganlar: ${u.rows[0].n}\nWarnlar: ${w.rows[0].n}`,Markup.inlineKeyboard([[Markup.button.callback("📊 Statistika","stats")],[Markup.button.callback("📰 Yangilik kanali","newsset")],[Markup.button.callback("📢 Reklama","broadcast")]]))});
bot.action("stats",async c=>{if(!isOwner(c))return c.answerCbQuery("Ruxsat yo'q");let g=await pool.query("SELECT title,chat_id FROM groups_seen WHERE active=TRUE LIMIT 30");await c.answerCbQuery();return c.reply(g.rows.map(x=>`${esc(x.title)} — ${x.chat_id}`).join("\n")||"Guruhlar yo'q",{parse_mode:"HTML"})});
bot.action("newsset",async c=>{if(!isOwner(c))return c.answerCbQuery("Ruxsat yo'q");await c.answerCbQuery();return c.reply("Yangilik kanalini sozlash: /setnews @kanal")});
bot.action("broadcast",async c=>{if(!isOwner(c))return c.answerCbQuery("Ruxsat yo'q");pending.add(OWNER);await c.answerCbQuery();return c.reply("Endi menga reklama xabaringizni yuboring. Bekor qilish: /cancelbroadcast")});
bot.command("setnews",async c=>{if(!isOwner(c))return;let v=c.message.text.split(/\s+/).slice(1).join(" ");if(!v)return c.reply("/setnews @kanal");await pool.query("INSERT INTO settings(key,value) VALUES('news',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",[v]);return c.reply("✅ Kanal saqlandi.")});
bot.command("cancelbroadcast",c=>{if(isOwner(c)){pending.delete(OWNER);c.reply("Bekor qilindi.")}});
bot.catch((e)=>console.error("Telegraf",e));
(async()=>{await initDb();let p=Number(process.env.PORT||10000);http.createServer((q,s)=>{s.writeHead(q.url==="/health"||q.url==="/"?200:404,{"content-type":"text/plain"});s.end(q.url==="/health"||q.url==="/"? "TENERO HELP BOT running":"Not found")}).listen(p,"0.0.0.0",()=>console.log("HTTP health on",p));await bot.launch({allowedUpdates:["message","callback_query","my_chat_member","chat_member"]});console.log("TENERO HELP BOT started")})().catch(e=>{console.error("Startup failed",e);process.exit(1)});
process.once("SIGINT",()=>bot.stop("SIGINT"));process.once("SIGTERM",()=>bot.stop("SIGTERM"));
