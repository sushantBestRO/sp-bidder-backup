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

  // JSON API: enquiries whose market rate was NOT entered, with the full detail.
  //   GET /live/<token>/api/unpriced                      -> CLOSED enquiries with no rate, closing TODAY (IST)
  //   GET /live/<token>/api/unpriced?date=2026-11-29      -> same, for that IST day (kept ~7 days)
  //   GET /live/<token>/api/unpriced?state=open           -> enquiries still OPEN with no rate yet
  //   optional on all: &customer=<customerId>
  // Same private token as the page (desk token = all customers, group token = that group's customers).
  app.get('/live/:token/api/unpriced', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    try {
      const scope = await resolve(req.params.token);
      if (!scope) return res.status(404).json({ error: 'unknown link' });
      const only = String(req.query.customer || '').trim().toLowerCase();
      const now = Date.now();
      const open = String(req.query.state || '').toLowerCase() === 'open';
      const istDay = (ms) => new Date(ms + 330 * 60000).toISOString().slice(0, 10);
      let date = null; let dayStart = 0; let dayEnd = 0;
      if (!open) {
        date = String(req.query.date || '').trim() || istDay(now);
        dayStart = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00+05:30`) : NaN;
        if (!Number.isFinite(dayStart)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
        dayEnd = dayStart + 86400000;
      }
      const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
      const ist = (ms) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
      const list = [];
      for (const r of (await requests.listAll()) || []) {
        if (!r || !r.load) continue;
        const noRate = !(r.price && r.price.cost);
        if (open ? r.status !== 'awaiting_price' : !(noRate && (r.status === 'skipped_no_price' || r.status === 'awaiting_price'))) continue;
        const cid = (r.customer && r.customer.customerId) || '';
        if (scope.customers && !scope.customers.has(cid)) continue;
        if (only && cid.toLowerCase() !== only) continue;
        const closesAt = effectiveCloseAt(r.load);
        if (!closesAt) continue;
        if (open ? closesAt <= now : (closesAt > now || closesAt < dayStart || closesAt >= dayEnd)) continue;
        const pf = platformOf(r);
        const ends = laneEnds(r.load, pf);
        const lane = r.load.lane || {};
        const id = String(r.loadId || '');
        const row = {
          enquiryId: id,
          platform: pf === 'gocomet' ? 'GoComet' : 'SuperProcure',
          customer: { id: cid, name: (r.customer && r.customer.label) || cid },
          account: { id: (r.account && r.account.accountId) || null, name: (r.account && r.account.label) || null },
          lane: { from: ends.from || '', to: ends.to || '', fromFull: lane.origin || '', toFull: lane.destination || '' },
          vehicle: { text: fmtVehicle(r.load.equipment, r.load.units), type: r.load.equipment || null, units: r.load.units != null ? r.load.units : null },
          closesAt: iso(closesAt), closesAtIST: ist(closesAt), closesAtEpochMs: closesAt,
          rateEntryDeadline: iso(r.deadlineAt || null),
          marketRate: null, status: open ? 'rate_not_entered' : 'closed_rate_not_entered',
          askSent: !!r.notified, reachedNobody: !!r.reachedNobody, createdAt: iso(r.createdAt || null),
          gocometLink: pf === 'gocomet' && /^[A-Za-z0-9]+$/.test(id) ? `https://app.gocomet.com/quotes/${id}` : null,
          enquiryLink: /waaree/i.test(cid) && /^[A-Za-z0-9]+$/.test(id) ? `https://spot.auto-pilot.best/ENQUIRY/${id}` : null,
        };
        if (open) { row.secondsLeft = Math.max(0, Math.round((closesAt - now) / 1000)); row.priceLink = `${config.baseUrl}/price/${publicSeg(r)}`; }
        else row.closedSecondsAgo = Math.max(0, Math.round((now - closesAt) / 1000));
        list.push(row);
      }
      list.sort((a, b) => (open ? a.closesAtEpochMs - b.closesAtEpochMs : b.closesAtEpochMs - a.closesAtEpochMs));
      res.json({ generatedAt: new Date(now).toISOString(), scope: scope.title, state: open ? 'open' : 'closed', date, count: list.length, enquiries: list });
    } catch (e) {
      log(`[live-board] api ${e && e.message}`);
      res.status(500).json({ error: 'failed' });
    }
  });
}

module.exports = { mountLiveBoard, tokenFor, loadSecret };
