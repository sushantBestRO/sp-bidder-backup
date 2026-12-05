'use strict';
// Live enquiry board: one private link per WhatsApp group (or one for the whole desk). The token is
// an HMAC of the scope key, so nothing new is stored; the link only ever shows that scope's customers.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { laneEnds, fmtVehicle } = require('../notify/waTemplates');
const { effectiveCloseAt, platformOf, publicSeg } = require('../pricing/priceRequests');

const LIVE = new Set(['awaiting_price', 'armed']);

function loadSecret(dataDir) {
  const f = path.join(dataDir, 'liveboard.secret');
  try { const s = fs.readFileSync(f, 'utf8').trim(); if (s.length >= 32) return s; } catch (_) { /* first run */ }
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(f, s + '\n', { mode: 0o600 });
  return s;
}
const tokenFor = (secret, scopeKey) => crypto.createHmac('sha256', secret).update(String(scopeKey)).digest('base64url').slice(0, 24);

function mountLiveBoard(app, { requests, personStore, assignmentStore, config, log }) {
  const secret = loadSecret(config.dataDir);
  const html = fs.readFileSync(path.join(__dirname, 'liveBoard.html'), 'utf8');

  // token -> { title, customers:Set|null }   (null = every customer). Rebuilt per call: people edit often.
  async function resolve(token) {
    const t = String(token || '');
    if (t === tokenFor(secret, 'desk:all')) return { title: 'All customers', customers: null };
    const people = (await personStore.list()) || [];
    const person = people.find((p) => p && p.enabled !== false && p.personId && tokenFor(secret, `person:${p.personId}`) === t);
    if (!person) return null;
    if (person.alertAll) return { title: person.name, customers: null };
    const asg = (await assignmentStore.list()) || [];
    const mine = new Set(asg.filter((a) => a && a.enabled !== false && a.personId === person.personId).map((a) => a.customerId));
    return { title: person.name, customers: mine };
  }

  app.get('/live/:token', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    if (!(await resolve(req.params.token))) return res.status(404).type('text/plain').send('Unknown link.');
    res.type('html').send(html);
  });

  app.get('/live/:token/data', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const scope = await resolve(req.params.token);
      if (!scope) return res.status(404).json({ error: 'unknown link' });
      const now = Date.now();
      const rows = [];
      for (const r of (await requests.listAll()) || []) {
        if (!r || !LIVE.has(r.status) || !r.load) continue;
        const cid = r.customer && r.customer.customerId;
        if (scope.customers && !scope.customers.has(cid)) continue;
        const closesAt = effectiveCloseAt(r.load);
        if (!closesAt || closesAt <= now) continue;
        const pf = platformOf(r);
        const ends = laneEnds(r.load, pf);
        const cost = r.status === 'armed' && r.price && r.price.cost ? Number(r.price.cost) : null;
        rows.push({
          customer: (r.customer && (r.customer.label || r.customer.customerId)) || '',
          loadId: String(r.loadId || ''), platform: pf === 'gocomet' ? 'GC' : 'SP',
          from: ends.from || '', to: ends.to || '',
          vehicle: fmtVehicle(r.load.equipment, r.load.units),
          closesAt, rate: cost,
          link: `${config.baseUrl}/price/${publicSeg(r)}`,
          gcLink: pf === 'gocomet' && /^[A-Za-z0-9]+$/.test(String(r.loadId)) ? `https://app.gocomet.com/quotes/${r.loadId}` : null,
        });
      }
      rows.sort((a, b) => a.closesAt - b.closesAt);
      res.json({ title: scope.title, serverTime: now, rows });
    } catch (e) {
      log(`[live-board] ${e && e.message}`);
      res.status(500).json({ error: 'failed' });
    }
  });
}

module.exports = { mountLiveBoard, tokenFor, loadSecret };
