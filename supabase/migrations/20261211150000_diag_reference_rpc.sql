-- Pembantu Diagnostik AI: simpan & sahkan diag_reference_data secara atomik.
-- Elak dua admin edit/sahkan baris yang sama serentak: update hanya berlaku jika isi baris
-- di database masih sama dengan isi yang admin nampak (compare-and-set dalam satu UPDATE).
-- Baru sahaja (prefix diag_). Tiada ubah table, trigger, policy atau function sedia ada.
-- Kedua-dua function SECURITY INVOKER: RLS "diag reference admin all" (is_admin()) masih terpakai.

-- Adakah isi baris sama dengan jsonb expected? (8 kolum isi, sama dengan trigger
-- diag_reference_unverify_on_edit). Nilai null dibanding dengan IS NOT DISTINCT FROM.
create or replace function public.diag_reference_content_matches(r public.diag_reference_data, expected jsonb)
returns boolean
language sql
stable
set search_path = public
as $$
  select r.car_model_id is not distinct from nullif(expected->>'car_model_id', '')::uuid
     and r.engine_variant is not distinct from (expected->>'engine_variant')
     and r.category is not distinct from (expected->>'category')
     and r.item is not distinct from (expected->>'item')
     and r.value is not distinct from (expected->>'value')
     and r.unit is not distinct from (expected->>'unit')
     and r.condition is not distinct from (expected->>'condition')
     and r.source is not distinct from (expected->>'source');
$$;

-- Edit isi. p_expected = isi yang admin nampak semasa borang dibuka; p_new = isi baru.
-- Jika baris telah berubah atau tiada: ralat DIAG_REFERENCE_CHANGED (tiada apa disimpan).
-- Tidak sentuh verified_by/verified_at; trigger sedia ada kosongkan pengesahan jika isi berubah.
create or replace function public.diag_reference_save(p_id uuid, p_expected jsonb, p_new jsonb)
returns public.diag_reference_data
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_keys text[] := array['car_model_id', 'engine_variant', 'category', 'item', 'value', 'unit', 'condition', 'source'];
  v_row public.diag_reference_data;
begin
  if not public.is_admin() then
    raise exception 'Admin only.' using errcode = '42501';
  end if;
  if p_expected is null or not (p_expected ?& v_keys) or p_new is null or not (p_new ?& v_keys) then
    raise exception 'Expected and new content must include all content fields.' using errcode = '22023';
  end if;

  update public.diag_reference_data r
  set car_model_id = nullif(p_new->>'car_model_id', '')::uuid,
      engine_variant = p_new->>'engine_variant',
      category = p_new->>'category',
      item = p_new->>'item',
      value = p_new->>'value',
      unit = p_new->>'unit',
      condition = p_new->>'condition',
      source = p_new->>'source'
  where r.id = p_id
    and public.diag_reference_content_matches(r, p_expected)
  returning r.* into v_row;

  if not found then
    raise exception 'DIAG_REFERENCE_CHANGED' using errcode = 'P0001';
  end if;
  return v_row;
end;
$$;

-- Sahkan. Hanya set verified_by = admin semasa (auth.uid()) dan verified_at = now(),
-- dan hanya jika baris aktif, belum disahkan, dan isi masih sama dengan yang admin nampak.
create or replace function public.diag_reference_verify(p_id uuid, p_expected jsonb)
returns public.diag_reference_data
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_keys text[] := array['car_model_id', 'engine_variant', 'category', 'item', 'value', 'unit', 'condition', 'source'];
  v_row public.diag_reference_data;
begin
  if not public.is_admin() then
    raise exception 'Admin only.' using errcode = '42501';
  end if;
  if p_expected is null or not (p_expected ?& v_keys) then
    raise exception 'Expected content must include all content fields.' using errcode = '22023';
  end if;

  update public.diag_reference_data r
  set verified_by = auth.uid(),
      verified_at = now()
  where r.id = p_id
    and r.is_active = true
    and r.verified_by is null
    and public.diag_reference_content_matches(r, p_expected)
  returning r.* into v_row;

  if not found then
    raise exception 'DIAG_REFERENCE_CHANGED' using errcode = 'P0001';
  end if;
  return v_row;
end;
$$;

revoke all on function public.diag_reference_content_matches(public.diag_reference_data, jsonb) from public, anon;
revoke all on function public.diag_reference_save(uuid, jsonb, jsonb) from public, anon;
revoke all on function public.diag_reference_verify(uuid, jsonb) from public, anon;
grant execute on function public.diag_reference_content_matches(public.diag_reference_data, jsonb) to authenticated;
grant execute on function public.diag_reference_save(uuid, jsonb, jsonb) to authenticated;
grant execute on function public.diag_reference_verify(uuid, jsonb) to authenticated;
