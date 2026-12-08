'use strict';

/**
 * GROUP MIRROR - an ADD-ON copy of two GoComet messages into one fixed WhatsApp group.
 *
 *   1. TARGET PRICE  - the customer reopened a quoted load and named their price.
 *   2. BULK INQUIRY  - a new load that needs MORE THAN `bulkAboveVehicles` vehicles.
 *
 * It sits BESIDE the existing flow: the normal price_needed / price_target_rate message still goes
 * to the same people exactly as before. This module only builds the extra text and validates the
 * setting; the send, dedupe and never-throw guarantees live in Notifier.mirrorToGroup.
 *
 * Operator-editable from the Notification page through /api/config -> `groupMirror`.
 */

const { fmtNum } = require('./waTemplates');
const { pmtVehicleCountFor } = require('../model/loadRules');
const { isGroupJid } = require('../model/normalizePhone');

const DEFAULT_GROUP_JID = '120363432548721659@g.us';
const BULK_MIN = 1;
const BULK_MAX = 500;

const DEFAULTS = Object.freeze({
  enabled: true,
  groupJid: DEFAULT_GROUP_JID,
  targetPrice: true,        // send target-price asks
  bulkInquiry: true,        // send bulk inquiries
  bulkAboveVehicles: 5,     // bulk = STRICTLY MORE than this many vehicles ("greater than 5")
});

const bad = (msg) => { const e = new Error(msg); e.code = 'BAD_INPUT'; throw e; };

/** Fill any missing field from DEFAULTS. Never throws - used on read paths. */
function normalize(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const n = Number(r.bulkAboveVehicles);
  return {
    enabled: r.enabled === undefined ? DEFAULTS.enabled : !!r.enabled,
    groupJid: typeof r.groupJid === 'string' && r.groupJid.trim() ? r.groupJid.trim() : DEFAULTS.groupJid,
    targetPrice: r.targetPrice === undefined ? DEFAULTS.targetPrice : !!r.targetPrice,
    bulkInquiry: r.bulkInquiry === undefined ? DEFAULTS.bulkInquiry : !!r.bulkInquiry,
    bulkAboveVehicles: Number.isInteger(n) && n >= BULK_MIN && n <= BULK_MAX ? n : DEFAULTS.bulkAboveVehicles,
  };
}

/** Strict check for a SAVE: a bad value is rejected, never silently coerced. */
function validate(raw) {
  const c = normalize(raw);
  if (raw && raw.groupJid !== undefined && !isGroupJid(String(raw.groupJid).trim())) {
    bad('groupMirror.groupJid must be a WhatsApp group id (digits@g.us)');
  }
  if (!isGroupJid(c.groupJid)) bad('groupMirror.groupJid must be a WhatsApp group id (digits@g.us)');
  if (raw && raw.bulkAboveVehicles !== undefined) {
    const n = Number(raw.bulkAboveVehicles);
    if (!Number.isInteger(n) || n < BULK_MIN || n > BULK_MAX) {
      bad(`groupMirror.bulkAboveVehicles must be a whole number ${BULK_MIN}-${BULK_MAX}`);
    }
  }
  return c;
}

/**
 * How many vehicles a load needs. GoComet's `units` is the whole-load multiplier (the SUM over the
 * truck lines), so on an FTL load it IS the vehicle count. On a per-MT load `units` is tonnes, so
 * the load's own pmt truck count is used instead. null = unknown (never guessed).
 */
function vehicleCountOf(load) {
  if (!load) return null;
  const rules = load.rules || {};
  const isPmt = /PMT|PER_?TONNE|MT/i.test(String(load.quoteType || rules.rateType || '')) && !/FTL/i.test(String(load.quoteType || ''));
  if (isPmt) {
    const p = pmtVehicleCountFor(load, true);
    return Number.isFinite(p) && p > 0 ? Math.round(p) : null;
  }
  const n = Number(load.units);
  return Number.isFinite(n) && n >= 1 ? Math.round(n) : null;
}

/** True when the load needs MORE THAN the configured number of vehicles. */
function isBulk(load, cfg) {
  const n = vehicleCountOf(load);
  const above = normalize(cfg).bulkAboveVehicles;
  return n != null && n > above;
}

const line = (icon, label, v) => (v == null || v === '' || v === '-' ? null : `${icon} *${label}* - ${v}`);
const compact = (rows) => rows.filter((r) => r !== null && r !== undefined).join('\n').replace(/\n{3,}/g, '\n\n');
const rs = (v) => (v == null || !Number.isFinite(Number(v)) ? null : `Rs ${fmtNum(v)}`);

function laneText(d) { return d.laneFrom && d.laneTo ? `${d.laneFrom} -> ${d.laneTo}` : null; }

// The GoComet portal page of a GoComet enquiry, shown under the price link on the target-price
// message. null for any other portal or a missing / non-plain id, so those messages are unchanged.
function gocometQuoteLink(d) {
  const id = d && d.platformKey === 'gocomet' && d.loadId != null ? String(d.loadId).trim() : '';
  return /^[A-Za-z0-9]+$/.test(id) ? `https://app.gocomet.com/quotes/${id}` : null;
}

/**
 * TARGET PRICE - the full inquiry. `d` is Notifier._priceNeededData(targetRequest) (header, load
 * number, lane, vehicle, closing text, link, target + standing price). `originalRate` is the market
 * rate the desk entered on the original auction ask for this load (null when none was entered).
 */
function buildTargetMessage(d, originalRate) {
  const header = (d.shipperName || d.shipper || '-') + (d.branch ? ` · ${String(d.branch).trim()}` : '');
  const id = d.name || d.loadId || '-';
  return compact([
    `💬 *${header} Target Price Added*`,
    `🆔 ${id}${d.loadCode ? ` (${d.loadCode})` : ''}`,
    line('📍', 'From', d.laneFrom),
    line('🎯', 'To', d.laneTo),
    line('🚚', 'Vehicle', d.cargo),
    '',
    `*Customer wants ${rs(d.targetPrice) || '-'}*`,
    `We quoted ${rs(d.standingPrice) || '-'}`,
    `Original market rate entered: ${rs(originalRate) || 'not entered'}`,
    d.deadlineText ? `\n⏰ Reply ${d.deadlineText}` : null,
    d.link ? `\n👉 ${d.link}` : null,
    gocometQuoteLink(d) ? `\nGoComet Link :- ${gocometQuoteLink(d)}` : null,
  ]);
}

/** BULK INQUIRY - a new multi-vehicle load. */
function buildBulkMessage(d, vehicles) {
  const header = (d.shipperName || d.shipper || '-') + (d.branch ? ` · ${String(d.branch).trim()}` : '');
  const id = d.name || d.loadId || '-';
  return compact([
    `📦 *Bulk Inquiry - ${vehicles} vehicles*`,
    `*${header}*`,
    `🆔 ${id}${d.loadCode ? ` (${d.loadCode})` : ''}`,
    line('📍', 'From', d.laneFrom),
    line('🎯', 'To', d.laneTo),
    line('🚚', 'Vehicle', d.cargo),
    d.closesText ? `\n⏰ ${d.closesText}` : null,
    d.link ? `\n👉 ${d.link}` : null,
  ]);
}

module.exports = { DEFAULTS, DEFAULT_GROUP_JID, normalize, validate, vehicleCountOf, isBulk, buildTargetMessage, buildBulkMessage };
