-- Statutory leave entitlement (Employment Act 1955, s60E annual leave, s60F sick leave).
--
-- AL (s60E): 8 days (< 2 years service), 12 days (2 to < 5 years), 16 days (>= 5 years).
--   Leave year = calendar year. Pro-rata by month:
--   * joined during the year: 8 x completed months of service to 31 Dec / 12
--   * moved up a tier during the year: each month uses the tier held on the 1st of that month
--   Fraction of half a day or more rounds up to a whole day, less is dropped (s60E(1A) rounding).
-- MC (s60F): 14 / 18 / 22 days per calendar year, no pro-rata; tier = service on 31 Dec.
-- Service starts at payroll_employees.date_joined. With no join date the staff member is
-- treated as tier 1 for a full year (8 AL / 14 MC) until the date is filled in.
--
-- Admins may set limits above the minimum; anything below is rejected by trigger.

-- 1. Opening balance: leave already taken before the system was used.
alter table public.leave_balances
  add column if not exists opening_used integer not null default 0;
alter table public.leave_balances drop constraint if exists leave_balances_opening_used_check;
alter table public.leave_balances
  add constraint leave_balances_opening_used_check check (opening_used >= 0);

-- 2. Statutory minimum for one staff member, year and leave type.
create or replace function public.statutory_leave_min(p_staff uuid, p_year integer, p_type public.leave_type)
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_join date;
  v_year_start date := make_date(p_year, 1, 1);
  v_year_end date := make_date(p_year, 12, 31);
  v_years integer;
  v_total numeric := 0;
  v_months integer;
  v_month_start date;
  m integer;
begin
  if p_type is null or p_type = 'UPL' then
    return 0;
  end if;

  select date_joined into v_join from public.payroll_employees where staff_id = p_staff;
  if v_join is null then
    return case p_type when 'AL' then 8 else 14 end;
  end if;
  if v_join > v_year_end then
    return 0;
  end if;

  if p_type = 'MC' then
    v_years := extract(year from age(v_year_end, v_join))::integer;
    return case when v_years >= 5 then 22 when v_years >= 2 then 18 else 14 end;
  end if;

  -- AL
  if v_join > v_year_start then
    -- Joined during this year: completed months of service up to 31 Dec, at the 8-day rate.
    v_months := (extract(year from age(v_year_end + 1, v_join)) * 12 + extract(month from age(v_year_end + 1, v_join)))::integer;
    v_total := 8 * v_months / 12.0;
  else
    for m in 1..12 loop
      v_month_start := make_date(p_year, m, 1);
      v_years := extract(year from age(v_month_start, v_join))::integer;
      v_total := v_total + (case when v_years >= 5 then 16 when v_years >= 2 then 12 else 8 end) / 12.0;
    end loop;
  end if;

  return floor(v_total + 0.5)::integer;
end;
$$;

revoke all on function public.statutory_leave_min(uuid, integer, public.leave_type) from public, anon;
grant execute on function public.statutory_leave_min(uuid, integer, public.leave_type) to authenticated, service_role;

-- 3. Minimums for the leave pages: admin sees all staff, staff see their own.
create or replace function public.leave_minimums(p_year integer)
returns table (staff_id uuid, type public.leave_type, min_days integer)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, t.type, public.statutory_leave_min(p.id, p_year, t.type)
  from public.profiles p
  cross join (values ('AL'::public.leave_type), ('MC'::public.leave_type)) as t(type)
  where p.role = 'staff' and (p.id = auth.uid() or public.is_admin());
$$;

revoke all on function public.leave_minimums(integer) from public, anon;
grant execute on function public.leave_minimums(integer) to authenticated;

-- 4. Create missing AL/MC balance rows for every active staff member (idempotent).
create or replace function public.ensure_leave_balances(p_year integer)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_current integer := extract(year from (now() at time zone 'Asia/Kuala_Lumpur'))::integer;
  v_created integer;
begin
  if p_year is null or p_year < v_current - 1 or p_year > v_current + 1 then
    raise exception 'Year % is outside the allowed range (% to %).', p_year, v_current - 1, v_current + 1;
  end if;

  insert into public.leave_balances (staff_id, year, type, limit_days, opening_used)
  select p.id, p_year, t.type, public.statutory_leave_min(p.id, p_year, t.type), 0
  from public.profiles p
  cross join (values ('AL'::public.leave_type), ('MC'::public.leave_type)) as t(type)
  where p.role = 'staff' and p.is_active
  on conflict (staff_id, year, type) do nothing;

  get diagnostics v_created = row_count;
  return v_created;
end;
$$;

revoke all on function public.ensure_leave_balances(integer) from public, anon;
grant execute on function public.ensure_leave_balances(integer) to authenticated, service_role;

-- 5. 2026 opening balance: raise existing limits to the statutory minimum and move the
--    difference into opening_used, so every staff member's remaining balance is unchanged.
with target as (
  select b.id, b.limit_days as old_limit,
         greatest(b.limit_days, public.statutory_leave_min(b.staff_id, b.year, b.type)) as new_limit
  from public.leave_balances b
  where b.year = 2026 and b.type in ('AL', 'MC')
)
update public.leave_balances b
   set limit_days = t.new_limit,
       opening_used = b.opening_used + (t.new_limit - t.old_limit)
  from target t
 where b.id = t.id and t.new_limit > t.old_limit;

-- 6. Reject limits below the statutory minimum from now on.
create or replace function public.enforce_statutory_leave_min()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_min integer;
begin
  if new.type in ('AL', 'MC')
     and (tg_op = 'INSERT' or new.limit_days is distinct from old.limit_days
          or new.staff_id is distinct from old.staff_id or new.year is distinct from old.year
          or new.type is distinct from old.type) then
    v_min := public.statutory_leave_min(new.staff_id, new.year, new.type);
    if new.limit_days < v_min then
      raise exception '% limit for % (% days) is below the Employment Act 1955 minimum of % days.',
        new.type, new.year, new.limit_days, v_min
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_statutory_leave_min() from public, anon, authenticated;

drop trigger if exists leave_balances_statutory_min on public.leave_balances;
create trigger leave_balances_statutory_min
before insert or update on public.leave_balances
for each row execute function public.enforce_statutory_leave_min();
