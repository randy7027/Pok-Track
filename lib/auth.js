// Single-passcode login. Set APP_PASSCODE in Vercel to switch it on; until
// then the app stays open. Changing the passcode signs every device out.
const crypto = require('crypto');

const COOKIE = 'poktrack';

const passcode = () => process.env.APP_PASSCODE || '';
const token = () => crypto.createHmac('sha256', passcode()).update('pok-track-session').digest('hex');

function same(a, b) {
  const hash = (v) => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}

function isAuthed(req) {
  if (!passcode()) return true;
  const match = String((req.headers || {}).cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]+)`));
  return !!match && same(match[1], token());
}

// The daily price check has no cookie. With CRON_SECRET set, Vercel sends it
// as a bearer token; without it, fall back to the cron's user agent.
function isCron(req) {
  const headers = req.headers || {};
  const secret = process.env.CRON_SECRET;
  if (secret) return same(headers.authorization || '', `Bearer ${secret}`);
  return String(headers['user-agent'] || '').startsWith('vercel-cron');
}

function cookie(value, maxAge) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function protect(handler, options = {}) {
  return async (req, res) => {
    if (isAuthed(req) || (options.cron && isCron(req))) return handler(req, res);
    res.status(401).json({ error: 'Log in first' });
  };
}

module.exports = { protect, isAuthed, passcode, token, same, cookie };
