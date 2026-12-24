const { protect } = require('../lib/auth');
const { getRedis } = require('../lib/redis');
const { getCard, extractMarketPrice, imageUrl } = require('../lib/pokemontcg');
const { getSealed, getSingles } = require('../lib/tcgcsv');
const { evaluateCard } = require('../lib/alerts');

const LIST_KEY = 'watchlist:ids';

async function parseJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.length) {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return {};
}

async function findProduct(groupId, productId, subType) {
  const match = (p) => p.productId === Number(productId) && (!subType || p.subType === subType);
  return (await getSealed(groupId)).find(match) || (await getSingles(groupId)).find(match) || null;
}

function toNumberOrNull(v) {
  return v !== '' && v != null ? Number(v) : null;
}

// Quantity and price paid, for investments.
function applyHolding(record, body) {
  if (body.quantity !== undefined) record.quantity = Math.max(1, Math.floor(Number(body.quantity)) || 1);
  if (body.paidPrice !== undefined) {
    const paid = toNumberOrNull(body.paidPrice);
    record.paidPrice = paid >= 0 ? paid : null;
  }
  // Graded copy: company + grade, and what one is worth graded.
  if (body.grade !== undefined) {
    const g = String(body.grade || '').trim().slice(0, 6);
    if (!g || /[<>]/.test(g)) {
      for (const k of ['grade', 'gradeCompany', 'gradedValue', 'gradedValueAt', 'gradedValueSource']) delete record[k];
    } else {
      const company = ['PSA', 'BGS', 'CGC', 'SGC', 'Other'].includes(body.gradeCompany) ? body.gradeCompany : 'PSA';
      // A value belongs to one grade; a different grade starts without it.
      if (record.grade !== g || record.gradeCompany !== company) {
        delete record.gradedValue; delete record.gradedValueAt; delete record.gradedValueSource;
      }
      record.grade = g;
      record.gradeCompany = company;
    }
  }
  if (body.gradedValue !== undefined && record.grade) {
    const v = toNumberOrNull(body.gradedValue);
    if (v >= 0) {
      record.gradedValue = v;
      record.gradedValueAt = new Date().toISOString();
      record.gradedValueSource = body.gradedValueSource === 'auto' ? 'auto' : 'manual';
    } else {
      delete record.gradedValue; delete record.gradedValueAt; delete record.gradedValueSource;
    }
  }
}

// Backup restore: adds or overwrites by id and never deletes anything.
function isRestorable(c) {
  return c && typeof c.id === 'string' && c.id.length < 200 &&
    typeof c.name === 'string' && c.name.length < 300 && !/[<>]/.test(c.name + c.id + (c.set || '')) &&
    ['watching', 'investing', 'grading', undefined].includes(c.category);
}

