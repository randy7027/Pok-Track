// TCGplayer products (sealed and single cards). TCGCSV (tcgcsv.com) is a free daily mirror of
// TCGplayer's catalog and prices, sealed product included. It has to be
// called from the server (it blocks browser requests), asks for an app
// User-Agent, and wants a ~100ms pause between requests.
const BASE = 'https://tcgcsv.com/tcgplayer';
const EN = 3;  // Pokemon
const JP = 85; // Pokemon Japan (group ids are unique across categories)
const HEADERS = { 'User-Agent': 'PokTrack/1.0.0' };
const TTL_MS = 60 * 60 * 1000;

const cache = new Map();
let queue = Promise.resolve();

// Cached by path, so several tracked products from one set share one request.
function getResults(path, cat = EN) {
  path = `${cat}/${path}`;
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

// With a subType (Holofoil, Reverse Holofoil...) only that printing counts, so
// a card never silently switches to another printing's price.
function pickPrice(rows, productId, subType) {
  const mine = rows.filter((r) => r.productId === Number(productId) && (!subType || r.subTypeName === subType));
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

async function getGroups(cat = EN) {
  const groups = await getResults('groups', cat);
  return groups
    .map((g) => ({ id: g.groupId, name: g.name, abbr: String(g.abbreviation || '').trim(), released: /T00:00:00/.test(g.publishedOn || '') ? g.publishedOn.slice(0, 10) : '' }))
    .sort((a, b) => b.released.localeCompare(a.released));
}

// Which category a set belongs to. English first, so existing items never
// depend on the Japanese list loading.
async function catOf(groupId) {
  const id = Number(groupId);
  try { if ((await getGroups(EN)).some((g) => g.id === id)) return EN; } catch (e) { return EN; }
  try { if ((await getGroups(JP)).some((g) => g.id === id)) return JP; } catch (e) { /* fall through */ }
  return EN;
}

async function getPrice(groupId, productId, subType) {
  const cat = await catOf(groupId);
  return pickPrice(await getResults(`${Number(groupId)}/prices`, cat), productId, subType);
}

async function loadGroup(groupId) {
  const id = Number(groupId);
  const cat = await catOf(id);
  const [products, prices, groups] = await Promise.all([
    getResults(`${id}/products`, cat),
    getResults(`${id}/prices`, cat),
    getGroups(cat)
  ]);
  const group = groups.find((g) => g.id === id);
  return { id, products, prices, set: group ? group.name : '' };
}

function describe(p, group) {
  return {
    productId: p.productId,
    groupId: group.id,
    name: p.name,
    set: group.set,
    image: p.imageUrl || null,
    url: p.url || null
  };
}

async function getSealed(groupId) {
  const group = await loadGroup(groupId);
  return group.products.filter(isSealed).map((p) => ({
    ...describe(p, group),
    number: '',
    subType: null,
    productType: productType(p.name),
    price: pickPrice(group.prices, p.productId)
  })).sort((a, b) => a.name.localeCompare(b.name));
}

// One entry per printing, since each printing has its own price.
async function getSingles(groupId) {
  const group = await loadGroup(groupId);
  const cards = [];
  for (const p of group.products) {
    const number = (p.extendedData || []).find((d) => d.name === 'Number');
    if (!number) continue;
    const printings = group.prices.filter((r) => r.productId === p.productId).map((r) => r.subTypeName);
    for (const subType of printings.length ? printings : [null]) {
      cards.push({
        ...describe(p, group),
        number: number.value,
        subType,
        productType: 'card',
        price: pickPrice(group.prices, p.productId, subType)
      });
    }
  }
  return cards.sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
}

module.exports = { getGroups, getSealed, getSingles, getPrice };
