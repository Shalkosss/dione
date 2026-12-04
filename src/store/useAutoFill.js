import { useEffect, useRef, useState } from "react";
import { fetchMany } from "../lib/priceHistory.js";
import { autoFillAccount } from "../../lib/pendingOrders.js";

/* Ejecución automática de órdenes límite (lib/pendingOrders.js, autoFillAccount).
   Al abrir la app y cada vez que cambian las órdenes pendientes, baja velas
   diarias de los tickers pendientes y pasa al libro las que el mínimo del día
   ya tocó. El cron refresh-theses hace lo mismo cada noche en Supabase.
   Devuelve las últimas compras ejecutadas así la pantalla las puede avisar. */

const DAY_MS = 86400000;
const toCandles = (series = []) => series.map((c) => ({ date: c.date, o: c.open, l: c.low }));

export function useAutoFill(accounts, updateAccount) {
  const [lastFilled, setLastFilled] = useState([]);
  const running = useRef(false);

  // Firma de lo pendiente: solo se vuelve a mirar cuando cambia alguna orden.
  const signature = Object.entries(accounts)
    .flatMap(([id, a]) => (a.pending || []).map((o) => `${id}:${o.id}`))
    .join("|");

  useEffect(() => {
    if (!signature || running.current) return undefined;
    let alive = true;
    running.current = true;
    (async () => {
      try {
        const orders = Object.values(accounts).flatMap((a) => a.pending || []);
        const oldest = orders.reduce((m, o) => (o.date < m ? o.date : m), orders[0].date);
        const days = Math.ceil((Date.now() - Date.parse(`${oldest}T00:00:00Z`)) / DAY_MS) + 7;
        const series = await fetchMany(orders.map((o) => o.ticker), Math.max(days, 10));
        if (!alive) return;
        const candles = Object.fromEntries(Object.entries(series).map(([t, s]) => [t, toCandles(s)]));
        const filled = [];
        for (const [id, account] of Object.entries(accounts)) {
          if (!account.pending?.length) continue;
          const r = autoFillAccount(account, candles);
          if (!r.changed) continue;
          // Se recalcula sobre el estado vigente por si cambió mientras bajaban las velas.
          updateAccount(id, (current) => {
            const fresh = autoFillAccount(current, candles);
            return fresh.changed ? { transactions: fresh.transactions, pending: fresh.pending } : {};
          });
          filled.push(...r.filled.map((tx) => ({ account: id, ...tx })));
        }
        if (filled.length) setLastFilled(filled);
      } catch {
        /* sin red: se reintenta la próxima vez que cambien las órdenes o se recargue */
      } finally {
        running.current = false;
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  return { lastFilled };
}
