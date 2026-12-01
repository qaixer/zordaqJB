-- Remove job card / job item policies that are fully covered by the broader
-- "authenticated" policies (permissive policies are OR-ed, so these add nothing):
--   job_cards: "job cards authenticated update" already allows any signed-in user.
--   job_items: "job items authenticated manage" already allows any signed-in user
--              on any existing job card.
drop policy if exists "job cards assigned staff update" on public.job_cards;
drop policy if exists "job items assigned staff manage" on public.job_items;
drop policy if exists "job items creator manage" on public.job_items;

-- record_job_card_audit() is a trigger function; nobody should call it directly.
-- EXECUTE was granted to PUBLIC (which anon inherits), so revoke from both.
-- authenticated and service_role keep their explicit grants; triggers still fire.
revoke execute on function public.record_job_card_audit() from public, anon;
