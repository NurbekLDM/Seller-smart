-- ERP 119.3: the interface language is a device setting (erp119/sync.js
-- DEVICE_PREFERENCE) and no longer synced. Removes the copies the old code
-- stored in erp119_kv (srerp_interface_language_v23 = "ru" in a few
-- workspaces). Business data is not touched; the deleted values go to
-- erp119_kv_history by the existing trigger.
--
-- Run AFTER deploying the code that ignores the key:
--   docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 < scripts/cleanup-erp119-language.sql

begin;

select workspace_id, key, value, revision
from public.erp119_kv
where key ~ '^srerp_interface_language_v[0-9]+$'
order by workspace_id;

delete from public.erp119_kv
where key ~ '^srerp_interface_language_v[0-9]+$';

delete from public.erp119_head
where key ~ '^srerp_interface_language_v[0-9]+$';

-- Must be 0.
select count(*) as left_over
from public.erp119_kv
where key ~ '^srerp_interface_language_v[0-9]+$';

commit;
