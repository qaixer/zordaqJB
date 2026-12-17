-- Auto-ABSENT setiap hari kerja jam 20:00 waktu Malaysia.
-- pg_cron guna UTC: 12:00 UTC = 20:00 MYT, tarikh yang SAMA. Isnin–Sabtu sahaja ('1-6');
-- cuti umum (payroll_public_holidays verified) dilangkau dalam fungsi.
-- SENGAJA di luar supabase/migrations supaya `supabase db push` TIDAK mengaktifkan cron.
-- Jalankan sendiri di SQL Editor SELEPAS migration 20261217120000_attendance_absences.sql
-- di-apply DAN PR payroll yang potong ABSENT merge (notifikasi berbunyi "gaji tidak dibayar").
-- cron.schedule() dengan nama sama menggantikan job sedia ada, jadi selamat dijalankan semula.
-- Nyahaktif: select cron.unschedule('attendance-auto-absent');
create extension if not exists pg_cron;

select cron.schedule(
  'attendance-auto-absent',
  '0 12 * * 1-6',
  $$select public.mark_unrecorded_absences()$$
);
