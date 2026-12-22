-- Web UI diagnostik, fasa A1: satu table baru + 9 function untuk edge function diag-web.
-- TIADA table, trigger, policy atau function sedia ada diubah. Bot Telegram (diag-agent) tidak terjejas.
--
-- diag_web_requests = satu baris bagi setiap permintaan yang mengunci kes (analisis AI, penerangan
-- langkah, tutup kes, batal kes) dari Web UI. Kegunaan:
--   1) id dijana oleh browser: hantar semula permintaan yang sama tidak diproses dua kali.
--   2) satu permintaan aktif sahaja bagi setiap kes (index unik separa).
--   3) status disimpan, jadi skrin boleh di-refresh semasa AI masih memproses.
--   4) rekod siapa yang hantar (diag_messages hanya ada telegram_user_id).
-- Tiga jenis lagi ialah rekod sahaja, terus 'siap' dan tidak mengunci kes:
--   'enjin'  = varian enjin yang disahkan oleh orang dalam borang (input = teks varian).
--   'bacaan' = bacaan yang disimpan atau dibetulkan tanpa AI (input = id diag_test_results), supaya
--              skrin tahu bacaan mana yang belum dinilai oleh AI.
--   'lapuk'  = masa rujukan pada kes ini ditarik balik, atau model/enjin ditukar. Jawapan AI sebelum
--              masa ini mungkin menyebut nilai yang tidak lagi sah.

create table public.diag_web_requests (
  id uuid primary key,
  case_id uuid not null references public.diag_cases(id) on delete cascade,
  profile_id uuid references public.profiles(id) on delete set null,
  kind text not null,
  status text not null default 'diproses',
  input text,
  error text,
  user_message_id uuid references public.diag_messages(id) on delete set null,
  reply_message_id uuid references public.diag_messages(id) on delete set null,
  -- Penerangan langkah yang dibuat sebelum model atau enjin kes ditukar: nilainya mungkin untuk kereta lain.
  outdated boolean not null default false,
  busy_until timestamptz not null default now(),
  -- clock_timestamp(): masa sebenar selepas menunggu kunci kes, bukan masa transaksi bermula.
  created_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  constraint diag_web_requests_kind_check check (kind in ('analisis', 'terang', 'tutup', 'batal', 'enjin', 'bacaan', 'lapuk')),
  constraint diag_web_requests_status_check check (status in ('diproses', 'siap', 'gagal')),
  constraint diag_web_requests_finished_pair check ((status = 'diproses') = (finished_at is null))
);

create unique index diag_web_requests_one_active_per_case
  on public.diag_web_requests (case_id) where (status = 'diproses');
create index diag_web_requests_case_created_idx on public.diag_web_requests (case_id, created_at desc);
create index diag_web_requests_profile_idx on public.diag_web_requests (profile_id);
create index diag_web_requests_user_message_idx on public.diag_web_requests (user_message_id);
create index diag_web_requests_reply_message_idx on public.diag_web_requests (reply_message_id);

-- Kes sedang diproses oleh permintaan web lain atau oleh bot Telegram? Panggil selepas baris kes dikunci.
create or replace function public.diag_web_case_busy(p_case_id uuid)
returns boolean
language sql
volatile
security invoker
set search_path = public
as $$
  select exists (
    select 1 from public.diag_web_requests
    where case_id = p_case_id and status = 'diproses' and busy_until > clock_timestamp()
  ) or exists (
    select 1 from public.diag_telegram_sessions
    where active_case_id = p_case_id and busy_until > clock_timestamp()
  );
$$;

-- Langkah yang rujukannya tidak lagi boleh dipercayai untuk kes ini:
--   * rujukan dinyahaktif, belum disahkan, atau disahkan semula SELEPAS langkah disimpan (nilai mungkin
--     sudah dibetulkan, sedangkan langkah menyimpan salinan nilai lama), ATAU
--   * rujukan bukan untuk model dan saiz enjin kes sekarang (padanan sama seperti diag_search_reference).
create or replace function public.diag_web_stale_steps(p_case_id uuid)
returns setof uuid
language sql
stable
security invoker
set search_path = public
as $$
  select s.id
  from public.diag_steps s
  join public.diag_cases c on c.id = s.case_id
  join public.diag_reference_data r on r.id = s.reference_id
  left join public.car_models cm on cm.id = c.car_model_id
  left join public.car_models rm on rm.id = r.car_model_id
  cross join lateral (
    select coalesce(public.diag_engine_cc(c.engine_variant), public.diag_engine_cc(cm.variant)) as case_cc,
           coalesce(public.diag_engine_cc(r.engine_variant), public.diag_engine_cc(rm.variant)) as ref_cc
  ) cc
  where s.case_id = p_case_id
    and not coalesce(
      r.is_active and r.verified_by is not null and r.verified_at <= s.created_at
      and (cc.ref_cc is null or cc.ref_cc = cc.case_cc)
      and (rm.id = cm.id
           or (cc.ref_cc is not null and rm.brand = cm.brand
               and public.diag_model_family(rm.model) = public.diag_model_family(cm.model))),
      false);
