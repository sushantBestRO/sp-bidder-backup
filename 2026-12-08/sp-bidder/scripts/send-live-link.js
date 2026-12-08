'use strict';
// Usage: node scripts/send-live-link.js            -> print the desk link and every group link
//        node scripts/send-live-link.js +91XXXXXXXXXX [scopeKey]  -> also WhatsApp the link (default scope desk:all)
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const { tokenFor, loadSecret } = require('../src/web/liveBoard');
const secret = loadSecret(config.dataDir);
const url = (k) => `${config.baseUrl}/live/${tokenFor(secret, k)}`;
let people = [];
try { const j = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'people.json'), 'utf8')); people = Array.isArray(j) ? j : Object.values(j.people || j); } catch (_) {}
console.log('Desk (all customers):', url('desk:all'));
console.log('Desk API (rate not entered, JSON):', url('desk:all') + '/api/unpriced');
for (const p of people) if (p && p.enabled !== false && String(p.phone || '').endsWith('@g.us')) console.log(`${p.name}:`, url(`person:${p.personId}`));
const [phone, scope] = process.argv.slice(2);
if (phone) {
  const { WhatsAppClient } = require('../src/notify/whatsapp');
  const wa = new WhatsAppClient({ ...config.whatsapp, log: (m) => console.log(m) });
  const msg = `📋 Live enquiries (test)\n${url(scope || 'desk:all')}`;
  wa.sendText(phone, msg, { kind: 'live_board_test' }).then((r) => { console.log('sent:', JSON.stringify(r)); process.exit(0); }).catch((e) => { console.error('send failed:', e.message); process.exit(1); });
}
