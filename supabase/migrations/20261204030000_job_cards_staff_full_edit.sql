-- Job card terbuka untuk semua staff edit (kerja berpasukan).
-- Staff kini boleh ubah no plat, complaint, tarikh check-in dan assigned staff.
-- Hanya created_by / created_at dikunci (rekod sistem) — semua perubahan lain tetap direkod dalam job_card_audit_log.

create or replace function public.prevent_staff_job_card_edit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not public.is_admin() and (
    new.created_by is distinct from old.created_by or
    new.created_at is distinct from old.created_at
  ) then
    raise exception 'Created by / created at tidak boleh diubah.';
  end if;
  return new;
end;
$function$;
