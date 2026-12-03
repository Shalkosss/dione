import { describe, it, expect } from 'vitest';
import { parsePortfolioArgs, planNewAccount, planLimit, planFill, planCancel } from '../lib/portfolioCli.js';

const ctx = { id: 'id-000001', today: '2026-12-03' };
const account = { id: 'ia-dic', version: 3, initialCash: 3000, transactions: [{ id: 'dep-0001', date: '2026-12-01', side: 'DEPOSIT', qty: 0.01 }], pending: [] };

describe('parsePortfolioArgs', () => {
  it('lee comando, cartera, ticker y flags', () => {
    const p = parsePortfolioArgs(['limit', 'ia-dic', 'cibr', '--usd', '300', '--price=110.5', '--check']);
    expect(p).toMatchObject({ command: 'limit', account: 'ia-dic', ticker: 'CIBR', errors: [] });
    expect(p.flags).toMatchObject({ usd: '300', price: '110.5', check: true });
  });
  it('marca comando, cartera o ticker faltantes', () => {
    expect(parsePortfolioArgs(['borrar', 'ia-dic']).errors.length).toBe(1);
    expect(parsePortfolioArgs(['show', 'IA DIC']).errors.length).toBe(1);
    expect(parsePortfolioArgs(['fill', 'ia-dic']).errors).toContain('falta el ticker');
  });
});

describe('planNewAccount', () => {
  it('valida nombre y capital', () => {
    expect(planNewAccount(parsePortfolioArgs(['new', 'ia-dic', '--label', 'IA dic-26', '--cash', '3000'])).ok).toBe(true);
    expect(planNewAccount(parsePortfolioArgs(['new', 'ia-dic', '--cash', '3000'])).ok).toBe(false);
  });
});

describe('tramos del mismo ticker', () => {
  const t1 = planLimit(account, parsePortfolioArgs(['limit', 'ia-dic', 'CIBR', '--usd', '300', '--price', '110.5', '--stop', '101.5', '--target', '131']), ctx);
  const withOne = { ...account, pending: t1.body.pending };
  const t2 = planLimit(withOne, parsePortfolioArgs(['limit', 'ia-dic', 'CIBR', '--usd', '250', '--price', '107.5', '--stop', '101.5', '--target', '131']), { ...ctx, id: 'id-000002' });
  const withTwo = { ...account, pending: t2.body.pending };

  it('el segundo límite se suma, no reemplaza', () => {
    expect(t1.ok && t2.ok).toBe(true);
    expect(withTwo.pending.map((o) => o.limit)).toEqual([110.5, 107.5]);
    expect(t2.body.baseVersion).toBe(3);
  });
  it('el mismo ticker y límite reemplaza', () => {
    const again = planLimit(withTwo, parsePortfolioArgs(['limit', 'ia-dic', 'CIBR', '--usd', '400', '--price', '110.5']), { ...ctx, id: 'id-000003' });
    expect(again.body.pending).toHaveLength(2);
    expect(again.body.pending.find((o) => o.limit === 110.5).usd).toBe(400);
  });
  it('fill con dos tramos pide --limit', () => {
    expect(planFill(withTwo, parsePortfolioArgs(['fill', 'ia-dic', 'CIBR']), ctx).ok).toBe(false);
    const f = planFill(withTwo, parsePortfolioArgs(['fill', 'ia-dic', 'CIBR', '--limit', '107.5', '--price', '107']), ctx);
    expect(f.ok).toBe(true);
    expect(f.tx).toMatchObject({ side: 'BUY', ticker: 'CIBR', price: 107, stop: 101.5, target: 131 });
    expect(f.body.pending.map((o) => o.limit)).toEqual([110.5]);
    expect(f.body.transactions).toHaveLength(2);
  });
  it('fill sin caja suficiente falla', () => {
    const poor = { ...withTwo, initialCash: 100 };
    expect(planFill(poor, parsePortfolioArgs(['fill', 'ia-dic', 'CIBR', '--limit', '110.5']), ctx).ok).toBe(false);
  });
  it('cancel elige el tramo por límite', () => {
    const c = planCancel(withTwo, parsePortfolioArgs(['cancel', 'ia-dic', 'CIBR', '--limit', '110.5']));
    expect(c.ok).toBe(true);
    expect(c.body.pending.map((o) => o.limit)).toEqual([107.5]);
    expect(planCancel(withTwo, parsePortfolioArgs(['cancel', 'ia-dic', 'NET'])).ok).toBe(false);
  });
});
