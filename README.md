# TENERO HELP BOT
Node.js + Telegraf + PostgreSQL. Group helper and calculator only.

## Render
Deploy as a Web Service using `npm install` and `npm start`. Add all variables from `.env.example`.
`DATABASE_URL` must be copied from Neon/Render PostgreSQL; never type a placeholder hostname.
Set `DB_SSL=true` for Neon. Use the database provider's pooled or direct connection string as instructed by that provider.

## Telegram
In @BotFather: `/setprivacy` -> choose bot -> Disable.
Add bot to group and promote it with Delete messages, Ban users, Restrict members, Pin messages.
For `.admin` / `.unadmin`, also grant Promote members.
Commands use reply to target: `.ban`, `.unban`, `.warn`, `.unwarn`, `.mute`, `.mute 1m`, `.mute 1h`, `.unmute`, `.pin`, `.unpin`, `.admin`, `.unadmin`, `.info`, `.admins`, `.report`, `.help`.
Calculator: write `1+1`, `(20*5)/2`, `sqrt(144)`, `2^8`.
Owner: send `/Admin` privately. `/setnews @channel` sets news link. Owner broadcast supports a copied message to chats/users the bot has seen, subject to Telegram restrictions.
Join date is available only for join events observed after bot setup; Telegram does not reveal historical join dates.
