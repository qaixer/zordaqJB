-- Model kereta disahkan: table rujukan car_models + vehicles.car_model_id.
--
-- Kolum teks vehicles.car_model TIDAK diubah. Ia masih ditimpa oleh
-- move_appointment_to_job_card() dan borang job card (teks customer).
-- car_model_id hanya diset oleh staff dari skrin job card, jadi upsert sedia ada
-- (yang cuma sentuh plate_no/car_model) tak akan menimpanya.
-- Tiada backfill: car_model_id kekal NULL untuk semua kereta lama sampai staff tetapkan.
--
-- Kesan payroll: tiada. Payroll tak baca vehicles / car_models. profiles cuma dirujuk
-- (FK on delete set null), struktur dan policy profiles tak berubah.

-- 1) Table rujukan model kereta ------------------------------------------------
create table public.car_models (
  id uuid primary key default gen_random_uuid(),
  brand text not null,
  model text not null,
  variant text not null default '',
  notes text,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint car_models_brand_not_blank check (length(trim(brand)) > 0),
  constraint car_models_model_not_blank check (length(trim(model)) > 0)
);

create unique index car_models_unique_name
  on public.car_models (lower(trim(brand)), lower(trim(model)), lower(trim(variant)));

alter table public.car_models enable row level security;

create policy "car models authenticated read" on public.car_models
for select to authenticated using (auth.uid() is not null);

create policy "car models authenticated insert" on public.car_models
for insert to authenticated with check (auth.uid() is not null);

create policy "car models admin update" on public.car_models
for update to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "car models admin delete" on public.car_models
for delete to authenticated using (public.is_admin());

revoke all on table public.car_models from anon;

-- 2) Kolum baru dalam vehicles --------------------------------------------------
alter table public.vehicles
  add column car_model_id uuid references public.car_models(id) on delete set null,
  add column car_model_set_by uuid references public.profiles(id) on delete set null,
  add column car_model_set_at timestamptz;

create index vehicles_car_model_id_idx on public.vehicles (car_model_id);

-- 3) Audit perubahan model -----------------------------------------------------
create table public.vehicle_model_audit (
  id uuid primary key default gen_random_uuid(),
  plate_no text not null references public.vehicles(plate_no) on update cascade on delete cascade,
  old_car_model_id uuid references public.car_models(id) on delete set null,
  new_car_model_id uuid references public.car_models(id) on delete set null,
  changed_by uuid references public.profiles(id) on delete set null,
  changed_at timestamptz not null default now()
);

create index vehicle_model_audit_plate_idx on public.vehicle_model_audit (plate_no, changed_at desc);

alter table public.vehicle_model_audit enable row level security;

create policy "vehicle model audit authenticated read" on public.vehicle_model_audit
for select to authenticated using (auth.uid() is not null);

-- Tiada policy insert/update/delete: hanya trigger (security definer) boleh tulis.
revoke all on table public.vehicle_model_audit from anon;
revoke insert, update, delete, truncate on table public.vehicle_model_audit from authenticated;

-- BEFORE: set car_model_set_by/at (NEW hanya boleh diubah dalam trigger BEFORE).
-- Juga kunci set_by/set_at supaya client tak boleh ubah terus bila model tak berubah.
create or replace function public.vehicles_car_model_stamp()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if tg_op = 'INSERT' then
    if new.car_model_id is not null then
      new.car_model_set_by := auth.uid();
      new.car_model_set_at := now();
    else
      new.car_model_set_by := null;
      new.car_model_set_at := null;
    end if;
  elsif new.car_model_id is distinct from old.car_model_id then
    new.car_model_set_by := auth.uid();
    new.car_model_set_at := now();
  else
    -- Model tak berubah: kekalkan set_by/set_at lama. Pengecualian: NULL dibenarkan supaya
    -- FK "on delete set null" (padam profile) tak dibatalkan oleh trigger ini.
    new.car_model_set_by := case when new.car_model_set_by is null then null else old.car_model_set_by end;
    new.car_model_set_at := old.car_model_set_at;
  end if;
  return new;
end;
$function$;

-- AFTER: tulis audit (selepas baris vehicles wujud, supaya FK plate_no sah).
create or replace function public.vehicles_car_model_audit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if tg_op = 'INSERT' then
    if new.car_model_id is null then
      return null;
    end if;
    insert into public.vehicle_model_audit (plate_no, old_car_model_id, new_car_model_id, changed_by)
    values (new.plate_no, null, new.car_model_id, auth.uid());
  elsif new.car_model_id is distinct from old.car_model_id then
    insert into public.vehicle_model_audit (plate_no, old_car_model_id, new_car_model_id, changed_by)
    values (new.plate_no, old.car_model_id, new.car_model_id, auth.uid());
  end if;
  return null;
