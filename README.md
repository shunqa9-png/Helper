# Zohir Helper Bot

Telegram group helper bot: moderation, live reference market quotes, calculator, owner broadcast, sticker collection, polls and mini-games.

## Deploy
1. Create a bot with @BotFather and copy its token.
2. Create a PostgreSQL database (Render PostgreSQL).
3. Upload this project to GitHub.
4. Create a Render **Background Worker** from the repository.
5. Set environment variables from `.env.example`.
6. Deploy, then add the bot to a group and promote it with the permissions it needs:
   - Delete messages
   - Ban users
   - Pin messages
   - Manage topics (optional)
7. Send `/start` to the bot privately. The owner ID must be a numeric Telegram user ID.

## Commands
- `/help` — command list
- `/ban`, `/kick`, `/mute 10m`, `/unmute`, `/warn`, `/warnings`
- `/pin`, `/unpin`, `/purge 10`
- `/lock`, `/unlock`, `/slowmode 10`
- `/market`, or write `1 ton`, `10 usd`, `50 stars`
- `/game` — open mini-game lobby
- `/addsticker` replying to a sticker — save it
- `/pollnow` — create a fun poll
- Owner private commands: `/panel`, `/broadcast`, `/setnews`

## Notes
- Never publish your bot token or DATABASE_URL.
- Telegram bot permissions and group privacy settings can limit commands.
- Market values are indicative estimates, not payment quotes. TON/USD/RUB are fetched from public market data; Stars uses `STAR_UZS` because there is no single official public cash exchange rate.
- This starter does not include abusive targeted harassment, unsolicited admin demotion, or random member kicking. Games use voluntary participation.
