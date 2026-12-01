-- AL/MC leave skips Sundays and public holidays, so every signed-in user (staff included)
-- needs to read the holiday dates. Changes stay admin-only ("payroll holidays admin only").
drop policy if exists "payroll holidays authenticated read" on public.payroll_public_holidays;
create policy "payroll holidays authenticated read" on public.payroll_public_holidays
for select to authenticated using (auth.uid() is not null);
