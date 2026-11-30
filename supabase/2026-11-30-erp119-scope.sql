-- Migration 2026-11-30 — ERP 119.3: employees see only their scope (TASK-08),
-- on top of 2026-11-28-erp119-team.sql.
--
-- Before: every active member of a workspace could SELECT every erp119_kv
-- row, so an employee's device (and anyone with the employee's session)
-- received the whole workspace — all warehouses, all sales, Uzum reports,
-- the employee list with password hashes — and the ERP only hid it in the
-- browser.
--
-- Now:
--   * erp119_kv is readable by the workspace OWNER only.
--   * Employees read and write through the app server (server/kv119.mjs),
--     which runs the ERP's own access rules (server/scope119.mjs) for the
--     employee asking: it returns only their records and merges what they
--     write back into the full value.
--   * erp119_put() refuses employees; the server writes for them with
--     erp119_put_staff() (service role only), after checking the account.
--   * erp119_head (key + revision, no values) stays readable by members, for
--     the "changed on another device" notice.
--
-- Re-runnable. Run as supabase_admin (see deploy/SERVER.md).

-- ------------------------------------------------------------ reading -----

drop policy if exists erp119_kv_select on public.erp119_kv;
create policy erp119_kv_select on public.erp119_kv
  for select to authenticated
  using (workspace_id = public.workspace_of()
         and public.is_active_user()
         and public.is_workspace_owner());

-- ------------------------------------------------------------ writing -----

/* The write itself (previously the body of erp119_put): who is writing is
   given by the caller, which has checked it. Not callable by clients. */
