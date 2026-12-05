'use strict';

/**
 * EXTERNAL READ API - "send an OA number, get the market rate".
 *
 *   GET /ext/market-rate/<OA>          (or  GET /ext/market-rate?oa=<OA>)
 *   Header:  x-api-key: <SP_EXT_API_KEY>      (or  Authorization: Bearer <SP_EXT_API_KEY>)
 *
 * OA number == the bidder's load id (the GoComet enquiry key, or the SuperProcure auction id).
 * "Market rate" == the cost the pricing desk entered for that load (price.cost).
 *
 * Read-only. It deliberately returns ONLY the rate the desk entered - never the margin band, the
 * floor, the bid ladder or any bid state.
 *
 * Auth: a shared API key in env SP_EXT_API_KEY. Unset = the endpoint is OFF (503). The key is read
 * from a header only (never the query string, which ends up in access logs). Comparison is
 * constant-time, and repeated bad keys from one address are throttled.
 *
 * Mounted under /ext (not /api) on purpose: /api is the operator-session surface, this is a
 * machine-to-machine one with its own key.
 */

const crypto = require('crypto');

const OA_RE = /^[A-Za-z0-9_-]{3,40}$/;
const FAIL_LIMIT = 20;               // bad keys allowed ...
const FAIL_WINDOW_MS = 10 * 60 * 1000; // ... per address per window

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();

function keyFrom(req) {
  const h = req.get('x-api-key');
  if (h) return String(h).trim();
  const a = req.get('authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(a);
  return m ? m[1].trim() : '';
}

function isPerMt(load) {
  const L = load || {};
  const rules = L.rules || {};
  const q = String(L.quoteType || rules.rateType || '');
  const pmt = /PMT|PER_?TONNE|MT/i.test(q) && !/FTL/i.test(q);
  return pmt && L.weightUnit !== 'KG';
}

function shape(r) {
  const L = r.load || {};
  const cost = r.price && Number(r.price.cost);
  const hasRate = Number.isFinite(cost) && cost > 0;
  const byType = r.price && r.price.costByType && Array.isArray(r.price.costByType.types)
    && r.price.costByType.types.length > 1
    ? r.price.costByType.types.map((t) => ({ label: t.label, count: t.count, rate: t.cost }))
    : null;
  return {
    oa: String(r.loadId),
    platform: r.platformKey || 'sp',
    shipper: L.companyName || null,
    status: r.status,
    marketRate: hasRate ? cost : null,
    unit: hasRate ? (isPerMt(L) ? 'per MT' : 'per vehicle') : null,
    rateByVehicleType: hasRate ? byType : null,
    currency: 'INR',
    firstEnteredAt: hasRate && r.capturedAt ? new Date(r.capturedAt).toISOString() : null,
  };
}

/**
 * register(app, { requests, apiKey, log })
 *   requests - the PriceRequestStore (needs listAll())
 *   apiKey   - the shared key (defaults to env SP_EXT_API_KEY)
 */
function register(app, { requests, apiKey = process.env.SP_EXT_API_KEY || '', log = () => {} } = {}) {
  const fails = new Map(); // ip -> [timestamps]

  const throttled = (ip) => {
    const now = Date.now();
    const arr = (fails.get(ip) || []).filter((t) => now - t < FAIL_WINDOW_MS);
    fails.set(ip, arr);
    return arr.length >= FAIL_LIMIT;
  };
  const noteFail = (ip) => { const a = fails.get(ip) || []; a.push(Date.now()); fails.set(ip, a); };

  const handler = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!apiKey) return res.status(503).json({ error: 'external API is not enabled (SP_EXT_API_KEY not set)' });

    const ip = req.ip || (req.socket && req.socket.remoteAddress) || '?';
    if (throttled(ip)) return res.status(429).json({ error: 'too many bad keys - try again later' });

    const given = keyFrom(req);
    if (!given || !crypto.timingSafeEqual(sha(given), sha(apiKey))) {
      noteFail(ip);
      return res.status(401).json({ error: 'invalid or missing API key' });
    }

    const oa = String(req.params.oa || req.query.oa || '').trim();
    if (!OA_RE.test(oa)) return res.status(400).json({ error: 'send a valid OA number, e.g. /ext/market-rate/2611273VJ1' });

    try {
      const all = await requests.listAll();
      const want = oa.toLowerCase();
      const hits = all.filter((r) => String(r.loadId).toLowerCase() === want && r.kind !== 'target_price'
        && !(r.kind && /target/i.test(String(r.kind))));
      if (!hits.length) return res.status(404).json({ oa, found: false, error: 'no enquiry with this OA number' });

      const rows = hits.map(shape);
      log(`[ext-api] market-rate ${oa} -> ${rows.length} match(es)`);
      // A load id that two portals both use returns every match, so the caller can pick.
      if (rows.length === 1) return res.json({ found: true, ...rows[0] });
      return res.json({ found: true, oa, matches: rows });
    } catch (e) {
      log(`[ext-api] market-rate error: ${e && e.message}`);
      return res.status(500).json({ error: 'lookup failed' });
    }
  };

  app.get('/ext/market-rate/:oa', handler);
  app.get('/ext/market-rate', handler);
}

module.exports = { register, shape, keyFrom, isPerMt };
