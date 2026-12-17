-- Status ABSENT (tidak hadir tanpa kebenaran) untuk staff tiada rekod hadir (module WORKSHOP).
--
-- attendance_absences      : satu baris per staff per tarikh ABSENT (unik). status:
--                              'absent'  = ABSENT aktif (payroll akan potong ikut s18A, PR payroll berasingan)
--                              'leave'   = ditukar kepada MC/AL/UPL (leave_request_id = cuti Approved)
--                              'present' = ditukar kepada hadir (contoh lupa clock-in)
--                            Baris TIDAK dipadam (sejarah). Tiada polisi DELETE.
-- attendance_absence_audit : log setiap insert/update (ditulis oleh trigger sahaja), wajib ada sebab.
--
-- Semua perubahan melalui RPC:
--   mark_attendance_absent(staff, date, reason)        admin, tanda ABSENT + notifikasi ALERT
--   resolve_attendance_absence(id, 'MC'|'AL'|'UPL'|'present', reason)
--                                                      admin, tukar ABSENT + notifikasi Announcement
--   link_leave_to_absences(leave_request_id)           admin, cuti Approved meliputi tarikh ABSENT
--                                                      (contoh MC dihantar dalam 48 jam, s60F)
--   mark_unrecorded_absences(date)                     cron sahaja (20:00 MYT), source 'system'
--
-- Kesan payroll: tiada perubahan pada leave_requests, enum leave_type, attendance, leave_balances,
-- profiles atau table payroll_*. Payroll BELUM baca table ini, jadi ABSENT belum potong gaji sehingga
-- PR payroll (Prompt 3) merge. Tukar ke MC/AL/UPL cipta leave_requests Approved biasa (UPL dipotong
-- oleh countUplDays sedia ada). Table/fungsi ini hanya BACA payroll_employees (date_joined/date_left)
-- dan payroll_public_holidays (holiday_date, verified).

-- 1) Table ------------------------------------------------------------------------
create table public.attendance_absences (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.profiles(id) on delete cascade,
  absence_date date not null,
  status text not null default 'absent',
  leave_request_id uuid references public.leave_requests(id) on delete set null,
  source text not null default 'admin',                                         -- siapa tanda ABSENT asal
  set_by uuid references public.profiles(id) on delete set null,                -- NULL = sistem
  reason text not null,                                                         -- sebab perubahan terakhir
  created_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null,            -- NULL = sistem
  updated_at timestamptz not null default now(),
  constraint attendance_absences_staff_date_key unique (staff_id, absence_date),
  constraint attendance_absences_status_check check (status in ('absent', 'leave', 'present')),
  constraint attendance_absences_source_check check (source in ('admin', 'system')),
  constraint attendance_absences_reason_len check (length(trim(reason)) between 1 and 500),
  constraint attendance_absences_leave_link check (leave_request_id is null or status = 'leave')
);

create index attendance_absences_date_idx on public.attendance_absences (absence_date);
create index attendance_absences_active_idx on public.attendance_absences (staff_id, absence_date) where status = 'absent';

create table public.attendance_absence_audit (
  id bigint generated always as identity primary key,
  absence_id uuid not null,              -- tiada FK: log kekal walaupun profil dipadam
  staff_id uuid not null,
  absence_date date not null,
  action text not null check (action in ('insert', 'update')),
  old_status text,
  new_status text not null,
  leave_request_id uuid,
  changed_by uuid,                       -- NULL = sistem
  reason text not null,
  changed_at timestamptz not null default now()
);

create index attendance_absence_audit_absence_idx on public.attendance_absence_audit (absence_id, changed_at);

-- 2) Trigger: kolum kunci tak boleh diubah, stamp updated_*, tulis audit ------------
create or replace function public.attendance_absences_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.staff_id <> old.staff_id or new.absence_date <> old.absence_date
     or new.source <> old.source or new.set_by is distinct from old.set_by
     or new.created_at <> old.created_at then
    raise exception 'staff_id, absence_date, source, set_by and created_at cannot be changed' using errcode = '42501';
  end if;
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end;
$$;

create trigger attendance_absences_guard
before update on public.attendance_absences
for each row execute function public.attendance_absences_guard();

create or replace function public.attendance_absences_audit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.attendance_absence_audit
    (absence_id, staff_id, absence_date, action, old_status, new_status, leave_request_id, changed_by, reason)
  values
    (new.id, new.staff_id, new.absence_date, lower(tg_op),
     case when tg_op = 'UPDATE' then old.status end,
     new.status, new.leave_request_id, auth.uid(), new.reason);
  return null;
