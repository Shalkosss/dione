import { describe, it, expect } from 'vitest';
import { normalizePending, normalizePendingList, pendingPlan, pendingStatus, fillPending, pendingCommitted } from '../lib/pendingOrders.js';

const base = { id: 'ord-0001', ticker: 'net', date: '2026-12-03', limit: 368, usd: 350, stop: 324, target: 455, validUntil: '2026-12-09' };

describe('normalizePending', () => {
  it('acepta una orden completa y pasa el ticker a mayúsculas', () => {
    const r = normalizePending(base);
    expect(r.ok).toBe(true);
    expect(r.order.ticker).toBe('NET');
  });
  it('rechaza stop sobre el límite y take profit bajo el límite', () => {
    expect(normalizePending({ ...base, stop: 370 }).ok).toBe(false);
    expect(normalizePending({ ...base, target: 360 }).ok).toBe(false);
  });
  it('rechaza monto, fecha o vencimiento inválidos', () => {
    expect(normalizePending({ ...base, usd: 0 }).ok).toBe(false);
    expect(normalizePending({ ...base, date: '2026-13-01' }).ok).toBe(false);
    expect(normalizePending({ ...base, validUntil: 'mañana' }).ok).toBe(false);
  });
  it('stop y take profit son opcionales', () => {
    const r = normalizePending({ ...base, stop: '', target: null });
    expect(r.ok).toBe(true);
    expect(r.order.stop).toBeUndefined();
  });
});

describe('normalizePendingList', () => {
  it('rechaza ids repetidos y lo que no es lista', () => {
    expect(normalizePendingList([base, base]).ok).toBe(false);
    expect(normalizePendingList('x').ok).toBe(false);
  });
  it('acepta dos tramos del mismo ticker con distinto id', () => {
    expect(normalizePendingList([base, { ...base, id: 'ord-0002', limit: 360 }]).ok).toBe(true);
  });
});

describe('pendingPlan y pendingStatus', () => {
  it('calcula riesgo y R:R', () => {
    const p = pendingPlan(normalizePending(base).order);
    expect(p.riskPct).toBeCloseTo(44 / 368);
    expect(p.riskUsd).toBeCloseTo((350 / 368) * 44);
    expect(p.rr).toBeCloseTo(87 / 44);
  });
  it('marca tocada, distancia y vencida', () => {
    const o = normalizePending(base).order;
    expect(pendingStatus(o, 400, '2026-12-04')).toMatchObject({ reached: false, expired: false });
    expect(pendingStatus(o, 400, '2026-12-04').distance).toBeCloseTo(368 / 400 - 1);
    expect(pendingStatus(o, 360, '2026-12-04').reached).toBe(true);
    expect(pendingStatus(o, 360, '2026-12-10').expired).toBe(true);
    expect(pendingStatus(o, null, '2026-12-04').distance).toBeNull();
  });
});

describe('fillPending', () => {
  it('convierte la orden en compra con stop, TP y acciones = usd / precio', () => {
    const tx = fillPending(normalizePending(base).order, { price: 350, date: '2026-12-05', id: 'tx-000001' });
    expect(tx).toMatchObject({ id: 'tx-000001', side: 'BUY', ticker: 'NET', price: 350, stop: 324, target: 455, date: '2026-12-05' });
    expect(tx.qty).toBeCloseTo(1, 6);
    expect(tx.note).toContain('límite 368');
  });
  it('suma lo comprometido', () => {
    expect(pendingCommitted([{ usd: 100 }, { usd: 250 }])).toBe(350);
  });
});

import { autoFillOrder, autoFillAccount } from '../lib/pendingOrders.js';

describe('ejecución automática', () => {
  const order = normalizePending({ ...base, date: '2026-12-04' }).order; // límite 368, vence 9-dic
  const k = (date, o, l) => ({ date, o, l });

  it('ejecuta al límite el primer día que el mínimo lo toca', () => {
    expect(autoFillOrder(order, [k('2026-12-04', 380, 370), k('2026-12-05', 369, 366)])).toEqual({ date: '2026-12-05', price: 368 });
  });
  it('con gap por debajo ejecuta a la apertura', () => {
    expect(autoFillOrder(order, [k('2026-12-04', 360, 355)])).toEqual({ date: '2026-12-04', price: 360 });
  });
  it('ignora días antes de cargarla y después de vencer', () => {
    expect(autoFillOrder(order, [k('2026-12-03', 360, 350), k('2026-12-10', 360, 350)])).toBeNull();
    expect(autoFillOrder(order, [k('2026-12-04', 380, 370)])).toBeNull();
  });
  it('autoFillAccount pasa al libro lo ejecutado y respeta la caja', () => {
    const wdc = normalizePending({ ...base, id: 'ord-0002', ticker: 'WDC', limit: 316, stop: 280, target: 418, usd: 400, date: '2026-12-04' }).order;
    const acc = { initialCash: 500, transactions: [], pending: [order, wdc] };
    const r = autoFillAccount(acc, { NET: [k('2026-12-04', 368.75, 365.8)], WDC: [k('2026-12-04', 312.97, 304.4)] });
    expect(r.filled.map((t) => t.ticker)).toEqual(['NET']);
    expect(r.filled[0]).toMatchObject({ id: 'auto-ord-0001', price: 368, stop: 324, target: 455 });
    expect(r.skipped[0].ticker).toBe('WDC');
    expect(r.pending.map((o) => o.ticker)).toEqual(['WDC']);
    const rich = autoFillAccount({ ...acc, initialCash: 5000 }, { NET: [k('2026-12-04', 368.75, 365.8)], WDC: [k('2026-12-04', 312.97, 304.4)] });
    expect(rich.filled.find((t) => t.ticker === 'WDC').price).toBe(312.97);
    expect(rich.pending).toEqual([]);
  });
  it('sin toques no cambia nada', () => {
    expect(autoFillAccount({ initialCash: 5000, transactions: [], pending: [order] }, {}).changed).toBe(false);
  });
});
