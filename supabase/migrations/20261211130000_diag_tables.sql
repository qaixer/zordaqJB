-- Modul Pembantu Diagnostik AI, Fasa 0 (Prompt A dalam plan 11 Dis 2026).
--
-- Tambah 8 table baru berprefix diag_, satu view, tujuh trigger function dan extension pg_trgm.
-- TIADA perubahan pada table, function, trigger, policy atau edge function sedia ada.
-- job_cards, vehicles, car_models dan profiles hanya dirujuk melalui foreign key.
--
-- Kesan payroll: tiada. Payroll tak baca table diag_. FK ke profiles guna
-- on delete set null / cascade, jadi padam staff tak tersekat oleh table baru.
--
-- Nota carian: operator trigram (%, similarity) duduk dalam schema extensions. Function
-- RPC baru yang guna trigram perlu set search_path = public, extensions.
--
-- Akses: RLS hidup pada semua table diag_. Hanya admin (is_admin()) ada policy.
-- Edge function diag-agent (fasa 1) guna service role, jadi tiada policy staff lagi.

-- 0) Extension untuk carian kes lama (trigram) ------------------------------------
create extension if not exists pg_trgm with schema extensions;

-- 1) Data rujukan (spec dari manual, aktif selepas Paan sahkan) -------------------
create table public.diag_reference_data (
  id uuid primary key default gen_random_uuid(),
  car_model_id uuid references public.car_models(id) on delete set null,
  engine_variant text,
  category text not null,
  item text not null,
  value text not null,
  unit text,
  condition text,
  source text not null,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  verified_by uuid references public.profiles(id) on delete set null,
  verified_at timestamptz,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint diag_reference_category_check
    check (category in ('pinout', 'voltan', 'rintangan', 'torque', 'dtc', 'tsb', 'prosedur')),
  constraint diag_reference_item_not_blank check (length(trim(item)) > 0),
  constraint diag_reference_value_not_blank check (length(trim(value)) > 0),
  constraint diag_reference_source_not_blank check (length(trim(source)) > 0),
  constraint diag_reference_verified_pair
    check ((verified_by is null) = (verified_at is null))
);

-- Bila isi baris yang sudah disahkan berubah, ia jadi belum disahkan semula (Rule 3).
-- Butang "Sahkan" yang hanya ubah verified_by/verified_at tidak terkesan.
create or replace function public.diag_reference_unverify_on_edit()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (new.car_model_id, new.engine_variant, new.category, new.item, new.value,
      new.unit, new.condition, new.source)
     is distinct from
     (old.car_model_id, old.engine_variant, old.category, old.item, old.value,
      old.unit, old.condition, old.source) then
    new.verified_by = null;
    new.verified_at = null;
  end if;
  return new;
end;
$$;

revoke all on function public.diag_reference_unverify_on_edit() from public, anon, authenticated;

create trigger diag_reference_unverify_on_edit
before update on public.diag_reference_data
for each row execute procedure public.diag_reference_unverify_on_edit();

create index diag_reference_model_category_idx
  on public.diag_reference_data (car_model_id, category);
create index diag_reference_item_trgm_idx
  on public.diag_reference_data using gin (item extensions.gin_trgm_ops);

-- 2) Kes diagnostik (wajib ada job card) -------------------------------------------
create table public.diag_cases (
  id uuid primary key default gen_random_uuid(),
  job_card_id uuid not null references public.job_cards(id) on delete restrict,
  plate_no text not null,
  car_model_id uuid references public.car_models(id) on delete set null,
  car_desc text,
  engine_variant text,
  mileage_km integer,
  dtcs text[] not null default '{}',
  symptoms text,
  conditions text,
  status text not null default 'buka',
  channel text not null default 'telegram',
  opened_by uuid references public.profiles(id) on delete set null,
  message_count integer not null default 0,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  constraint diag_cases_status_check
    check (status in ('buka', 'menunggu_ujian', 'menunggu_semakan', 'selesai', 'batal')),
  constraint diag_cases_channel_check check (channel in ('telegram', 'app')),
  constraint diag_cases_mileage_range
    check (mileage_km is null or (mileage_km >= 0 and mileage_km <= 2000000)),
  constraint diag_cases_message_count_positive check (message_count >= 0)
);

create index diag_cases_plate_idx on public.diag_cases (plate_no);
create index diag_cases_car_model_idx on public.diag_cases (car_model_id);
create index diag_cases_job_card_idx on public.diag_cases (job_card_id);
create index diag_cases_status_idx on public.diag_cases (status);
create index diag_cases_dtcs_idx on public.diag_cases using gin (dtcs);
create index diag_cases_symptoms_trgm_idx
  on public.diag_cases using gin (symptoms extensions.gin_trgm_ops);
-- Full-text search (config 'simple' sebab teks campur BM dan English).
create index diag_cases_fts_idx
  on public.diag_cases using gin (
    to_tsvector('simple', coalesce(symptoms, '') || ' ' || coalesce(conditions, ''))
  );

