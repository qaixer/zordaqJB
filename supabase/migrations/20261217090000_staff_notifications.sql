-- Notifikasi dalaman admin -> staff (module WORKSHOP).
--
-- staff_notifications           : satu notifikasi (header, content, mode).
-- staff_notification_recipients : satu baris per penerima, status Faham / X / dipadam admin.
--
-- Staff hanya boleh BACA baris sendiri. "Faham" dan "X" melalui RPC security definer
-- (sekali sahaja, tak boleh undo). Staff tiada polisi insert/update/delete.
-- Admin cipta notifikasi melalui RPC send_staff_notification (satu transaksi).
-- Admin "padam" = set deleted_at (soft delete, rekod kekal untuk sejarah).
--
-- Kesan payroll: TIADA. Table baru, hanya FK ke profiles(id). Tiada perubahan pada
-- profiles, is_admin(), attendance, leave_* atau table payroll_*.

-- 1) Table ------------------------------------------------------------------------
create table public.staff_notifications (
  id uuid primary key default gen_random_uuid(),
  header text not null,
  content text not null,
  mode text not null,
  source text not null default 'admin',
  created_by uuid default auth.uid() references public.profiles(id) on delete set null, -- NULL = sistem
  created_at timestamptz not null default now(),
  constraint staff_notifications_mode_check check (mode in ('alert', 'announcement', 'instructions')),
  constraint staff_notifications_source_check check (source in ('admin', 'system')),
  constraint staff_notifications_header_len check (length(trim(header)) between 1 and 120),
  constraint staff_notifications_content_len check (length(trim(content)) between 1 and 2000)
);

create table public.staff_notification_recipients (
  notification_id uuid not null references public.staff_notifications(id) on delete cascade,
  staff_id uuid not null references public.profiles(id) on delete cascade,
  acknowledged_at timestamptz,   -- "Faham"
  dismissed_at timestamptz,      -- "X" (pindah ke Inbox, BUKAN acknowledge)
  deleted_at timestamptz,        -- dipadam oleh admin (staff tak nampak lagi)
  deleted_by uuid references public.profiles(id) on delete set null,
  primary key (notification_id, staff_id)
);

create index staff_notifications_created_at_idx on public.staff_notifications (created_at desc);
create index staff_notification_recipients_staff_idx
  on public.staff_notification_recipients (staff_id) where deleted_at is null;

-- 2) RLS --------------------------------------------------------------------------
alter table public.staff_notifications enable row level security;
alter table public.staff_notification_recipients enable row level security;

-- Admin: penuh
create policy "staff notifications admin select" on public.staff_notifications
for select to authenticated using (public.is_admin());
create policy "staff notifications admin insert" on public.staff_notifications
for insert to authenticated with check (public.is_admin());
create policy "staff notifications admin update" on public.staff_notifications
for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "staff notifications admin delete" on public.staff_notifications
for delete to authenticated using (public.is_admin());

create policy "staff notification recipients admin select" on public.staff_notification_recipients
for select to authenticated using (public.is_admin());
create policy "staff notification recipients admin insert" on public.staff_notification_recipients
for insert to authenticated with check (public.is_admin());
create policy "staff notification recipients admin update" on public.staff_notification_recipients
for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "staff notification recipients admin delete" on public.staff_notification_recipients
for delete to authenticated using (public.is_admin());

-- Staff: baca baris penerima sendiri yang belum dipadam, dan notifikasi berkaitan sahaja
create policy "staff notification recipients own read" on public.staff_notification_recipients
for select to authenticated using (staff_id = auth.uid() and deleted_at is null);

create policy "staff notifications own read" on public.staff_notifications
for select to authenticated using (
  exists (
    select 1 from public.staff_notification_recipients r
    where r.notification_id = staff_notifications.id
      and r.staff_id = auth.uid()
      and r.deleted_at is null
  )
);

revoke all on table public.staff_notifications from anon;
revoke all on table public.staff_notification_recipients from anon;

-- 3) RPC staff: Faham / X ---------------------------------------------------------
-- Hanya baris auth.uid(), hanya jika belum dipadam. Sekali sahaja: kalau dah set,
-- nilai asal dikekalkan (tiada undo). Pulangkan masa yang tersimpan.
create or replace function public.acknowledge_staff_notification(p_notification_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_at timestamptz;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;

  update public.staff_notification_recipients
     set acknowledged_at = coalesce(acknowledged_at, now())
   where notification_id = p_notification_id
     and staff_id = auth.uid()
     and deleted_at is null
  returning acknowledged_at into v_at;

  if v_at is null then
    raise exception 'Notification not found' using errcode = 'P0002';
  end if;
  return v_at;
end;
$$;

create or replace function public.dismiss_staff_notification(p_notification_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_at timestamptz;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;

  update public.staff_notification_recipients
     set dismissed_at = coalesce(dismissed_at, now())
   where notification_id = p_notification_id
     and staff_id = auth.uid()
     and deleted_at is null
  returning dismissed_at into v_at;

  if v_at is null then
    raise exception 'Notification not found' using errcode = 'P0002';
  end if;
  return v_at;
end;
$$;

-- 4) RPC admin: hantar notifikasi (notifikasi + penerima dalam satu transaksi) -----
-- p_all_staff = true  -> semua profiles aktif role 'staff' (+ p_staff_ids jika ada, contoh admin sendiri)
-- p_all_staff = false -> p_staff_ids sahaja. Penerima mesti profiles aktif.
create or replace function public.send_staff_notification(
  p_header text,
  p_content text,
  p_mode text,
  p_staff_ids uuid[] default '{}',
  p_all_staff boolean default false
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_id uuid;
  v_count integer;
begin
  if not public.is_admin() then
    raise exception 'Admin only' using errcode = '42501';
  end if;

  insert into public.staff_notifications (header, content, mode, source, created_by)
  values (trim(p_header), trim(p_content), p_mode, 'admin', auth.uid())
  returning id into v_id;

  insert into public.staff_notification_recipients (notification_id, staff_id)
  select v_id, p.id
    from public.profiles p
   where p.is_active
     and ((p_all_staff and p.role = 'staff') or p.id = any (coalesce(p_staff_ids, '{}')))
  on conflict do nothing;

  get diagnostics v_count = row_count;
  if v_count = 0 then
    raise exception 'Select at least one active recipient' using errcode = '22023';
  end if;
  return v_id;
end;
$$;

revoke all on function public.acknowledge_staff_notification(uuid) from public, anon;
revoke all on function public.dismiss_staff_notification(uuid) from public, anon;
revoke all on function public.send_staff_notification(text, text, text, uuid[], boolean) from public, anon;
grant execute on function public.acknowledge_staff_notification(uuid) to authenticated;
grant execute on function public.dismiss_staff_notification(uuid) to authenticated;
grant execute on function public.send_staff_notification(text, text, text, uuid[], boolean) to authenticated;
