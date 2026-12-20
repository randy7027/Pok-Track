const { protect } = require('../lib/auth');
const { getRedis } = require('../lib/redis');

// GET /api/graded?id=<TCGplayer product id>
// -> { psa10: { price, count, last }, psa9: {...} }  (eBay sold medians)
// GET /api/graded?usage=1 -> { used, limit, left } lookups today (free to call)
// Needs POKEMON_PRICE_TRACKER_KEY in Vercel. Without it the app falls back to
// typed-in prices, so nothing breaks.
// Each lookup costs 2 credits (card + eBay data). The free plan allows 100
// credits a day; set GRADED_DAILY_CREDITS if your plan is different. The count
// is kept per UTC day and only counts requests that really reach the service
// (cached answers are free), so treat it as a close estimate.
const CREDITS_PER_LOOKUP = 2;
const LIMIT = Math.max(2, Number(process.env.GRADED_DAILY_CREDITS) || 100);
const dayKey = () => 'graded:credits:' + new Date().toISOString().slice(0, 10);

async function usage(add) {
  try {
    const redis = getRedis();
    const key = dayKey();
    let credits = Number(await redis.get(key)) || 0;
    if (add) {
      credits += add;
      await redis.set(key, credits, 'EX', 2 * 24 * 3600);
    }
    return { used: Math.floor(credits / CREDITS_PER_LOOKUP), limit: Math.floor(LIMIT / CREDITS_PER_LOOKUP), left: Math.max(0, Math.floor((LIMIT - credits) / CREDITS_PER_LOOKUP)), resets: 'midnight UTC' };
  } catch (e) {
    return null; // counter is a nicety; never block a lookup on it
  }
}

const cache = new Map(); // id -> { at, body }
const TTL = 12 * 3600 * 1000;

const grade = (g) => (g && g.medianPrice != null ? { price: Number(g.medianPrice), count: g.count || 0, last: g.lastSaleDate || null } : null);

const handler = async (req, res) => {
  if (req.query.usage) { res.status(200).json({ usage: await usage(0) }); return; }
  const id = (req.query.id || '').toString().trim();
  if (!/^\d+$/.test(id)) { res.status(400).json({ error: 'bad_id' }); return; }
  const key = process.env.POKEMON_PRICE_TRACKER_KEY;
  if (!key) { res.status(200).json({ error: 'not_configured' }); return; }

  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < TTL) { res.status(200).json({ ...hit.body, usage: await usage(0) }); return; }

  try {
    const before = await usage(0);
    if (before && before.left <= 0) { res.status(200).json({ error: 'limit', usage: before }); return; }
    const r = await fetch(`https://www.pokemonpricetracker.com/api/v2/cards?tcgPlayerId=${id}&includeEbay=true`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }
    });
    const after = r.status === 401 ? null : await usage(CREDITS_PER_LOOKUP);
    if (r.status === 401) { res.status(200).json({ error: 'bad_key' }); return; }
    if (r.status === 402 || r.status === 403) { res.status(200).json({ error: 'plan' }); return; }
    if (r.status === 429) { res.status(200).json({ error: 'limit', usage: after }); return; }
    if (!r.ok) { res.status(200).json({ error: 'unavailable', usage: after }); return; }
    const json = await r.json();
    const d = Array.isArray(json.data) ? json.data[0] : json.data;
    const by = d && d.ebay && d.ebay.salesByGrade;
    const body = by ? { psa10: grade(by.psa10), psa9: grade(by.psa9) } : { psa10: null, psa9: null };
    if (!body.psa10 && !body.psa9) { res.status(200).json({ error: d && d.ebay ? 'no_sales' : 'plan', usage: after }); return; }
    cache.set(id, { at: Date.now(), body });
    res.status(200).json({ ...body, usage: after });
  } catch (err) {
    res.status(200).json({ error: 'unavailable' });
  }
};

module.exports = protect(handler);
