-- Invited staff finish their account by setting their own name/nickname.
-- profiles UPDATE is admin-only under RLS, so expose a narrow function that
-- touches only these two columns of the caller's own row.
create or replace function public.complete_own_profile(p_full_name text, p_nickname text)
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  result public.profiles;
begin
  if auth.uid() is null then
    raise exception 'Not signed in.';
  end if;
  if coalesce(trim(p_full_name), '') = '' or coalesce(trim(p_nickname), '') = '' then
    raise exception 'Full name and nickname are required.';
  end if;

  update public.profiles
     set full_name = trim(p_full_name),
         nickname = trim(p_nickname)
   where id = auth.uid()
  returning * into result;

  if result.id is null then
    raise exception 'Profile not found.';
  end if;
  return result;
end;
$$;

revoke all on function public.complete_own_profile(text, text) from public, anon;
grant execute on function public.complete_own_profile(text, text) to authenticated;
