const axios = require("axios");

let cache = { at: 0, tonUsd: null, usdUzs: null, usdRub: null };
async function quotes() {
  if (Date.now() - cache.at < 60_000 && cache.tonUsd) return cache;
  const [crypto, fx] = await Promise.all([
    axios.get("https://api.coingecko.com/api/v3/simple/price?ids=the-open-network&vs_currencies=usd", { timeout: 9000 }),
    axios.get("https://open.er-api.com/v6/latest/USD", { timeout: 9000 })
  ]);
  cache = {
    at: Date.now(),
    tonUsd: crypto.data["the-open-network"].usd,
    usdUzs: fx.data.rates.UZS,
    usdRub: fx.data.rates.RUB
  };
  return cache;
}
function format(n) { return Math.round(n).toLocaleString("en-US").replace(/,/g, " "); }

async function getMarket(amount, unit) {
  const q = await quotes();
  const starUzs = Number(process.env.STAR_UZS || 180);
  let uzs, label, usdValue;
  switch (unit.toLowerCase()) {
    case "ton":
      usdValue = amount * q.tonUsd; uzs = usdValue * q.usdUzs; label = "TON"; break;
    case "usd":
    case "$":
      usdValue = amount; uzs = amount * q.usdUzs; label = "USD"; break;
    case "rub":
    case "rubl":
    case "руб":
      uzs = amount * q.usdUzs / q.usdRub; usdValue = uzs / q.usdUzs; label = "RUB"; break;
    case "star":
    case "stars":
      uzs = amount * starUzs; usdValue = uzs / q.usdUzs; label = "Stars"; break;
    default: return null;
  }
  const rub = uzs / q.usdUzs * q.usdRub;
  return `💱 <b>${amount} ${label}</b>\n\n🇺🇿 ${format(uzs)} so'm\n🇺🇸 $${usdValue.toFixed(2)}\n🇷🇺 ₽${rub.toFixed(2)}\n\n<code>TON: $${q.tonUsd.toFixed(3)} | USD: ${format(q.usdUzs)} so'm | RUB: ${(q.usdUzs/q.usdRub).toFixed(2)} so'm</code>\n⭐ Stars hisob-kitobi: ${format(starUzs)} so'm/dona\n\n<i>Yangilangan: ${new Date(q.at).toLocaleString("uz-UZ")}. Taxminiy kurs.</i>`;
}
function parseMarket(text) {
  const m = text.trim().match(/^(\d+(?:[.,]\d+)?)\s*(ton|usd|\$|rub|rubl|руб|star|stars)\s*$/i);
  return m ? { amount: Number(m[1].replace(",", ".")), unit: m[2] } : null;
}
module.exports = { getMarket, parseMarket, quotes };
