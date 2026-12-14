const { getGroups, getSealed } = require('../lib/tcgcsv');

// GET /api/sealed            -> list of sets
// GET /api/sealed?group=123  -> that set's sealed products with prices
module.exports = async (req, res) => {
  const group = (req.query.group || '').toString().trim();
  if (group && !/^\d+$/.test(group)) {
    res.status(400).json({ error: 'Bad set id' });
    return;
  }
  try {
    res.status(200).json(group ? { products: await getSealed(group) } : { groups: await getGroups() });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
};
