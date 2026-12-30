# TENERO HELP BOT

## Render sozlamalari
- Runtime: Node
- Build Command: `npm install`
- Start Command: `npm start`

## Environment Variables
`BOT_TOKEN`, `OWNER_ID`, `DATABASE_URL` majburiy.
`BOT_USERNAME`, `OWNER_USERNAME`, `NEWS_URL`, `DB_SSL` ixtiyoriy (namuna `.env.example` da).

`DATABASE_URL` Render PostgreSQL'ning Internal Database URL qiymati bo'lsa, odatda `DB_SSL=false` ishlatiladi. External URL ishlatilsa `DB_SSL=true` qilib ko'ring.

## Telegram huquqlari
Botni guruhga qo'shib administrator qiling. Ban/restrict, delete messages, pin messages va promote members huquqlarini yoqing. `.admin` ishlashi uchun botda Promote members huquqi shart.

## Eslatma
- `@username` orqali nishonlash faqat foydalanuvchi shu guruhda oldin xabar yozib, bot uni keshlagan bo'lsa ishlaydi. Eng ishonchli usul — foydalanuvchi xabariga reply qilish.
- Telegram maxfiylik cheklovi sabab bot foydalanuvchiga private xabar yuborishi uchun u botga avval `/start` bosgan bo'lishi kerak.
- A'zoning qo'shilgan vaqti bot `chat_member` yangilanishini kuzatishni boshlaganidan keyin saqlanadi.
