// lib/ledgerApi.js — /api/theses/ledger: libro de órdenes en Supabase.
//
// Vive dentro de api/theses/[id].js para no gastar otra función de Vercel.
//
//   GET /api/theses/ledger                       → { accounts: { paper, real, ...carteras }, benchmarks }
//   PUT /api/theses/ledger?account=paper         → reemplaza el libro de esa cuenta
//        cuerpo { baseVersion: number|null, initialCash?, transactions?, pending? }
//        pending: órdenes límite sin ejecutar (lib/pendingOrders.js, migración 005)
//   PUT /api/theses/ledger?resource=accounts     → alta de una cartera nueva
//        cuerpo { id, label, initialCash } (migración 005)
//   PUT /api/theses/ledger?resource=benchmarks   → cuerpo { benchmarks: [...] }
//   PUT /api/theses/ledger?resource=macro        → cuerpo { overweight, underweight, asOf, note }
//        vista de /macro para la regla 3 del tracker (lib/macroView.js)
//
// Todo exige el THESES_TOKEN, también la lectura: el libro de la cuenta real
// no debe quedar a la vista de cualquiera que conozca la URL.

import { tokenMatches } from './apiAuth.js';
import { ledgerIssues } from './ledger.js';
import { isAccountId, MAX_BENCHMARKS, MAX_TX_PER_ACCOUNT, normalizeAccountMeta, normalizeBenchmark, normalizeTransaction } from './ledgerSchema.js';
import { createAccount, readAccount, readLedger, replaceAccount, replaceBenchmarks } from './ledgerStore.js';
import { normalizePendingList } from './pendingOrders.js';
import { normalizeMacroView } from './macroView.js';
import { writeRow } from './store.js';

const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const bad = (status, error, errors = []) => ({ ok: false, status, error, errors });

// Puro: a partir de la cuenta actual y el pedido decide qué escribir.
// `baseVersion` es obligatorio: un número (la versión que vio el navegador)
// o null para forzar ("subir este navegador" tras un conflicto).
export function planAccountWrite(current, body) {
  if (!isObject(body)) return bad(400, 'el cuerpo debe ser un objeto JSON');
  if (!('baseVersion' in body) || (body.baseVersion !== null && !Number.isInteger(body.baseVersion))) {
    return bad(400, 'falta baseVersion (número o null)');
  }
  const initialCash = body.initialCash == null ? current.initialCash : Number(body.initialCash);
  if (!(initialCash > 0)) return bad(400, 'capital inicial inválido');

  let book = current.transactions;
  if (body.transactions !== undefined) {
    if (!Array.isArray(body.transactions)) return bad(400, 'transactions debe ser una lista');
    if (body.transactions.length > MAX_TX_PER_ACCOUNT) return bad(400, `más de ${MAX_TX_PER_ACCOUNT} movimientos`);
    const normalized = body.transactions.map(normalizeTransaction);
    const errors = normalized.flatMap((n) => n.errors);
    if (errors.length) return bad(400, 'Libro inválido', errors);
    book = normalized.map((n) => n.tx);
    const ids = new Set(book.map((t) => t.id));
    if (ids.size !== book.length) return bad(400, 'Libro inválido', ['hay ids de movimiento repetidos']);
  }

  const issues = ledgerIssues(initialCash, book);
  if (issues.length) return bad(400, 'Libro inválido', issues);

  let pending;
  if (body.pending !== undefined) {
    const p = normalizePendingList(body.pending);
    if (!p.ok) return bad(400, 'Órdenes pendientes inválidas', p.errors);
    pending = p.orders;
  }

  return {
    ok: true,
    rpc: {
      expectedVersion: body.baseVersion,
      initialCash: body.initialCash == null ? null : initialCash,
      rows: book,
      pending,
    },
  };
}

function send(res, status, payload) {
  return res.status(status).json(payload);
}