end;
$$;

create trigger attendance_absences_audit
after insert or update on public.attendance_absences
for each row execute function public.attendance_absences_audit();

revoke all on function public.attendance_absences_guard() from public, anon, authenticated;
revoke all on function public.attendance_absences_audit() from public, anon, authenticated;

-- 3) RLS --------------------------------------------------------------------------
alter table public.attendance_absences enable row level security;
alter table public.attendance_absence_audit enable row level security;

create policy "attendance absences admin select" on public.attendance_absences
for select to authenticated using (public.is_admin());
create policy "attendance absences admin insert" on public.attendance_absences
for insert to authenticated with check (public.is_admin());
create policy "attendance absences admin update" on public.attendance_absences
for update to authenticated using (public.is_admin()) with check (public.is_admin());
-- Tiada polisi DELETE (sejarah kekal; tukar status sahaja).

create policy "attendance absences own read" on public.attendance_absences
for select to authenticated using (staff_id = auth.uid());

create policy "attendance absence audit admin select" on public.attendance_absence_audit
for select to authenticated using (public.is_admin());
-- Audit hanya ditulis oleh trigger (security definer). Tiada insert/update/delete untuk sesiapa.

revoke all on table public.attendance_absences from anon;
revoke all on table public.attendance_absence_audit from anon;

-- 4) Siapa layak masuk senarai "Tiada rekod" pada satu tarikh (MYT) ----------------
-- Sama peraturan dengan src/lib/absence.js (noRecordList). Pulangkan juga staff yang ada cuti
-- Pending (pending_leave = true): UI papar "Cuti menunggu kelulusan", cron TIDAK tanda ABSENT.
create or replace function public.attendance_absence_candidates(p_date date)
returns table (staff_id uuid, pending_leave boolean)
language sql
stable
security invoker
set search_path = public
as $$
  select p.id,
         exists (
           select 1 from public.leave_requests l
            where l.staff_id = p.id and l.status = 'Pending'
              and p_date between l.start_date and l.end_date
         )
    from public.profiles p
    join public.payroll_employees e on e.staff_id = p.id
   where p.is_active
     and p.role = 'staff'
     and e.date_joined is not null
     and e.date_joined <= p_date
     and (e.date_left is null or e.date_left >= p_date)
     and extract(dow from p_date) <> 0                                         -- Ahad = hari rehat
     and not exists (select 1 from public.payroll_public_holidays h
                      where h.holiday_date = p_date and h.verified)
     and not exists (select 1 from public.attendance a
                      where a.staff_id = p.id and a.type = 'in'
                        and (a.timestamp at time zone 'Asia/Kuala_Lumpur')::date = p_date)
     and not exists (select 1 from public.leave_requests l
                      where l.staff_id = p.id and l.status = 'Approved'
                        and p_date between l.start_date and l.end_date)
     and not exists (select 1 from public.attendance_absences x
                      where x.staff_id = p.id and x.absence_date = p_date);
$$;

revoke all on function public.attendance_absence_candidates(date) from public, anon, authenticated;

