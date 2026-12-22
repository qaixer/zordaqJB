-- Web UI diagnostik, fasa A1: satu table baru + 3 function untuk edge function diag-web.
-- TIADA table, trigger, policy atau function sedia ada diubah. Bot Telegram (diag-agent) tidak terjejas.
--
-- diag_web_requests = satu baris bagi setiap permintaan yang mengunci kes (analisis AI, penerangan
-- langkah, tutup kes, batal kes) dari Web UI. Kegunaan:
--   1) id dijana oleh browser: hantar semula permintaan yang sama tidak diproses dua kali.
--   2) satu permintaan aktif sahaja bagi setiap kes (index unik separa).
--   3) status disimpan, jadi skrin boleh di-refresh semasa AI masih memproses.
--   4) rekod siapa yang hantar (diag_messages hanya ada telegram_user_id).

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
  busy_until timestamptz not null,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  constraint diag_web_requests_kind_check check (kind in ('analisis', 'terang', 'tutup', 'batal')),
  constraint diag_web_requests_status_check check (status in ('diproses', 'siap', 'gagal')),
  constraint diag_web_requests_finished_pair check ((status = 'diproses') = (finished_at is null))
);

create unique index diag_web_requests_one_active_per_case
  on public.diag_web_requests (case_id) where (status = 'diproses');
create index diag_web_requests_case_created_idx on public.diag_web_requests (case_id, created_at desc);
create index diag_web_requests_profile_idx on public.diag_web_requests (profile_id);
create index diag_web_requests_user_message_idx on public.diag_web_requests (user_message_id);
create index diag_web_requests_reply_message_idx on public.diag_web_requests (reply_message_id);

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
  where case_id = p_case_id and status = 'diproses' and busy_until < clock_timestamp();

  if exists (
    select 1 from public.diag_web_requests where case_id = p_case_id and status = 'diproses'
  ) or exists (
    select 1 from public.diag_telegram_sessions
    where active_case_id = p_case_id and busy_until > clock_timestamp()
  ) then
    return 'sibuk';
  end if;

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
  return true;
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
grant execute on function public.diag_web_request_claim(uuid, uuid, uuid, text, text, integer) to service_role;
grant execute on function public.diag_web_save_result(uuid, uuid, uuid, uuid, text, text, text, text) to service_role;
grant execute on function public.diag_web_request_finish(uuid, text, uuid) to service_role;

-- RLS: admin baca sahaja. Tulis hanya melalui edge function (service_role).
alter table public.diag_web_requests enable row level security;

create policy "diag web requests admin read" on public.diag_web_requests
for select to authenticated using (public.is_admin());

revoke all on table public.diag_web_requests from anon, authenticated;
grant select on table public.diag_web_requests to authenticated;
grant select, insert, update, delete on table public.diag_web_requests to service_role;
