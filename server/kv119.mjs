/* ERP 119.3 storage for EMPLOYEE accounts (TASK-08).

   The workspace owner's devices read erp119_kv directly and write with
   erp119_put() (supabase/2026-11-27-erp119-kv.sql). Employees cannot do
   either any more (supabase/2026-11-30-erp119-scope.sql): they come here,
   and get / write only what the ERP's own access rules allow them
   (server/scope119.mjs).

   Routes (on the ERP host):
     GET  /api/erp119/pull     the workspace as this employee may hold it:
                               { epoch, rows: [{ key, value, revision, withheld? }] };
                               ?keys=["k1",...] returns only those keys
     POST /api/erp119/put      { entries: [{ key, value, base }], device, epoch }
                               → [{ key, status: ok|conflict|forbidden, revision, value?, error? }]
     GET  /api/erp119/changes  ?q=[{ key, base }] — owner and employees: for each
                               key, what changed since revision "base", as a
                               record-level patch of the value this account
                               sees ({ patch, sum }) or the whole value
     POST /api/erp119/patch    { entries: [{ key, base, patch }], device, epoch }
                               — owner and employees: only the records that
                               changed; applied on the server's current value
                               (record-level merge when "base" is old), then
                               written with erp119_put (owner, with their own
                               session) or erp119_put_staff (employees, after
                               the access rules). A merged result comes back
                               as a patch of what was sent.
     POST /api/erp119/verify   { username, password } → { ok } — the ERP asks
                               this when a manager approves a discount on a
                               cashier's device, which no longer holds the
                               password hashes.

   The full workspace is kept in memory per workspace and refreshed from
   erp119_head (key + revision) before every request, so a request never
   works on stale data and only changed values are fetched. */

import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createScope, erpInner, isDbKey, parseUsers, scopeSources, ScopeError, USERS_KEY, verifyErpPassword } from './scope119.mjs';

const PREFIX = '/api/erp119';
const MAX_JSON = 48 * 1024 * 1024;
const MAX_WORKSPACES = 12;
const VERIFY_PER_MINUTE = 10;

/* The record-level patch code is shared with the browser adapter. */
const SYNC = (() => {
  const mod = { exports: {} };
  new Function('module', readFileSync(fileURLToPath(new URL('../erp119/sync.js', import.meta.url)), 'utf8'))(mod);
  return mod.exports;
})();
const { makePatch, applyPatch, hashText } = SYNC;
const KEEP_OLD = 3;   // earlier values kept in memory per key, to make patches from

const norm = (v) => String(v ?? '').trim().normalize('NFKC').toLowerCase();

