const { protect } = require('../lib/auth');
const { getRedis } = require('../lib/redis');
const { getCard, extractMarketPrice } = require('../lib/pokemontcg');
const { getPrice } = require('../lib/tcgcsv');
const { sendPush } = require('../lib/notify');
const { evaluateCard } = require('../lib/alerts');

const LIST_KEY = 'watchlist:ids';
const MAX_HISTORY_POINTS = 400; // a bit over a year of daily points

async function checkOne(redis, id, today) {
  const raw = await redis.get(`card:${id}`);
  if (!raw) return { id, skipped: 'not found' };
  const record = typeof raw === 'string' ? JSON.parse(raw) : raw;

  if (record.category === 'grading') {
    return { id, skipped: 'grading calculator entry -- not part of price checks' };
  }
  if (record.manual) {
    return { id, skipped: 'manually tracked -- update its price by editing it' };
  }

  let priceInfo;
  if (record.tcgProductId) {
    const tcgPrice = await getPrice(record.tcgGroupId, record.tcgProductId, record.tcgSubType);
    priceInfo = tcgPrice != null ? { price: tcgPrice, currency: 'USD' } : null;
  } else {
    priceInfo = extractMarketPrice(await getCard(record.cardRef || id));
  }
  if (!priceInfo) return { id, skipped: 'no price data available' };

  const price = priceInfo.price;
  // One history point per day: re-checking today replaces today's point, so
  // repeated "Check now" taps don't skew the 7-day average or zero the change.
  const history = Array.isArray(record.history) ? record.history : [];
  const earlier = history.filter((p) => p.date !== today);
  const previousPrice = earlier.length
    ? earlier[earlier.length - 1].price
    : (typeof record.lastPrice === 'number' ? record.lastPrice : null);
  record.history = earlier;
  const changePercent = previousPrice ? ((price - previousPrice) / previousPrice) * 100 : null;

  const { reasons, shouldAlert, lowestSeen } = evaluateCard(record, price);

  record.history.push({ date: today, price });
  if (record.history.length > MAX_HISTORY_POINTS) {
    record.history = record.history.slice(-MAX_HISTORY_POINTS);
  }
  record.lowestSeen = lowestSeen;

  const wasAlerting = !!record.alerting;
  const justCrossed = shouldAlert && !wasAlerting;

  record.alerting = shouldAlert;
  record.alertReasons = reasons;
  record.lastChangePercent = changePercent;
  record.lastPrice = price;
  record.lastChecked = new Date().toISOString();

  // Save first, notify second -- a notification failure (bad character,
  // ntfy being down, whatever) should never cost the card its price update.
  await redis.set(`card:${id}`, JSON.stringify(record));

  let notified = false;
  if (justCrossed) {
    try {
      const symbol = priceInfo.currency === 'EUR' ? 'EUR ' : '$';
      await sendPush(
        `${record.name} - ${symbol}${price.toFixed(2)}`,
        `${reasons.join(' and ')}.`
      );
      notified = true;
    } catch (pushErr) {
      // Price is already saved above; just note the push didn't go out.
    }
  }

  return { id, price, notified };
}

const handler = async (req, res) => {
  let redis, ids;
  try {
    redis = getRedis();
    ids = (await redis.smembers(LIST_KEY)) || [];
  } catch (err) {
    res.status(500).json({ error: err.message });
    return;
  }

  const today = new Date().toISOString().slice(0, 10);

  // Every card is checked concurrently rather than one at a time -- with
  // several cards, doing them sequentially could add up to more than
  // Vercel's per-request time limit, especially if the price API is slow.
  const settled = await Promise.allSettled(ids.map((id) => checkOne(redis, id, today)));
  const results = settled.map((outcome, i) =>
    outcome.status === 'fulfilled' ? outcome.value : { id: ids[i], error: outcome.reason.message }
  );

  res.status(200).json({ checked: ids.length, results });
};

module.exports = protect(handler, { cron: true });
