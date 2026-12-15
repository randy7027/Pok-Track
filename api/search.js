const { protect } = require('../lib/auth');
const { searchCards, getSet, getCard, extractMarketPrice, imageUrl } = require('../lib/pokemontcg');

const handler = async (req, res) => {
  const q = (req.query.q || '').toString().trim();
  const setId = (req.query.set || '').toString().trim();

  // ?price=<card id> -> that one card's price, for filling in result rows.
  const priceId = (req.query.price || '').toString().trim();
  if (priceId) {
    try {
      const card = await getCard(priceId);
      // Each TCGplayer printing has its own price; Buy/Trade lets you pick one.
      const tcg = (card.pricing && card.pricing.tcgplayer) || {};
      const variants = {};
      for (const [name, v] of Object.entries(tcg)) {
        const amount = v && (typeof v.marketPrice === 'number' ? v.marketPrice : v.midPrice);
        if (typeof amount === 'number') variants[name] = amount;
      }
      res.status(200).json({ price: extractMarketPrice(card), variants });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
    return;
  }

  if (!q && !setId) {
    res.status(400).json({ error: 'Provide a name, a set, or both' });
    return;
  }

  try {
    let cards = [];
    let setName = '';

    if (setId) {
      const set = await getSet(setId);
      cards = set.cards || [];
      setName = set.name || '';
      if (q) {
        const needle = q.toLowerCase();
        cards = cards.filter((c) => c.name && c.name.toLowerCase().includes(needle));
      }
    } else {
      cards = await searchCards(q);
    }

    // TCGdex's list/brief endpoints don't include pricing (only a full
    // single-card lookup does) -- the page asks for each row's price as the
    // row scrolls into view.
    const results = cards.slice(0, 250).map((c) => ({
      id: c.id,
      name: c.name,
      set: setName,
      number: c.localId || '',
      image: imageUrl(c.image, 'low'),
      price: null
    }));

    res.status(200).json({ results, total: results.length });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
};

module.exports = protect(handler);
