-- Modul Pembantu Diagnostik AI, Fasa 1 (bot Telegram "zordaq diag" + edge function diag-agent).
--
-- Tambah 3 table baru berprefix diag_, dua unique index pada table diag_ Fasa 0 (diag_steps, diag_cases), trigger guard untuk
-- diag_confirmed_causes, dan RPC yang hanya boleh dipanggil oleh service_role (edge function).
-- TIADA perubahan pada table, function, trigger, policy atau edge function sedia ada di luar diag_.
-- job_cards, vehicles, car_models dan profiles hanya dibaca.
--
-- Kesan payroll: tiada. Payroll tak baca table/function diag_. FK baru ke profiles guna
-- on delete set null / cascade.
--
-- Isi:
--   1) diag_telegram_updates  : update_id Telegram yang sudah diproses (elak proses berulang bila Telegram hantar semula)
--   2) diag_telegram_sessions : kes aktif setiap akaun Telegram + kunci ringkas (satu mesej diproses pada satu masa)
--   3) diag_feedback          : butang "cadangan salah" (senarai semakan Paan)
--   4) Guard diag_confirmed_causes (dapatan Fara): punca kes 'selesai' tak boleh diubah, dinyahsah atau dipadam
--      tanpa buka semula kes; ubah isi punca = pengesahan dikosongkan.
--   5) RPC service_role sahaja: carian data rujukan (ikut model + varian enjin), carian kes lama (FTS + pg_trgm),
--      tutup / sahkan / buka semula kes secara atomik, kos bulan semasa, kunci sesi.
--
-- Nota closed_at (dapatan Fara): closed_at = masa MANUSIA tutup kes (staff /tutup -> menunggu_semakan, atau batal).
-- Ia sengaja tidak berubah bila Paan sahkan (selesai); masa pengesahan ada dalam diag_confirmed_causes.verified_at.
-- Buka semula kes mengosongkan closed_at (trigger diag_cases_status_guard sedia ada).

-- 1) Update Telegram yang sudah diterima ----------------------------------------------------
create table public.diag_telegram_updates (
  update_id bigint primary key,
  received_at timestamptz not null default now()
);

create index diag_telegram_updates_received_idx on public.diag_telegram_updates (received_at);

-- 2) Sesi Telegram: kes aktif + kunci ------------------------------------------------------
create table public.diag_telegram_sessions (
  telegram_user_id bigint primary key
    references public.diag_telegram_users(telegram_user_id) on delete cascade,
  active_case_id uuid references public.diag_cases(id) on delete set null,
  busy_until timestamptz,
  updated_at timestamptz not null default now()
);

-- 3) "Cadangan salah" ----------------------------------------------------------------------
create table public.diag_feedback (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.diag_cases(id) on delete cascade,
  message_id uuid references public.diag_messages(id) on delete set null,
  reported_by uuid references public.profiles(id) on delete set null,
  telegram_user_id bigint,
  note text,
  status text not null default 'baru',
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint diag_feedback_status_check check (status in ('baru', 'disemak')),
  constraint diag_feedback_reviewed_pair check ((reviewed_by is null) = (reviewed_at is null)),
  constraint diag_feedback_one_per_message unique (message_id, telegram_user_id)
);

create index diag_feedback_case_idx on public.diag_feedback (case_id, created_at);
create index diag_feedback_status_idx on public.diag_feedback (status, created_at);

-- message_id mesti mesej dari kes yang sama.
create or replace function public.diag_feedback_check_message()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.message_id is not null and not exists (
    select 1 from public.diag_messages m
    where m.id = new.message_id and m.case_id = new.case_id
  ) then
    raise exception 'Mesej ini bukan dari kes yang sama.';
  end if;
  return new;
end;
$$;

revoke all on function public.diag_feedback_check_message() from public, anon, authenticated;

create trigger diag_feedback_check_message
before insert or update of message_id, case_id on public.diag_feedback
for each row execute procedure public.diag_feedback_check_message();

