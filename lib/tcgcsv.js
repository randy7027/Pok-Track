// Sealed product prices. TCGCSV (tcgcsv.com) is a free daily mirror of
// TCGplayer's catalog and prices, sealed product included. It has to be
// called from the server (it blocks browser requests), asks for an app
// User-Agent, and wants a ~100ms pause between requests.
const BASE = 'https://tcgcsv.com/tcgplayer/3'; // 3 = Pokemon
const HEADERS = { 'User-Agent': 'PokTrack/1.0.0' };
const TTL_MS = 60 * 60 * 1000;

const cache = new Map();
let queue = Promise.resolve();

// Cached by path, so several tracked products from one set share one request.
function getResults(path) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;

  const promise = queue.then(async () => {
    const res = await fetch(`${BASE}/${path}`, { headers: HEADERS });
    if (!res.ok) throw new Error(`TCGCSV request failed (${res.status})`);
    const data = await res.json();
    return data.results || [];
  });
  queue = promise.catch(() => {}).then(() => new Promise((r) => setTimeout(r, 120)));
  cache.set(path, { at: Date.now(), promise });
  promise.catch(() => cache.delete(path));
  return promise;
}

function pickPrice(rows, productId) {
  const mine = rows.filter((r) => r.productId === Number(productId));
  mine.sort((a, b) => (b.subTypeName === 'Normal') - (a.subTypeName === 'Normal'));
  for (const field of ['marketPrice', 'midPrice']) {
    const row = mine.find((r) => typeof r[field] === 'number');
    if (row) return row[field];
  }
  return null;
}

// Singles carry a card "Number"; sealed product doesn't. Code cards are
// also unnumbered, so drop them by name.
function isSealed(product) {
  const numbered = (product.extendedData || []).some((d) => d.name === 'Number');
  return !numbered && !/^code card/i.test(product.name);
}

// Maps onto the product types the app already has.
function productType(name) {
  if (/\bcase\b/i.test(name)) return 'other';
  if (/elite trainer box/i.test(name)) return 'elite-trainer-box';
  if (/booster bundle/i.test(name)) return 'bundle';
  if (/booster box/i.test(name)) return 'booster-box';
  if (/booster pack/i.test(name)) return 'booster-pack';
  if (/collection|box|tin/i.test(name)) return 'collection-box';
  return 'other';
}

async function getGroups() {
  const groups = await getResults('groups');
  return groups
    .map((g) => ({ id: g.groupId, name: g.name, released: (g.publishedOn || '').slice(0, 10) }))
    .sort((a, b) => b.released.localeCompare(a.released));
}

async function getPrice(groupId, productId) {
  return pickPrice(await getResults(`${Number(groupId)}/prices`), productId);
}

async function getSealed(groupId) {
  const id = Number(groupId);
  const [products, prices, groups] = await Promise.all([
    getResults(`${id}/products`),
    getResults(`${id}/prices`),
    getGroups()
  ]);
  const group = groups.find((g) => g.id === id);
  return products.filter(isSealed).map((p) => ({
    productId: p.productId,
    groupId: id,
    name: p.name,
    set: group ? group.name : '',
    image: p.imageUrl || null,
    url: p.url || null,
    productType: productType(p.name),
    price: pickPrice(prices, p.productId)
  })).sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { getGroups, getSealed, getPrice };
