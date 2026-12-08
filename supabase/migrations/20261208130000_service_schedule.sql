-- Jadual servis ikut mileage (Fasa 1, data ProCare Proton, tanpa harga).
--
-- 1) job_cards.mileage_km: bacaan odometer bila kereta masuk. Pilihan (boleh NULL).
--    Perubahan masuk job_card_audit_log melalui trigger sedia ada (row_to_json).
-- 2) service_schedule_items: item yang patut ditukar pada setiap checkpoint mileage
--    untuk satu car_models. Diimport oleh admin dari CSV (menu Service Schedule).
--
-- Kesan payroll: tiada. Payroll tak baca job_cards / car_models / service_schedule_items.

-- 1) Mileage dalam job card ------------------------------------------------------
alter table public.job_cards
  add column mileage_km integer,
  add constraint job_cards_mileage_km_range check (mileage_km is null or (mileage_km >= 0 and mileage_km <= 2000000));

-- 2) Jadual servis ----------------------------------------------------------------
create table public.service_schedule_items (
  id uuid primary key default gen_random_uuid(),
  car_model_id uuid not null references public.car_models(id) on delete cascade,
  mileage_km integer not null,
  months integer,
  item text not null,
  sort_order integer not null default 0,
  source text not null default 'ProCare',
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint service_schedule_mileage_positive check (mileage_km > 0),
  constraint service_schedule_months_positive check (months is null or months > 0),
  constraint service_schedule_item_not_blank check (length(trim(item)) > 0)
);

create unique index service_schedule_items_unique
  on public.service_schedule_items (car_model_id, mileage_km, lower(trim(item)));

alter table public.service_schedule_items enable row level security;

create policy "service schedule authenticated read" on public.service_schedule_items
for select to authenticated using (auth.uid() is not null);

create policy "service schedule admin insert" on public.service_schedule_items
for insert to authenticated with check (public.is_admin());

create policy "service schedule admin update" on public.service_schedule_items
for update to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "service schedule admin delete" on public.service_schedule_items
for delete to authenticated using (public.is_admin());

revoke all on table public.service_schedule_items from anon;