$$;

-- Rekod bahawa jawapan dan penerangan AI setakat ini mungkin menyebut nilai yang tidak lagi sah.
create or replace function public.diag_web_mark_outdated(p_case_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  update public.diag_web_requests set outdated = true where case_id = p_case_id and kind = 'terang';
  insert into public.diag_web_requests (id, case_id, kind, status, finished_at)
  values (gen_random_uuid(), p_case_id, 'lapuk', 'siap', clock_timestamp());
end;
$$;

-- Buang nilai jangkaan langkah di atas supaya AI dan skrin tidak menggunakannya, dan tandakan penerangan
-- kes sebagai lapuk (penerangan mungkin menyalin nilai itu). Kes yang sudah ditutup tidak disentuh.
create or replace function public.diag_web_drop_stale_steps(p_case_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.diag_cases where id = p_case_id and status in ('buka', 'menunggu_ujian')
  ) then
    return;
  end if;
  update public.diag_steps
  set expected = null, reference_id = null,
      -- Pada teks langkah sendiri, kerana skrin dan konteks AI kedua-duanya membaca teks ini.
      test = test || ' [Rujukan ditarik balik: abaikan nilai dalam langkah ini, semak manual.]'
  where id in (select public.diag_web_stale_steps(p_case_id));
  if found then
    perform public.diag_web_mark_outdated(p_case_id);
  end if;
end;
$$;

-- Ambil kunci kes untuk satu permintaan web.
-- Pulang: 'ok' (kunci diambil), 'ulangan' (id ini sudah pernah diterima untuk kes, orang dan jenis yang sama),
--         'sibuk' (permintaan lain, atau bot Telegram, sedang memproses kes ini).
create or replace function public.diag_web_request_claim(
  p_id uuid,
  p_case_id uuid,
  p_profile_id uuid,
  p_kind text,
  p_input text default null,
  p_seconds integer default 200
)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_old public.diag_web_requests%rowtype;
begin
  -- Kunci baris kes: dua permintaan serentak untuk kes yang sama diproses satu per satu di sini.
  perform 1 from public.diag_cases where id = p_case_id for update;
  if not found then
    raise exception 'Kes tidak dijumpai.';
  end if;

  select * into v_old from public.diag_web_requests where id = p_id;
  if found then
    if v_old.case_id = p_case_id and v_old.kind = p_kind and v_old.profile_id is not distinct from p_profile_id then
      return 'ulangan';
    end if;
    raise exception 'ID permintaan ini sudah digunakan.';
  end if;

  -- Permintaan yang terhenti separuh jalan (kunci sudah luput) dikira gagal.
  update public.diag_web_requests
  set status = 'gagal', error = 'Proses terhenti sebelum siap.', finished_at = now()
  where case_id = p_case_id and status = 'diproses' and busy_until <= clock_timestamp();

  if public.diag_web_case_busy(p_case_id) then
    return 'sibuk';
  end if;

  -- Sebelum baris baru dimasukkan, supaya penerangan yang baru diminta tidak turut ditandakan lapuk.
  perform public.diag_web_drop_stale_steps(p_case_id);
  insert into public.diag_web_requests (id, case_id, profile_id, kind, input, busy_until)
  values (p_id, p_case_id, p_profile_id, p_kind, p_input,
          clock_timestamp() + make_interval(secs => greatest(coalesce(p_seconds, 200), 10)));
  return 'ok';
end;
$$;

-- Simpan satu keputusan ujian dari borang (tanpa AI) dan tanda langkah sebagai dibuat, secara atomik.
-- p_id dijana oleh browser: hantar semula tidak menghasilkan baris kedua (pulang false).
create or replace function public.diag_web_save_result(
  p_id uuid,
  p_case_id uuid,
  p_step_id uuid,
  p_profile_id uuid,
  p_value text,
  p_unit text,
  p_flag text,
  p_note text
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_status text;
begin
  select status into v_status from public.diag_cases where id = p_case_id for update;
  if not found then
    raise exception 'Kes tidak dijumpai.';
  end if;

  if exists (select 1 from public.diag_test_results where id = p_id) then
    if exists (
      select 1 from public.diag_test_results
      where id = p_id and case_id = p_case_id and entered_by is not distinct from p_profile_id
    ) then
      return false;
    end if;
    raise exception 'ID keputusan ini sudah digunakan.';
  end if;

  if v_status not in ('buka', 'menunggu_ujian') then
    raise exception 'Kes ini berstatus %, keputusan tidak boleh ditambah.', v_status;
  end if;
  if coalesce(trim(p_value), '') = '' then
    raise exception 'Nilai atau pemerhatian wajib diisi.';
  end if;

  insert into public.diag_test_results (id, case_id, step_id, value, unit, flag, note, entered_by)
  values (p_id, p_case_id, p_step_id, trim(p_value), nullif(trim(p_unit), ''),
          coalesce(p_flag, 'tak_pasti'), nullif(trim(p_note), ''), p_profile_id);

  if p_step_id is not null then
    update public.diag_steps set status = 'dibuat' where id = p_step_id and case_id = p_case_id;
  end if;
  insert into public.diag_web_requests (id, case_id, profile_id, kind, status, input, finished_at)
  values (gen_random_uuid(), p_case_id, p_profile_id, 'bacaan', 'siap', p_id::text, clock_timestamp());
  return true;
end;
$$;

-- Betulkan satu keputusan ujian. Hanya medan yang ada dalam p_patch (value, unit, flag, note) berubah.
-- Pulang: 'ok', 'sibuk', 'status' (kes bukan lagi terbuka).
create or replace function public.diag_web_edit_result(p_id uuid, p_profile_id uuid, p_patch jsonb)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_case_id uuid;
  v_status text;
begin
  select case_id into v_case_id from public.diag_test_results where id = p_id;
  select status into v_status from public.diag_cases where id = v_case_id for update;
  if not found then
    raise exception 'Keputusan tidak dijumpai.';
  end if;
  if v_status not in ('buka', 'menunggu_ujian') then return 'status'; end if;
  if public.diag_web_case_busy(v_case_id) then return 'sibuk'; end if;

  update public.diag_test_results
  set value = case when p_patch ? 'value' then p_patch->>'value' else value end,
      unit = case when p_patch ? 'unit' then p_patch->>'unit' else unit end,
      flag = case when p_patch ? 'flag' then p_patch->>'flag' else flag end,
      note = case when p_patch ? 'note' then p_patch->>'note' else note end
  where id = p_id;
  insert into public.diag_web_requests (id, case_id, profile_id, kind, status, input, finished_at)
  values (gen_random_uuid(), v_case_id, p_profile_id, 'bacaan', 'siap', p_id::text, clock_timestamp());
  return 'ok';
end;
$$;

-- Simpan maklumat kes dari borang. Hanya medan yang ada dalam p_patch berubah.
-- Semakan kunci, pembuangan rujukan lama dan simpanan berlaku dalam satu transaksi, supaya analisis
-- tidak boleh bermula di tengah pertukaran model atau enjin.
-- Pulang: 'ok', 'sibuk', 'status' (kes bukan lagi terbuka).
create or replace function public.diag_web_case_update(p_case_id uuid, p_profile_id uuid, p_patch jsonb)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_old public.diag_cases%rowtype;
  v_new public.diag_cases%rowtype;
  v_old_cc text;
  v_new_cc text;
begin
  select * into v_old from public.diag_cases where id = p_case_id for update;
  if not found then
    raise exception 'Kes tidak dijumpai.';
  end if;
  if v_old.status not in ('buka', 'menunggu_ujian') then return 'status'; end if;
  if public.diag_web_case_busy(p_case_id) then return 'sibuk'; end if;

  v_new := v_old;
  if p_patch ? 'car_model_id' then v_new.car_model_id := (p_patch->>'car_model_id')::uuid; end if;
  if v_new.car_model_id is distinct from v_old.car_model_id then
    -- Model dikosongkan: guna semula teks kereta pada rekod kenderaan.
    v_new.car_desc := coalesce(
      (select concat_ws(' ', brand, model, variant) from public.car_models where id = v_new.car_model_id),
      (select car_model from public.vehicles where plate_no = v_old.plate_no));
  end if;
  if p_patch ? 'engine_variant' then
    v_new.engine_variant := nullif(trim(p_patch->>'engine_variant'), '');
  elsif v_old.car_model_id is not null and v_new.car_model_id is distinct from v_old.car_model_id then
    v_new.engine_variant := null;  -- model lain: enjin mesti disahkan semula
  end if;
  if p_patch ? 'mileage_km' then v_new.mileage_km := (p_patch->>'mileage_km')::integer; end if;
  if p_patch ? 'symptoms' then v_new.symptoms := p_patch->>'symptoms'; end if;
  if p_patch ? 'conditions' then v_new.conditions := p_patch->>'conditions'; end if;
  if p_patch ? 'dtcs' then
    v_new.dtcs := array(select jsonb_array_elements_text(p_patch->'dtcs'));
  end if;

  -- Saiz enjin yang diguna oleh diag_search_reference (varian kes, jika tiada: varian car_models).
  -- Teks enjin yang ditulis lain tetapi saiznya sama tidak membuang rujukan.
  v_old_cc := coalesce(public.diag_engine_cc(v_old.engine_variant),
    (select public.diag_engine_cc(variant) from public.car_models where id = v_old.car_model_id));
  v_new_cc := coalesce(public.diag_engine_cc(v_new.engine_variant),
    (select public.diag_engine_cc(variant) from public.car_models where id = v_new.car_model_id));
  -- Mengisi model atau saiz buat kali pertama bukan pertukaran: rujukan yang masih sepadan dikekalkan,
  -- dan yang tidak sepadan dibuang oleh diag_web_drop_stale_steps di bawah.
  if (v_old.car_model_id is not null and v_new.car_model_id is distinct from v_old.car_model_id)
     or (v_old_cc is not null and v_new_cc is distinct from v_old_cc) then
    -- Teks langkah juga boleh mengandungi nilai untuk kereta lama, walaupun tanpa rujukan.
    update public.diag_steps
    set expected = null, reference_id = null,
        test = test || ' [Dibuat sebelum model atau enjin ditukar: abaikan nilai dalam langkah ini.]'
    where case_id = p_case_id and test not like '%[Dibuat sebelum model atau enjin ditukar:%';
    perform public.diag_web_mark_outdated(p_case_id);
  end if;

  update public.diag_cases
  set car_model_id = v_new.car_model_id, car_desc = v_new.car_desc, engine_variant = v_new.engine_variant, mileage_km = v_new.mileage_km,
      symptoms = v_new.symptoms, conditions = v_new.conditions, dtcs = v_new.dtcs
  where id = p_case_id;
  -- AI atau bot mungkin sudah menukar enjin kes tanpa membuang rujukan lama.
  perform public.diag_web_drop_stale_steps(p_case_id);

  if p_patch ? 'engine_variant' and v_new.engine_variant is not null then
    insert into public.diag_web_requests (id, case_id, profile_id, kind, status, input, finished_at)
    values (gen_random_uuid(), p_case_id, p_profile_id, 'enjin', 'siap', v_new.engine_variant, clock_timestamp());
  end if;
  return 'ok';
end;
$$;

-- Tamatkan permintaan. Hanya permintaan yang masih 'diproses' diubah, supaya kerja lama yang
-- lambat siap tidak menimpa keputusan 'gagal' yang sudah direkod. Pulang true jika diubah.
create or replace function public.diag_web_request_finish(
  p_id uuid,
  p_error text default null,
  p_reply_message_id uuid default null
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  update public.diag_web_requests
  set status = case when p_error is null then 'siap' else 'gagal' end,
      error = p_error,
      reply_message_id = p_reply_message_id,
      finished_at = now()
  where id = p_id and status = 'diproses';
  return found;
end;
$$;

-- Function di atas hanya untuk edge function diag-web (service_role).
revoke all on function public.diag_web_request_claim(uuid, uuid, uuid, text, text, integer) from public, anon, authenticated;
revoke all on function public.diag_web_save_result(uuid, uuid, uuid, uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.diag_web_request_finish(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.diag_web_case_busy(uuid) from public, anon, authenticated;
revoke all on function public.diag_web_mark_outdated(uuid) from public, anon, authenticated;
revoke all on function public.diag_web_stale_steps(uuid) from public, anon, authenticated;
revoke all on function public.diag_web_drop_stale_steps(uuid) from public, anon, authenticated;
revoke all on function public.diag_web_edit_result(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.diag_web_case_update(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.diag_web_request_claim(uuid, uuid, uuid, text, text, integer) to service_role;
grant execute on function public.diag_web_save_result(uuid, uuid, uuid, uuid, text, text, text, text) to service_role;
grant execute on function public.diag_web_request_finish(uuid, text, uuid) to service_role;
grant execute on function public.diag_web_case_busy(uuid) to service_role;
grant execute on function public.diag_web_mark_outdated(uuid) to service_role;
grant execute on function public.diag_web_stale_steps(uuid) to service_role;
grant execute on function public.diag_web_drop_stale_steps(uuid) to service_role;
grant execute on function public.diag_web_edit_result(uuid, uuid, jsonb) to service_role;
grant execute on function public.diag_web_case_update(uuid, uuid, jsonb) to service_role;

-- RLS: admin baca sahaja. Tulis hanya melalui edge function (service_role).
alter table public.diag_web_requests enable row level security;

create policy "diag web requests admin read" on public.diag_web_requests
for select to authenticated using (public.is_admin());

revoke all on table public.diag_web_requests from anon, authenticated;
grant select on table public.diag_web_requests to authenticated;
grant select, insert, update, delete on table public.diag_web_requests to service_role;
