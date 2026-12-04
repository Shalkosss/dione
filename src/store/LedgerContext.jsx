import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { validateInBook, ledgerIssues } from "../lib/ledger.js";
import { positionPlan, levelsTransactionId } from "../lib/positionStats.js";
import { useLedgerSync } from "./useLedgerSync.js";
import { useAutoFill } from "./useAutoFill.js";
import { fillPending as pendingToBuy, normalizePending } from "../../lib/pendingOrders.js";
import { loadToken } from "../lib/thesisApi.js";
import { createAccountApi } from "../lib/ledgerApi.js";

/* Portafolio ficticio: cuentas paper y real más las carteras que se creen
   (migración 005), cada una con su libro de órdenes y sus órdenes límite
   pendientes, y las carteras de referencia para comparar. La copia de trabajo
   vive en localStorage; con token se sincroniza con Supabase (useLedgerSync.js). */

const STORAGE_KEY = "dione:ledger:v1";
const today = () => new Date().toISOString().slice(0, 10);

export const ACCOUNTS = {
  paper: { label: "Paper", initialCash: 1000000 },
  real: { label: "Real", initialCash: 5000 },
};

// Nombre visible de una cuenta: el que trae del servidor o el de las base.
export const accountLabelOf = (id, acc) => acc?.label || ACCOUNTS[id]?.label || id;

const DEFAULT_STATE = {
  active: "paper",
  accounts: {
    paper: { initialCash: ACCOUNTS.paper.initialCash, transactions: [] },
    real: { initialCash: ACCOUNTS.real.initialCash, transactions: [] },
  },
  // Carteras de referencia. Vacías hasta que se carguen sus posiciones.
  benchmarks: [
    { id: "claude", name: "Claude", color: "#d98a5f", startDate: today(), weights: {} },
    { id: "grok", name: "Grok", color: "#b08cff", startDate: today(), weights: {} },
  ],
  // Estado de sincronización. version null = nunca se sincronizó desde este navegador.
  sync: {
    paper: { version: null, pending: false },
    real: { version: null, pending: false },
    benchmarks: { pending: false },
  },
};

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_STATE;
    const saved = JSON.parse(raw);
    // Un dato con forma inesperada dejaría la app en blanco: se valida antes de usarlo.
    const accounts = { ...DEFAULT_STATE.accounts, ...(saved?.accounts || {}) };
    const valid = Object.values(accounts).every((a) => a && a.initialCash > 0 && Array.isArray(a.transactions))
      && accounts[saved?.active] && (saved.benchmarks == null || Array.isArray(saved.benchmarks));
    if (!valid) return DEFAULT_STATE;
    return { ...DEFAULT_STATE, ...saved, accounts, sync: { ...DEFAULT_STATE.sync, ...(saved.sync || {}) } };
  } catch {
    return DEFAULT_STATE; // dato corrupto o almacenamiento bloqueado: se empieza de cero
  }
}

const LedgerContext = createContext(null);