end;
$function$;

revoke all on function public.vehicles_car_model_stamp() from public, anon, authenticated;
revoke all on function public.vehicles_car_model_audit() from public, anon, authenticated;

create trigger vehicles_car_model_stamp
before insert or update on public.vehicles
for each row execute function public.vehicles_car_model_stamp();

create trigger vehicles_car_model_audit
after insert or update of car_model_id on public.vehicles
for each row execute function public.vehicles_car_model_audit();

-- 4) Cari atau cipta model (elak rekod berganda beza huruf besar/kecil) ----------
-- Upsert biasa dari frontend tak boleh guna unique index ekspresi, jadi guna RPC ni.
-- security invoker: tertakluk pada RLS car_models (staff boleh select + insert).
create or replace function public.find_or_create_car_model(p_brand text, p_model text, p_variant text default '')
returns uuid
language plpgsql
security invoker
set search_path to 'public'
as $function$
declare
  v_brand text := regexp_replace(trim(coalesce(p_brand, '')), '\s+', ' ', 'g');
  v_model text := regexp_replace(trim(coalesce(p_model, '')), '\s+', ' ', 'g');
  v_variant text := regexp_replace(trim(coalesce(p_variant, '')), '\s+', ' ', 'g');
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;
  if v_brand = '' or v_model = '' then
    raise exception 'Brand and model are required.';
  end if;

  insert into public.car_models (brand, model, variant)
  values (v_brand, v_model, v_variant)
  on conflict ((lower(trim(brand))), (lower(trim(model))), (lower(trim(variant)))) do nothing
  returning id into v_id;

  if v_id is null then
    select id into v_id
    from public.car_models
    where lower(trim(brand)) = lower(v_brand)
      and lower(trim(model)) = lower(v_model)
      and lower(trim(variant)) = lower(v_variant)
    limit 1;
  end if;

  return v_id;
end;
$function$;

revoke all on function public.find_or_create_car_model(text, text, text) from public, anon;
grant execute on function public.find_or_create_car_model(text, text, text) to authenticated;

-- 5) Seed: variant Proton (data ProCare). notes dibiarkan kosong. ----------------
insert into public.car_models (brand, model, variant, created_by) values
  ('Proton','2024 X50','1.5T / 1.5 TGDi', null),
  ('Proton','2025 X70','1.5 TGDi 2WD', null),
  ('Proton','2026 S70','1.5 TD', null),
  ('Proton','2026 S70','1.5L NA', null),
  ('Proton','2026 X70','1.5TD', null),
  ('Proton','2026 X90','1.5 TD', null),
  ('Proton','2027 S70 RS','1.5 TD', null),
  ('Proton','ALL-NEW SAGA','4AT', null),
  ('Proton','ALL-NEW SAGA','CVT', null),
  ('Proton','ALL-NEW X50','1.5TD', null),
  ('Proton','ERTIGA','ERTIGA AT', null),
  ('Proton','ERTIGA','ERTIGA MT', null),
  ('Proton','EXORA','EXORA CVT', null),
  ('Proton','EXORA','EXORA MT', null),
  ('Proton','IRIZ','IRIZ CVT', null),
  ('Proton','IRIZ','IRIZ MT', null),
  ('Proton','PERDANA','PERDANA 2.0', null),
  ('Proton','PERDANA','PERDANA 2.4', null),
  ('Proton','PERSONA','PERSONA CVT', null),
  ('Proton','PERSONA','PERSONA MT', null),
  ('Proton','S70','1.5T 7DCT', null),
  ('Proton','SAGA','SAGA AT', null),
  ('Proton','SAGA','SAGA CVT', null),
  ('Proton','SAGA','SAGA MT', null),
  ('Proton','X50','1.5T / 1.5 TGDi', null),
  ('Proton','X70','1.5 TGDi 2WD', null),
  ('Proton','X70','1.5 TGDi AWD', null),
  ('Proton','X70','1.8 6-SPEED 2WD', null),
  ('Proton','X70','1.8 6-SPEED AWD', null),
  ('Proton','X70','1.8 TGDi 2WD', null),
  ('Proton','X90','1.5 TGDi BSG', null)
on conflict do nothing;
