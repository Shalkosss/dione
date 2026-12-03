// lib/portfolioCli.js — Lógica pura de `npm run ledger:portfolio`.
//
// Carteras nuevas y órdenes límite pendientes desde la línea de comandos:
//   new    <id> --label "IA dic-26" --cash 3137
//   limit  <id> <TICKER> --usd 350 --price 368 [--stop 324] [--target 455] [--valid AAAA-MM-DD] [--note "..."]
//   fill   <id> <TICKER> [--limit l] [--price p] [--date AAAA-MM-DD]   → la pendiente pasa a compra del libro
//   cancel <id> <TICKER> [--limit l]
// Puede haber varias pendientes del mismo ticker (tramos); --limit elige cuál.
//   show   <id>
// La validación es la de lib/pendingOrders.js y lib/ledger.js (la misma del navegador).

import { validateInBook } from './ledger.js';
import { isAccountId, normalizeAccountMeta, validDate } from './ledgerSchema.js';
import { fillPending, normalizePending, normalizePendingList, pendingPlan } from './pendingOrders.js';

const COMMANDS = ['new', 'limit', 'fill', 'cancel', 'show'];
const VALUE_FLAGS = ['label', 'cash', 'usd', 'price', 'stop', 'target', 'valid', 'note', 'date', 'url', 'limit'];

export function parsePortfolioArgs(argv) {
  const flags = { check: false };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') { flags.check = true; continue; }
    const m = a.match(/^--([a-z]+)(?:=(.*))?$/);
    if (m && VALUE_FLAGS.includes(m[1])) {
      flags[m[1]] = m[2] !== undefined ? m[2] : argv[i + 1];
      if (m[2] === undefined) i += 1;
      continue;
    }
    positional.push(a);
  }
  const [command, account, rawTicker] = positional;
  const errors = [];
  if (!COMMANDS.includes(command)) errors.push(`comando desconocido: ${command ?? '(vacío)'} (${COMMANDS.join(', ')})`);
  if (!isAccountId(account)) errors.push(`id de cartera inválido: ${account ?? '(vacío)'}`);
  const ticker = rawTicker ? String(rawTicker).toUpperCase() : null;
  if (['limit', 'fill', 'cancel'].includes(command) && !ticker) errors.push('falta el ticker');
  if (flags.date && !validDate(flags.date)) errors.push(`fecha inválida: ${flags.date}`);
  return { command, account, ticker, flags, errors };
}

export function planNewAccount(parsed) {
  return normalizeAccountMeta({ id: parsed.account, label: parsed.flags.label, initialCash: parsed.flags.cash });
}

// Agrega una orden pendiente; reemplaza la del mismo ticker y mismo límite.
export function planLimit(account, parsed, { id, today }) {
  const f = parsed.flags;
  const r = normalizePending({
    id, ticker: parsed.ticker, date: f.date || today, limit: f.price, usd: f.usd,
    stop: f.stop, target: f.target, validUntil: f.valid, note: f.note,
  });
  if (!r.ok) return { ok: false, errors: r.errors };
  const pending = [...(account.pending || []).filter((o) => !(o.ticker === r.order.ticker && o.limit === r.order.limit)), r.order];
  const list = normalizePendingList(pending);
  if (!list.ok) return { ok: false, errors: list.errors };
  return { ok: true, order: r.order, body: { baseVersion: account.version, transactions: account.transactions, pending }, errors: [] };
}

// Elige la pendiente del ticker; con varios tramos hace falta --limit.
function pickOrder(account, parsed) {
  const matches = (account.pending || []).filter((o) => o.ticker === parsed.ticker
    && (parsed.flags.limit == null || o.limit === Number(parsed.flags.limit)));
  if (!matches.length) return { error: `no hay orden pendiente de ${parsed.ticker}${parsed.flags.limit != null ? ` a ${parsed.flags.limit}` : ''} en ${parsed.account}` };
  if (matches.length > 1) return { error: `hay ${matches.length} órdenes de ${parsed.ticker} (${matches.map((o) => o.limit).join(', ')}): elegir una con --limit` };
  return { order: matches[0] };
}

// La pendiente se ejecutó: sale de la lista y entra al libro como compra.
export function planFill(account, parsed, { id, today }) {
  const { order, error } = pickOrder(account, parsed);
  if (error) return { ok: false, errors: [error] };
  const price = parsed.flags.price != null ? Number(parsed.flags.price) : order.limit;
  if (!(price > 0)) return { ok: false, errors: ['precio de ejecución inválido'] };
  const tx = fillPending(order, { price, date: parsed.flags.date || today, id });
  const check = validateInBook(account.initialCash, account.transactions, tx);
  if (!check.ok) return { ok: false, errors: check.errors };
  const pending = account.pending.filter((o) => o.id !== order.id);
  return { ok: true, tx, body: { baseVersion: account.version, transactions: [...account.transactions, tx], pending }, errors: [] };
}

export function planCancel(account, parsed) {
  const { order, error } = pickOrder(account, parsed);
  if (error) return { ok: false, errors: [error] };
  return { ok: true, order, body: { baseVersion: account.version, transactions: account.transactions, pending: account.pending.filter((o) => o.id !== order.id) }, errors: [] };
}

const fix = (n, d = 2) => Number(n).toFixed(d);

export function pendingLines(order) {
  const p = pendingPlan(order);
  const parts = [`LÍMITE ${order.ticker} USD ${fix(order.usd, 0)} a ${order.limit}`];
  if (order.stop != null) parts.push(`stop ${order.stop} (${fix(p.riskPct * 100, 1)}%, riesgo USD ${fix(p.riskUsd, 0)})`);
  if (order.target != null) parts.push(`take profit ${order.target}`);
  if (p.rr != null) parts.push(`R:R ${fix(p.rr)}`);
  if (order.validUntil) parts.push(`vence ${order.validUntil}`);
  return `  ${parts.join(' · ')}`;
}
