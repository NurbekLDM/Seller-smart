/* ERP 119.3: what an employee may see and change, decided on the server
   (TASK-08 of the implementation plan, docs/implementation/STATUS.md).

   ERP 119.3 keeps every employee's limits in its own access module
   (employees70Core: warehouse / store / "own sales" scope, customer scope,
   accounting scope, keys an employee never gets). In the browser it applies
   them to the copy of the WHOLE workspace it holds — so before this module an
   employee's device received every record, password hashes included, and a
   technically minded employee could read them.

   The rules are not re-written here: the ERP's own module is taken from the
   vendor file and run unchanged in a sandbox, against the workspace as the
   server holds it, for the employee asking. What the employee gets:

     - only the records of their scope (rowScope), with all fields of those
       records — the ERP needs e.g. the purchase cost on the device to price a
       sale, so field values are NOT hidden here (that needs sales computed on
       the server, TASK-12);
     - no key the ERP never shows an employee (Uzum reports, AI centre,
       analytics, recovery journals, other people's preferences), and none of
       the IndexedDB databases (analytics, Uzum analyser: per-device for staff);
     - the employee list without password hashes, salts or PINs.

   What the employee writes is merged back into the full value: records
   outside their scope are kept as they are, and a change to such a record
   (or a new record outside the scope) is refused — the same check the ERP
   makes in the browser, now on the server where it cannot be skipped. */

