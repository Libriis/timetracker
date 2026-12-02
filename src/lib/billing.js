// Pure billing / time math — no React, no Tauri, no DOM. Safe to unit-test in isolation.

/**
 * @typedef {Object} Entry
 * @property {string} id
 * @property {string} client
 * @property {string} task
 * @property {string} [project]
 * @property {string} [note]
 * @property {boolean} [free]      - complimentary work, billed at €0
 * @property {boolean} [invoiced]  - already put on an invoice
 * @property {boolean} [ai]        - AI-assisted, so the tracked time undersells the work (see AI_FACTOR)
 * @property {number} [aiFactor]  - this entry's own AI factor (1 to 5); missing = follow the setting (see entryAiFactor)
 * @property {number} start        - epoch ms
 * @property {number} end          - epoch ms
 * @property {number} duration     - worked ms (may be < end-start when paused)
 */

/**
 * @typedef {Object} Timer
 * @property {string} id
 * @property {string} client
 * @property {string} task
 * @property {string} [project]
 * @property {string} [note]
 * @property {number} startedAt        - epoch ms when the session began
 * @property {number|null} runningSince - epoch ms of the current running segment, or null when paused
 * @property {number} accumulatedMs    - worked ms from completed (un-paused) segments
 * @property {boolean} [ai]            - AI-assisted session; carried onto the entry when stopped
 * @property {number} [aiFactor]       - this timer's own AI factor; carried onto the entry when stopped
 */

/**
 * AI-assisted work lands faster than doing it by hand, so the stopwatch undersells it.
 * Billable time is the tracked time scaled by this factor — the client buys the result,
 * not the stopwatch. Tracked time is never overwritten, so the flag stays reversible.
 *
 * The factor is a user setting (Settings, stored under tracker:aiFactor, default 1.5). It is the
 * DEFAULT: an AI entry or timer may carry its own `aiFactor` (1 to 5) for that one piece of work.
 * AI work without its own factor follows the setting, old and new: changing the setting re-prices
 * that past work too (the user's choice). Work with its own factor keeps it.
 * AI_FACTOR is a live ES-module binding: setAiFactor() updates it for every importer, so labels
 * ("AI ×1.5") and every billing calculation follow the setting without passing it around.
 * Per-item labels and every calculation use entryAiFactor(item), never AI_FACTOR directly.
 */
export const DEFAULT_AI_FACTOR = 1.5;
export const MIN_AI_FACTOR = 1;
export const MAX_AI_FACTOR = 5;
export let AI_FACTOR = DEFAULT_AI_FACTOR;

/** The factor rounded to two decimals when it is valid (a number from 1 to 5), else null. */
export function validAiFactor(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < MIN_AI_FACTOR || n > MAX_AI_FACTOR) return null;
  return round2(n);
}

/** A valid factor (1 to 5, two decimals) or the default for anything else. */
export function normalizeAiFactor(v) {
  return validAiFactor(v) ?? DEFAULT_AI_FACTOR;
}

/** Set the AI factor used by every calculation. Returns the value actually used. */
export function setAiFactor(v) {
  AI_FACTOR = normalizeAiFactor(v);
  return AI_FACTOR;
}

/**
 * The AI factor one entry or timer bills at: its own valid `aiFactor`, else the setting (AI_FACTOR).
 * Only meaningful when `ai` is on; the flag decides whether any factor applies at all.
 */
export function entryAiFactor(e) {
  return validAiFactor(e?.aiFactor) ?? AI_FACTOR;
}

/**
 * The same entry or timer with its own AI factor set to `factor`, or without one when `factor` is
 * null or invalid (it then follows the setting). Only AI work keeps a factor. Returns `x` itself
 * when nothing changes, so unchanged items keep their identity.
 */
export function withAiFactor(x, factor) {
  const f = x && x.ai ? validAiFactor(factor) : null;
  if (f == null) {
    if (!x || !('aiFactor' in x)) return x;
    const { aiFactor: _drop, ...rest } = x; // eslint-disable-line no-unused-vars
    return rest;
  }
  return x.aiFactor === f ? x : { ...x, aiFactor: f };
}

/** Data rule for stored items: `aiFactor` only on AI work and only when valid. Others come back as they are. */
export function tidyAiFactor(x) {
  return x && 'aiFactor' in x ? withAiFactor(x, x.aiFactor) : x;
}

