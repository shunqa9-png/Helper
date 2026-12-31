# TENERO HELP BOT

Telegram guruh moderatsiya boti. Node.js 20+, Telegraf va PostgreSQL bilan ishlaydi. Render Free Web Service'da Shell talab qilmaydi.

## Render sozlamalari

- Build Command: `npm install`
- Start Command: `npm start`
- Runtime: Node 20 yoki undan yangisi

Environment Variables:

- `BOT_TOKEN` — BotFather tokeni
- `BOT_USERNAME` — bot username, @ belgisiz (masalan `TeneroHelpBot`)
- `OWNER_ID` — owner Telegram raqami
- `OWNER_USERNAME` — owner username, @ belgisiz
- `DATABASE_URL` — Render PostgreSQL Internal Database URL (yoki ulanish URL)
- `DB_SSL` — Render DB talab qilsa `true`, aks holda `false`
- `NEWS_URL` — yangiliklar kanalining URL'i (ixtiyoriy, standart: https://t.me/itfoq_market)

## Buyruqlar

Guruhda adminlar: `.ban`, `.unban`, `.kick`, `.warn`, `.unwarn`, `.mute`, `.mute 1m`, `.mute 1h`, `.unmute`, `.pin`, `.unpin`, `.admin`, `.admin x7`, `.unadmin`, `.del`, `.del sabab`, `.info`, `.help`, `@admins`.

Shaxsiy chat: `/start`, `/help`; faqat owner uchun `/admin`, `/cancel`.

## Muhim

Botni guruhga qo‘shib administrator qiling. Ban users, Restrict members, Delete messages, Pin messages va Promote members huquqlari kerak. Bot Telegram cheklovlari sabab guruh egasini yoki undan yuqori huquqli adminni boshqara olmaydi. @admins shaxsiy xabarini olish uchun admin/owner botga oldin `/start` bosgan bo‘lishi kerak.

`.kick` a'zoni chiqaradi va ban qilmaydi; Telegram Bot API a'zoni avtomatik qayta qo‘shishga ruxsat bermagani sabab kick amaliga haqiqiy "bekor qilish" tugmasi berilmagan. `.ban` esa "Bekor qilish" tugmasi orqali taqiqni olib tashlaydi.
