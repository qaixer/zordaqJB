-- Benarkan admin padam model dari page "Car Model" walaupun ada kereta yang guna model tu.
-- Masalah: padam car_models -> FK "on delete set null" kosongkan vehicles.car_model_id ->
-- trigger audit cuba simpan old_car_model_id = id yang sedang dipadam -> FK audit gagal, padam ditolak.
-- Pembetulan: kalau model lama dah tiada dalam car_models, audit simpan NULL untuk id lama.
-- Kereta tu kembali "Belum ditetapkan" dan satu baris audit direkod (siapa padam, bila).
-- Kesan payroll: tiada.
create or replace function public.vehicles_car_model_audit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_old uuid;
begin
  if tg_op = 'INSERT' then
    if new.car_model_id is null then
      return null;
    end if;
    insert into public.vehicle_model_audit (plate_no, old_car_model_id, new_car_model_id, changed_by)
    values (new.plate_no, null, new.car_model_id, auth.uid());
  elsif new.car_model_id is distinct from old.car_model_id then
    select id into v_old from public.car_models where id = old.car_model_id;
    insert into public.vehicle_model_audit (plate_no, old_car_model_id, new_car_model_id, changed_by)
    values (new.plate_no, v_old, new.car_model_id, auth.uid());
  end if;
  return null;
end;
$function$;

revoke all on function public.vehicles_car_model_audit() from public, anon, authenticated;