/**
 * The one factor every AI item in `list` bills at, for labels over a set ("incl. AI ×1.5").
 * null when the AI items differ (say just "AI" then). No AI items: the setting.
 */
export function sharedAiFactor(list) {
  let f = null;
  for (const e of list || []) {
    if (!e || !e.ai) continue;
    const x = entryAiFactor(e);
    if (f == null) f = x;
    else if (x !== f) return null;
  }
  return f ?? AI_FACTOR;
}

/** Tracked ms scaled for AI assistance (by `factor`, default the setting). Plain ms when the flag is off. */
export function aiAdjusted(durationMs, ai, factor = AI_FACTOR) {
  if (!ai) return durationMs;
  return Math.round(durationMs * (validAiFactor(factor) ?? AI_FACTOR));
}

/**
 * The ms a client is charged for: AI factor first (the entry's own, else the setting), then the
 * rounding block. Scaling before rounding keeps the block boundary meaningful (a 50 min AI session
 * becomes 75 min, which bills as 1h15 at 15-minute rounding, not 1h30).
 */
export function billableDuration(entry, roundingMinutes) {
  return roundedDuration(aiAdjusted(entry.duration, entry.ai, entryAiFactor(entry)), roundingMinutes);
}

/** Effective hourly rate for a client+task, honouring per-client overrides. */
export function getRate(client, task, rates, clientRates) {
  const o = clientRates?.[client]?.[task];
  if (o != null && !isNaN(o)) return o;
  return rates[task] || 0;
}

/** Effective VAT % for a client, honouring per-client overrides. */
export function getVat(client, defaultVat, clientVat) {
  const o = clientVat?.[client];
  if (o != null && !isNaN(o)) return o;
  return defaultVat;
}

/** Effective rounding (minutes) for a client, honouring per-client overrides. */
export function getRounding(client, defaultRounding, clientRounding) {
  const o = clientRounding?.[client];
  if (o != null && !isNaN(o)) return o;
  return defaultRounding;
}

/** Round a duration up to the nearest billable block (minutes). 0/falsy = no rounding. */
export function roundedDuration(durationMs, roundingMinutes) {
  if (!roundingMinutes || roundingMinutes <= 0) return durationMs;
  const blockMs = roundingMinutes * 60000;
  return Math.ceil(durationMs / blockMs) * blockMs;
}

/** Round a monetary amount to whole cents so line items always add up to the total. */
export function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * VAT for a net amount, rounded half up to the cent. Works in whole cents, so
 * 602.50 at 23 % gives 138.58 (138.575 rounded up), never 138.57 from float drift.
 */
export function vatOf(net, pct) {
  const cents = Math.round((Number(net) || 0) * 100);
  const v = cents * (Number(pct) || 0) / 100;
  return Math.round(v + (v >= 0 ? 1e-9 : -1e-9)) / 100;
}

/** Net earnings for an entry (€0 when free). */
export function calcEarnings(entry, rates, clientRates, defaultRounding, clientRounding) {
  if (entry.free) return 0;
  const rate = getRate(entry.client, entry.task, rates, clientRates);
  const r = defaultRounding != null ? getRounding(entry.client, defaultRounding, clientRounding || {}) : 0;
  const billableMs = billableDuration(entry, r);
  return round2((billableMs / 3600000) * rate);
}

/** What an entry would have cost if it were not free. */
export function calcStandardValue(entry, rates, clientRates, defaultRounding, clientRounding) {
  const rate = getRate(entry.client, entry.task, rates, clientRates);
  const r = defaultRounding != null ? getRounding(entry.client, defaultRounding, clientRounding || {}) : 0;
  const billableMs = billableDuration(entry, r);
  return round2((billableMs / 3600000) * rate);
}

/** Worked time of a timer so far: completed segments + the segment running right now. */
export function timerElapsed(t, nowMs = Date.now()) {
  return (t.accumulatedMs || 0) + (t.runningSince ? nowMs - t.runningSince : 0);
}

/** Normalise a stored timer to the current shape (id + pause tracking). Migrates legacy records. */
export function normalizeTimer(tt) {
  const legacy = tt.runningSince === undefined && tt.accumulatedMs === undefined;
  return withAiFactor({
    id: tt.id || ('t_' + (tt.startedAt || Date.now()) + '_' + Math.random().toString(36).slice(2, 6)),
    client: tt.client,
    task: tt.task,
    project: tt.project || '',
    note: tt.note || '',
    ai: !!tt.ai,
    startedAt: tt.startedAt,
    runningSince: legacy ? tt.startedAt : (tt.runningSince ?? null),
    accumulatedMs: tt.accumulatedMs || 0,
  }, tt.aiFactor); // the timer's own AI factor, when it has a valid one
}

