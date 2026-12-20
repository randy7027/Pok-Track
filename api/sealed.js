const { protect } = require('../lib/auth');
const { getGroups, getSealed, getSingles } = require('../lib/tcgcsv');

// GET /api/sealed            -> list of sets (add ?cat=85 for Japanese sets)
// GET /api/sealed?group=123  -> that set's sealed products with prices
// ...&kind=card              -> that set's single cards instead
// ...&kind=all               -> both, for the set browser
const handler = async (req, res) => {
  const group = (req.query.group || '').toString().trim();
  if (group && !/^\d+$/.test(group)) {
    res.status(400).json({ error: 'Bad set id' });
    return;
  }
  try {
    if (group && req.query.kind === 'all') {
      const [cards, sealed] = [await getSingles(group), await getSealed(group)];
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.status(200).json({ cards, sealed });
      return;
    }
    res.status(200).json(group ? { products: await (req.query.kind === 'card' ? getSingles : getSealed)(group) } : { groups: await getGroups(req.query.cat === '85' ? 85 : 3) });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
};

module.exports = protect(handler);