-- Helper dalaman: hantar satu notifikasi kepada seorang staff (dipanggil dari fungsi di bawah).
create or replace function public.attendance_absence_notify(
  p_staff_id uuid, p_header text, p_content text, p_mode text, p_source text, p_created_by uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  -- Cron (tiada auth.uid()) atau admin sahaja; staff tak boleh guna untuk hantar notifikasi.
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Admin only' using errcode = '42501';
  end if;
  insert into public.staff_notifications (header, content, mode, source, created_by)
  values (p_header, p_content, p_mode, p_source, p_created_by)
  returning id into v_id;
  insert into public.staff_notification_recipients (notification_id, staff_id)
  values (v_id, p_staff_id);
end;
$$;

revoke all on function public.attendance_absence_notify(uuid, text, text, text, text, uuid) from public, anon;
-- authenticated perlu execute kerana RPC admin di bawah ialah security invoker; fungsi semak is_admin().
grant execute on function public.attendance_absence_notify(uuid, text, text, text, text, uuid) to authenticated;

-- 5) RPC admin: tanda ABSENT secara manual -----------------------------------------
create or replace function public.mark_attendance_absent(p_staff_id uuid, p_date date, p_reason text)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_id uuid;
  v_existing public.attendance_absences;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  if not public.is_admin() then
    raise exception 'Admin only' using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'Reason is required' using errcode = '22023';
  end if;
  if p_date > (now() at time zone 'Asia/Kuala_Lumpur')::date then
    raise exception 'Cannot mark a future date as absent' using errcode = '22023';
  end if;

  select * into v_existing from public.attendance_absences
   where staff_id = p_staff_id and absence_date = p_date
   for update;
  if v_existing.id is not null and v_existing.status = 'absent' then
    raise exception 'Staff is already marked ABSENT on this date' using errcode = '23505';
  end if;

  -- Semak kelayakan (abaikan baris absence sedia ada yang bukan 'absent').
  if not exists (
    select 1 from public.profiles p
      join public.payroll_employees e on e.staff_id = p.id
     where p.id = p_staff_id and p.is_active and p.role = 'staff'
       and e.date_joined is not null and e.date_joined <= p_date
       and (e.date_left is null or e.date_left >= p_date)
  ) then
    raise exception 'Staff is not active or not employed on this date' using errcode = '22023';
  end if;
  if extract(dow from p_date) = 0
     or exists (select 1 from public.payroll_public_holidays h where h.holiday_date = p_date and h.verified) then
    raise exception 'This date is a rest day or public holiday' using errcode = '22023';
  end if;
  if exists (select 1 from public.attendance a
              where a.staff_id = p_staff_id and a.type = 'in'
                and (a.timestamp at time zone 'Asia/Kuala_Lumpur')::date = p_date) then
    raise exception 'Staff has a clock-in on this date' using errcode = '22023';
  end if;
  if exists (select 1 from public.leave_requests l
              where l.staff_id = p_staff_id and l.status in ('Pending', 'Approved')
                and p_date between l.start_date and l.end_date) then
    raise exception 'Staff has pending or approved leave on this date' using errcode = '22023';
  end if;

  if v_existing.id is not null then
    update public.attendance_absences
       set status = 'absent', leave_request_id = null, reason = v_reason
     where id = v_existing.id
    returning id into v_id;
  else
    insert into public.attendance_absences (staff_id, absence_date, status, source, set_by, reason)
    values (p_staff_id, p_date, 'absent', 'admin', auth.uid(), v_reason)
    returning id into v_id;
  end if;

  perform public.attendance_absence_notify(
    p_staff_id,
    'Tidak hadir tanpa kebenaran',
    format('Anda direkodkan tidak hadir tanpa kebenaran pada %s. Gaji untuk hari tersebut tidak dibayar. '
           'Jika anda ada MC atau sebab munasabah, maklumkan Paan dalam masa 48 jam.', to_char(p_date, 'DD/MM/YYYY')),
    'alert', 'admin', auth.uid());

  return v_id;
end;
$$;

-- 6) RPC admin: tukar ABSENT kepada MC / AL / UPL / hadir ---------------------------
-- Baki AL/MC disemak di frontend (checkLeaveFits) sebelum panggil, sama seperti borang cuti admin.
-- Trigger overlap leave_requests sedia ada tetap berjalan.
-- Pulangkan id leave_requests baru (NULL bila 'present').
create or replace function public.resolve_attendance_absence(p_absence_id uuid, p_resolution text, p_reason text)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row public.attendance_absences;
  v_leave_id uuid;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_label text;
begin
  if not public.is_admin() then
    raise exception 'Admin only' using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'Reason is required' using errcode = '22023';
  end if;
  if p_resolution not in ('MC', 'AL', 'UPL', 'present') then
    raise exception 'Resolution must be MC, AL, UPL or present' using errcode = '22023';
  end if;

  select * into v_row from public.attendance_absences where id = p_absence_id for update;
  if not found then
    raise exception 'Absence not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'absent' then
    raise exception 'This record is no longer ABSENT' using errcode = '22023';
  end if;

  if p_resolution = 'present' then
    update public.attendance_absences set status = 'present', reason = v_reason where id = v_row.id;
    v_label := 'Hadir';
  else
    insert into public.leave_requests (staff_id, type, start_date, end_date, reason, status, admin_remark, decided_by, decided_at)
    values (v_row.staff_id, p_resolution::public.leave_type, v_row.absence_date, v_row.absence_date,
            'Ditetapkan oleh admin: tiada rekod hadir', 'Approved', v_reason, auth.uid(), now())
    returning id into v_leave_id;
    update public.attendance_absences
       set status = 'leave', leave_request_id = v_leave_id, reason = v_reason
     where id = v_row.id;
    v_label := case p_resolution when 'MC' then 'MC (cuti sakit)' when 'AL' then 'AL (cuti tahunan)' else 'UPL (cuti tanpa gaji)' end;
  end if;

  perform public.attendance_absence_notify(
    v_row.staff_id,
    'Status kehadiran dikemas kini',
    format('Rekod tidak hadir anda pada %s telah ditukar kepada %s.', to_char(v_row.absence_date, 'DD/MM/YYYY'), v_label),
    'announcement', 'admin', auth.uid());
  return v_leave_id;
