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
