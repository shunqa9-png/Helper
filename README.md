# TENERO HELP BOT — to'liq loyiha

## ZIP ichidagi fayllar
- `index.js` — Telegram botning barcha handlerlari va buyruqlari.
- `db.js` — PostgreSQL ulanishi va jadvallarni avtomatik yaratish.
- `package.json` — dependency va Render start komandasi.
- `.env.example` — kerakli environment variable namunalari.

## Render'ga to'g'ri joylash
Muhim: GitHub repository root (eng yuqori papka) ichida `index.js`, `db.js`, `package.json` tursin.
ZIP'ni ochganda `TENERO_HELP_BOT_FULL/` papkasini ichidagi fayllarni repository root'ga yuklang. Papkaning o'zini ichma-ich yuklab yubormang.

Render Web Service:
- Runtime: Node
- Root Directory: bo'sh qoldiring (yoki fayllar turgan papka)
- Build Command: `npm install`
- Start Command: `npm start`

## Environment
Render -> Environment ichiga quyidagilarni kiriting:
- `BOT_TOKEN` — BotFather bergan token
- `OWNER_ID` — Telegram raqamli user ID
- `OWNER_USERNAME` — @ belgisiz username
- `BOT_USERNAME` — bot username, @ belgisiz
- `DATABASE_URL` — Render PostgreSQL Internal Database URL (bir xil Render workspace bo'lsa)
- `DATABASE_SSL` — `true` (agar DB provider SSL talab qilsa; Render ichki URL'da `false` qilib ko'rish mumkin)
- `NEWS_URL` — yangiliklar kanali linki

`DATABASE_URL` qiymatiga haqiqiy URL kiriting. `.env.example` dagi namunani o'z holicha qoldirmang.

## Telegram bot sozlamasi
1. BotFather -> `/setprivacy` -> botni tanlang -> Disable (guruhdagi oddiy xabarlarni ko'rishi uchun).
2. Botni guruhga qo'shing va administrator qiling.
3. Kerakli huquqlar: Delete messages, Ban users, Restrict members, Pin messages, Promote members.
4. Guruh egasi/Telegram huquqlari cheklovlari saqlanadi: bot Telegram API ruxsat bermaydigan admin yoki owner amallarini bajara olmaydi.

## Buyruqlar
Reply qilib ishlating:
`.ban`, `.unban`, `.kick`, `.warn`, `.unwarn`, `.mute`, `.mute 10m`, `.mute 1h`, `.unmute`,
`.admin`, `.unadmin`, `.pin`, `.unpin`, `.del sabab`, `.info`, `.admins`, `.game`, `.help`.

3 ta warn bo'lsa 10 daqiqa mute qilinadi va warn hisoblagichi 0/3 ga qaytadi.
Warn yonidagi bekor qilish tugmasi hisobni 0/3 qiladi.
Mute/ban/admin bekor qilish tugmalari avvalgi xabarni tahrirlaydi.

## Admin panel va reklama
Owner botning shaxsiy chatida `/start`, keyin `/admin` yuboradi.
Reklama: `/admin` -> Reklama yuborish -> reklama xabarini botga yuborish -> `Guruhlarga` yoki `Shaxsiy chatlarga (LC)` ni tanlash.
Telegram qo'llaydigan matn, rasm, video, video note, GIF, sticker, voice, audio va fayllar `copyMessage` orqali nusxalanadi.
Shaxsiy chatlarga yuborish faqat botga avval `/start` bosgan foydalanuvchilarga ishlaydi.

## Tezlik o'yini
Bot guruhlarga har kuni Toshkent vaqti bilan 10:00, 15:00, 20:00 da yuborishga urinadi. `/game` yoki `.game` admin tomonidan qo'lda boshlanadi.
Rasm ichidagi so'z Telegram spoiler bilan berkitiladi, 10 daqiqalik javob oynasi bor va eng tez javob reytingga yoziladi.
Render Free servis uyqudan uyg'onganda scheduler ishlamay qolishi mumkin; barqaror jadval uchun doimiy ishlaydigan paid instance kerak bo'lishi mumkin.

## Muhim cheklovlar
- Telegram bot eski a'zolik tarixini API orqali ololmaydi. Kirish/chiqish statistikasi bot kuzata boshlagandan keyin yig'iladi.
- `users_seen` jami tanilgan unikal foydalanuvchilarni bildiradi, guruhdagi real jami a'zolar sonini emas.
- Botga yozmagan foydalanuvchiga bot shaxsiy xabar yubora olmaydi.
- Kod `npm run check` bilan sintaksis tekshiruvidan o'tkazilishi mumkin. Real ishlashi token, DB URL, bot huquqlari va Telegram API holatiga bog'liq.
