-- Admin edit cuti Approved (module WORKSHOP).
--
-- leave_request_audit : log setiap edit cuti oleh admin (old/new, siapa, sebab wajib).
--                       Ditulis oleh RPC admin_update_leave sahaja (tiada polisi insert/update/delete).
-- admin_update_leave  : RPC admin. Tukar jenis (MC/AL/UPL), tarikh, remark admin dan lampiran
--                       (sijil MC) bagi satu cuti Approved, dalam satu transaksi:
--                         1. semak admin, sebab, cuti masih sama seperti yang admin nampak (elak tindih edit)
--                         2. update leave_requests (trigger leave_overlap_check sedia ada tetap jalan)
--                         3. tulis leave_request_audit
--                         4. attendance_absences yang dipaut ke cuti ini tetapi tarikhnya kini di luar
--                            julat baru -> kembali 'absent' (jika tidak, hari itu terlepas dari potongan)
--                         5. Hari LEPAS yang dibuang dari cuti dan tiada rekod langsung (tiada clock-in, tiada
--                            cuti lain, hari bekerja dalam tempoh kerja) -> ABSENT baru, ikut peraturan cron
--                            auto-ABSENT (attendance_absence_candidates). Cron melangkau hari bercuti, jadi
--                            tanpa langkah ini hari itu dibayar penuh.
--                         6. ABSENT dalam julat baru -> 'leave' (guna link_leave_to_absences sedia ada)
--
-- Kesan payroll: TIADA perubahan struktur pada leave_requests, enum leave_type, attendance,
-- leave_balances, profiles atau table payroll_*. Payroll baca leave_requests (UPL Approved) dan
-- attendance_absences (status 'absent') seperti biasa, jadi edit cuti akan mengubah potongan UPL/ABSENT
-- dalam run gaji yang BELUM finalise. Run finalised dikunci dan tidak berubah (pelarasan dibuat di payroll).

-- 1) Table audit -----------------------------------------------------------------
create table public.leave_request_audit (
  id bigint generated always as identity primary key,
  leave_request_id uuid not null,        -- tiada FK: log kekal walaupun cuti dipadam
  staff_id uuid not null,
  old_row jsonb not null,
  new_row jsonb not null,
  changed_by uuid,
  reason text not null,
  changed_at timestamptz not null default now(),
  constraint leave_request_audit_reason_len check (length(trim(reason)) between 1 and 500)
);

create index leave_request_audit_leave_idx on public.leave_request_audit (leave_request_id, changed_at);

alter table public.leave_request_audit enable row level security;

create policy "leave request audit admin read" on public.leave_request_audit
for select to authenticated using (public.is_admin());

revoke all on public.leave_request_audit from anon;

-- 2) RPC admin_update_leave --------------------------------------------------------
-- p_expected_* = nilai yang admin nampak sebelum edit. Jika cuti dah berubah, ralat LEAVE_CHANGED.
-- p_attachment_path NULL = kekalkan lampiran sedia ada.
create or replace function public.admin_update_leave(
  p_id uuid,
  p_expected_type public.leave_type,
  p_expected_start date,
  p_expected_end date,
  p_type public.leave_type,
  p_start date,
  p_end date,
  p_admin_remark text,
  p_attachment_path text,
  p_reason text
)
returns public.leave_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.leave_requests;
  v_new public.leave_requests;
  v_reason text := trim(coalesce(p_reason, ''));
  v_remark text := nullif(trim(coalesce(p_admin_remark, '')), '');
  v_row record;
  v_day date;
  v_now_myt timestamp := now() at time zone 'Asia/Kuala_Lumpur';
  v_today date := (now() at time zone 'Asia/Kuala_Lumpur')::date;
