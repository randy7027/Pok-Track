const { getRedis } = require('../lib/redis');
const { isAuthed, passcode, token, same, cookie } = require('../lib/auth');

const MAX_TRIES = 10;
const LOCK_SECONDS = 15 * 60;

module.exports = async (req, res) => {
  try {
    if (req.method === 'GET') {
      res.status(200).json({ required: !!passcode(), authed: isAuthed(req) });
      return;
    }
    if (req.method === 'DELETE') {
      res.setHeader('Set-Cookie', cookie('', 0));
      res.status(200).json({ ok: true });
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }

    // Slow down guessing: a few wrong tries locks that address for a while.
    const redis = getRedis();
    const ip = String(req.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim();
    const key = `login:fail:${ip}`;
    if (Number(await redis.get(key)) >= MAX_TRIES) {
      res.status(429).json({ error: 'Too many tries. Wait 15 minutes.' });
      return;
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    if (!passcode() || !same(body.passcode || '', passcode())) {
      await redis.incr(key);
      await redis.expire(key, LOCK_SECONDS);
      res.status(401).json({ error: 'Wrong passcode' });
      return;
    }

    await redis.del(key);
    res.setHeader('Set-Cookie', cookie(token(), 365 * 24 * 60 * 60));
    res.status(200).json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