import { pbkdf2Sync, timingSafeEqual, webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { gunzipSync } from 'node:zlib';

export const USERS_KEY = 'srerp_auth_users_v6';
const PAYLOAD_TAG = '<script type="application/octet-stream" id="portable-payload">';
const EMP_TAG = '<script id="employees70Core">';
const EMP_END = '})(window);';
const ACC_MARK = 'root.Accounting80Core={';
const ACCOUNTING_KEY = 'srerp_accounting_pro_v80';
const FINANCE_ACTIONS = ['finance.stores', 'finance.monthly', 'finance.payments', 'finance.tax', 'finance.delete', 'finance.close', 'finance.reopen'];

// Never handed to an employee's device, whoever they are.
const SECRET_FIELD = /^(password|passwordhash|salt|pin|pinhash)$|secret|token/i;

export function isDbKey(key) { return String(key).startsWith('idb:'); }

/* ------------------------------------------------------- vendor source -- */

export function erpInner(vendorHtml) {
  const at = vendorHtml.lastIndexOf(PAYLOAD_TAG);
  if (at < 0) throw new Error('scope119: ERP payload not found');
  const start = at + PAYLOAD_TAG.length;
  const end = vendorHtml.indexOf('</script>', start);
  return gunzipSync(Buffer.from(vendorHtml.slice(start, end).trim(), 'base64')).toString('utf8');
}

export function scopeSources(inner) {
  const a = inner.indexOf(EMP_TAG);
  if (a < 0) throw new Error('scope119: employees70Core not found in the ERP');
  const b = inner.indexOf('</script>', a);
  let emp = inner.slice(a + EMP_TAG.length, b);
  const tail = emp.lastIndexOf(EMP_END);
  if (tail < 0) throw new Error('scope119: employees70Core end not found');
  // The module keeps its rules private; hand the ones used here out.
  emp = emp.slice(0, tail) +
    'root.__sr119scope={rowScope,projection,policy,can,canField,owner,current,accountingScope80,' +
    'set(o){ready=o.ready;internal=o.internal;rawDepth=o.rawDepth;viewDepth=o.viewDepth;contexts.length=0;' +
    'projectionCache.clear();cachedUsersRaw=null;viewUsers109=null;revision++;}};\n' + emp.slice(tail);

  const m = inner.indexOf(ACC_MARK);
  if (m < 0) throw new Error('scope119: Accounting80Core not found in the ERP');
  const s = inner.lastIndexOf('<script>', m);
  const e = inner.indexOf('</script>', m);
  return { employees: emp, accounting: inner.slice(s + '<script>'.length, e) };
}

/* ------------------------------------------------------------ sandbox -- */

const PRELUDE = `
class Storage {
  constructor() { this._m = new Map(); }
  getItem(k) { k = String(k); return this._m.has(k) ? this._m.get(k) : null; }
  setItem(k, v) { this._m.set(String(k), String(v)); }
  removeItem(k) { this._m.delete(String(k)); }
  key(i) { return [...this._m.keys()][i] ?? null; }
  get length() { return this._m.size; }
  clear() { this._m.clear(); }
}
var localStorage = new Storage();
var sessionStorage = new Storage();
`;

function inert() {
  // Stands in for browser APIs and ERP modules the rules used here never
  // reach; any call is a no-op returning another stand-in.
  const fn = function () { return proxy; };
  const proxy = new Proxy(fn, {
    get: (_, p) => (p === Symbol.toPrimitive ? () => '' : p === 'then' ? undefined : proxy),
    apply: () => proxy,
    construct: () => proxy
  });
  return proxy;
}

export function loadScope(sources) {
  const sandbox = {
    console,
    crypto: webcrypto,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    Event: class { constructor(type) { this.type = type; } },
    document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: () => inert(), body: null, addEventListener() {} },
    navigator: { onLine: true, userAgent: 'sr119-server' },
    location: { href: 'https://server/', hostname: 'server', protocol: 'https:' },
    authCurrentUser: null
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.parent = sandbox;
  sandbox.top = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(PRELUDE, sandbox, { filename: 'sr119-prelude.js' });
  vm.runInContext(sources.accounting, sandbox, { filename: 'Accounting80Core.js', timeout: 5000 });
  // Other ERP modules employees70Core reads while loading (POS, WMS,
  // transactions…): not used by the rules here, so inert stand-ins.
  const own = new Set(['Accounting80Core', 'emp70', '__sr119scope']);
  for (const [, name] of sources.employees.matchAll(/root\.([A-Za-z_$][\w$]*)/g)) {
    if (!own.has(name) && !(name in sandbox)) sandbox[name] = inert();
  }
  vm.runInContext(sources.employees, sandbox, { filename: 'employees70Core.js', timeout: 5000 });
  const S = sandbox.__sr119scope;
  if (!S || typeof S.rowScope !== 'function' || typeof S.projection !== 'function') throw new Error('scope119: rules not exposed');
  if (!sandbox.Accounting80Core || typeof sandbox.Accounting80Core.mergeScoped !== 'function') throw new Error('scope119: Accounting80Core not loaded');
  return { sandbox, S, A: sandbox.Accounting80Core };
}

/* -------------------------------------------------------------- rules -- */

const norm = (v) => String(v ?? '').trim().normalize('NFKC').toLowerCase();

export function parseUsers(text) {
  try { const v = JSON.parse(text || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; }
}

export function stripSecrets(users) {
  return users.map((u) => {
    if (!u || typeof u !== 'object') return u;
    const out = {};
    for (const [k, v] of Object.entries(u)) if (!SECRET_FIELD.test(k)) out[k] = v;
    return out;
  });
}

// PBKDF2-SHA256 as the ERP's employees70Crypto.derive (hex, 32 bytes).
export function verifyErpPassword(password, hash) {
  if (!hash || hash.algorithm !== 'PBKDF2-SHA256' || typeof hash.salt !== 'string' || typeof hash.digest !== 'string') return false;
  const iterations = Number(hash.iterations);
  if (!Number.isSafeInteger(iterations) || iterations <= 0 || iterations > 5_000_000) return false;
  const actual = Buffer.from(pbkdf2Sync(String(password), hash.salt, iterations, 32, 'sha256').toString('hex'));
  const want = Buffer.from(hash.digest);
  return actual.length === want.length && timingSafeEqual(actual, want);
}

export class ScopeError extends Error {}

/* One engine per vendor file. Calls are synchronous and the workspace is
   swapped in for each call, so one sandbox serves every workspace. */
export function createScope(sources) {
  const { sandbox, S, A } = loadScope(sources);

  // Runs fn as `user` against the workspace `values` (Map key -> raw text).
  function as(values, user, fn) {
    sandbox.localStorage._m = values;
    sandbox.authCurrentUser = { id: user.id, sessionVersion: user.sessionVersion || 0 };
    S.set({ ready: true, internal: 0, rawDepth: 1, viewDepth: 0 });
    try {
      if (!S.current() || S.current().id !== user.id) throw new ScopeError('ERP xodimi topilmadi yoki bloklangan.');
      return fn();
    } finally {
      sandbox.authCurrentUser = null;
      sandbox.localStorage._m = new Map();
    }
  }

  const rowId = (r) => (r && typeof r === 'object' ? String(r.id || r.postingId || r.code || r.sku || '') : String(r));

  /* The value of `key` as this employee's device should hold it, or null
     when they get nothing of it. `value` is the server's full text. */
  function project(values, user, key, value) {
    if (value == null) return null;
    if (isDbKey(key)) return null;
    if (key === USERS_KEY) return JSON.stringify(stripSecrets(parseUsers(value)));
    return as(values, user, () => {
      const out = S.projection(key, value);
      return out == null ? null : String(out);
    });
  }

  /* What to store when this employee writes `next` (text, or null: delete)
     over the server's `current` text. Throws ScopeError when refused. */
  function merge(values, user, key, current, next) {
    if (isDbKey(key)) throw new ScopeError('Bu ma’lumot xodim hisobidan yozilmaydi.');
    if (key === USERS_KEY) throw new ScopeError('Xodimlar ro‘yxatini faqat egasi o‘zgartiradi.');
    return as(values, user, () => {
      const visible = current == null ? null : S.projection(key, current);
      if (current != null && visible == null) throw new ScopeError('Bu ma’lumot sizga ochiq emas.');
      if (current == null && next != null && S.projection(key, next) == null) throw new ScopeError('Bu ma’lumot sizga ochiq emas.');

      let old; let neu;
      try { old = current == null ? null : JSON.parse(current); } catch (_) { old = undefined; }
      try { neu = next == null ? null : JSON.parse(next); } catch (_) { neu = undefined; }

      if (key === ACCOUNTING_KEY) {
        if (next == null) throw new ScopeError('Buxgalteriya tarixini o‘chirish uchun ruxsat yo‘q.');
        const actions = FINANCE_ACTIONS.filter((a) => S.can(a));
        try {
          return JSON.stringify(A.mergeScoped(old, neu, S.accountingScope80(), actions, S.canField('cost', 'edit')));
        } catch (e) { throw new ScopeError(String(e.message || e)); }
      }

      if (!Array.isArray(old)) return next;   // not a record list: no scope by record
      const hidden = old.filter((r) => !S.rowScope(r, key));
      if (next == null) return hidden.length ? JSON.stringify(hidden) : null;
      if (!Array.isArray(neu)) {
        if (hidden.length) throw new ScopeError('Bu ro‘yxatda sizga biriktirilmagan yozuvlar bor.');
        return next;
      }
      const before = new Map(old.map((r) => [rowId(r), r]));
      for (const r of neu) {
        if (!r || typeof r !== 'object') continue;
        const prev = before.get(rowId(r));
        if (prev && !S.rowScope(prev, key)) throw new ScopeError('Bu yozuv sizga biriktirilmagan omborga tegishli.');
        if (!S.rowScope(r, key)) throw new ScopeError('Tanlangan ombor yoki do‘kon uchun ruxsat yo‘q.');
      }
      if (!hidden.length) return next;
      const ids = new Set(neu.map(rowId));
      return JSON.stringify([...neu, ...hidden.filter((r) => !ids.has(rowId(r)))]);
    });
  }

  // The ERP employee a staff login opens as (the same rule as the chat).
  function employee(values, login) {
    const want = norm(login);
    return parseUsers(values.get(USERS_KEY)).find((u) => u && u.active !== false && !u.archived && norm(u.username) === want) || null;
  }

  return { project, merge, employee };
}