export function LedgerProvider({ children }) {
  const [state, setState] = useState(load);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* almacenamiento lleno o bloqueado */ }
  }, [state]);

  const account = state.accounts[state.active];
  const sync = useLedgerSync(state, setState);
  const { scheduleSync } = sync;

  const setActive = useCallback((id) => setState((s) => (s.accounts[id] ? { ...s, active: id } : s)), []);

  const accountList = useMemo(
    () => Object.entries(state.accounts).map(([id, a]) => ({ id, label: accountLabelOf(id, a) })),
    [state.accounts],
  );
  const accountLabel = useCallback((id) => accountLabelOf(id, state.accounts[id]), [state.accounts]);

  // Alta de una cartera: se crea primero en Supabase (necesita token) y
  // después se agrega aquí con la versión que devolvió el servidor.
  const createAccount = useCallback(async ({ id, label, initialCash }) => {
    const token = loadToken();
    if (!token) return { ok: false, errors: ["Para crear una cartera hace falta el token (barra de sincronización)"] };
    try {
      const { account: acc } = await createAccountApi({ id, label, initialCash }, token);
      setState((s) => ({
        ...s,
        active: acc.id,
        accounts: { ...s.accounts, [acc.id]: { label: acc.label, initialCash: acc.initialCash, transactions: acc.transactions, pending: acc.pending || [] } },
        sync: { ...s.sync, [acc.id]: { version: acc.version, pending: false } },
      }));
      return { ok: true, errors: [] };
    } catch (e) {
      return { ok: false, errors: [e.details?.errors?.[0] || e.message] };
    }
  }, []);

  // Toda escritura va a la cuenta que se validó (`activeId` capturado), nunca a
  // "la activa en ese momento": así un cambio de cuenta a mitad de una operación
  // no puede hacer que se valide contra una cuenta y se escriba en otra.
  const activeId = state.active;
  // Cada cambio local queda pendiente de subir a Supabase.
  const updateAccount = useCallback((id, patch) => {
    setState((s) => ({
      ...s,
      accounts: { ...s.accounts, [id]: { ...s.accounts[id], ...patch(s.accounts[id]) } },
      sync: { ...s.sync, [id]: { ...s.sync[id], pending: true } },
    }));
    scheduleSync();
  }, [scheduleSync]);

  // Órdenes límite que el precio ya tocó: pasan solas al libro (useAutoFill.js).
  const autoFill = useAutoFill(state.accounts, updateAccount);

  const updateBenchmarks = useCallback((change) => {
    setState((s) => ({ ...s, benchmarks: change(s.benchmarks), sync: { ...s.sync, benchmarks: { pending: true } } }));
    scheduleSync();
  }, [scheduleSync]);

  // Devuelve { ok, errors }. Solo guarda si la orden es válida contra el libro completo.
  const placeOrder = useCallback((order) => {
    const check = validateInBook(account.initialCash, account.transactions, order);
    if (!check.ok) return check;
    const tx = { ...order, id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}` };
    updateAccount(activeId, (a) => ({ transactions: [...a.transactions, tx] }));
    return check;
  }, [account, activeId, updateAccount]);

  // No deja borrar un movimiento si el libro queda incoherente (por ejemplo,
  // una compra de la que depende una venta posterior).
  const removeTransaction = useCallback((id) => {
    const remaining = account.transactions.filter((t) => t.id !== id);
    const errors = ledgerIssues(account.initialCash, remaining);
    if (errors.length) return { ok: false, errors };
    updateAccount(activeId, () => ({ transactions: remaining }));
    return { ok: true, errors: [] };
  }, [account, activeId, updateAccount]);

  // Carga varias órdenes de una vez (cartera de ejemplo). Todo o nada.
  // `forAccount` es la cuenta para la que se armaron: si ya no es la activa, no se cargan.
  const placeOrders = useCallback((orders, forAccount = activeId) => {
    if (forAccount !== activeId) return { ok: false, errors: ["Cambiaste de cuenta mientras se armaba la carga: no se guardó nada"] };
    const withIds = orders.map((o, i) => ({ ...o, id: `${Date.now()}-${i}` }));
    const errors = ledgerIssues(account.initialCash, [...account.transactions, ...withIds]);
    if (errors.length) return { ok: false, errors };
    updateAccount(activeId, (a) => ({ transactions: [...a.transactions, ...withIds] }));
    return { ok: true, errors: [] };
  }, [account, activeId, updateAccount]);

  // Stop y take profit del tramo abierto de un ticker. Se guardan en la compra
  // que ya los tenía o en la última del tramo. null borra el nivel.
  const setPositionLevels = useCallback((ticker, { stop, target }) => {
    const plan = positionPlan(account.transactions, ticker);
    const txId = levelsTransactionId(plan);
    if (!txId) return { ok: false, errors: [`No hay posición abierta en ${ticker}`] };
    const clean = (v) => (Number(v) > 0 ? Number(v) : null);
    const s = clean(stop), t = clean(target);
    if (s != null && t != null && s >= t) return { ok: false, errors: ["El stop tiene que quedar debajo del take profit"] };
    updateAccount(activeId, (a) => ({
      transactions: a.transactions.map((tx) => {
        if (tx.id !== txId) return tx;
        const { stop: _s, target: _t, ...rest } = tx;
        return { ...rest, ...(s != null ? { stop: s } : {}), ...(t != null ? { target: t } : {}) };
      }),
    }));
    return { ok: true, errors: [] };
  }, [account, activeId, updateAccount]);

  // Órdenes límite pendientes de la cuenta activa.
  const addPending = useCallback((raw) => {
    const r = normalizePending({ ...raw, id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}` });
    if (!r.ok) return r;
    updateAccount(activeId, (a) => ({ pending: [...(a.pending || []).filter((o) => !(o.ticker === r.order.ticker && o.limit === r.order.limit)), r.order] }));
    return { ok: true, errors: [] };
  }, [activeId, updateAccount]);

  const cancelPending = useCallback((id) => {
    updateAccount(activeId, (a) => ({ pending: (a.pending || []).filter((o) => o.id !== id) }));
  }, [activeId, updateAccount]);

  // La orden se ejecutó en el broker: pasa al libro como compra con su stop y take profit.
  const fillPending = useCallback((id, { price, date }) => {
    const order = (account.pending || []).find((o) => o.id === id);
    if (!order) return { ok: false, errors: ["La orden ya no está pendiente"] };
    const tx = pendingToBuy(order, { price, date, id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}` });
    const check = validateInBook(account.initialCash, account.transactions, tx);
    if (!check.ok) return check;
    updateAccount(activeId, (a) => ({ transactions: [...a.transactions, tx], pending: (a.pending || []).filter((o) => o.id !== id) }));
    return { ok: true, errors: [] };
  }, [account, activeId, updateAccount]);

  const resetAccount = useCallback(() => updateAccount(activeId, () => ({ transactions: [] })), [activeId, updateAccount]);

  const setInitialCash = useCallback((initialCash) => {
    if (initialCash > 0) updateAccount(activeId, () => ({ initialCash }));
  }, [activeId, updateAccount]);

  const saveBenchmark = useCallback((bench) => {
    updateBenchmarks((list) => (list.some((b) => b.id === bench.id)
      ? list.map((b) => (b.id === bench.id ? { ...b, ...bench } : b))
      : [...list, bench]));
  }, [updateBenchmarks]);

  const removeBenchmark = useCallback((id) => {
    updateBenchmarks((list) => list.filter((b) => b.id !== id));
  }, [updateBenchmarks]);

  const transactionCount = useCallback((id) => state.accounts[id]?.transactions.length ?? 0, [state.accounts]);

  const value = useMemo(() => ({
    activeId,
    account,
    benchmarks: state.benchmarks,
    sync,
    transactionCount,
    autoFill, accountList, accountLabel, createAccount, addPending, cancelPending, fillPending,
    setActive, placeOrder, placeOrders, removeTransaction, setPositionLevels, resetAccount, setInitialCash, saveBenchmark, removeBenchmark,
  }), [state, account, activeId, sync, transactionCount, autoFill, accountList, accountLabel, createAccount, addPending, cancelPending, fillPending, setActive, placeOrder, placeOrders, removeTransaction, setPositionLevels, resetAccount, setInitialCash, saveBenchmark, removeBenchmark]);

  return <LedgerContext.Provider value={value}>{children}</LedgerContext.Provider>;
}

export function useLedger() {
  const ctx = useContext(LedgerContext);
  if (!ctx) throw new Error("useLedger debe usarse dentro de <LedgerProvider>");
  return ctx;
}