-- Plate sentiasa disalin dari job card (bukan dari input), supaya kes tak lari dari job card.
-- plate_no ialah salinan masa kes dibuka/dikemas kini. Jika plate job card dibetulkan
-- kemudian, sumber sebenar tetap job_cards: carian sejarah patut join melalui job_card_id.
-- Kes hanya boleh dibuka (atau dipindah) pada job card yang belum 'Collected'.
create or replace function public.diag_cases_sync_job_card()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_plate text;
  v_status text;
begin
  select public.normalize_plate_no(jc.plate_no), jc.status
    into v_plate, v_status
  from public.job_cards jc
  where jc.id = new.job_card_id;

  if not found then
    raise exception 'Job card tidak dijumpai.';
  end if;

  if (tg_op = 'INSERT' or new.job_card_id is distinct from old.job_card_id)
     and v_status = 'Collected' then
    raise exception 'Job card ini sudah Collected. Kes diagnostik perlukan job card yang masih terbuka.';
  end if;

  if coalesce(v_plate, '') = '' then
    raise exception 'Nombor pendaftaran diperlukan.';
  end if;

  new.plate_no = v_plate;
  return new;
end;
$$;

revoke all on function public.diag_cases_sync_job_card() from public, anon, authenticated;

create trigger diag_cases_sync_job_card
before insert or update of plate_no, job_card_id on public.diag_cases
for each row execute procedure public.diag_cases_sync_job_card();

-- Status kes: closed_at diisi automatik bila kes ditutup/dibatal, dikosongkan bila dibuka semula.
-- 'selesai' hanya dibenarkan bila punca dalam diag_confirmed_causes sudah disahkan (verified_by).
create or replace function public.diag_cases_status_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status in ('menunggu_semakan', 'selesai', 'batal') then
    new.closed_at = coalesce(new.closed_at, now());
  else
    new.closed_at = null;
  end if;

  if new.status = 'selesai' and not exists (
    select 1 from public.diag_confirmed_causes cc
    where cc.case_id = new.id and cc.verified_by is not null
  ) then
    raise exception 'Kes hanya boleh jadi selesai selepas punca disahkan.';
  end if;

  return new;
end;
$$;

revoke all on function public.diag_cases_status_guard() from public, anon, authenticated;

-- Normalkan kod DTC: huruf besar, buang ruang, buang kosong dan pendua (susunan asal kekal).
create or replace function public.diag_cases_normalise_dtcs()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.dtcs = coalesce((
    select array_agg(code order by first_pos)
    from (
      select upper(regexp_replace(d, '\s', '', 'g')) as code, min(pos) as first_pos
      from unnest(coalesce(new.dtcs, '{}'::text[])) with ordinality as t(d, pos)
      where length(regexp_replace(coalesce(d, ''), '\s', '', 'g')) > 0
      group by 1
    ) x
  ), '{}');
  return new;
end;
$$;

revoke all on function public.diag_cases_normalise_dtcs() from public, anon, authenticated;

create trigger diag_cases_normalise_dtcs
before insert or update of dtcs on public.diag_cases
for each row execute procedure public.diag_cases_normalise_dtcs();

create trigger diag_cases_status_guard
before insert or update of status, closed_at on public.diag_cases
for each row execute procedure public.diag_cases_status_guard();

-- 3) Langkah ujian yang agent cadang -----------------------------------------------
create table public.diag_steps (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.diag_cases(id) on delete cascade,
  step_no integer,
  test text not null,
  purpose text not null,
  expected text,
  reference_id uuid references public.diag_reference_data(id) on delete set null,
  status text not null default 'dicadang',
  created_at timestamptz not null default now(),
  constraint diag_steps_status_check check (status in ('dicadang', 'dibuat', 'dilangkau'))
);

create index diag_steps_case_idx on public.diag_steps (case_id, step_no);

-- 4) Keputusan ujian yang staff isi ------------------------------------------------
create table public.diag_test_results (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.diag_cases(id) on delete cascade,
  step_id uuid references public.diag_steps(id) on delete set null,
  value text,
  unit text,
  flag text,
  note text,
  entered_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint diag_test_results_flag_check
    check (flag is null or flag in ('normal', 'tak_normal', 'tak_pasti'))
);

-- step_id mesti langkah dari kes yang sama.
create or replace function public.diag_test_results_check_step()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.step_id is not null and not exists (
    select 1 from public.diag_steps st
    where st.id = new.step_id and st.case_id = new.case_id
  ) then
    raise exception 'Langkah ujian ini bukan dari kes yang sama.';
  end if;
  return new;
end;
$$;

revoke all on function public.diag_test_results_check_step() from public, anon, authenticated;

create trigger diag_test_results_check_step
before insert or update of step_id, case_id on public.diag_test_results
for each row execute procedure public.diag_test_results_check_step();