export function createKv119({ env, vendorHtmlPath, audit }) {
  const SUPABASE_URL = String(env.SUPABASE_URL || '').replace(/\/+$/, '');
  const ANON = String(env.SUPABASE_ANON_KEY || '');
  const SERVICE = String(env.SUPABASE_SERVICE_ROLE_KEY || '');
  const STAFF_DOMAIN = String(env.STAFF_EMAIL_DOMAIN || 'staff.sellersmart.uz').toLowerCase();
  if (!SUPABASE_URL || !ANON || !SERVICE) return null;

  const svc = { apikey: SERVICE, authorization: `Bearer ${SERVICE}` };
  const fail = (status, message, extra) => Object.assign(new Error(message), { status }, extra || {});

  let scopePromise = null;
  const scope = () => scopePromise || (scopePromise = readFile(vendorHtmlPath, 'utf8')
    .then((html) => createScope(scopeSources(erpInner(html))))
    .catch((e) => { scopePromise = null; throw e; }));

  async function rest(path, init = {}) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      ...init,
      headers: { ...svc, 'content-type': 'application/json', ...(init.headers || {}) }
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
    if (!res.ok) throw fail(res.status === 400 && /restored/.test(data?.message || '') ? 409 : 502, 'Baza javobi: ' + (data?.message || res.status), { db: data });
    return data;
  }

  /* -------------------------------------------------------- identity -- */

  const sessions = new Map(); // token -> { at, who }

  const tokenOf = (req) => { const h = String(req.headers.authorization || ''); return h.startsWith('Bearer ') ? h.slice(7) : ''; };

  async function identify(req) {
    const token = tokenOf(req);
    if (!token) throw fail(401, 'Sessiyaga qayta kiring.');
    const cached = sessions.get(token);
    if (cached && Date.now() - cached.at < 30000) return cached.who;
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON, authorization: `Bearer ${token}` } });
    if (!r.ok) throw fail(401, 'Sessiyaga qayta kiring.');
    const user = await r.json();
    const [profile] = await rest(`profiles?select=id,workspace_owner,active,expires_at&id=eq.${encodeURIComponent(user.id)}`);
    if (!profile || !profile.active || (profile.expires_at && Date.parse(profile.expires_at) <= Date.now())) throw fail(403, 'Hisobingiz faol emas.');
    const allowed = await rest('rpc/service_allowed', { method: 'POST', body: JSON.stringify({ p_user: user.id, p_service: 'erp' }) });
    if (allowed !== true) throw fail(403, 'ERP ruxsati yo‘q yoki muddati tugagan.');
    const email = String(user.email || '').toLowerCase();
    const suffix = '@' + STAFF_DOMAIN;
    const who = {
      id: user.id,
      ws: profile.workspace_owner || profile.id,
      owner: !profile.workspace_owner,
      login: email.endsWith(suffix) ? email.slice(0, -suffix.length) : email
    };
    sessions.set(token, { at: Date.now(), who });
    if (sessions.size > 500) for (const k of sessions.keys()) { sessions.delete(k); if (sessions.size < 400) break; }
    return who;
  }

  /* ------------------------------------------------- workspace cache -- */

  const cache = new Map(); // ws -> { epoch, values: Map<key,text>, revs: Map<key,rev>, lock: Promise }

  const inList = (keys) => '(' + keys.map((k) => '"' + String(k).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"').join(',') + ')';

  async function refresh(ws) {
    let c = cache.get(ws);
    if (c) { cache.delete(ws); cache.set(ws, c); }   // most recently used last
    const prev = c?.lock || Promise.resolve();
    let release;
    const lock = new Promise((r) => { release = r; });
    if (c) c.lock = lock;
    await prev;
    try {
      const [w] = await rest(`erp119_workspace?select=epoch&workspace_id=eq.${ws}`);
      const epoch = Number(w?.epoch || 0);
      if (!c || c.epoch !== epoch) {
        c = { epoch, values: new Map(), revs: new Map(), old: new Map(), lock };
        cache.set(ws, c);
        while (cache.size > MAX_WORKSPACES) cache.delete(cache.keys().next().value);
      }
      const head = await rest(`erp119_head?select=key,revision,deleted&workspace_id=eq.${ws}`);
      const stale = [];
      const live = new Set();
      for (const h of head) {
        if (h.deleted) { c.values.delete(h.key); c.revs.delete(h.key); continue; }
        live.add(h.key);
        if (c.revs.get(h.key) !== Number(h.revision)) stale.push(h.key);
      }
      for (const k of [...c.revs.keys()]) if (!live.has(k)) { c.values.delete(k); c.revs.delete(k); }
      for (let i = 0; i < stale.length; i += 40) {
        const rows = await rest(`erp119_kv?select=key,value,revision&workspace_id=eq.${ws}&key=in.${encodeURIComponent(inList(stale.slice(i, i + 40)))}`);
        for (const r of rows) setValue(c, r.key, r.value, Number(r.revision));
      }
      return c;
    } finally {
      release();
    }
  }

  // Sets a key in the cache, keeping the value it replaces (for patches).
  function setValue(c, key, value, revision) {
    if (c.values.has(key) && c.revs.get(key) !== revision) {
      let old = c.old.get(key);
      if (!old) c.old.set(key, (old = new Map()));
      old.set(c.revs.get(key), c.values.get(key));
      while (old.size > KEEP_OLD) old.delete(old.keys().next().value);
    }
    if (value == null) { c.values.delete(key); c.revs.delete(key); }
    else { c.values.set(key, value); c.revs.set(key, revision); }
  }

  // The value a key had at a revision: the cache, else the history table
  // (erp119_kv_history keeps the last 10 per key). undefined: not known.
  async function valueAt(ws, c, key, revision) {
    if (revision == null) return undefined;
    if (c.revs.get(key) === revision) return c.values.get(key);
    const kept = c.old.get(key)?.get(revision);
    if (kept !== undefined) return kept;
    const rows = await rest(`erp119_kv_history?select=value&workspace_id=eq.${ws}&key=eq.${encodeURIComponent(key)}&revision=eq.${revision}&order=id.desc&limit=1`);
    return rows && rows[0] ? rows[0].value : undefined;
  }

  // The owner writes with their own session (erp119_put checks it).
  async function ownerPut(token, entries, device, epoch) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/erp119_put`, {
      method: 'POST',
      headers: { apikey: ANON, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ p_entries: entries, p_device: device, p_epoch: epoch })
    });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
    if (!r.ok) throw fail(/restored/.test(data?.message || '') ? 409 : (r.status === 401 ? 401 : 502), /restored/.test(data?.message || '') ? 'erp119: workspace was restored' : 'Baza javobi: ' + (data?.message || r.status));
    return data;
  }

  /* ---------------------------------------------------------- routes -- */

  function readJson(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (b) => {
        size += b.length;
        if (size > MAX_JSON) { reject(fail(413, 'So‘rov juda katta.')); req.destroy(); return; }
        chunks.push(b);
      });
      req.on('end', () => {
        try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (_) { reject(fail(400, 'JSON noto‘g‘ri.')); }
      });
      req.on('error', reject);
    });
  }

  function send(res, status, body) {
    const data = Buffer.from(JSON.stringify(body));
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(data);
  }

  async function staffContext(req) {
    const who = await identify(req);
    if (who.owner) throw fail(400, 'Ish maydoni egasi ERP ni to‘g‘ridan-to‘g‘ri saqlaydi.');
    const S = await scope();
    const c = await refresh(who.ws);
    const me = S.employee(c.values, who.login);
    if (!me) throw fail(403, `ERP xodimlari ro‘yxatida "${who.login}" loginli faol xodim yo‘q.`);
    return { who, S, c, me };
  }

  // The owner (whole values) or an employee (their scope).
  async function anyContext(req) {
    const who = await identify(req);
    const c = await refresh(who.ws);
    if (who.owner) return { who, c, owner: true };
    const S = await scope();
    const me = S.employee(c.values, who.login);
    if (!me) throw fail(403, `ERP xodimlari ro‘yxatida "${who.login}" loginli faol xodim yo‘q.`);
    return { who, c, owner: false, S, me };
  }

  // What an account holds of a value: the owner all of it, an employee the
  // ERP's projection for them (null: hidden). A rule that throws hides it.
  function view(ctx, key, value) {
    if (ctx.owner || value == null) return value;
    try { return ctx.S.project(ctx.c.values, ctx.me, key, value); } catch (e) {
      console.error('kv119: projection failed for', key, e && e.message);
      return null;
    }
  }

  const verifyTries = new Map(); // account -> [timestamps]

  async function route(req, res, path) {
    if (path === '/pull' && req.method === 'GET') {
      // ?keys=["k1","k2"]: only these (live updates from other devices).
      let only = null;
      const wanted = new URL(req.url, 'http://x').searchParams.get('keys');
      if (wanted != null) {
        let list;
        try { list = JSON.parse(wanted); } catch (_) { throw fail(400, 'Kalitlar ro‘yxati noto‘g‘ri.'); }
        if (!Array.isArray(list) || list.length > 200 || list.some((k) => typeof k !== 'string' || !k || k.length > 1000)) throw fail(400, 'Kalitlar ro‘yxati noto‘g‘ri.');
        only = new Set(list);
      }
      const { S, c, me } = await staffContext(req);
      const rows = [];
      for (const [key, value] of c.values) {
        if (only && !only.has(key)) continue;
        const revision = c.revs.get(key);
        let shown = null;
        try { shown = S.project(c.values, me, key, value); } catch (e) {
          // Fail closed: a rule that throws hides the key.
          console.error('kv119: projection failed for', key, e && e.message);
          shown = null;
        }
        rows.push(shown == null ? { key, value: null, revision, withheld: true } : { key, value: shown, revision });
      }
      return send(res, 200, { epoch: c.epoch, rows });
    }

    if (path === '/put' && req.method === 'POST') {
      const body = await readJson(req);
      const entries = Array.isArray(body.entries) ? body.entries : null;
      if (!entries || entries.length > 200) throw fail(400, 'Yozuvlar ro‘yxati noto‘g‘ri.');
      const { who, S, c, me } = await staffContext(req);
      if (body.epoch != null && Number(body.epoch) !== c.epoch) throw fail(409, 'erp119: workspace was restored');

      const results = [];
      const writes = [];
      for (const e of entries) {
        const key = typeof e?.key === 'string' ? e.key : '';
        if (!key || key.length > 1000) throw fail(400, 'Kalit noto‘g‘ri.');
        const next = typeof e.value === 'string' ? e.value : null;
        const base = typeof e.base === 'number' ? e.base : null;
        const current = c.values.has(key) ? c.values.get(key) : null;
        const rev = c.revs.has(key) ? c.revs.get(key) : null;
        if (isDbKey(key)) { results.push({ key, status: 'forbidden', error: 'Bu ma’lumot xodim qurilmasida qoladi.' }); continue; }
        if (base !== rev) {
          let shown = null;
          try { shown = current == null ? null : S.project(c.values, me, key, current); } catch (_) { shown = null; }
          if (current != null && shown == null) results.push({ key, status: 'forbidden', error: 'Bu ma’lumot sizga ochiq emas.' });
          else results.push({ key, status: 'conflict', revision: rev, value: shown });
          continue;
        }
        let merged;
        try {
          merged = S.merge(c.values, me, key, current, next);
        } catch (err) {
          if (!(err instanceof ScopeError)) throw err;
          results.push({ key, status: 'forbidden', error: err.message });
          if (audit) audit({ actor_id: who.id, action: 'erp.scope-refused', service: 'erp', target_id: who.ws, details: { key, error: err.message } }).catch(() => {});
          continue;
        }
        results.push({ key, status: 'pending' });
        writes.push({ key, value: merged, base: rev });
      }

      if (writes.length) {
        const out = await rest('rpc/erp119_put_staff', {
          method: 'POST',
          body: JSON.stringify({ p_ws: who.ws, p_user: who.id, p_entries: writes, p_device: String(body.device || '').slice(0, 64), p_epoch: c.epoch })
        });
        const byKey = new Map((out || []).map((r) => [r.key, r]));
        const fresh = byKey.size && [...byKey.values()].some((r) => r.status === 'conflict') ? await refresh(who.ws) : c;
        for (const r of results) {
          if (r.status !== 'pending') continue;
          const db = byKey.get(r.key);
          if (!db) { r.status = 'forbidden'; r.error = 'Server javob bermadi.'; continue; }
          if (db.status === 'ok') {
            r.status = 'ok';
            r.revision = db.revision;
            const w = writes.find((x) => x.key === r.key);
            if (w.value == null) setValue(c, r.key, null, null);
            else if (db.revision != null) setValue(c, r.key, w.value, Number(db.revision));
          } else if (db.status === 'conflict') {
            r.status = 'conflict';
            r.revision = fresh.revs.get(r.key) ?? null;
            const cur = fresh.values.get(r.key);
            let shown = null;
            try { shown = cur == null ? null : S.project(fresh.values, me, r.key, cur); } catch (_) { shown = null; }
            r.value = shown;
          } else {
            r.status = 'forbidden';
            r.error = 'Bu hisobga ' + r.key + ' ni o‘zgartirish ruxsat etilmagan.';
          }
        }
      }
      return send(res, 200, results);
    }

    if (path === '/changes' && req.method === 'GET') {
      let list;
      try { list = JSON.parse(new URL(req.url, 'http://x').searchParams.get('q') || ''); } catch (_) { list = null; }
      if (!Array.isArray(list) || list.length > 200 || list.some((x) => !x || typeof x.key !== 'string' || !x.key || x.key.length > 1000 || (x.base != null && typeof x.base !== 'number'))) throw fail(400, 'So‘rov noto‘g‘ri.');
      const ctx = await anyContext(req);
      const { c } = ctx;
      const out = [];
      for (const { key, base } of list) {
        const revision = c.revs.has(key) ? c.revs.get(key) : null;
        const cur = c.values.has(key) ? c.values.get(key) : null;
        if (cur == null) { out.push({ key, revision, value: null }); continue; }
        if (!ctx.owner && isDbKey(key)) { out.push({ key, revision, withheld: true }); continue; }
        const shown = view(ctx, key, cur);
        if (shown == null) { out.push({ key, revision, withheld: true }); continue; }
        if (base != null && base === revision) { out.push({ key, revision, same: true }); continue; }
        const old = await valueAt(ctx.who.ws, c, key, base ?? null);
        const oldShown = old == null ? null : view(ctx, key, old);
        if (oldShown != null) {
          const patch = makePatch(oldShown, shown);
          if (!('full' in patch)) { out.push({ key, revision, patch, sum: hashText(shown) }); continue; }
        }
        out.push({ key, revision, value: shown });
      }
      return send(res, 200, { epoch: c.epoch, rows: out });
    }

    if (path === '/patch' && req.method === 'POST') {
      const body = await readJson(req);
      const entries = Array.isArray(body.entries) ? body.entries : null;
      if (!entries || entries.length > 200) throw fail(400, 'Yozuvlar ro‘yxati noto‘g‘ri.');
      const ctx = await anyContext(req);
      const { who, c } = ctx;
      if (body.epoch != null && Number(body.epoch) !== c.epoch) throw fail(409, 'erp119: workspace was restored');
      const device = String(body.device || '').slice(0, 64);
      const results = [];
      const writes = [];
      for (const e of entries) {
        const key = typeof e?.key === 'string' ? e.key : '';
        if (!key || key.length > 1000) throw fail(400, 'Kalit noto‘g‘ri.');
        const patch = e.patch && typeof e.patch === 'object' ? e.patch : null;
        if (!patch) throw fail(400, 'Patch noto‘g‘ri.');
        const base = typeof e.base === 'number' ? e.base : null;
        const cur = c.values.has(key) ? c.values.get(key) : null;
        const rev = c.revs.has(key) ? c.revs.get(key) : null;
        if (isDbKey(key)) { results.push({ key, status: 'forbidden', error: ctx.owner ? 'Bazalar to‘g‘ridan-to‘g‘ri yuboriladi.' : 'Bu ma’lumot xodim qurilmasida qoladi.' }); continue; }
        // What this account holds of the key now, and what it sent it as.
        const shown = cur == null ? null : view(ctx, key, cur);
        if (cur != null && shown == null) { results.push({ key, status: 'forbidden', error: 'Bu ma’lumot sizga ochiq emas.' }); continue; }
        const whole = 'full' in patch;
        // A whole value on top of a newer one, or a patch that does not
        // fit the value: as before, the device merges (conflict).
        // On an older base, a record both sides changed is merged field by
        // field against what this account saw at that base.
        let oldShown = null;
        if (base !== rev && !whole) {
          const old = await valueAt(who.ws, c, key, base);
          oldShown = old == null ? null : view(ctx, key, old);
        }
        let next = (whole && base !== rev) ? null : applyPatch(shown, patch, oldShown);
        if (next === null && !(whole && base === rev && patch.full == null)) {
          results.push({ key, status: 'conflict', revision: rev, value: shown });
          continue;
        }
        const mine = base !== rev && oldShown != null ? applyPatch(oldShown, patch) : null;
        let value = next;
        if (!ctx.owner) {
          try {
            value = ctx.S.merge(c.values, ctx.me, key, cur, next);
          } catch (err) {
            if (!(err instanceof ScopeError)) throw err;
            results.push({ key, status: 'forbidden', error: err.message });
            if (audit) audit({ actor_id: who.id, action: 'erp.scope-refused', service: 'erp', target_id: who.ws, details: { key, error: err.message } }).catch(() => {});
            continue;
          }
        }
        results.push({ key, status: 'pending', merged: base !== rev, mine });
        writes.push({ key, value, base: rev });
      }

      if (writes.length) {
        const out = ctx.owner
          ? await ownerPut(tokenOf(req), writes, device, c.epoch)
          : await rest('rpc/erp119_put_staff', { method: 'POST', body: JSON.stringify({ p_ws: who.ws, p_user: who.id, p_entries: writes, p_device: device, p_epoch: c.epoch }) });
        const byKey = new Map((out || []).map((r) => [r.key, r]));
        const raced = [...byKey.values()].some((r) => r.status === 'conflict');
        const fresh = raced ? await refresh(who.ws) : c;
        for (const w of writes) {
          const db = byKey.get(w.key);
          if (db && db.status === 'ok') setValue(c, w.key, w.value, db.revision == null ? null : Number(db.revision));
        }
        for (const r of results) {
          if (r.status !== 'pending') continue;
          const db = byKey.get(r.key);
          const { merged, mine } = r;
          delete r.merged; delete r.mine;
          if (!db) { r.status = 'forbidden'; r.error = 'Server javob bermadi.'; continue; }
          if (db.status === 'ok') {
            r.status = 'ok';
            r.revision = db.revision;
            if (merged) {
              // What this account holds after the merge, as a patch of what it sent.
              const now = c.values.get(r.key);
              const result = now == null ? null : view(ctx, r.key, now);
              const d = mine != null && result != null ? makePatch(mine, result) : null;
              if (d && !('full' in d)) { r.patch = d; r.sum = hashText(result); }
              else r.value = result;
            }
          } else if (db.status === 'conflict') {
            // Changed again between our read and the write: the device merges.
            r.status = 'conflict';
            r.revision = fresh.revs.get(r.key) ?? null;
            const cur = fresh.values.get(r.key);
            r.value = cur == null ? null : view(ctx, r.key, cur);
          } else {
            r.status = 'forbidden';
            r.error = 'Bu hisobga ' + r.key + ' ni o‘zgartirish ruxsat etilmagan.';
          }
        }
      }
      return send(res, 200, results);
    }

    if (path === '/verify' && req.method === 'POST') {
      const who = await identify(req);
      const now = Date.now();
      const tries = (verifyTries.get(who.id) || []).filter((t) => now - t < 60000);
      if (tries.length >= VERIFY_PER_MINUTE) throw fail(429, 'Juda ko‘p urinish. Bir daqiqadan so‘ng qayta urining.');
      tries.push(now);
      verifyTries.set(who.id, tries);
      if (verifyTries.size > 2000) verifyTries.clear();
      const body = await readJson(req);
      const c = await refresh(who.ws);
      const u = parseUsers(c.values.get(USERS_KEY)).find((x) => x && x.active !== false && !x.archived && norm(x.username) === norm(body.username));
      const ok = !!u && verifyErpPassword(String(body.password || ''), u.passwordHash);
      return send(res, 200, { ok, id: ok ? u.id : null });
    }

    throw fail(404, 'Noma’lum so‘rov.');
  }

  return {
    matches: (pathname) => pathname.startsWith(PREFIX + '/'),
    async handle(req, res, url, pathname) {
      try {
        await route(req, res, pathname.slice(PREFIX.length));
      } catch (error) {
        const status = error.status >= 400 && error.status < 600 ? error.status : 500;
        if (status === 500 || status === 502) console.error('kv119:', error && error.stack || error);
        if (!res.headersSent) send(res, status, { error: status === 500 ? 'Server xatosi.' : error.message });
        else res.destroy();
      }
    }
  };
}
