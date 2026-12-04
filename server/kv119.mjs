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
     POST /api/erp119/verify   { username, password } → { ok } — the ERP asks
                               this when a manager approves a discount on a
                               cashier's device, which no longer holds the
                               password hashes.

   The full workspace is kept in memory per workspace and refreshed from
   erp119_head (key + revision) before every request, so a request never
   works on stale data and only changed values are fetched. */

import { readFile } from 'node:fs/promises';
import { createScope, erpInner, isDbKey, parseUsers, scopeSources, ScopeError, USERS_KEY, verifyErpPassword } from './scope119.mjs';

const PREFIX = '/api/erp119';
const MAX_JSON = 48 * 1024 * 1024;
const MAX_WORKSPACES = 12;
const VERIFY_PER_MINUTE = 10;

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

  async function identify(req) {
    const header = String(req.headers.authorization || '');
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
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
        c = { epoch, values: new Map(), revs: new Map(), lock };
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
        for (const r of rows) { c.values.set(r.key, r.value); c.revs.set(r.key, Number(r.revision)); }
      }
      return c;
    } finally {
      release();
    }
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
            if (w.value == null) { c.values.delete(r.key); c.revs.delete(r.key); }
            else if (db.revision != null) { c.values.set(r.key, w.value); c.revs.set(r.key, Number(db.revision)); }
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
