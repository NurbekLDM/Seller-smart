// TASK-08: the employee storage routes (server/kv119.mjs) against a small
// stand-in for Supabase (Auth + the PostgREST calls kv119 makes, with
// erp119_put_staff behaving as supabase/2026-11-30-erp119-scope.sql).
//
//   node scripts/test-kv119.mjs

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { pbkdf2Sync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createKv119 } from '../server/kv119.mjs';

// The record-level patch code the browser adapter and the server share.
const syncMod = { exports: {} };
new Function('module', readFileSync(fileURLToPath(new URL('../erp119/sync.js', import.meta.url)), 'utf8'))(syncMod);
const { makePatch, applyPatch, hashText } = syncMod.exports;

const VENDOR = fileURLToPath(new URL('../releases/sellersmart-erp-119.3/SellerSmart_ERP_119_3.html', import.meta.url));
const WS = '11111111-1111-1111-1111-111111111111';
const STAFF = '22222222-2222-2222-2222-222222222222';
const hash = (pw) => ({ algorithm: 'PBKDF2-SHA256', iterations: 1000, salt: 'beef', digest: pbkdf2Sync(pw, 'beef', 1000, 32, 'sha256').toString('hex') });

/* ------------------------------------------------------- fake Supabase -- */

const db = {
  epoch: 0,
  rev: 100,
  kv: new Map(),        // key -> { value, revision }
  head: new Map(),      // key -> { revision, deleted }
  erpAllowed: true,
  hist: [],             // { key, value, revision } — erp119_kv_history
  calls: []
};
function seed(key, value) { const cur = db.kv.get(key); if (cur) db.hist.push({ key, value: cur.value, revision: cur.revision }); db.rev += 1; db.kv.set(key, { value, revision: db.rev }); db.head.set(key, { revision: db.rev, deleted: false }); }

const users = {
  'tok-owner': { id: WS, email: 'owner@example.com', profile: { id: WS, workspace_owner: null, active: true, expires_at: null } },
  'tok-ali': { id: STAFF, email: 'ali@staff.sellersmart.uz', profile: { id: STAFF, workspace_owner: WS, active: true, expires_at: null } }
};

function putStaff({ p_ws, p_user, p_entries, p_epoch }) {
  if (p_ws !== WS || p_user !== STAFF || !db.erpAllowed) return [403, { message: 'erp119: account is not active' }];
  if (p_epoch != null && p_epoch !== db.epoch) return [400, { message: `erp119: workspace was restored (epoch ${db.epoch})` }];
  const out = [];
  for (const e of p_entries) {
    if (['srerp_analytics_parent_state', 'srerp_auth_users_v6', 'srerp_warehouse_field_access_v66'].includes(e.key)) { out.push({ key: e.key, status: 'forbidden' }); continue; }
    const cur = db.kv.get(e.key);
    const curRev = cur ? cur.revision : null;
    if ((e.base ?? null) !== curRev) { out.push({ key: e.key, status: 'conflict', revision: curRev, value: cur?.value ?? null }); continue; }
    if (e.value == null) {
      if (cur) { db.kv.delete(e.key); db.rev += 1; db.head.set(e.key, { revision: db.rev, deleted: true }); }
      out.push({ key: e.key, status: 'ok', revision: null });
      continue;
    }
    if (cur && cur.value === e.value) { out.push({ key: e.key, status: 'ok', revision: curRev }); continue; }
    if (cur) db.hist.push({ key: e.key, value: cur.value, revision: cur.revision });
    db.rev += 1;
    db.kv.set(e.key, { value: e.value, revision: db.rev });
    db.head.set(e.key, { revision: db.rev, deleted: false });
    out.push({ key: e.key, status: 'ok', revision: db.rev });
  }
  return [200, out];
}
// erp119_put for the owner: the same write, as the owner.
const putOwner = (b) => putStaff({ ...b, p_ws: WS, p_user: STAFF });

function inList(text) {
  const m = /^\((.*)\)$/.exec(text || '');
  if (!m) return [];
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"/g;
  let x;
  while ((x = re.exec(m[1]))) out.push(x[1].replace(/\\(.)/g, '$1'));
  return out;
}