const handler = async (req, res) => {
  try {
    const redis = getRedis();

    if (req.method === 'GET') {
      const ids = (await redis.smembers(LIST_KEY)) || [];
      const cards = [];
      for (const id of ids) {
        const raw = await redis.get(`card:${id}`);
        if (!raw) continue;
        cards.push(typeof raw === 'string' ? JSON.parse(raw) : raw);
      }
      cards.sort((a, b) => a.name.localeCompare(b.name));
      res.status(200).json({ cards });
      return;
    }

    if (req.method === 'POST') {
      const body = await parseJsonBody(req);

      if (Array.isArray(body.restore)) {
        const cards = body.restore.filter(isRestorable);
        for (const card of cards) {
          await redis.set(`card:${card.id}`, JSON.stringify(card));
          await redis.sadd(LIST_KEY, card.id);
        }
        res.status(200).json({ restored: cards.length, skipped: body.restore.length - cards.length });
        return;
      }

      const {
        id, targetPrice, dipPercent, alertOnLow, manual, name, set, price, image, category, productType,
        rawPrice, gradingService, gradingTier, gradingFee, grade10Price, grade9Price, gemRate, psa10Pop,
        gradeRoiMin, gradeProfitMin, skipRoiMax, skipProfitMax, tcgProductId, tcgGroupId, tcgSubType
      } = body;
      const today = new Date().toISOString().slice(0, 10);
      const createdAt = new Date().toISOString();
      let record;

      if (category === 'grading') {
        if (!name) {
          res.status(400).json({ error: 'Missing card name' });
          return;
        }
        if (!set) {
          res.status(400).json({ error: 'Missing set' });
          return;
        }
        const gradingId = 'grading:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        record = {
          id: gradingId,
          name: name,
          set: set,
          image: image || null,
          category: 'grading',
          currency: 'USD',
          createdAt: createdAt,
          rawPrice: toNumberOrNull(rawPrice),
          gradingService: gradingService || '',
          gradingTier: gradingTier || '',
          gradingFee: toNumberOrNull(gradingFee),
          grade10Price: toNumberOrNull(grade10Price),
          grade9Price: toNumberOrNull(grade9Price),
          gemRate: toNumberOrNull(gemRate),
          psa10Pop: toNumberOrNull(psa10Pop),
          gradeRoiMin: gradeRoiMin !== '' && gradeRoiMin != null ? Number(gradeRoiMin) : 100,
          gradeProfitMin: gradeProfitMin !== '' && gradeProfitMin != null ? Number(gradeProfitMin) : 30,
          skipRoiMax: skipRoiMax !== '' && skipRoiMax != null ? Number(skipRoiMax) : 30,
          skipProfitMax: skipProfitMax !== '' && skipProfitMax != null ? Number(skipProfitMax) : 10,
          lastChecked: new Date().toISOString()
        };
      } else if (tcgProductId) {
        const product = await findProduct(tcgGroupId, tcgProductId, tcgSubType);
        if (!product) {
          res.status(404).json({ error: 'TCGplayer product not found' });
          return;
        }
        record = {
          id: 'tcg:' + product.productId + '::' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          source: 'tcgplayer',
          tcgProductId: product.productId,
          tcgGroupId: product.groupId,
          tcgSubType: product.subType,
          url: product.url,
          name: product.name,
          set: product.set,
          number: product.number,
          image: product.image,
          manual: false,
          productType: product.productType,
          category: category === 'investing' ? 'investing' : 'watching',
          createdAt: createdAt,
          targetPrice: toNumberOrNull(targetPrice),
          dipPercent: toNumberOrNull(dipPercent),
          alertOnLow: !!alertOnLow,
          currency: 'USD',
          history: product.price != null ? [{ date: today, price: product.price }] : [],
          lowestSeen: product.price,
          lastPrice: product.price,
          lastChangePercent: null,
          lastChecked: createdAt,
          alerting: false,
          alertReasons: []
        };
      } else if (manual) {
        if (!name) {
          res.status(400).json({ error: 'Missing card name' });
          return;
        }
        if (!set) {
          res.status(400).json({ error: 'Missing set' });
          return;
        }
        const manualId = 'manual:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        const startPrice = toNumberOrNull(price);
        record = {
          id: manualId,
          name: name,
          set: set,
          number: '',
          image: image || null,
          manual: true,
          productType: productType || 'card',
          category: category === 'investing' ? 'investing' : 'watching',
          createdAt: createdAt,
          targetPrice: toNumberOrNull(targetPrice),
          dipPercent: toNumberOrNull(dipPercent),
          alertOnLow: !!alertOnLow,
          currency: 'USD',
          history: startPrice != null ? [{ date: today, price: startPrice }] : [],
          lowestSeen: startPrice,
          lastPrice: startPrice,
          lastChangePercent: null,
          lastChecked: new Date().toISOString(),
          alerting: false,
          alertReasons: []
        };
      } else {
        if (!id) {
          res.status(400).json({ error: 'Missing card id' });
          return;
        }
        const card = await getCard(id);
        if (!card) {
          res.status(404).json({ error: 'Card not found' });
          return;
        }
        const priceInfo = extractMarketPrice(card);
        // A unique entry ID (not just the card ID) so the same real card can
        // have separate, independent entries -- e.g. one in Watching and a
        // different one in Investing, each with their own price history and
        // thresholds.
        const entryId = card.id + '::' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        record = {
          id: entryId,
          cardRef: card.id,
          name: card.name,
          set: (card.set && card.set.name) || '',
          number: card.localId || '',
          image: imageUrl(card.image, 'low'),
          manual: false,
          category: category === 'investing' ? 'investing' : 'watching',
          createdAt: createdAt,
          targetPrice: toNumberOrNull(targetPrice),
          dipPercent: toNumberOrNull(dipPercent),
          alertOnLow: !!alertOnLow,
          currency: priceInfo ? priceInfo.currency : 'USD',
          history: priceInfo ? [{ date: today, price: priceInfo.price }] : [],
          lowestSeen: priceInfo ? priceInfo.price : null,
          lastPrice: priceInfo ? priceInfo.price : null,
          lastChangePercent: null,
          lastChecked: new Date().toISOString(),
          alerting: false,
          alertReasons: []
        };
      }

      if (record.category !== 'grading') applyHolding(record, body);
      await redis.set(`card:${record.id}`, JSON.stringify(record));
      await redis.sadd(LIST_KEY, record.id);
      res.status(200).json({ card: record });
      return;
    }

    if (req.method === 'PATCH') {
      const body = await parseJsonBody(req);
      const {
        id, targetPrice, dipPercent, alertOnLow, price, set, image, category, name, productType,
        rawPrice, gradingService, gradingTier, gradingFee, grade10Price, grade9Price, gemRate, psa10Pop,
        gradeRoiMin, gradeProfitMin, skipRoiMax, skipProfitMax, tcgProductId, tcgGroupId, tcgSubType
      } = body;

      if (!id) {
        res.status(400).json({ error: 'Missing card id' });
        return;
      }

      const raw = await redis.get(`card:${id}`);
      if (!raw) {
        res.status(404).json({ error: 'This card is not on your watchlist' });
        return;
      }
      const record = typeof raw === 'string' ? JSON.parse(raw) : raw;

      if (body.pinned !== undefined) record.pinned = !!body.pinned;

      if (record.category === 'grading') {
        if (name !== undefined) record.name = name;
        if (set !== undefined) record.set = set;
        if (image !== undefined) record.image = image || null;
        if (rawPrice !== undefined) record.rawPrice = toNumberOrNull(rawPrice);
        if (gradingService !== undefined) record.gradingService = gradingService;
        if (gradingTier !== undefined) record.gradingTier = gradingTier;
        if (gradingFee !== undefined) record.gradingFee = toNumberOrNull(gradingFee);
        if (grade10Price !== undefined) record.grade10Price = toNumberOrNull(grade10Price);
        if (grade9Price !== undefined) record.grade9Price = toNumberOrNull(grade9Price);
        if (gemRate !== undefined) record.gemRate = toNumberOrNull(gemRate);
        if (psa10Pop !== undefined) record.psa10Pop = toNumberOrNull(psa10Pop);
        if (gradeRoiMin !== undefined) record.gradeRoiMin = toNumberOrNull(gradeRoiMin);
        if (gradeProfitMin !== undefined) record.gradeProfitMin = toNumberOrNull(gradeProfitMin);
        if (skipRoiMax !== undefined) record.skipRoiMax = toNumberOrNull(skipRoiMax);
        if (skipProfitMax !== undefined) record.skipProfitMax = toNumberOrNull(skipProfitMax);
        record.lastChecked = new Date().toISOString();

        await redis.set(`card:${id}`, JSON.stringify(record));
        res.status(200).json({ card: record });
        return;
      }

      applyHolding(record, body);

      // Switch a hand-entered or TCGdex-priced item over to a TCGplayer
      // product, keeping its price history and alert settings.
      if (tcgProductId) {
        if (record.tcgProductId) {
          res.status(400).json({ error: 'Already linked to TCGplayer' });
          return;
        }
        const product = await findProduct(tcgGroupId, tcgProductId, tcgSubType);
        if (!product || product.price == null) {
          res.status(404).json({ error: 'No TCGplayer price for that product' });
          return;
        }
        const today = new Date().toISOString().slice(0, 10);
        // Old EUR prices can't be compared with USD ones, so start over.
        if (record.currency === 'EUR') {
          record.history = [];
          record.lowestSeen = null;
          record.lastPrice = null;
        }
        const history = (record.history || []).filter((p) => p.date !== today);
        const previous = history.length ? history[history.length - 1].price : record.lastPrice;
        history.push({ date: today, price: product.price });
        Object.assign(record, {
          source: 'tcgplayer',
          tcgProductId: product.productId,
          tcgGroupId: product.groupId,
          tcgSubType: product.subType,
          url: product.url,
          number: product.number,
          manual: false,
          name: product.name,
          set: product.set,
          image: product.image || record.image,
          productType: product.productType,
          currency: 'USD',
          history: history.slice(-400),
          lowestSeen: record.lowestSeen != null ? Math.min(record.lowestSeen, product.price) : product.price,
          lastPrice: product.price,
          lastChangePercent: previous ? ((product.price - previous) / previous) * 100 : null,
          lastChecked: new Date().toISOString(),
          alerting: false,
          alertReasons: []
        });
        await redis.set(`card:${id}`, JSON.stringify(record));
        res.status(200).json({ card: record });
        return;
      }

      // Only fields actually present in the request are touched -- this lets
      // a quick price-only update (from the investing table) leave every
      // other setting exactly as it was.
      if (targetPrice !== undefined) record.targetPrice = toNumberOrNull(targetPrice);
      if (dipPercent !== undefined) record.dipPercent = toNumberOrNull(dipPercent);
      if (alertOnLow !== undefined) record.alertOnLow = !!alertOnLow;
      if (category !== undefined) record.category = category === 'investing' ? 'investing' : 'watching';

      if (record.manual) {
        if (set) record.set = set;
        if (image !== undefined) record.image = image || null;
        if (productType !== undefined) record.productType = productType || 'card';
      }

      // Manual cards have no automatic price feed -- editing is also how
      // their price gets refreshed, so re-run the same alert logic the
      // daily check uses whenever a new price comes in.
      if (record.manual && price !== undefined) {
        const newPrice = toNumberOrNull(price);
        if (newPrice != null) {
          const today = new Date().toISOString().slice(0, 10);
          const previousPrice = typeof record.lastPrice === 'number' ? record.lastPrice : null;
          const changePercent = previousPrice ? ((newPrice - previousPrice) / previousPrice) * 100 : null;
          const { reasons, lowestSeen } = evaluateCard(record, newPrice);

          record.history = Array.isArray(record.history) ? record.history : [];
          record.history.push({ date: today, price: newPrice });
          if (record.history.length > 400) record.history = record.history.slice(-400);
          record.lowestSeen = lowestSeen;
          record.alerting = reasons.length > 0;
          record.alertReasons = reasons;
          record.lastChangePercent = changePercent;
          record.lastPrice = newPrice;
          record.lastChecked = new Date().toISOString();
        }
      }

      await redis.set(`card:${id}`, JSON.stringify(record));
      res.status(200).json({ card: record });
      return;
    }

    if (req.method === 'DELETE') {
      const id = (req.query.id || '').toString();
      if (!id) {
        res.status(400).json({ error: 'Missing id' });
        return;
      }
      await redis.srem(LIST_KEY, id);
      await redis.del(`card:${id}`);
      res.status(200).json({ ok: true });
      return;
    }

    res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

module.exports = protect(handler);