-- 4) Guard punca disahkan (dapatan Fara) ---------------------------------------------------
-- * Kes 'selesai': punca tak boleh dipadam, diubah isi, dinyahsah atau ditukar closed_by.
--   Hanya kolum comeback boleh dikemas kini (tanda kereta datang balik). Buka semula kes dulu.
-- * Isi punca berubah (system/component/cause/fix_done) -> verified_by/verified_at dikosongkan.
-- * Punca tak boleh dipindah ke kes lain.
-- Bila kes dipadam (cascade), baris kes sudah tiada, jadi guard tidak menyekat.
create or replace function public.diag_confirmed_causes_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_status text;
  v_content_changed boolean;
begin
  select c.status into v_status
  from public.diag_cases c
  where c.id = case when tg_op = 'DELETE' then old.case_id else new.case_id end;

  if tg_op = 'DELETE' then
    if v_status = 'selesai' then
      raise exception 'Kes sudah selesai. Buka semula kes dulu sebelum padam punca.';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if v_status = 'selesai' then
      raise exception 'Kes sudah selesai. Buka semula kes dulu.';
    end if;
    return new;
  end if;

  -- UPDATE
  if new.case_id is distinct from old.case_id then
    raise exception 'Punca tidak boleh dipindah ke kes lain.';
  end if;

  v_content_changed := (new.system, new.component, new.cause, new.fix_done)
    is distinct from (old.system, old.component, old.cause, old.fix_done);

  if v_status = 'selesai' and (
    v_content_changed
    or new.verified_by is distinct from old.verified_by
    or new.verified_at is distinct from old.verified_at
    or new.closed_by is distinct from old.closed_by
  ) then
    raise exception 'Kes sudah selesai. Buka semula kes dulu sebelum ubah atau nyahsah punca.';
  end if;

  if v_content_changed then
    new.verified_by = null;
    new.verified_at = null;
  end if;

  return new;
end;
$$;

revoke all on function public.diag_confirmed_causes_guard() from public, anon, authenticated;

create trigger diag_confirmed_causes_guard
before insert or update or delete on public.diag_confirmed_causes
for each row execute procedure public.diag_confirmed_causes_guard();

-- 4b) Nombor langkah unik bagi setiap kes (dapatan Fara: dua juruteknik pada kes sama serentak).
-- diag_steps ialah table diag_ dari Fasa 0; live masih kosong, jadi index ini selamat ditambah.
create unique index diag_steps_case_step_no_key on public.diag_steps (case_id, step_no);

-- 4c) Satu kes terbuka sahaja bagi setiap job card (dapatan Fara: dua juruteknik /kes serentak).
-- diag_cases ialah table diag_ dari Fasa 0; live masih kosong, jadi index ini selamat ditambah.
create unique index diag_cases_one_open_per_job_card
  on public.diag_cases (job_card_id)
  where status in ('buka', 'menunggu_ujian', 'menunggu_semakan');

-- 5) Helper padanan model & enjin ----------------------------------------------------------
-- "2025 X70" dan "X70" = keluarga model yang sama (buang tahun di depan).
create or replace function public.diag_model_family(p_model text)
returns text
language sql
immutable
set search_path = public
as $$
  select upper(regexp_replace(trim(coalesce(p_model, '')), '^(19|20)[0-9]{2}\s+', ''));
$$;

-- Saiz enjin dari teks varian: "1.8 TGDi (JLE-4G18TDB)" -> "1.8", "1.5TD" -> "1.5". Tiada -> null.
create or replace function public.diag_engine_cc(p_variant text)
returns text
language sql
immutable
set search_path = public
as $$
  select substring(coalesce(p_variant, '') from '([0-9]\.[0-9])');
$$;

