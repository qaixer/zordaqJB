-- Clock in/out melalui AI (MCP workshop-mcp: Claude / ChatGPT).
-- AI tidak boleh beri GPS telefon yang sah, jadi rekod 'ai' disimpan TANPA GPS (lat/lng/distance_m NULL)
-- dan ditanda supaya admin boleh semak.
--
-- KESAN PAYROLL (disemak dengan penyemak-kesan-payroll, 16 Dis 2026):
--   Payroll hanya select staff_id, type, timestamp (ZordaqPayroll/src/components/PayrollRuns.jsx).
--   Kolum baru `source` diabaikan; NULL pada lat/lng/distance_m tidak menjejaskan kiraan gaji/OT.
--   Rekod 'ai' dikira sama seperti rekod GPS untuk hari bekerja/OT/meal benefit.
--
-- Keselamatan:
--   - Staff TIDAK boleh insert 'ai' terus dari browser/PostgREST (policy insert sekarang wajib source='app').
--   - Rekod 'ai' hanya boleh dibuat melalui RPC attendance_clock_via_ai(), yang ambil staff_id dari auth.uid()
--     dan hanya terima token OAuth (JWT ada claim client_id), bukan sesi biasa app.
--   - Trigger prevent_duplicate_attendance (urutan in/out, konflik cuti Approved) tetap berjalan.

alter table public.attendance
  add column if not exists source text not null default 'app';

alter table public.attendance
  drop constraint if exists attendance_source_check;
alter table public.attendance
  add constraint attendance_source_check check (source in ('app', 'ai'));

alter table public.attendance alter column lat drop not null;
alter table public.attendance alter column lng drop not null;
alter table public.attendance alter column distance_m drop not null;

-- 'app' = GPS wajib ada; 'ai' = tiada GPS langsung (tak boleh reka koordinat).
alter table public.attendance
  drop constraint if exists attendance_gps_by_source;
alter table public.attendance
  add constraint attendance_gps_by_source check (
    (source = 'app' and lat is not null and lng is not null and distance_m is not null)
    or (source = 'ai' and lat is null and lng is null and distance_m is null)
  );

comment on column public.attendance.source is
  'app = clock-in GPS dari app workshop; ai = clock-in melalui MCP (Claude/ChatGPT), tiada GPS, admin semak.';

-- Staff insert terus: hanya rekod GPS biasa.
drop policy if exists "attendance own insert" on public.attendance;
create policy "attendance own insert" on public.attendance for insert to authenticated
with check (staff_id = auth.uid() and not public.is_admin() and source = 'app');

create or replace function public.attendance_clock_via_ai(p_type public.attendance_type)
returns public.attendance
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.attendance;
begin
  if v_uid is null then
    raise exception 'Not signed in.';
  end if;

  -- Token OAuth (Supabase OAuth 2.1 server) ada claim client_id; sesi biasa app tiada.
  if coalesce(auth.jwt() ->> 'client_id', '') = '' then
    raise exception 'AI clock in/out is only available through the workshop MCP connector.';
  end if;

  if not exists (select 1 from public.profiles where id = v_uid and is_active and role = 'staff') then
    raise exception 'Only active staff accounts can clock in or out.';
  end if;

  insert into public.attendance (staff_id, type, timestamp, lat, lng, distance_m, source)
  values (v_uid, p_type, now(), null, null, null, 'ai')
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.attendance_clock_via_ai(public.attendance_type) from public, anon;
grant execute on function public.attendance_clock_via_ai(public.attendance_type) to authenticated;
