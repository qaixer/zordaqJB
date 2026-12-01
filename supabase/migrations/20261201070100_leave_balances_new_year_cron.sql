-- Create next year's AL/MC leave_balances rows automatically on 1 January.
-- pg_cron runs in UTC: 16:05 UTC on 31 Dec = 00:05 on 1 Jan in Malaysia (UTC+8).
-- ensure_leave_balances() is idempotent, so re-running (or the app's page-open
-- fallback running first) is harmless. cron.schedule() with the same job name
-- replaces the existing job, so this migration is safe to re-run too.
create extension if not exists pg_cron;

select cron.schedule(
  'leave-balances-new-year',
  '5 16 31 12 *',
  $$select public.ensure_leave_balances(extract(year from (now() at time zone 'Asia/Kuala_Lumpur'))::integer)$$
);
