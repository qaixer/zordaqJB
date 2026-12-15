-- Staff cannot read payroll_employees (it holds salary data). This returns only the caller's
-- own date_joined / date_left, used by the My Leave calendar summary to skip days outside
-- employment. Read only; no change to payroll_employees or its policies.

create or replace function public.my_employment_dates()
returns table (date_joined date, date_left date)
language sql
stable
security definer
set search_path = public
as $$
  select e.date_joined, e.date_left
  from public.payroll_employees e
  where e.staff_id = auth.uid();
$$;

revoke all on function public.my_employment_dates() from public, anon;
grant execute on function public.my_employment_dates() to authenticated;