const fake = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
  const reply = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  db.calls.push(req.method + ' ' + url.pathname);
  const p = url.pathname;
  if (p === '/auth/v1/user') {
    const u = users[String(req.headers.authorization || '').slice(7)];
    return u ? reply(200, { id: u.id, email: u.email }) : reply(401, { message: 'bad jwt' });
  }
  if (p === '/rest/v1/rpc/erp119_put' && req.headers.apikey === 'anon') {
    if (req.headers.authorization !== 'Bearer tok-owner') return reply(401, { message: 'bad jwt' });
    const [s, d] = putOwner(body); return reply(s, d);
  }
  if (req.headers.apikey !== 'service') return reply(401, { message: 'service key expected' });
  if (p === '/rest/v1/erp119_kv_history') {
    const key = decodeURIComponent(url.searchParams.get('key').slice(3)), rev = Number(url.searchParams.get('revision').slice(3));
    return reply(200, db.hist.filter((h) => h.key === key && h.revision === rev).slice(-1).map((h) => ({ value: h.value })));
  }
  if (p === '/rest/v1/profiles') {
    const id = url.searchParams.get('id').slice(3);
    return reply(200, Object.values(users).filter((u) => u.id === id).map((u) => u.profile));
  }
  if (p === '/rest/v1/rpc/service_allowed') return reply(200, body.p_user === WS ? true : db.erpAllowed);
  if (p === '/rest/v1/erp119_workspace') return reply(200, [{ epoch: db.epoch }]);
  if (p === '/rest/v1/erp119_head') return reply(200, [...db.head].map(([key, h]) => ({ key, ...h })));
  if (p === '/rest/v1/erp119_kv') {
    const keys = inList(url.searchParams.get('key').slice(3));
    return reply(200, keys.filter((k) => db.kv.has(k)).map((k) => ({ key: k, ...db.kv.get(k) })));
  }
  if (p === '/rest/v1/rpc/erp119_put_staff') { const [s, d] = putStaff(body); return reply(s, d); }
  reply(404, { message: 'no route ' + p });
});

/* ------------------------------------------------------------ fixture -- */

const ali = {
  id: 'E1', username: 'ali', fullName: 'Ali', role: 'POS', active: true, passwordHash: hash('aliparol'),
  access70: { schema: 1, revision: 1, views: ['pos'], actions: ['pos.sell', 'pos.discountApprove'], fields: {}, scope: { warehouses: ['A'], stores: ['*'], sales: 'own' }, limits: { discount: 0 } }
};
const admin = { id: 'AUTH-ROOT-ADMIN', username: 'admin', role: 'ADMIN', active: true, passwordHash: hash('egaparol') };
seed('srerp_auth_users_v6', JSON.stringify([admin, ali]));
seed('srerp_products', JSON.stringify([{ id: 'p1', sku: 'S1', warehouse: 'A', qty: 10, cost: 7 }, { id: 'p2', sku: 'S2', warehouse: 'B', qty: 4, cost: 9 }]));
seed('srerp_ai_hub_v99', '{"secret":1}');
seed('idb:analytics', 'UEsDBA==');

/* --------------------------------------------------------------- run -- */

await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${fake.address().port}`;
const kv = createKv119({ env: { SUPABASE_URL: base, SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service' }, vendorHtmlPath: VENDOR, audit: async () => {} });
const app = createServer((req, res) => {
  const url = new URL(req.url, 'http://erp');
  if (kv.matches(url.pathname)) return kv.handle(req, res, url, url.pathname);
  res.writeHead(404); res.end();
});
await new Promise((r) => app.listen(0, '127.0.0.1', r));
const appUrl = `http://127.0.0.1:${app.address().port}`;

async function call(path, token, body) {
  const res = await fetch(appUrl + '/api/erp119' + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json() };
}

let n = 0;
const check = async (name, fn) => { await fn(); n += 1; console.log('PASS', name); };
const row = (pull, key) => pull.data.rows.find((r) => r.key === key);

