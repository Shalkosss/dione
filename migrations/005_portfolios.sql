-- migrations/005_portfolios.sql
--
-- Carteras nuevas además de paper y real, y órdenes límite pendientes.
-- Correr DESPUÉS de 003 y 004. Se puede correr más de una vez.
--   label    nombre visible de la cartera ("IA dic-26")
--   pending  órdenes límite que todavía no se ejecutaron, con su stop y
--            take profit (lista JSON; la valida lib/pendingOrders.js)

alter table public.ledger_accounts add column if not exists label text;
alter table public.ledger_accounts add column if not exists pending jsonb not null default '[]'::jsonb;
alter table public.ledger_accounts add column if not exists created_at timestamptz not null default now();

update public.ledger_accounts set label = 'Paper' where id = 'paper' and label is null;
update public.ledger_accounts set label = 'Real'  where id = 'real'  and label is null;

-- La versión de 4 argumentos queda reemplazada por la de 5 (p_pending).
drop function if exists public.ledger_replace(text, bigint, numeric, jsonb);

create or replace function public.ledger_replace(
  p_account           text,
  p_expected_version  bigint,
  p_initial_cash      numeric,
  p_rows              jsonb,
  p_pending           jsonb default null
) returns bigint
language plpgsql
security invoker
set search_path = public
as $$
declare
  v bigint;
begin
  select version into v from public.ledger_accounts where id = p_account for update;
  if not found then
    raise exception 'cuenta desconocida: %', p_account using errcode = 'DN404';
  end if;
  if p_expected_version is not null and p_expected_version <> v then
    raise exception 'conflicto de version: esperada %, actual %', p_expected_version, v
      using errcode = 'DN409';
  end if;

  delete from public.transactions where account = p_account;

  insert into public.transactions (account, id, date, side, ticker, qty, price, sector, note, stop, target, pos)
  select
    p_account,
    r->>'id',
    (r->>'date')::date,
    r->>'side',
    nullif(r->>'ticker', ''),
    (r->>'qty')::numeric,
    (r->>'price')::numeric,
    nullif(r->>'sector', ''),
    nullif(r->>'note', ''),
    (r->>'stop')::numeric,
    (r->>'target')::numeric,
    (ord - 1)::integer
  from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) with ordinality as t (r, ord);

  update public.ledger_accounts
     set initial_cash = coalesce(p_initial_cash, initial_cash),
         pending      = coalesce(p_pending, pending),
         version      = v + 1,
         updated_at   = now()
   where id = p_account;

  return v + 1;
end $$;

revoke all on function public.ledger_replace(text, bigint, numeric, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.ledger_replace(text, bigint, numeric, jsonb, jsonb) to service_role;
