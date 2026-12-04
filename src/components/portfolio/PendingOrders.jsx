import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { C, mono, th, td, btn, input } from "../../theme.js";
import { Panel } from "../Panel.jsx";
import { useLedger } from "../../store/LedgerContext.jsx";
import { fetchMany } from "../../lib/priceHistory.js";
import { pendingPlan, pendingStatus, pendingCommitted } from "../../../lib/pendingOrders.js";
import { money } from "../../lib/format.js";

const left = { textAlign: "left" };
const today = () => new Date().toISOString().slice(0, 10);
const pct = (v) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`);
const EMPTY = { ticker: "", usd: "", limit: "", stop: "", target: "", validUntil: "" };

// Órdenes límite puestas en el broker que todavía no se ejecutaron. Cuando el
// mínimo del día toca el límite pasan solas al libro (useAutoFill.js); "Ejecutada"
// sirve para anotar un precio distinto antes de que eso pase.
export function PendingOrders({ cash = 0 }) {
  const { account, activeId, autoFill, addPending, cancelPending, fillPending } = useLedger();
  const autoDone = (autoFill?.lastFilled || []).filter((t) => t.account === activeId);
  const orders = useMemo(() => account.pending || [], [account.pending]);
  const [prices, setPrices] = useState({});
  const [form, setForm] = useState(null);
  const [notice, setNotice] = useState(null);

  const tickers = orders.map((o) => o.ticker).join(",");
  useEffect(() => {
    if (!tickers) return undefined;
    let alive = true;
    fetchMany(tickers.split(","), 10).then((series) => {
      if (!alive) return;
      setPrices(Object.fromEntries(Object.entries(series).map(([t, s]) => [t, s.at(-1)?.close ?? null])));
    }).catch(() => {});
    return () => { alive = false; };
  }, [tickers]);

  function submit(e) {
    e.preventDefault();
    const r = addPending({ ...form, date: today() });
    setNotice(r.ok ? null : r.errors[0]);
    if (r.ok) setForm(null);
  }

  function fill(order) {
    const raw = window.prompt(`Precio al que se ejecutó ${order.ticker}`, String(order.limit));
    if (raw == null) return;
    const price = Number(String(raw).replace(",", "."));
    const r = fillPending(order.id, { price, date: today() });
    setNotice(r.ok ? null : r.errors[0]);
  }

  const committed = pendingCommitted(orders);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const small = { ...btn, padding: "2px 8px", fontSize: 10 };
  const field = { ...input, width: 76, padding: "4px 6px", fontSize: 11 };

  return (
    <Panel
      title={`Órdenes pendientes · ${orders.length}`}
      right={(
        <span style={{ display: "inline-flex", gap: 10, alignItems: "center" }}>
          {orders.length > 0 && <span>apartado {money(committed)} · caja libre {money(Math.max(0, cash - committed))}</span>}
          <button onClick={() => setForm(form ? null : EMPTY)} style={small}>{form ? "CERRAR" : "+ LÍMITE"}</button>
        </span>
      )}
      flush
    >
      {form && (
        <form onSubmit={submit} style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: 10, borderBottom: `1px solid ${C.border}`, fontFamily: mono, fontSize: 11 }}>
          <input value={form.ticker} onChange={set("ticker")} placeholder="TICKER" style={{ ...field, textAlign: "left" }} />
          <input value={form.usd} onChange={set("usd")} placeholder="USD" style={field} />
          <input value={form.limit} onChange={set("limit")} placeholder="límite" style={field} />
          <input value={form.stop} onChange={set("stop")} placeholder="stop" style={field} />
          <input value={form.target} onChange={set("target")} placeholder="take profit" style={field} />
          <input type="date" value={form.validUntil} onChange={set("validUntil")} title="Vence" style={{ ...field, width: 130 }} />
          <button type="submit" style={{ ...small, color: C.accent, borderColor: C.accent }}>AGREGAR</button>
        </form>
      )}
      {notice && <div style={{ padding: "6px 10px", color: C.amber, fontSize: 12 }}>{notice}</div>}
      {autoDone.length > 0 && (
        <div style={{ padding: "6px 10px", color: C.pos, fontSize: 12 }}>
          Ejecutadas solas (el precio tocó el límite): {autoDone.map((t) => `${t.ticker} a ${t.price} el ${t.date}`).join(" · ")}. Ya están en Posiciones con su stop y take profit.
        </div>
      )}
      {orders.length === 0 ? (
        <div style={{ padding: 12, color: C.muted, fontSize: 12 }}>Sin órdenes límite. Las que dejes puestas en el broker se anotan aquí y pasan al libro cuando se ejecutan.</div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 720 }}>
            <thead>
              <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                {[["Ticker", left], ["USD"], ["Límite"], ["Precio"], ["Falta"], ["Stop"], ["TP"], ["R:R"], ["Riesgo"], ["Vence"], [""]].map(([label, style], i) => (
                  <th key={label || i} style={{ ...th, ...style }}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => {
                const plan = pendingPlan(o);
                const st = pendingStatus(o, prices[o.ticker], today());
                const tone = st.expired ? C.muted : st.reached ? C.pos : C.text;
                return (
                  <tr key={o.id} style={{ borderBottom: `1px solid ${C.border}`, color: tone }}>
                    <td style={{ ...td, ...left }}><Link to={`/chart?t=${o.ticker}`} style={{ color: C.accent }}>{o.ticker}</Link></td>
                    <td style={td}>{money(o.usd)}</td>
                    <td style={td}>{o.limit}</td>
                    <td style={td}>{prices[o.ticker]?.toFixed(2) ?? "—"}</td>
                    <td style={td} title="Cuánto tiene que moverse el precio hasta el límite">{st.reached ? "TOCÓ" : pct(st.distance)}</td>
                    <td style={td}>{o.stop ?? "—"}</td>
                    <td style={td}>{o.target ?? "—"}</td>
                    <td style={td}>{plan.rr != null ? plan.rr.toFixed(2) : "—"}</td>
                    <td style={td}>{plan.riskUsd != null ? money(plan.riskUsd) : "—"}</td>
                    <td style={td}>{st.expired ? "VENCIDA" : o.validUntil ?? "—"}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      <button onClick={() => fill(o)} style={{ ...small, color: C.pos, borderColor: C.pos }}>EJECUTADA</button>{" "}
                      <button onClick={() => cancelPending(o.id)} style={small}>CANCELAR</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