async function putAccount(req, res) {
  const account = String(req.query.account || '');
  if (!isAccountId(account)) return send(res, 400, { success: false, error: `cuenta desconocida: ${account}` });
  const current = await readAccount(account);
  if (!current) return send(res, 400, { success: false, error: `cuenta desconocida: ${account}` });

  const plan = planAccountWrite(current, req.body);
  if (!plan.ok) return send(res, plan.status, { success: false, error: plan.error, data: { errors: plan.errors } });

  try {
    await replaceAccount({ account, ...plan.rpc });
  } catch (e) {
    if (e.code !== 'CONFLICT') throw e;
    const latest = await readAccount(account);
    return send(res, 409, { success: false, error: 'conflicto de versión', data: { code: 'VERSION_CONFLICT', account: latest } });
  }
  return send(res, 200, { success: true, data: { account: await readAccount(account) } });
}

async function putNewAccount(req, res) {
  const r = normalizeAccountMeta(isObject(req.body) ? req.body : {});
  if (!r.ok) return send(res, 400, { success: false, error: 'Cartera inválida', data: { errors: r.errors } });
  try {
    const account = await createAccount(r.account);
    return send(res, 200, { success: true, data: { account } });
  } catch (e) {
    if (e.code === 'CONFLICT') return send(res, 409, { success: false, error: `ya existe una cartera con id ${r.account.id}` });
    throw e;
  }
}

async function putBenchmarks(req, res) {
  const list = isObject(req.body) ? req.body.benchmarks : null;
  if (!Array.isArray(list) || list.length > MAX_BENCHMARKS) {
    return send(res, 400, { success: false, error: `benchmarks debe ser una lista de hasta ${MAX_BENCHMARKS}` });
  }
  const normalized = list.map(normalizeBenchmark);
  const errors = normalized.flatMap((n) => n.errors);
  if (errors.length) return send(res, 400, { success: false, error: 'Referencias inválidas', data: { errors } });
  const saved = await replaceBenchmarks(normalized.map((n) => n.benchmark));
  return send(res, 200, { success: true, data: { benchmarks: saved } });
}

// Vista de /macro: no necesita la migración 003 (va en hidden_gems_snapshot).
async function putMacro(req, res) {
  const r = normalizeMacroView(req.body);
  if (!r.ok) return send(res, 400, { success: false, error: 'Vista inválida', data: { errors: r.errors } });
  await writeRow('macro_view', { ...r.view, updatedAt: new Date().toISOString() });
  return send(res, 200, { success: true, data: { macro: r.view } });
}

export async function handleLedger(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'PUT') {
    res.setHeader('Allow', 'GET, PUT');
    return send(res, 405, { success: false, error: 'método no permitido' });
  }
  const secret = process.env.THESES_TOKEN;
  if (!secret) return send(res, 503, { success: false, error: 'THESES_TOKEN no configurado en el servidor' });
  if (!tokenMatches(req, secret)) return send(res, 401, { success: false, error: 'token inválido' });

  try {
    if (req.method === 'GET') return send(res, 200, { success: true, data: await readLedger() });
    if (req.query.resource === 'benchmarks') return await putBenchmarks(req, res);
    if (req.query.resource === 'macro') return await putMacro(req, res);
    if (req.query.resource === 'accounts') return await putNewAccount(req, res);
    return await putAccount(req, res);
  } catch (e) {
    if (e.code === 'CONFIG') return send(res, 503, { success: false, error: e.message });
    if (e.code === 'NOT_MIGRATED_005') {
      return send(res, 503, { success: false, error: 'Falta aplicar migrations/005_portfolios.sql en Supabase', data: { code: 'LEDGER_NOT_MIGRATED_005' } });
    }
    if (e.code === 'NOT_MIGRATED') {
      return send(res, 503, { success: false, error: 'Falta aplicar migrations/003_transactions.sql en Supabase', data: { code: 'LEDGER_NOT_MIGRATED' } });
    }
    console.error('[theses/ledger]', e);
    return send(res, 500, { success: false, error: 'Error interno en el libro de órdenes' });
  }
}