-- 6) Carian data rujukan (HANYA baris disahkan & aktif, melalui view diag_reference_verified) ---
-- Padanan:
--   * baris pada car_model_id yang sama, ATAU
--   * baris pada model lain dalam keluarga sama (brand + nama model tanpa tahun) dengan saiz enjin sama.
--     Contoh: kes X70 "1.5 TGDi AWD" dapat data yang dilekat pada X70 "1.5 TGDi 2WD".
--   * Jika saiz enjin kes diketahui (dari p_engine_variant, atau varian car_models), baris yang
--     ada saiz enjin LAIN tidak dipulangkan walaupun car_model_id sama.
--   * Jika saiz enjin tak diketahui, hanya baris car_model_id yang sama DAN tanpa saiz enjin dipulangkan
--     (data khusus enjin hanya keluar selepas varian disahkan).
-- Kata kunci: jika ada kod DTC, baris mesti mengandungi kod itu (tepat). Jika tiada: mana-mana perkataan
-- (FTS 'simple', OR), teks dalam item/value (wildcard LIKE di-escape), atau trigram pada item.
create or replace function public.diag_search_reference(
  p_car_model_id uuid,
  p_engine_variant text,
  p_query text,
  p_category text default null,
  p_limit integer default 12
)
returns table (
  id uuid,
  car_model text,
  engine_variant text,
  category text,
  item text,
  value text,
  unit text,
  condition text,
  source text,
  score real
)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with target as (
    select cm.id, cm.brand,
           public.diag_model_family(cm.model) as fam,
           coalesce(public.diag_engine_cc(p_engine_variant), public.diag_engine_cc(cm.variant)) as cc
    from public.car_models cm
    where cm.id = p_car_model_id
  ),
  words as (
    select array_agg(distinct w) as w
    from regexp_split_to_table(lower(coalesce(p_query, '')), '[^[:alnum:]]+') as w
    where length(w) >= 2
  ),
  qx as (
    select nullif(trim(coalesce(p_query, '')), '') as q,
           -- q untuk LIKE: escape % _ \ supaya ditafsir sebagai huruf biasa.
           replace(replace(replace(trim(coalesce(p_query, '')), '\', '\\'), '%', '\%'), '_', '\_') as q_like,
           case when words.w is null then null
                else to_tsquery('simple', array_to_string(words.w, ' | ')) end as tsq,
           -- Kod DTC dalam kata kunci (contoh P0302). Jika ada, baris MESTI mengandungi kod itu.
           array(select distinct m[1]
                 from regexp_matches(upper(coalesce(p_query, '')), '([PBCU][0-9][0-9A-F]{3})', 'g') as m) as codes
    from words
  ),
  candidates as (
    select r.*, rc.brand as r_brand, rc.model as r_model, rc.variant as r_variant,
           coalesce(public.diag_engine_cc(r.engine_variant), public.diag_engine_cc(rc.variant)) as r_cc
    from public.diag_reference_verified r
    left join public.car_models rc on rc.id = r.car_model_id
  )
  select c.id,
         concat_ws(' ', c.r_brand, c.r_model, c.r_variant) as car_model,
         c.engine_variant, c.category, c.item, c.value, c.unit, c.condition, c.source,
         (case when qx.q is null then 0
               else coalesce(ts_rank(to_tsvector('simple', c.item || ' ' || c.value || ' ' || coalesce(c.condition, '')), qx.tsq), 0)
                    + extensions.word_similarity(qx.q, c.item)
                    + case when c.item ilike '%' || qx.q_like || '%' then 1 else 0 end
          end
          + case when c.car_model_id = p_car_model_id then 0.1 else 0 end)::real as score
  from candidates c
  cross join target t
  cross join qx
  where (p_category is null or c.category = p_category)
    and (
      (t.cc is null and c.r_cc is null and c.car_model_id = t.id)
      or (t.cc is not null and c.r_cc is null and c.car_model_id = t.id)
      or (t.cc is not null and c.r_cc = t.cc
          and (c.car_model_id = t.id
               or (c.r_brand = t.brand and public.diag_model_family(c.r_model) = t.fam)))
    )
    and (
      -- Kata kunci ada kod DTC: hanya baris yang mengandungi kod itu (P0302 tidak terpadan P0301).
      (cardinality(qx.codes) > 0
        and exists (select 1 from unnest(qx.codes) code
                    where upper(c.item) like '%' || code || '%' or upper(c.value) like '%' || code || '%'))
      or (cardinality(qx.codes) = 0 and (
        qx.q is null
        or c.item ilike '%' || qx.q_like || '%'
        or c.value ilike '%' || qx.q_like || '%'
        or (qx.tsq is not null and to_tsvector('simple', c.item || ' ' || c.value || ' ' || coalesce(c.condition, '')) @@ qx.tsq)
        or extensions.word_similarity(qx.q, c.item) >= 0.4
      ))
    )
  order by score desc, c.category, c.item
  limit least(greatest(coalesce(p_limit, 12), 1), 30);
$$;

-- 7) Carian kes lama (hanya kes 'selesai' dengan punca disahkan Paan) ------------------------
-- Padanan: plate sama (ikut job card), DTC bertindih, atau simptom serupa (trigram / FTS).
-- Kes model/keluarga sama diberi keutamaan.
create or replace function public.diag_search_past_cases(
  p_car_model_id uuid,
  p_plate_no text,
  p_dtcs text[],
  p_symptoms text,
  p_exclude_case_id uuid default null,
  p_limit integer default 5
)
returns table (
  case_id uuid,
  plate_no text,
  car_model text,
  engine_variant text,
  mileage_km integer,
  dtcs text[],
  symptoms text,
  conditions text,
  system text,
  component text,
  cause text,
  fix_done text,
  comeback boolean,
  closed_at timestamptz,
  same_plate boolean,
  same_model boolean,
  dtc_overlap integer,
  symptom_score real
)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with params as (
    select coalesce((
             select array_agg(distinct upper(regexp_replace(d, '\s', '', 'g')))
             from unnest(coalesce(p_dtcs, '{}'::text[])) d
             where length(regexp_replace(coalesce(d, ''), '\s', '', 'g')) > 0
           ), '{}'::text[]) as dtcs,
           nullif(trim(coalesce(p_symptoms, '')), '') as sym,
           nullif(public.normalize_plate_no(p_plate_no), '') as plate
  ),
  target as (
    select cm.brand, public.diag_model_family(cm.model) as fam
    from public.car_models cm where cm.id = p_car_model_id
  ),
  scored as (
    select c.id, public.normalize_plate_no(jc.plate_no) as plate_no,
           concat_ws(' ', m.brand, m.model, m.variant, case when m.id is null then c.car_desc end) as car_model,
           c.engine_variant, c.mileage_km, c.dtcs, c.symptoms, c.conditions,
           cc.system, cc.component, cc.cause, cc.fix_done, cc.comeback, c.closed_at,
           (params.plate is not null and public.normalize_plate_no(jc.plate_no) = params.plate) as same_plate,
           (c.car_model_id = p_car_model_id
             or (m.brand = (select brand from target)
                 and public.diag_model_family(m.model) = (select fam from target))) as same_model,
           coalesce(cardinality(array(select unnest(c.dtcs) intersect select unnest(params.dtcs))), 0) as dtc_overlap,
           (case when params.sym is null then 0
                 else greatest(
                        extensions.word_similarity(params.sym, coalesce(c.symptoms, '') || ' ' || coalesce(c.conditions, '')),
                        extensions.similarity(params.sym, coalesce(c.symptoms, '')),
                        case when to_tsvector('simple', coalesce(c.symptoms, '') || ' ' || coalesce(c.conditions, ''))
                                  @@ plainto_tsquery('simple', params.sym) then 0.6 else 0 end
                      )
            end)::real as symptom_score
    from public.diag_cases c
    join public.diag_confirmed_causes cc on cc.case_id = c.id and cc.verified_by is not null
    join public.job_cards jc on jc.id = c.job_card_id
    left join public.car_models m on m.id = c.car_model_id
    cross join params
    where c.status = 'selesai'
      and c.id is distinct from p_exclude_case_id
  )
  select s.id, s.plate_no, s.car_model, s.engine_variant, s.mileage_km, s.dtcs, s.symptoms, s.conditions,
         s.system, s.component, s.cause, s.fix_done, s.comeback, s.closed_at,
         s.same_plate, coalesce(s.same_model, false), s.dtc_overlap, s.symptom_score
  from scored s
  where s.same_plate or s.dtc_overlap > 0 or s.symptom_score >= 0.3
  order by (case when s.same_plate then 3 else 0 end)
         + (case when coalesce(s.same_model, false) then 2 else 0 end)
         + s.dtc_overlap * 2
         + s.symptom_score * 3 desc,
         s.closed_at desc
  limit least(greatest(coalesce(p_limit, 5), 1), 10);
$$;

-- 8) Tutup kes (staff/Paan): simpan punca + status menunggu_semakan, satu transaksi ----------
create or replace function public.diag_case_close(
  p_case_id uuid,
  p_profile_id uuid,
  p_cause text,
  p_fix_done text,
  p_system text default null,
  p_component text default null
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_status text;
begin
  if coalesce(trim(p_cause), '') = '' then
    raise exception 'Punca wajib diisi.';
  end if;

  select status into v_status from public.diag_cases where id = p_case_id for update;
  if not found then
    raise exception 'Kes tidak dijumpai.';
  end if;
  if v_status not in ('buka', 'menunggu_ujian') then
    raise exception 'Kes ini berstatus %, tidak boleh ditutup.', v_status;
  end if;

  insert into public.diag_confirmed_causes (case_id, system, component, cause, fix_done, closed_by)
  values (p_case_id, nullif(trim(p_system), ''), nullif(trim(p_component), ''), trim(p_cause),
          nullif(trim(p_fix_done), ''), p_profile_id)
  on conflict (case_id) do update
    set system = excluded.system,
        component = excluded.component,
        cause = excluded.cause,
        fix_done = excluded.fix_done,
        closed_by = excluded.closed_by,
        verified_by = null,
        verified_at = null;

  update public.diag_cases set status = 'menunggu_semakan' where id = p_case_id;
end;
$$;

-- 9) Sahkan punca (admin sahaja): verified + status selesai, satu transaksi ----------------
create or replace function public.diag_case_verify(p_case_id uuid, p_admin_profile_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_status text;
begin
  if not exists (
    select 1 from public.profiles p
    where p.id = p_admin_profile_id and p.role = 'admin' and p.is_active = true
  ) then
    raise exception 'Hanya admin boleh sahkan punca.';
  end if;

  select status into v_status from public.diag_cases where id = p_case_id for update;
  if not found then
    raise exception 'Kes tidak dijumpai.';
  end if;
  if v_status <> 'menunggu_semakan' then
    raise exception 'Hanya kes menunggu_semakan boleh disahkan (status sekarang: %).', v_status;
  end if;

  update public.diag_confirmed_causes
  set verified_by = p_admin_profile_id, verified_at = now()
  where case_id = p_case_id;
  if not found then
    raise exception 'Tiada punca untuk disahkan. Tutup kes dengan punca dulu.';
  end if;

  update public.diag_cases set status = 'selesai' where id = p_case_id;
end;
$$;

-- 10) Buka semula kes (admin sahaja): status menunggu_ujian, pengesahan punca dikosongkan ----
create or replace function public.diag_case_reopen(p_case_id uuid, p_admin_profile_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_status text;
  v_job_status text;
begin
  if not exists (
    select 1 from public.profiles p
    where p.id = p_admin_profile_id and p.role = 'admin' and p.is_active = true
  ) then
    raise exception 'Hanya admin boleh buka semula kes.';
  end if;

  select c.status, jc.status into v_status, v_job_status
  from public.diag_cases c
  join public.job_cards jc on jc.id = c.job_card_id
  where c.id = p_case_id
  for update of c;
  if not found then
    raise exception 'Kes tidak dijumpai.';
  end if;
  if v_status not in ('menunggu_semakan', 'selesai', 'batal') then
    raise exception 'Kes ini masih terbuka (status: %).', v_status;
  end if;
  if v_job_status = 'Collected' then
    raise exception 'Job card kes ini sudah Collected. Buka kes baru pada job card yang terbuka.';
  end if;

  -- Status dulu (supaya guard punca benarkan), kemudian kosongkan pengesahan.
  update public.diag_cases set status = 'menunggu_ujian' where id = p_case_id;
  update public.diag_confirmed_causes
  set verified_by = null, verified_at = null
  where case_id = p_case_id;
end;
$$;

-- 11) Kos API bulan semasa (waktu Malaysia) -----------------------------------------------
create or replace function public.diag_month_cost_usd()
returns numeric
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(sum(m.cost_usd), 0)
  from public.diag_messages m
  where m.created_at >= (date_trunc('month', now() at time zone 'Asia/Kuala_Lumpur') at time zone 'Asia/Kuala_Lumpur');
$$;

-- 12) Kunci sesi: satu mesej diproses pada satu masa untuk setiap akaun Telegram -----------
-- Pulang nilai busy_until (token kunci) jika kunci berjaya diambil, null jika sedang dipegang.
-- Edge function lepaskan kunci dengan syarat busy_until masih sama dengan token ini, supaya
-- kunci orang lain (selepas kunci lama luput) tidak terlepas. Kunci luput sendiri selepas p_seconds.
create or replace function public.diag_session_claim(p_telegram_user_id bigint, p_seconds integer default 180)
returns timestamptz
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_until timestamptz;
begin
  insert into public.diag_telegram_sessions (telegram_user_id)
  values (p_telegram_user_id)
  on conflict (telegram_user_id) do nothing;

  update public.diag_telegram_sessions
  set busy_until = clock_timestamp() + make_interval(secs => greatest(coalesce(p_seconds, 180), 10)),
      updated_at = now()
  where telegram_user_id = p_telegram_user_id
    and (busy_until is null or busy_until < now())
  returning busy_until into v_until;

  return v_until;