create index diag_test_results_case_idx on public.diag_test_results (case_id, created_at);
create index diag_test_results_step_idx on public.diag_test_results (step_id);

-- 5) Senarai punca pada setiap kemas kini ------------------------------------------
create table public.diag_hypotheses (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.diag_cases(id) on delete cascade,
  cause text not null,
  level text not null,
  evidence text,
  step_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  constraint diag_hypotheses_level_check check (level in ('disahkan', 'mungkin', 'boleh_jadi'))
);

create index diag_hypotheses_case_idx on public.diag_hypotheses (case_id, created_at);

-- 6) Punca sebenar bila kes ditutup (Paan sahkan) -----------------------------------
create table public.diag_confirmed_causes (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null unique references public.diag_cases(id) on delete cascade,
  system text,
  component text,
  cause text not null,
  fix_done text,
  closed_by uuid references public.profiles(id) on delete set null,
  verified_by uuid references public.profiles(id) on delete set null,
  verified_at timestamptz,
  comeback boolean not null default false,
  created_at timestamptz not null default now(),
  constraint diag_confirmed_cause_not_blank check (length(trim(cause)) > 0),
  constraint diag_confirmed_verified_pair
    check ((verified_by is null) = (verified_at is null))
);

create index diag_confirmed_causes_cause_trgm_idx
  on public.diag_confirmed_causes using gin (cause extensions.gin_trgm_ops);

-- 7) Padanan akaun Telegram dengan staff -------------------------------------------
create table public.diag_telegram_users (
  telegram_user_id bigint primary key,
  profile_id uuid not null unique references public.profiles(id) on delete cascade,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- 8) Log mesej dan kos API ---------------------------------------------------------
create table public.diag_messages (
  id uuid primary key default gen_random_uuid(),
  case_id uuid references public.diag_cases(id) on delete set null,
  telegram_user_id bigint,
  role text not null,
  content text,
  model text,
  tokens_in integer,
  tokens_out integer,
  cost_usd numeric(10, 5),
  created_at timestamptz not null default now(),
  constraint diag_messages_role_check check (role in ('user', 'assistant')),
  constraint diag_messages_tokens_positive
    check ((tokens_in is null or tokens_in >= 0) and (tokens_out is null or tokens_out >= 0)),
  constraint diag_messages_cost_positive check (cost_usd is null or cost_usd >= 0)
);

create index diag_messages_case_idx on public.diag_messages (case_id, created_at);
create index diag_messages_created_idx on public.diag_messages (created_at);

-- message_count dikira automatik: setiap mesej role 'user' yang dikaitkan dengan kes
-- naikkan kiraan 1. diag-agent semak kiraan ini untuk had ~20 mesej setiap kes.
create or replace function public.diag_messages_bump_case_count()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.case_id is not null and new.role = 'user' then
    update public.diag_cases
    set message_count = message_count + 1
    where id = new.case_id;
  end if;
  return new;
end;
$$;

revoke all on function public.diag_messages_bump_case_count() from public, anon, authenticated;

create trigger diag_messages_bump_case_count
after insert on public.diag_messages
for each row execute procedure public.diag_messages_bump_case_count();

-- 9) View data rujukan yang disahkan sahaja (agent baca view ini) -------------------
create view public.diag_reference_verified
with (security_invoker = true) as
select id, car_model_id, engine_variant, category, item, value, unit, condition,
       source, verified_by, verified_at, created_at
from public.diag_reference_data
where verified_by is not null and is_active = true;

-- 10) RLS: hidup pada semua table diag_, admin penuh sahaja -------------------------
alter table public.diag_reference_data enable row level security;
alter table public.diag_cases enable row level security;
alter table public.diag_steps enable row level security;
alter table public.diag_test_results enable row level security;
alter table public.diag_hypotheses enable row level security;
alter table public.diag_confirmed_causes enable row level security;
alter table public.diag_telegram_users enable row level security;
alter table public.diag_messages enable row level security;

create policy "diag reference admin all" on public.diag_reference_data
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "diag cases admin all" on public.diag_cases
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "diag steps admin all" on public.diag_steps
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "diag test results admin all" on public.diag_test_results
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "diag hypotheses admin all" on public.diag_hypotheses
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "diag confirmed causes admin all" on public.diag_confirmed_causes
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "diag telegram users admin all" on public.diag_telegram_users
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "diag messages admin all" on public.diag_messages
for all to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on table public.diag_reference_data from anon;
revoke all on table public.diag_cases from anon;
revoke all on table public.diag_steps from anon;
revoke all on table public.diag_test_results from anon;
revoke all on table public.diag_hypotheses from anon;
revoke all on table public.diag_confirmed_causes from anon;
revoke all on table public.diag_telegram_users from anon;
revoke all on table public.diag_messages from anon;
revoke all on table public.diag_reference_verified from anon;