/**
 * Aggregate entries into invoice line items grouped by client + project + task.
 * @returns {{ lines: Array, totalNet: number, totalVat: number, totalGross: number, totalHours: number }}
 */
export function buildInvoiceLines(entries, cfg) {
  const { rates, clientRates, vat, clientVat, rounding, clientRounding, includeFree } = cfg;
  const multiClient = new Set(entries.map(e => e.client)).size > 1;
  const map = new Map();
  for (const e of entries) {
    if (e.free && !includeFree) continue;
    const key = `${e.client}|||${e.project || ''}|||${e.task}|||${e.free ? 'F' : 'B'}`;
    let g = map.get(key);
    if (!g) {
      g = { client: e.client, project: e.project || '', task: e.task, free: !!e.free, billableMs: 0,
        rate: getRate(e.client, e.task, rates, clientRates), vatPct: getVat(e.client, vat, clientVat), noteItems: [] };
      map.set(key, g);
    }
    g.billableMs += billableDuration(e, getRounding(e.client, rounding, clientRounding));
    const n = (e.note || '').trim();
    if (n) g.noteItems.push({ start: e.start || 0, text: n });
  }
  const lines = [...map.values()].map(g => {
    const hours = g.billableMs / 3600000;
    const net = g.free ? 0 : round2(hours * g.rate);
    const vatAmt = vatOf(net, g.vatPct);
    // What was done: the entries' notes, oldest first, each text once.
    const notes = [...new Set(g.noteItems.sort((a, b) => a.start - b.start).map(x => x.text))];
    return {
      notes,
      desc: `${multiClient ? g.client + ' — ' : ''}${g.project ? g.project + ' — ' : ''}${g.task}${g.free ? ' (complimentary)' : ''}`,
      client: g.client, project: g.project, task: g.task, free: g.free,
      hours, rate: g.free ? 0 : g.rate, vatPct: g.vatPct, net, vatAmt, gross: round2(net + vatAmt),
    };
  }).sort((a, b) => a.client.localeCompare(b.client) || a.project.localeCompare(b.project) || a.task.localeCompare(b.task));
  const totalNet = round2(lines.reduce((s, l) => s + l.net, 0));
  const totalVat = round2(lines.reduce((s, l) => s + l.vatAmt, 0));
  return { lines, totalNet, totalVat, totalGross: round2(totalNet + totalVat), totalHours: lines.reduce((s, l) => s + l.hours, 0) };
}

/**
 * THE one rule for money totals, used by every screen and by the PDF invoice so the
 * same entries always show the same cents everywhere (Dashboard, Log, Reports, PDF).
 * Per client: net = round2(sum of calcEarnings), VAT = vatOf(net, client VAT %) (whole cents, half up),
 * gross = net + VAT (VAT on the rounded base, as on a Slovak invoice).
 * Several clients: the per-client figures are added up. Free entries add 0.
 * Invoice lines (buildInvoiceLines) round per line so qty x price is exact; their sum
 * can differ from this by a few cents, and the invoice-lines UI should say so.
 * @returns {{ net: number, vat: number, gross: number, clients: Array<{client: string, net: number, vatPct: number, vat: number, gross: number}> }}
 */
export function billingTotals(entries, cfg) {
  const { rates, clientRates, vat, clientVat, rounding, clientRounding } = cfg;
  const byClient = new Map();
  for (const e of entries || []) {
    byClient.set(e.client, (byClient.get(e.client) || 0) + calcEarnings(e, rates, clientRates, rounding, clientRounding));
  }
  let net = 0, vatSum = 0;
  const clients = [];
  for (const [client, sum] of byClient) {
    const vatPct = getVat(client, vat, clientVat);
    const n = round2(sum);
    const v = vatOf(n, vatPct);
    clients.push({ client, net: n, vatPct, vat: v, gross: round2(n + v) });
    net += n; vatSum += v;
  }
  net = round2(net); vatSum = round2(vatSum);
  return { net, vat: vatSum, gross: round2(net + vatSum), clients };
}