end;
$$;

-- RPC di atas hanya untuk edge function (service_role). Bukan untuk app (anon/authenticated).
revoke all on function public.diag_model_family(text) from public, anon, authenticated;
revoke all on function public.diag_engine_cc(text) from public, anon, authenticated;
revoke all on function public.diag_search_reference(uuid, text, text, text, integer) from public, anon, authenticated;
revoke all on function public.diag_search_past_cases(uuid, text, text[], text, uuid, integer) from public, anon, authenticated;
revoke all on function public.diag_case_close(uuid, uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.diag_case_verify(uuid, uuid) from public, anon, authenticated;
revoke all on function public.diag_case_reopen(uuid, uuid) from public, anon, authenticated;
revoke all on function public.diag_month_cost_usd() from public, anon, authenticated;
revoke all on function public.diag_session_claim(bigint, integer) from public, anon, authenticated;

grant execute on function public.diag_model_family(text) to service_role;
grant execute on function public.diag_engine_cc(text) to service_role;
grant execute on function public.diag_search_reference(uuid, text, text, text, integer) to service_role;
grant execute on function public.diag_search_past_cases(uuid, text, text[], text, uuid, integer) to service_role;
grant execute on function public.diag_case_close(uuid, uuid, text, text, text, text) to service_role;
grant execute on function public.diag_case_verify(uuid, uuid) to service_role;
grant execute on function public.diag_case_reopen(uuid, uuid) to service_role;
grant execute on function public.diag_month_cost_usd() to service_role;
grant execute on function public.diag_session_claim(bigint, integer) to service_role;

-- 13) RLS: hidup pada table baru, admin penuh sahaja -------------------------------------
alter table public.diag_telegram_updates enable row level security;
alter table public.diag_telegram_sessions enable row level security;
alter table public.diag_feedback enable row level security;

create policy "diag telegram updates admin all" on public.diag_telegram_updates
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "diag telegram sessions admin all" on public.diag_telegram_sessions
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "diag feedback admin all" on public.diag_feedback
for all to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on table public.diag_telegram_updates from anon;
revoke all on table public.diag_telegram_sessions from anon;
revoke all on table public.diag_feedback from anon;