try {
  await check('the owner is sent to direct storage', async () => {
    assert.equal((await call('/pull', 'tok-owner')).status, 400);
  });

  await check('no session: 401', async () => {
    assert.equal((await call('/pull', 'nope')).status, 401);
  });

  let pull;
  await check('pull: own warehouse only, secrets withheld, no hashes', async () => {
    pull = await call('/pull', 'tok-ali');
    assert.equal(pull.status, 200);
    assert.deepEqual(JSON.parse(row(pull, 'srerp_products').value).map((p) => p.id), ['p1']);
    assert.equal(row(pull, 'srerp_ai_hub_v99').withheld, true);
    assert.equal(row(pull, 'srerp_ai_hub_v99').value, null);
    assert.equal(row(pull, 'idb:analytics').withheld, true);
    assert.ok(!/digest|passwordHash/.test(row(pull, 'srerp_auth_users_v6').value));
    assert.ok(!JSON.stringify(pull.data).includes('"secret"'));
  });

  await check('put: a sale changes their product, the other warehouse is kept on the server', async () => {
    const r = row(pull, 'srerp_products');
    const mine = JSON.parse(r.value);
    mine[0].qty = 9;
    const out = await call('/put', 'tok-ali', { entries: [{ key: 'srerp_products', value: JSON.stringify(mine), base: r.revision }], device: 'd1', epoch: 0 });
    assert.equal(out.status, 200);
    assert.equal(out.data[0].status, 'ok');
    const stored = JSON.parse(db.kv.get('srerp_products').value);
    assert.deepEqual(stored.map((p) => [p.id, p.qty]), [['p1', 9], ['p2', 4]]);
  });

  await check('put with an old base: conflict, and the value returned is cut to their scope', async () => {
    const out = await call('/put', 'tok-ali', { entries: [{ key: 'srerp_products', value: '[]', base: row(pull, 'srerp_products').revision }], epoch: 0 });
    assert.equal(out.data[0].status, 'conflict');
    assert.deepEqual(JSON.parse(out.data[0].value).map((p) => p.id), ['p1']);
    assert.equal(out.data[0].revision, db.kv.get('srerp_products').revision);
  });

  await check('put changing the other warehouse: forbidden, server data unchanged', async () => {
    const before = db.kv.get('srerp_products');
    const forged = JSON.parse(before.value).map((p) => ({ ...p, qty: 0 }));
    const out = await call('/put', 'tok-ali', { entries: [{ key: 'srerp_products', value: JSON.stringify(forged), base: before.revision }], epoch: 0 });
    assert.equal(out.data[0].status, 'forbidden');
    assert.equal(db.kv.get('srerp_products'), before);
  });

  await check('put to a withheld key or a database: forbidden', async () => {
    const out = await call('/put', 'tok-ali', { entries: [
      { key: 'srerp_ai_hub_v99', value: '{}', base: db.kv.get('srerp_ai_hub_v99').revision },
      { key: 'idb:analytics', value: 'AAAA', base: db.kv.get('idb:analytics').revision }
    ], epoch: 0 });
    assert.deepEqual(out.data.map((r) => r.status), ['forbidden', 'forbidden']);
    assert.equal(db.kv.get('srerp_ai_hub_v99').value, '{"secret":1}');
  });

  await check('put of the employee list: refused (owner only)', async () => {
    const out = await call('/put', 'tok-ali', { entries: [{ key: 'srerp_auth_users_v6', value: '[]', base: db.kv.get('srerp_auth_users_v6').revision }], epoch: 0 });
    assert.equal(out.data[0].status, 'forbidden');
  });

  await check('a change by the owner reaches the employee on the next pull', async () => {
    const list = JSON.parse(db.kv.get('srerp_products').value);
    list.push({ id: 'p3', sku: 'S3', warehouse: 'A', qty: 1 }, { id: 'p4', sku: 'S4', warehouse: 'B', qty: 1 });
    seed('srerp_products', JSON.stringify(list));
    const again = await call('/pull', 'tok-ali');
    assert.deepEqual(JSON.parse(row(again, 'srerp_products').value).map((p) => p.id), ['p1', 'p3']);
  });

  await check('pull ?keys= returns only those keys, still cut to their scope', async () => {
    const some = await call('/pull?keys=' + encodeURIComponent(JSON.stringify(['srerp_products', 'srerp_ai_hub_v99'])), 'tok-ali');
    assert.equal(some.status, 200);
    assert.deepEqual(some.data.rows.map((r) => r.key).sort(), ['srerp_ai_hub_v99', 'srerp_products']);
    assert.deepEqual(JSON.parse(row(some, 'srerp_products').value).map((p) => p.id), ['p1', 'p3']);
    assert.equal(row(some, 'srerp_ai_hub_v99').withheld, true);
    assert.equal((await call('/pull?keys=nope', 'tok-ali')).status, 400);
    assert.equal((await call('/pull?keys=' + encodeURIComponent(JSON.stringify([1])), 'tok-ali')).status, 400);
  });

  const changes = (tok, q) => call('/changes?q=' + encodeURIComponent(JSON.stringify(q)), tok);
  const patchCall = (tok, entries) => call('/patch', tok, { entries, device: 'test', epoch: 0 });

  await check('changes: an employee gets a record-level patch of their own view', async () => {
    // Real records are a few hundred bytes; a patch only pays off then.
    seed('srerp_products', JSON.stringify(JSON.parse(db.kv.get('srerp_products').value).map((p) => ({ ...p, note: 'x'.repeat(400) }))));
    const before = await call('/pull', 'tok-ali');
    const oldRow = row(before, 'srerp_products');
    const list = JSON.parse(db.kv.get('srerp_products').value);
    list.find((p) => p.id === 'p3').qty = 42;                       // owner edits a record in A
    list.find((p) => p.id === 'p4').qty = 77;                       // and one in B (hidden from ali)
    seed('srerp_products', JSON.stringify(list));
    const out = await changes('tok-ali', [{ key: 'srerp_products', base: oldRow.revision }]);
    const r = out.data.rows[0];
    assert.ok(r.patch && !('full' in r.patch), 'a patch, not the whole list');
    assert.equal(r.patch.set.length, 1, 'only the record ali sees changed');
    const now = applyPatch(oldRow.value, r.patch);
    assert.equal(hashText(now), r.sum);
    assert.deepEqual(JSON.parse(now).map((p) => p.id + ':' + p.qty), ['p1:' + JSON.parse(oldRow.value)[0].qty, 'p3:42']);
    const same = await changes('tok-ali', [{ key: 'srerp_products', base: r.revision }]);
    assert.equal(same.data.rows[0].same, true);
    assert.equal((await changes('tok-ali', [{ key: 'srerp_ai_hub_v99', base: null }])).data.rows[0].withheld, true);
  });

  await check('changes: the owner gets a patch of the whole value', async () => {
    const h = db.hist.filter((x) => x.key === 'srerp_products').slice(-1)[0];
    const out = await changes('tok-owner', [{ key: 'srerp_products', base: h.revision }]);
    const r = out.data.rows[0];
    assert.ok(r.patch, 'patch');
    assert.equal(applyPatch(h.value, r.patch), db.kv.get('srerp_products').value);
  });

  await check('patch: an employee sends one record; the other warehouse stays on the server', async () => {
    const mine0 = row(await call('/pull', 'tok-ali'), 'srerp_products');
    const mine = JSON.parse(mine0.value);
    mine.find((p) => p.id === 'p1').qty -= 1;
    const p = makePatch(mine0.value, JSON.stringify(mine));
    const out = await patchCall('tok-ali', [{ key: 'srerp_products', base: mine0.revision, patch: p }]);
    assert.equal(out.data[0].status, 'ok');
    assert.equal(out.data[0].patch, undefined, 'nothing to merge');
    const server = JSON.parse(db.kv.get('srerp_products').value);
    assert.equal(server.find((x) => x.id === 'p1').qty, mine.find((x) => x.id === 'p1').qty);
    assert.equal(server.find((x) => x.id === 'p4').qty, 77, 'B kept');
  });

  await check('patch on an old base: merged on the server, the merge comes back as a patch', async () => {
    const mine0 = row(await call('/pull', 'tok-ali'), 'srerp_products');
    const list = JSON.parse(db.kv.get('srerp_products').value);
    list.find((p) => p.id === 'p3').qty = 5;                        // owner, meanwhile
    seed('srerp_products', JSON.stringify(list));
    const mine = JSON.parse(mine0.value);
    mine.find((p) => p.id === 'p1').qty = 1;                        // ali, from the older copy
    const sent = JSON.stringify(mine);
    const out = await patchCall('tok-ali', [{ key: 'srerp_products', base: mine0.revision, patch: makePatch(mine0.value, sent) }]);
    const r = out.data[0];
    assert.equal(r.status, 'ok');
    const result = r.patch ? applyPatch(sent, r.patch) : r.value;
    if (r.patch) assert.equal(hashText(result), r.sum);
    assert.deepEqual(JSON.parse(result).map((p) => p.id + ':' + p.qty), ['p1:1', 'p3:5'], 'both edits kept');
    const server = JSON.parse(db.kv.get('srerp_products').value);
    assert.deepEqual(server.map((p) => p.id + ':' + p.qty).sort(), ['p1:1', 'p2:4', 'p3:5', 'p4:77']);
  });

  await check('patch on an old base, same record changed on both sides: merged field by field', async () => {
    const mine0 = row(await call('/pull', 'tok-ali'), 'srerp_products');
    const list = JSON.parse(db.kv.get('srerp_products').value);
    list.find((p) => p.id === 'p3').price = 999;                    // owner changes the price
    seed('srerp_products', JSON.stringify(list));
    const mine = JSON.parse(mine0.value);
    mine.find((p) => p.id === 'p3').qty -= 2;                       // ali sells from the older copy
    const sent = JSON.stringify(mine);
    const out = await patchCall('tok-ali', [{ key: 'srerp_products', base: mine0.revision, patch: makePatch(mine0.value, sent) }]);
    assert.equal(out.data[0].status, 'ok');
    const server = JSON.parse(db.kv.get('srerp_products').value).find((p) => p.id === 'p3');
    assert.equal(server.price, 999, 'the owner’s price kept');
    assert.equal(server.qty, 3, 'ali’s sale kept');
  });

  await check('patch touching the other warehouse: forbidden', async () => {
    const mine0 = row(await call('/pull', 'tok-ali'), 'srerp_products');
    const mine = JSON.parse(mine0.value);
    mine.push({ id: 'p9', sku: 'S9', warehouse: 'B', qty: 1 });
    const out = await patchCall('tok-ali', [{ key: 'srerp_products', base: mine0.revision, patch: makePatch(mine0.value, JSON.stringify(mine)) }]);
    assert.equal(out.data[0].status, 'forbidden');
    assert.ok(!db.kv.get('srerp_products').value.includes('p9'));
  });

  await check('patch by the owner: written with the owner session', async () => {
    const cur = db.kv.get('srerp_products');
    const list = JSON.parse(cur.value);
    list.push({ id: 'p5', sku: 'S5', warehouse: 'A', qty: 3 });
    const out = await patchCall('tok-owner', [{ key: 'srerp_products', base: cur.revision, patch: makePatch(cur.value, JSON.stringify(list)) }]);
    assert.equal(out.data[0].status, 'ok');
    assert.equal(db.kv.get('srerp_products').value, JSON.stringify(list));
    assert.ok(db.calls.includes('POST /rest/v1/rpc/erp119_put'));
  });

  await check('a restore on the server (epoch) stops old writes', async () => {
    db.epoch = 1;
    const out = await call('/put', 'tok-ali', { entries: [{ key: 'srerp_theme', value: '"x"', base: null }], epoch: 0 });
    assert.equal(out.status, 409);
    assert.match(out.data.error, /workspace was restored/);
    db.epoch = 0;
  });

  await check('approval password: checked on the server', async () => {
    assert.equal((await call('/verify', 'tok-ali', { username: 'Ali', password: 'aliparol' })).data.ok, true);
    assert.equal((await call('/verify', 'tok-ali', { username: 'ali', password: 'xato' })).data.ok, false);
    assert.equal((await call('/verify', 'tok-ali', { username: 'admin', password: 'egaparol' })).data.ok, true);
  });

  await check('approval password: at most 10 tries a minute', async () => {
    let last;
    for (let i = 0; i < 9; i++) last = await call('/verify', 'tok-ali', { username: 'ali', password: 'xato' + i });
    assert.equal(last.status, 429);
  });

  await check('ERP access taken away: everything refused', async () => {
    db.erpAllowed = false;
    await new Promise((r) => setTimeout(r, 0));
    // A new token (the session cache keeps a checked token for 30 s).
    users['tok-ali-2'] = users['tok-ali'];
    assert.equal((await call('/pull', 'tok-ali-2')).status, 403);
    db.erpAllowed = true;
  });
} finally {
  app.close();
  fake.close();
}
console.log(`${n} checks passed`);
