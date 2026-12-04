// lib/pendingOrders.js — Órdenes límite pendientes de una cartera.
//
// Funciones puras, las usan el servidor y el navegador. Una orden pendiente
// es la compra que se dejó puesta en el broker y todavía no se ejecutó:
//   { id, ticker, date, limit, usd, stop?, target?, validUntil?, note? }
// `usd` es el monto a invertir; las acciones salen al ejecutarse (usd / precio).
// Cuando el broker la ejecuta se convierte en una compra del libro con su
// stop y take profit (fillPending), y desde ahí la sigue el seguimiento.

import { validDate } from './ledgerSchema.js';
import { validateInBook } from './ledger.js';

export const MAX_PENDING = 50;
const ID_RE = /^[A-Za-z0-9_-]{6,40}$/;
const TICKER_RE = /^[A-Z^][A-Z0-9.^-]{0,11}$/;
const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const positive = (v) => Number.isFinite(Number(v)) && Number(v) > 0;

export function normalizePending(raw) {
  if (!isObject(raw)) return { ok: false, errors: ['la orden pendiente no es un objeto'], order: null };
  const errors = [];
  const id = String(raw.id || '');
  const ticker = String(raw.ticker || '').toUpperCase().trim();
  if (!ID_RE.test(id)) errors.push(`id de orden pendiente inválido: "${id}"`);
  if (!TICKER_RE.test(ticker)) errors.push(`ticker inválido en la orden ${id}`);
  if (!validDate(raw.date)) errors.push(`fecha inválida en la orden ${id}`);
  if (!positive(raw.limit)) errors.push(`precio límite inválido en ${ticker || id}`);
  if (!positive(raw.usd)) errors.push(`monto inválido en ${ticker || id}`);

  const order = { id, ticker, date: raw.date, limit: Number(raw.limit), usd: Number(raw.usd) };
  for (const key of ['stop', 'target']) {
    if (raw[key] == null || raw[key] === '') continue;
    if (positive(raw[key])) order[key] = Number(raw[key]);
    else errors.push(`${key === 'stop' ? 'stop' : 'take profit'} inválido en ${ticker || id}`);
  }
  if (order.stop != null && order.stop >= order.limit) errors.push(`el stop de ${ticker} tiene que quedar bajo el límite`);
  if (order.target != null && order.target <= order.limit) errors.push(`el take profit de ${ticker} tiene que quedar sobre el límite`);
  if (raw.validUntil != null && raw.validUntil !== '') {
    if (validDate(raw.validUntil)) order.validUntil = raw.validUntil;
    else errors.push(`vencimiento inválido en ${ticker || id}`);
  }
  if (raw.note != null && raw.note !== '') {
    const note = String(raw.note);
    if (note.length > 280) errors.push(`la nota de ${ticker} supera 280 caracteres`);
    else order.note = note;
  }
  return { ok: errors.length === 0, errors, order: errors.length ? null : order };
}

// Lista completa: valida cada orden, ids únicos y el tope.
export function normalizePendingList(list) {
  if (!Array.isArray(list)) return { ok: false, errors: ['pending debe ser una lista'], orders: null };
  if (list.length > MAX_PENDING) return { ok: false, errors: [`más de ${MAX_PENDING} órdenes pendientes`], orders: null };
  const results = list.map(normalizePending);
  const errors = results.flatMap((r) => r.errors);
  const orders = results.map((r) => r.order);
  if (!errors.length && new Set(orders.map((o) => o.id)).size !== orders.length) errors.push('hay órdenes pendientes con el mismo id');
  return { ok: errors.length === 0, errors, orders: errors.length ? null : orders };
}

// Riesgo y pago de la orden tal como está puesta.
export function pendingPlan(order) {
  const risk = order.stop != null ? order.limit - order.stop : null;
  const reward = order.target != null ? order.target - order.limit : null;
  return {
    shares: order.usd / order.limit,
    riskPct: risk != null ? risk / order.limit : null,
    riskUsd: risk != null ? (order.usd / order.limit) * risk : null,
    rr: risk > 0 && reward != null ? reward / risk : null,
  };
}

// Estado contra el precio de hoy: cuánto falta para el límite y si venció.
export function pendingStatus(order, price, today) {
  const expired = order.validUntil != null && today > order.validUntil;
  if (!(price > 0)) return { distance: null, reached: false, expired };
  return { distance: order.limit / price - 1, reached: price <= order.limit, expired };
}

// Convierte la orden ejecutada en una compra del libro.
export function fillPending(order, { price = order.limit, date, id } = {}) {
  const tx = {
    id: id || order.id,
    date,
    side: 'BUY',
    ticker: order.ticker,
    qty: Number((order.usd / price).toFixed(6)),
    price,
  };
  if (order.stop != null) tx.stop = order.stop;
  if (order.target != null) tx.target = order.target;
  tx.note = order.note ? `${order.note} (límite ${order.limit})` : `límite ${order.limit}`;
  return tx;
}

// Monto comprometido en órdenes pendientes: la caja que ya está "apartada".
export const pendingCommitted = (orders = []) => orders.reduce((s, o) => s + o.usd, 0);

// Ejecución automática con velas diarias [{ date, o, l }] ascendentes.
// Cuenta desde el día en que se cargó la orden hasta su vencimiento. Se ejecuta
// el primer día cuyo mínimo toca el límite: al límite, o a la apertura si abrió
// por debajo (con gap, como el tracker de tesis). Sin toque devuelve null.
export function autoFillOrder(order, candles = []) {
  for (const k of candles) {
    if (k.date < order.date) continue;
    if (order.validUntil && k.date > order.validUntil) break;
    if (!(k.l > 0) || k.l > order.limit) continue;
    const price = k.o > 0 && k.o < order.limit ? k.o : order.limit;
    return { date: k.date, price: Number(price.toFixed(4)) };
  }
  return null;
}

// Id fijo por orden: si el navegador y el cron la ejecutan a la vez, es la misma compra.
export const autoFillId = (order) => `auto-${order.id}`.slice(0, 40);

// Aplica la ejecución automática a una cuenta. Las compras entran en orden de
// fecha y cada una se valida contra el libro (caja suficiente). Devuelve
// { changed, transactions, pending, filled, skipped }.
export function autoFillAccount(account, candlesByTicker) {
  let transactions = account.transactions || [];
  let pending = account.pending || [];
  const filled = [];
  const skipped = [];
  const hits = pending
    .map((order) => ({ order, hit: autoFillOrder(order, candlesByTicker[order.ticker]) }))
    .filter((x) => x.hit)
    .sort((a, b) => (a.hit.date < b.hit.date ? -1 : a.hit.date > b.hit.date ? 1 : 0));
  for (const { order, hit } of hits) {
    const tx = fillPending(order, { price: hit.price, date: hit.date, id: autoFillId(order) });
    tx.note = `${tx.note} · ejecución automática`.slice(0, 280);
    const check = validateInBook(account.initialCash, transactions, tx);
    if (!check.ok) { skipped.push({ ticker: order.ticker, errors: check.errors }); continue; }
    transactions = [...transactions, tx];
    pending = pending.filter((o) => o.id !== order.id);
    filled.push(tx);
  }
  return { changed: filled.length > 0, transactions, pending, filled, skipped };
}