begin
  if not public.is_admin() then
    raise exception 'Admin only' using errcode = '42501';
  end if;
  if length(v_reason) < 1 or length(v_reason) > 500 then
    raise exception 'A reason for the change is required (max 500 characters)' using errcode = '22023';
  end if;
  if p_start is null or p_end is null or p_end < p_start then
    raise exception 'End date must be on or after the start date' using errcode = '22023';
  end if;

  select * into v_old from public.leave_requests where id = p_id for update;
  if not found then
    raise exception 'Leave record not found' using errcode = 'P0002';
  end if;
  if v_old.status <> 'Approved' then
    raise exception 'Only approved leave can be edited' using errcode = '22023';
  end if;
  -- Lampiran mesti dalam folder staff itu sendiri dalam bucket leave-attachments.
  if p_attachment_path is not null and split_part(p_attachment_path, '/', 1) <> v_old.staff_id::text then
    raise exception 'Invalid attachment path' using errcode = '22023';
  end if;
  if v_old.type <> p_expected_type or v_old.start_date <> p_expected_start or v_old.end_date <> p_expected_end then
    raise exception 'LEAVE_CHANGED: this leave was changed by someone else. Reload and try again.' using errcode = '40001';
  end if;

  update public.leave_requests
     set type = p_type,
         start_date = p_start,
         end_date = p_end,
         admin_remark = v_remark,
         attachment_path = coalesce(p_attachment_path, attachment_path)
   where id = p_id
  returning * into v_new;

  if to_jsonb(v_new) = to_jsonb(v_old) then
    raise exception 'Nothing was changed' using errcode = '22023';
  end if;

  -- Hari baru dalam cuti tidak boleh ada clock-in (staff memang bekerja hari itu).
  if exists (select 1 from public.attendance a
              where a.staff_id = v_new.staff_id and a.type = 'in'
                and (a.timestamp at time zone 'Asia/Kuala_Lumpur')::date between v_new.start_date and v_new.end_date
                and not ((a.timestamp at time zone 'Asia/Kuala_Lumpur')::date between v_old.start_date and v_old.end_date)) then
    raise exception 'Staff has a clock-in on one of the new leave dates' using errcode = '22023';
  end if;

  insert into public.leave_request_audit (leave_request_id, staff_id, old_row, new_row, changed_by, reason)
  values (v_new.id, v_new.staff_id, to_jsonb(v_old), to_jsonb(v_new), auth.uid(), v_reason);

  -- ABSENT yang dipaut ke cuti ini tetapi kini di luar julat: 'present' jika ada clock-in, jika tidak 'absent'.
  update public.attendance_absences x
     set status = 'present', leave_request_id = null,
         reason = left(format('Cuti %s diubah, tarikh ini ada clock-in: %s', v_new.type, v_reason), 500)
   where x.leave_request_id = v_new.id
     and (x.absence_date < v_new.start_date or x.absence_date > v_new.end_date)
     and exists (select 1 from public.attendance a
                  where a.staff_id = x.staff_id and a.type = 'in'
                    and (a.timestamp at time zone 'Asia/Kuala_Lumpur')::date = x.absence_date);
  for v_row in
    update public.attendance_absences
       set status = 'absent', leave_request_id = null,
           reason = left(format('Cuti %s diubah, tarikh ini tiada lagi dalam cuti: %s', v_new.type, v_reason), 500)
     where leave_request_id = v_new.id
       and (absence_date < v_new.start_date or absence_date > v_new.end_date)
    returning staff_id, absence_date
  loop
    perform public.attendance_absence_notify(
      v_row.staff_id,
      'Status kehadiran dikemas kini',
      format('Cuti anda telah diubah oleh admin. Rekod %s kini kembali sebagai tidak hadir tanpa kebenaran.',
             to_char(v_row.absence_date, 'DD/MM/YYYY')),
      'alert', 'admin', auth.uid());
  end loop;

  -- Hari lepas yang dibuang dari cuti dan tiada rekod: ABSENT baru (peraturan sama dengan cron).
  for v_day in
    select d::date from generate_series(v_old.start_date, v_old.end_date, interval '1 day') d
     where (d::date < v_new.start_date or d::date > v_new.end_date)
       -- Hari ini hanya selepas 20:00 MYT (cron auto-ABSENT dah lalu dan melangkau hari bercuti).
       and (d::date < v_today or (d::date = v_today and v_now_myt::time >= time '20:00'))
  loop
    -- Sama seperti cron: semua baris cuti umum dilangkau, termasuk yang belum verified.
    if exists (select 1 from public.attendance_absence_candidates(v_day) c
                where c.staff_id = v_new.staff_id and not c.pending_leave)
       and not exists (select 1 from public.payroll_public_holidays h where h.holiday_date = v_day) then
      insert into public.attendance_absences (staff_id, absence_date, status, source, set_by, reason)
      values (v_new.staff_id, v_day, 'absent', 'admin', auth.uid(),
              left(format('Cuti %s diubah, tarikh ini tiada lagi dalam cuti dan tiada clock-in: %s', v_new.type, v_reason), 500))
      on conflict (staff_id, absence_date) do nothing;
      if found then
        perform public.attendance_absence_notify(
          v_new.staff_id,
          'Tidak hadir tanpa kebenaran',
          format('Cuti anda telah diubah oleh admin. %s tiada lagi dalam cuti dan tiada rekod hadir, jadi direkodkan tidak hadir tanpa kebenaran. '
                 'Jika ini silap, maklumkan Paan.', to_char(v_day, 'DD/MM/YYYY')),
          'alert', 'admin', auth.uid());
      end if;
    end if;
  end loop;

  -- ABSENT dalam julat baru: tukar ke 'leave' (fungsi sedia ada, semak admin sendiri).
  perform public.link_leave_to_absences(v_new.id);

  return v_new;
end;
$$;

revoke all on function public.admin_update_leave(uuid, public.leave_type, date, date, public.leave_type, date, date, text, text, text) from public, anon;
grant execute on function public.admin_update_leave(uuid, public.leave_type, date, date, public.leave_type, date, date, text, text, text) to authenticated;