end;
$$;

-- 7) RPC admin: cuti Approved yang meliputi tarikh ABSENT (contoh staff hantar MC dalam 48 jam)
-- Dipanggil oleh frontend selepas admin luluskan / tambah cuti Approved. Pulangkan bilangan ditukar.
create or replace function public.link_leave_to_absences(p_leave_request_id uuid)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_leave public.leave_requests;
  v_row record;
  v_count integer := 0;
begin
  if not public.is_admin() then
    raise exception 'Admin only' using errcode = '42501';
  end if;
  select * into v_leave from public.leave_requests where id = p_leave_request_id;
  if not found or v_leave.status <> 'Approved' then
    return 0;
  end if;

  for v_row in
    update public.attendance_absences
       set status = 'leave', leave_request_id = v_leave.id,
           reason = format('Cuti %s diluluskan', v_leave.type)
     where staff_id = v_leave.staff_id and status = 'absent'
       and absence_date between v_leave.start_date and v_leave.end_date
    returning staff_id, absence_date
  loop
    v_count := v_count + 1;
    perform public.attendance_absence_notify(
      v_row.staff_id,
      'Status kehadiran dikemas kini',
      format('Rekod tidak hadir anda pada %s telah ditukar kepada %s.', to_char(v_row.absence_date, 'DD/MM/YYYY'),
             case v_leave.type when 'MC' then 'MC (cuti sakit)' when 'AL' then 'AL (cuti tahunan)' else 'UPL (cuti tanpa gaji)' end),
      'announcement', 'admin', auth.uid());
  end loop;
  return v_count;
end;
$$;

-- 8) Cron: auto-ABSENT (20:00 MYT). Security definer, BUKAN untuk dipanggil oleh app. -------
create or replace function public.mark_unrecorded_absences(p_date date default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_date date := coalesce(p_date, (now() at time zone 'Asia/Kuala_Lumpur')::date);
  v_row record;
  v_count integer := 0;
begin
  for v_row in
    insert into public.attendance_absences (staff_id, absence_date, status, source, set_by, reason)
    select c.staff_id, v_date, 'absent', 'system', null,
           'Auto: tiada clock-in dan tiada cuti sehingga 20:00'
      from public.attendance_absence_candidates(v_date) c
     where not c.pending_leave
       -- Cuti umum BELUM disahkan pun dilangkau oleh cron (payroll kira semua baris sebagai cuti umum);
       -- admin boleh putuskan secara manual dari senarai.
       and not exists (select 1 from public.payroll_public_holidays h where h.holiday_date = v_date)
    on conflict (staff_id, absence_date) do nothing
    returning staff_id, absence_date
  loop
    v_count := v_count + 1;
    perform public.attendance_absence_notify(
      v_row.staff_id,
      'Tidak hadir tanpa kebenaran',
      format('Anda direkodkan tidak hadir tanpa kebenaran pada %s. Gaji untuk hari tersebut tidak dibayar. '
             'Jika anda ada MC atau sebab munasabah, maklumkan Paan dalam masa 48 jam.', to_char(v_row.absence_date, 'DD/MM/YYYY')),
      'alert', 'system', null);
  end loop;
  return v_count;
end;
$$;

revoke all on function public.mark_attendance_absent(uuid, date, text) from public, anon;
revoke all on function public.resolve_attendance_absence(uuid, text, text) from public, anon;
revoke all on function public.link_leave_to_absences(uuid) from public, anon;
revoke all on function public.mark_unrecorded_absences(date) from public, anon, authenticated;
grant execute on function public.mark_attendance_absent(uuid, date, text) to authenticated;
grant execute on function public.resolve_attendance_absence(uuid, text, text) to authenticated;
grant execute on function public.link_leave_to_absences(uuid) to authenticated;
