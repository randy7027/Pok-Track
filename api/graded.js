const { protect } = require('../lib/auth');

// GET /api/graded?id=<TCGplayer product id>
// -> { psa10: { price, count, last }, psa9: {...} }  (eBay sold medians)
// Needs POKEMON_PRICE_TRACKER_KEY in Vercel. Without it the app falls back to
// typed-in prices, so nothing breaks.
const cache = new Map(); // id -> { at, body }
const TTL = 12 * 3600 * 1000;

const grade = (g) => (g && g.medianPrice != null ? { price: Number(g.medianPrice), count: g.count || 0, last: g.lastSaleDate || null } : null);

const handler = async (req, res) => {
  const id = (req.query.id || '').toString().trim();
  if (!/^\d+$/.test(id)) { res.status(400).json({ error: 'bad_id' }); return; }
  const key = process.env.POKEMON_PRICE_TRACKER_KEY;
  if (!key) { res.status(200).json({ error: 'not_configured' }); return; }

  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < TTL) { res.status(200).json(hit.body); return; }

  try {
    const r = await fetch(`https://www.pokemonpricetracker.com/api/v2/cards?tcgPlayerId=${id}&includeEbay=true`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }
    });
    if (r.status === 401) { res.status(200).json({ error: 'bad_key' }); return; }
    if (r.status === 402 || r.status === 403) { res.status(200).json({ error: 'plan' }); return; }
    if (r.status === 429) { res.status(200).json({ error: 'limit' }); return; }
    if (!r.ok) { res.status(200).json({ error: 'unavailable' }); return; }
    const json = await r.json();
    const d = Array.isArray(json.data) ? json.data[0] : json.data;
    const by = d && d.ebay && d.ebay.salesByGrade;
    const body = by ? { psa10: grade(by.psa10), psa9: grade(by.psa9) } : { psa10: null, psa9: null };
    if (!body.psa10 && !body.psa9) { res.status(200).json({ error: d && d.ebay ? 'no_sales' : 'plan' }); return; }
    cache.set(id, { at: Date.now(), body });
    res.setHeader('Cache-Control', 'private, max-age=43200');
    res.status(200).json(body);
  } catch (err) {
    res.status(200).json({ error: 'unavailable' });
  }
};

module.exports = protect(handler);
