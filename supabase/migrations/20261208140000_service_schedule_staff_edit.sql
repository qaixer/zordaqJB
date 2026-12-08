-- Staff boleh tambah, edit dan padam item jadual servis (tab Edit dalam menu Service Schedule).
-- Import CSV kekal untuk admin di frontend sahaja (staff tiada tab Import).
-- Semua perubahan direkod dalam service_schedule_audit (ditulis oleh trigger sahaja), sama
-- seperti job card: terbuka untuk staff, tapi ada jejak siapa ubah apa.
--
-- Kesan payroll: tiada. Payroll tak baca service_schedule_items. profiles cuma dirujuk (FK).

-- 1) Polisi: ganti "admin sahaja" dengan semua pengguna log masuk ------------------
drop policy if exists "service schedule admin insert" on public.service_schedule_items;
drop policy if exists "service schedule admin update" on public.service_schedule_items;
drop policy if exists "service schedule admin delete" on public.service_schedule_items;

create policy "service schedule authenticated insert" on public.service_schedule_items
for insert to authenticated with check (auth.uid() is not null);

create policy "service schedule authenticated update" on public.service_schedule_items
for update to authenticated using (auth.uid() is not null) with check (auth.uid() is not null);

create policy "service schedule authenticated delete" on public.service_schedule_items
for delete to authenticated using (auth.uid() is not null);

-- 2) Audit log ---------------------------------------------------------------------
create table public.service_schedule_audit (
  id uuid primary key default gen_random_uuid(),
  item_id uuid,
  car_model_id uuid references public.car_models(id) on delete set null,
  action text not null check (action in ('insert', 'update', 'delete')),
  old_value jsonb,
  new_value jsonb,
  changed_by uuid references public.profiles(id) on delete set null,
  changed_at timestamptz not null default now()
);

create index service_schedule_audit_car_model_idx on public.service_schedule_audit (car_model_id, changed_at desc);

alter table public.service_schedule_audit enable row level security;

create policy "service schedule audit admin read" on public.service_schedule_audit
for select to authenticated using (public.is_admin());

revoke all on table public.service_schedule_audit from anon;

create or replace function public.service_schedule_items_audit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if tg_op = 'INSERT' then
    insert into public.service_schedule_audit (item_id, car_model_id, action, new_value, changed_by)
    values (new.id, new.car_model_id, 'insert', to_jsonb(new), auth.uid());
    return null;
  elsif tg_op = 'UPDATE' then
    if to_jsonb(new) is distinct from to_jsonb(old) then
      insert into public.service_schedule_audit (item_id, car_model_id, action, old_value, new_value, changed_by)
      values (new.id, new.car_model_id, 'update', to_jsonb(old), to_jsonb(new), auth.uid());
    end if;
    return null;
  end if;
  -- Model dipadam (cascade): car_model_id lama mungkin dah tiada, simpan NULL, id ada dalam old_value.
  insert into public.service_schedule_audit (item_id, car_model_id, action, old_value, changed_by)
  values (old.id, (select id from public.car_models where id = old.car_model_id), 'delete', to_jsonb(old), auth.uid());
  return null;
end;
$function$;

revoke all on function public.service_schedule_items_audit() from public, anon, authenticated;

create trigger service_schedule_items_audit
after insert or update or delete on public.service_schedule_items
for each row execute function public.service_schedule_items_audit();
