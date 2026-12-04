// lib/pendingRefresh.js — Ejecución automática de órdenes límite en Supabase.
//
// La corre el cron refresh-theses después del tracker. Baja velas de Yahoo de
// los tickers pendientes y, por cuenta, pasa al libro las órdenes que el mínimo
// del día tocó (lib/pendingOrders.js). Escribe con la versión leída: si un
// navegador escribió antes, esa cuenta queda para la próxima corrida.

import { readLedger, replaceAccount } from './ledgerStore.js';
import { fetchCandlesBatch } from './yahoo.js';
import { toDailyCandles } from './thesisRefresh.js';
import { autoFillAccount } from './pendingOrders.js';

const DAY_MS = 86_400_000;

export async function refreshPending(now = Date.now()) {
  const { accounts } = await readLedger();
  const withPending = Object.entries(accounts || {}).filter(([, a]) => Array.isArray(a.pending) && a.pending.length);
  if (!withPending.length) return { accounts: 0, filled: [], failures: [] };

  const orders = withPending.flatMap(([, a]) => a.pending);
  const oldest = orders.reduce((m, o) => (o.date < m ? o.date : m), orders[0].date);
  const days = Math.ceil((now - Date.parse(`${oldest}T00:00:00Z`)) / DAY_MS) + 7;
  const symbols = [...new Set(orders.map((o) => o.ticker))];
  const raw = await fetchCandlesBatch(symbols, { days: Math.max(days, 10), concurrency: 4, throttleMs: 150 });
  const candles = Object.fromEntries(symbols.map((s) => [s, toDailyCandles(raw.get(s)).map((k) => ({ date: k.date, o: k.o, l: k.l }))]));

  const filled = [];
  const failures = [];
  for (const [id, account] of withPending) {
    const r = autoFillAccount(account, candles);
    r.skipped.forEach((s) => failures.push({ account: id, ticker: s.ticker, error: s.errors[0] }));
    if (!r.changed) continue;
    try {
      await replaceAccount({ account: id, expectedVersion: account.version, initialCash: null, rows: r.transactions, pending: r.pending });
      filled.push(...r.filled.map((tx) => ({ account: id, ticker: tx.ticker, date: tx.date, price: tx.price })));
    } catch (e) {
      failures.push({ account: id, error: e.code === 'CONFLICT' ? 'conflicto de versión, queda para mañana' : e.message });
    }
  }
  return { accounts: withPending.length, filled, failures };
}
