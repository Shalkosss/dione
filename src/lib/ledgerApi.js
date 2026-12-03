// src/lib/ledgerApi.js — Cliente de /api/theses/ledger (libro de órdenes en Supabase).
// Usa el mismo token que la importación de tesis, guardado en este navegador.

import { request } from "./thesisApi.js";

const auth = (token) => ({ Authorization: `Bearer ${token}` });
const json = (token) => ({ ...auth(token), "Content-Type": "application/json" });

export const fetchLedger = (token) => request("/api/theses/ledger", { headers: auth(token) });

// Reemplaza el libro de una cuenta. baseVersion null = forzar sin comprobar versión.
// `pending` solo viaja si la cuenta lo tiene (sin la migración 005 no se manda).
export function putAccount(accountId, { baseVersion, initialCash, transactions, pending }, token) {
  return request(`/api/theses/ledger?account=${encodeURIComponent(accountId)}`, {
    method: "PUT",
    headers: json(token),
    body: JSON.stringify({ baseVersion, initialCash, transactions, ...(Array.isArray(pending) ? { pending } : {}) }),
  });
}

// Alta de una cartera nueva (migración 005).
export function createAccountApi({ id, label, initialCash }, token) {
  return request("/api/theses/ledger?resource=accounts", {
    method: "PUT",
    headers: json(token),
    body: JSON.stringify({ id, label, initialCash }),
  });
}

export function putBenchmarks(benchmarks, token) {
  const clean = benchmarks.map(({ id, name, color, startDate, weights }) => ({ id, name, color, startDate, weights }));
  return request("/api/theses/ledger?resource=benchmarks", {
    method: "PUT",
    headers: json(token),
    body: JSON.stringify({ benchmarks: clean }),
  });
}

// Vista de /macro (sectores sobreponderados) para la regla 3 del tracker.
export function putMacro(view, token) {
  return request("/api/theses/ledger?resource=macro", {
    method: "PUT",
    headers: json(token),
    body: JSON.stringify(view),
  });
}