create or replace function public.erp119_put_as(p_ws uuid, p_user uuid, p_owner boolean,
                                                p_entries jsonb, p_device text, p_epoch bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  ws uuid := p_ws;
  me uuid := p_user;
  is_owner boolean := coalesce(p_owner, false);
  cur_epoch bigint;
  entry jsonb;
  k text;
  v text;
  base bigint;
  cur_rev bigint;
  cur_val text;
  new_rev bigint;
  results jsonb := '[]'::jsonb;
  dev text := left(coalesce(p_device, ''), 64);
begin
  if ws is null or me is null then
    raise exception 'erp119: account is not active' using errcode = '42501';
  end if;
  if jsonb_typeof(p_entries) is distinct from 'array' then
    raise exception 'erp119: entries must be an array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_entries) > 500 then
    raise exception 'erp119: too many entries' using errcode = '22023';
  end if;

  insert into public.erp119_workspace (workspace_id) values (ws)
  on conflict (workspace_id) do nothing;

  -- A device that loaded the workspace before a restore must not write its
  -- old data into the restored one. Shared lock: a restore waits for us.
  select epoch into cur_epoch from public.erp119_workspace
  where workspace_id = ws for share;
  if p_epoch is not null and p_epoch is distinct from cur_epoch then
    raise exception 'erp119: workspace was restored (epoch %)', cur_epoch using errcode = 'P0001', hint = 'erp119-epoch';
  end if;

  for entry in select * from jsonb_array_elements(p_entries) loop
    k := entry ->> 'key';
    if k is null or char_length(k) < 1 or char_length(k) > 1000 then
      raise exception 'erp119: bad key' using errcode = '22023';
    end if;
    v := case when entry ? 'value' and jsonb_typeof(entry -> 'value') = 'string'
              then entry ->> 'value' end;
    base := case when jsonb_typeof(entry -> 'base') = 'number'
                 then (entry ->> 'base')::bigint end;

    -- Staff never write the owner's Uzum Analytics state, the employee
    -- list or the field permissions: only the owner manages people.
    if not is_owner and k in ('srerp_analytics_parent_state', 'srerp_auth_users_v6',
                              'srerp_warehouse_field_access_v66') then
      results := results || jsonb_build_array(jsonb_build_object(
        'key', k, 'status', 'forbidden'));
      continue;
    end if;

    select revision, value into cur_rev, cur_val
    from public.erp119_kv
    where workspace_id = ws and key = k
    for update;

    if base is distinct from cur_rev then
      results := results || jsonb_build_array(jsonb_build_object(
        'key', k, 'status', 'conflict', 'revision', cur_rev, 'value', cur_val));
      continue;
    end if;

    if not is_owner and k = 'srerp_employee_audit_v70'
       and not public.erp119_audit_appended(cur_val, v) then
      results := results || jsonb_build_array(jsonb_build_object(
        'key', k, 'status', 'forbidden'));
      continue;
    end if;

    if v is null then
      if cur_rev is not null then
        delete from public.erp119_kv where workspace_id = ws and key = k;
        new_rev := nextval('public.erp119_revision_seq');
        insert into public.erp119_head (workspace_id, key, revision, deleted, updated_by, device)
        values (ws, k, new_rev, true, me, dev)
        on conflict (workspace_id, key) do update
          set revision = excluded.revision, deleted = true, updated_at = now(),
              updated_by = excluded.updated_by, device = excluded.device;
      end if;
      results := results || jsonb_build_array(jsonb_build_object(
        'key', k, 'status', 'ok', 'revision', null));
      continue;
    end if;

    if cur_val is not distinct from v then
      results := results || jsonb_build_array(jsonb_build_object(
        'key', k, 'status', 'ok', 'revision', cur_rev));
      continue;
    end if;

    new_rev := nextval('public.erp119_revision_seq');
    insert into public.erp119_kv (workspace_id, key, value, revision, updated_by, device)
    values (ws, k, v, new_rev, me, dev)
    on conflict (workspace_id, key) do update
      set value = excluded.value, revision = excluded.revision, updated_at = now(),
          updated_by = excluded.updated_by, device = excluded.device;
    insert into public.erp119_head (workspace_id, key, revision, deleted, updated_by, device)
    values (ws, k, new_rev, false, me, dev)
    on conflict (workspace_id, key) do update
      set revision = excluded.revision, deleted = false, updated_at = now(),
          updated_by = excluded.updated_by, device = excluded.device;

    results := results || jsonb_build_array(jsonb_build_object(
      'key', k, 'status', 'ok', 'revision', new_rev));
  end loop;

  return results;
end;
$$;
revoke all on function public.erp119_put_as(uuid, uuid, boolean, jsonb, text, bigint) from public, anon, authenticated;

-- The owner's devices: as before.
create or replace function public.erp119_put(p_entries jsonb, p_device text default null, p_epoch bigint default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.workspace_of() is null or auth.uid() is null or not public.erp119_access() then
    raise exception 'erp119: account is not active' using errcode = '42501';
  end if;
  if not public.is_workspace_owner() then
    raise exception 'erp119: employees write through the app server' using errcode = '42501', hint = 'erp119-staff';
  end if;
  return public.erp119_put_as(public.workspace_of(), auth.uid(), true, p_entries, p_device, p_epoch);
end;
$$;
revoke all on function public.erp119_put(jsonb, text, bigint) from public, anon;
grant execute on function public.erp119_put(jsonb, text, bigint) to authenticated;

-- Employees, through the app server (service role), after it has applied
-- the ERP's access rules to what they wrote.
create or replace function public.erp119_put_staff(p_ws uuid, p_user uuid, p_entries jsonb,
                                                   p_device text default null, p_epoch bigint default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.profiles p
    join public.profiles o on o.id = p.workspace_owner
    where p.id = p_user and p.workspace_owner = p_ws
      and p.active and (p.expires_at is null or p.expires_at > now())
      and o.active and (o.expires_at is null or o.expires_at > now())
  ) or not public.service_allowed(p_user, 'erp') then
    raise exception 'erp119: account is not active' using errcode = '42501';
  end if;
  return public.erp119_put_as(p_ws, p_user, false, p_entries, p_device, p_epoch);
end;
$$;
revoke all on function public.erp119_put_staff(uuid, uuid, jsonb, text, bigint) from public, anon, authenticated;
grant execute on function public.erp119_put_staff(uuid, uuid, jsonb, text, bigint) to service_role;
