-- Read-only check: which staff accounts can open ERP 119.3, and why not.
-- Changes nothing (one temporary helper function, gone when psql exits).
-- Prints no passwords, hashes or tokens.
--
--   docker exec -i supabase-db psql -X -U supabase_admin -d postgres < scripts/diag-erp119-staff.sql

create or replace function pg_temp.j(t text) returns jsonb language plpgsql immutable as $$
begin return t::jsonb; exception when others then return null; end $$;

\echo '== 1. Faol STAFF hisoblari va ERP 119.3 holati'
with staff as (
  select p.id, p.workspace_owner as ws,
         lower(split_part(u.email, '@', 1)) as login,
         p.erp_modules, p.active
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.workspace_owner is not null and p.active
), uk as (
  select workspace_id, pg_temp.j(value) as list
  from public.erp119_kv where key = 'srerp_auth_users_v6'
), old_uk as (
  select workspace_id,
         pg_temp.j(case jsonb_typeof(value) when 'string' then value #>> '{}' else value::text end) as list
  from public.workspace_kv where key = 'srerp_auth_users_v6'
)
select s.login,
       ou.email                                    as owner,
       (w.seeded_at is not null)                   as erp119_seeded,
       (select count(*) from public.erp119_kv k where k.workspace_id = s.ws) as erp119_keys,
       (uk.list is not null)                       as erp119_has_users,
       coalesce((select bool_or(lower(e->>'username') = s.login
                                and coalesce((e->>'active')::boolean, true)
                                and not coalesce((e->>'archived')::boolean, false))
                 from jsonb_array_elements(case when jsonb_typeof(uk.list) = 'array' then uk.list else '[]' end) e), false)
                                                   as in_erp119_list,
       (o.list is not null)                        as old_erp_has_users,
       s.erp_modules                               as old_modules
from staff s
left join auth.users ou on ou.id = s.ws
left join public.erp119_workspace w on w.workspace_id = s.ws
left join uk on uk.workspace_id = s.ws
left join old_uk o on o.workspace_id = s.ws
order by owner, s.login;

\echo '== 2. ERP 119.3 xodimlar ro''yxatidagi loginlar (har workspace, parolsiz)'
select ou.email as owner,
       e->>'username' as erp_login, e->>'role' as role,
       coalesce((e->>'active')::boolean, true) and not coalesce((e->>'archived')::boolean, false) as active,
       (e ? 'access70') as has_access70
from public.erp119_kv k
join auth.users ou on ou.id = k.workspace_id
cross join lateral jsonb_array_elements(case when jsonb_typeof(pg_temp.j(k.value)) = 'array' then pg_temp.j(k.value) else '[]' end) e
where k.key = 'srerp_auth_users_v6'
order by owner, erp_login;
