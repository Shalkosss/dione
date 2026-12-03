// scripts/ledger-portfolio.mjs — Carteras nuevas y órdenes límite pendientes en Supabase.
//
// Uso:
//   npm run ledger:portfolio -- new ia-dic --label "IA dic-26" --cash 3137
//   npm run ledger:portfolio -- limit ia-dic NET --usd 350 --price 368 --stop 324 --target 455 --valid 2026-12-09
//   npm run ledger:portfolio -- fill ia-dic NET --price 367.5 --date 2026-12-04
//   npm run ledger:portfolio -- cancel ia-dic NET
//   npm run ledger:portfolio -- show ia-dic
// Agregar --check para validar sin escribir. Necesita la migración 005.
// Token: THESES_TOKEN del entorno o de .env.local. URL: --url, DIONE_API_URL o producción.

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { parseEnvFile } from '../lib/thesisImport.js';
import { parsePortfolioArgs, planNewAccount, planLimit, planFill, planCancel, pendingLines } from '../lib/portfolioCli.js';

const DEFAULT_URL = 'https://dionee.vercel.app';
const out = (line = '') => process.stdout.write(`${line}\n`);
const todayLima = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
const newId = () => `${Date.now()}-${randomBytes(3).toString('hex')}`;

async function loadEnv() {
  const local = existsSync('.env.local') ? parseEnvFile(await readFile('.env.local', 'utf8')) : {};
  return { ...local, ...process.env };
}

async function api(base, token, path, init = {}) {
  const res = await fetch(`${base.replace(/\/$/, '')}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
  const json = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status} sin JSON` }));
  if (!json.success) throw new Error([json.error, ...(json.data?.errors || [])].filter(Boolean).join(' · ') || `HTTP ${res.status}`);
  return json.data;
}

const money = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function showAccount(acc) {
  out(`  ${acc.label || acc.id} (${acc.id}) · capital inicial USD ${money(acc.initialCash)} · versión ${acc.version}`);
  out(`  ${acc.transactions.length} movimientos en el libro`);
  for (const t of acc.transactions) {
    const lv = [t.stop != null && `stop ${t.stop}`, t.target != null && `TP ${t.target}`].filter(Boolean).join(' · ');
    out(`    ${t.date} ${t.side} ${t.ticker ?? ''} ${t.qty}${t.price ? ` a ${t.price}` : ''}${lv ? ` · ${lv}` : ''}`);
  }
  const pending = acc.pending || [];
  out(`  ${pending.length} órdenes pendientes`);
  pending.forEach((o) => out(`  ${pendingLines(o)}`));
}

async function main() {
  const parsed = parsePortfolioArgs(process.argv.slice(2));
  if (parsed.errors.length) { parsed.errors.forEach((e) => out(`  MAL  ${e}`)); return 1; }
  const env = await loadEnv();
  if (!env.THESES_TOKEN) { out('Falta THESES_TOKEN (en el entorno o en .env.local).'); return 1; }
  const base = parsed.flags.url || env.DIONE_API_URL || DEFAULT_URL;
  const token = env.THESES_TOKEN;

  if (parsed.command === 'new') {
    const r = planNewAccount(parsed);
    if (!r.ok) { r.errors.forEach((e) => out(`  MAL  ${e}`)); return 1; }
    out(`  Cartera nueva ${r.account.label} (${r.account.id}) con USD ${money(r.account.initialCash)}`);
    if (parsed.flags.check) { out('  --check: válida, no se creó.'); return 0; }
    await api(base, token, '/api/theses/ledger?resource=accounts', { method: 'PUT', body: JSON.stringify(r.account) });
    out('  Creada en Supabase. Aparece en la barra de cuentas al sincronizar.');
    return 0;
  }

  const ledger = await api(base, token, '/api/theses/ledger');
  const account = ledger.accounts?.[parsed.account];
  if (!account) { out(`  MAL  la cartera ${parsed.account} no existe en Supabase`); return 1; }
  if (parsed.command === 'show') { showAccount(account); return 0; }

  const ctx = { id: newId(), today: todayLima() };
  const plan = parsed.command === 'limit' ? planLimit(account, parsed, ctx)
    : parsed.command === 'fill' ? planFill(account, parsed, ctx)
      : planCancel(account, parsed);
  if (!plan.ok) { plan.errors.forEach((e) => out(`  MAL  ${e}`)); return 1; }

  if (plan.order && parsed.command !== 'cancel') out(pendingLines(plan.order));
  if (plan.tx) out(`  COMPRA ${plan.tx.qty} ${plan.tx.ticker} a ${plan.tx.price} · ${plan.tx.date}${plan.tx.stop ? ` · stop ${plan.tx.stop}` : ''}${plan.tx.target ? ` · TP ${plan.tx.target}` : ''}`);
  if (parsed.command === 'cancel') out(`  Cancela la orden pendiente de ${parsed.ticker} a ${plan.order.limit}`);
  if (parsed.flags.check) { out('  --check: válido, no se escribió.'); return 0; }

  const saved = await api(base, token, `/api/theses/ledger?account=${encodeURIComponent(parsed.account)}`, {
    method: 'PUT', body: JSON.stringify(plan.body),
  });
  out(`  Guardado en Supabase (versión ${saved.account.version}).`);
  return 0;
}

main().then((code) => { process.exitCode = code; }).catch((e) => {
  out(`Error: ${e.message}`);
  process.exitCode = 1;
});
