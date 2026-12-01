-- Pro-rated annual leave for staff who leave (Employment Act 1955 s60E(1A)).
-- In the year the contract ends, AL is in direct proportion to the completed months of
-- service in that year; half a day or more rounds up to a whole day. MC is not pro-rated.
-- The leaving date is payroll_employees.date_left (set in Payroll or on the Workshop Staff page).

-- 1. Statutory minimum now counts only completed months between the later of
--    (join date, 1 Jan) and the earlier of (leaving date, 31 Dec). Each month uses the
--    tier held at the start of that month. For staff who have not left this gives the
--    same result as before (full year, or joined during the year).
create or replace function public.statutory_leave_min(p_staff uuid, p_year integer, p_type public.leave_type)
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_join date;
  v_left date;
  v_year_start date := make_date(p_year, 1, 1);
  v_year_end date := make_date(p_year, 12, 31);
  v_from date;
  v_to date;
  v_years integer;
  v_months integer;
  v_total numeric := 0;
  k integer;
begin
  if p_type is null or p_type = 'UPL' then
    return 0;
  end if;

  select date_joined, date_left into v_join, v_left from public.payroll_employees where staff_id = p_staff;
  if v_left is not null and v_left < v_year_start then
    return 0; -- left before this year
  end if;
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

  -- AL: completed months of service inside this year.
  v_from := greatest(v_join, v_year_start);
  v_to := least(coalesce(v_left, v_year_end), v_year_end);
  if v_to < v_from then
    return 0;
  end if;
  v_months := (extract(year from age(v_to + 1, v_from)) * 12 + extract(month from age(v_to + 1, v_from)))::integer;
  for k in 0..v_months - 1 loop
    v_years := extract(year from age((v_from + make_interval(months => k))::date, v_join))::integer;
    v_total := v_total + (case when v_years >= 5 then 16 when v_years >= 2 then 12 else 8 end) / 12.0;
  end loop;

  return floor(v_total + 0.5)::integer;
end;
$$;

-- 2. Leave entitlement per staff member for the leave pages (admin: all staff, staff: own).
--    entitled_days is set only for AL in the year a staff member leaves: their limit
--    scaled to the months actually served (never below the pro-rated statutory minimum).
--    Otherwise it is null and the normal limit applies.
create or replace function public.leave_entitlements(p_year integer)
returns table (staff_id uuid, type public.leave_type, min_days integer, entitled_days integer, date_left date)
language sql
stable
security definer
set search_path = public
as $$
  with staff as (
    select p.id, e.date_joined, e.date_left,
           greatest(coalesce(e.date_joined, make_date(p_year, 1, 1)), make_date(p_year, 1, 1)) as from_date
    from public.profiles p
    left join public.payroll_employees e on e.staff_id = p.id
    where p.role = 'staff' and (p.id = auth.uid() or public.is_admin())
  )
  select s.id, t.type,
         public.statutory_leave_min(s.id, p_year, t.type),
         case
           when t.type = 'AL' and s.date_left between make_date(p_year, 1, 1) and make_date(p_year, 12, 31) then
             greatest(
               public.statutory_leave_min(s.id, p_year, t.type),
               coalesce(floor(
                 b.limit_days
                 * greatest(0, extract(year from age(s.date_left + 1, s.from_date)) * 12 + extract(month from age(s.date_left + 1, s.from_date)))
                 / nullif(extract(year from age(make_date(p_year, 12, 31) + 1, s.from_date)) * 12 + extract(month from age(make_date(p_year, 12, 31) + 1, s.from_date)), 0)
                 + 0.5)::integer, 0))
         end,
         s.date_left
  from staff s
  cross join (values ('AL'::public.leave_type), ('MC'::public.leave_type)) as t(type)
  left join public.leave_balances b on b.staff_id = s.id and b.year = p_year and b.type = t.type;
$$;

revoke all on function public.leave_entitlements(integer) from public, anon;
grant execute on function public.leave_entitlements(integer) to authenticated;
