-- Job card: simpan nama & no WhatsApp pelanggan sebagai field sendiri (sebelum ni masuk dalam notes).

alter table public.job_cards
  add column if not exists customer_name text,
  add column if not exists customer_phone text;

-- Backfill job card lama yang dipindah dari appointment (format notes: "Customer: X\nPhone: Y").
update public.job_cards
set customer_name = nullif(trim(substring(notes from 'Customer: ([^\n]+)')), ''),
    customer_phone = nullif(trim(substring(notes from 'Phone: ([^\n]+)')), '')
where customer_name is null
  and customer_phone is null
  and notes ~ '(Customer|Phone): ';

-- Kes no telefon ditaip dalam nama, cth "Taufik 0136846519" -> nama "Taufik", phone "0136846519".
update public.job_cards
set customer_phone = substring(customer_name from '(\+?[0-9][0-9 -]{8,})\s*$'),
    customer_name = nullif(trim(regexp_replace(customer_name, '\s*\+?[0-9][0-9 -]{8,}\s*$', '')), '')
where customer_phone is null
  and customer_name ~ '\+?[0-9][0-9 -]{8,}\s*$';

-- Buang baris Customer/Phone dari notes supaya tak duplicate.
update public.job_cards
set notes = nullif(trim(both E'\n ' from regexp_replace(notes, '(^|\n)(Customer|Phone): [^\n]*', '', 'g')), '')
where notes ~ '(Customer|Phone): ';

-- Transfer appointment -> job card: salin nama & telefon ke column baru.
create or replace function public.move_appointment_to_job_card(p_appointment_id uuid, p_assigned_staff uuid default null)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  appointment_row public.appointments%rowtype;
  normalized_plate text;
  job_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  select * into appointment_row
  from public.appointments
  where id = p_appointment_id
  for update;

  if not found then
    raise exception 'Appointment could not be found.';
  end if;

  if appointment_row.appointment_date <> (now() at time zone 'Asia/Kuala_Lumpur')::date then
    raise exception 'Only today''s appointments can be moved to a Job Card.';
  end if;

  normalized_plate := public.normalize_plate_no(appointment_row.plate_no);
  if normalized_plate = '' then
    raise exception 'A registration number is required.';
  end if;

  insert into public.vehicles (plate_no, car_model)
  values (normalized_plate, coalesce(appointment_row.car_model, ''))
  on conflict (plate_no) do update set car_model = excluded.car_model;

  insert into public.job_cards (
    plate_no,
    customer_complaint,
    check_in_date,
    status,
    customer_name,
    customer_phone,
    assigned_staff,
    created_by
  ) values (
    normalized_plate,
    appointment_row.job_description,
    appointment_row.appointment_date,
    'Baru',
    nullif(trim(coalesce(appointment_row.customer_name, '')), ''),
    nullif(trim(coalesce(appointment_row.customer_phone, '')), ''),
    case
      when p_assigned_staff is null or p_assigned_staff = auth.uid() or public.is_admin()
        then coalesce(p_assigned_staff, auth.uid())
      else auth.uid()
    end,
    auth.uid()
  ) returning id into job_id;

  insert into public.job_items (job_id, description, is_done)
  values (job_id, appointment_row.job_description, false);

  delete from public.appointments where id = appointment_row.id;

  return job_id;
end;
$function$;
