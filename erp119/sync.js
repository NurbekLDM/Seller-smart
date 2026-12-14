/* SellerSmart ERP 119.3 — server storage adapter ("provider", protocol 1).

   ERP 119.3 keeps its data in this browser: srerp_* keys (and a few others)
   in localStorage, plus four IndexedDB databases. It was built to accept a
   server adapter through SRTransfer113.registerProvider() before it boots,
   and it announces every write through SRTransfer113.subscribeInvalidation().
   This file is that adapter, backed by Supabase (supabase/2026-11-27-erp119-kv.sql):

     open    login check → (one-time seed from the live ERP) → download the
             workspace → SRTransfer113.hydrateBeforeBoot() → boot → the
             loader is allowed to start the ERP iframe (SRCloud119.ready);
     write   each announced key is queued, persisted as "dirty" in real
             localStorage, and sent with the revision it was based on
             (erp119_put); a conflict is merged and re-sent;
     others  Realtime on erp119_head tells this device that another one
             changed a key; only that key's new value is fetched and written
             into the ERP's storage (emp70's sync storage, patched in by
             server/erp119.mjs "remote-apply-hook"), and the open screen is
             redrawn once the user is not typing. A key both sides changed
             is merged on the next write. Missed events (sleep, lost
             connection) are caught up from erp119_head.

   Synced: every localStorage key the ERP itself allows in backups
   (SRTransfer113.keyAllowed) and the "analytics" and "uzum" IndexedDB
   databases (packed with the ERP's own codec under "idb:<id>"). Not synced:
   the chat database (it has its own server) and "imports" (original import
   files, kept on the device that imported them).

   The ERP data stays in native localStorage/IndexedDB, exactly where 119.3
   expects it; nothing replaces window.localStorage. */
(function (root) {
  'use strict';

  /* ------------------------------------------------------------- merge -- */

  /* Three-way merge of two edits of one key. Values are the strings the ERP
     stored. Lists of records with an "id" are merged record by record:
     a record only one side changed takes that side's version; a record both
     sides changed is merged field by field (a field only one side changed
     takes that side's value; a field both changed takes this device's), and
     additions and deletions from both sides are kept. Anything else: this device wins (the server
     keeps the overwritten value in erp119_kv_history). Without a base
     (offline edit from before a reload) deletions cannot be told from
     additions, so both sides' records are kept. */
  function parse(text) {
    if (typeof text !== 'string') return undefined;
    try { return JSON.parse(text); } catch (_) { return undefined; }
  }
  function recordList(value) {
    if (!Array.isArray(value)) return null;
    const map = new Map();
    for (const item of value) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const id = item.id;
      if ((typeof id !== 'string' && typeof id !== 'number') || id === '') return null;
      const k = typeof id + ':' + id;
      if (map.has(k)) return null;
      map.set(k, item);
    }
    return map;
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const plain = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  // One record both sides changed: field by field, as merge3 does records.
  function mergeRecord(b, m, t) {
    if (!plain(b) || !plain(m) || !plain(t)) return m;
    const out = {};
    const keys = [...Object.keys(t), ...Object.keys(m).filter((k) => !has(t, k))];
    for (const k of keys) {
      const mineSame = has(m, k) === has(b, k) && (!has(m, k) || same(m[k], b[k]));
      const src = mineSame ? t : m;
      if (has(src, k)) out[k] = src[k];
    }
    return out;
  }

  function merge3(baseText, mineText, theirsText) {
    if (theirsText == null) return mineText;
    if (mineText == null) return theirsText;
    if (mineText === theirsText) return mineText;
    if (baseText != null && theirsText === baseText) return mineText;
    if (baseText != null && mineText === baseText) return theirsText;
    const mine = recordList(parse(mineText));
    const theirs = recordList(parse(theirsText));
    if (!mine || !theirs) return mineText;
    const base = baseText == null ? null : recordList(parse(baseText));
    const out = [];
    for (const [k, t] of theirs) {
      const m = mine.get(k);
      const b = base && base.get(k);
      if (m !== undefined) out.push(b === undefined ? m : same(m, b) ? t : same(t, b) ? m : mergeRecord(b, m, t));
      else if (!base || b === undefined) out.push(t);          // new on the server
      else if (!same(t, b)) out.push(t);                        // deleted here, changed there: keep
    }
    for (const [k, m] of mine) {
      if (theirs.has(k)) continue;
      const b = base && base.get(k);
      if (!base || b === undefined) out.push(m);                // new here
      else if (!same(m, b)) out.push(m);                        // deleted there, changed here: keep
    }
    return JSON.stringify(out);
  }

  /* ----------------------------------------------- record-level patches --

     A list of records with ids (products, cells, sales…) travels as only
     the records that changed: { set: [{ r, a? }], del: [[id, hash]] }.
       r  a record that is new or changed (whole record);
       a  for a new record: the id of the record before it (null: first);
       del  an id removed, with the hash of the record as it was — applied
            on a newer copy, a record the other side has changed since is
            kept (the same rule as merge3).
     Applied on the copy it was made from, it gives the new value byte for
     byte; makePatch checks that, and sends the whole value instead when
     the list was re-ordered, is not a record list, or the patch would not
     be much smaller. hashText is a check sum of a whole value, so the
     receiver can tell its result is exactly the sender's (else it asks
     for the whole value). The app server uses the same code
     (server/kv119.mjs). */
  function hashText(text) {
    let a = 0x811c9dc5, b = 5381;
    const s = String(text);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a = Math.imul(a ^ c, 0x01000193);
      b = (Math.imul(b, 33) + c) | 0;
    }
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0') + ':' + s.length;
  }
  const rid = (id) => typeof id + ':' + id;
  const recHash = (rec) => hashText(JSON.stringify(rec));

  // baseText (optional): the value the patch was made from, when the
  // current one is newer: a record both sides changed is then merged field
  // by field instead of replaced.
  function applyPatch(currentText, patch, baseText) {
    if (!patch || typeof patch !== 'object') return null;
    if ('full' in patch) return patch.full == null ? null : String(patch.full);
    const list = parse(currentText);
    const cur = currentText == null ? [] : (recordList(list) ? list.slice() : null);
    if (!cur) return null;
    const index = () => new Map(cur.map((x, i) => [rid(x.id), i]));
    let at = index();
    const base = baseText == null ? null : recordList(parse(baseText));
    for (const [id, h] of patch.del || []) {
      const i = at.get(rid(id));
      if (i === undefined) continue;
      if (h != null && recHash(cur[i]) !== h) continue;            // changed there since: keep
      cur.splice(i, 1);
      at = index();
    }
    for (const item of patch.set || []) {
      const rec = item && item.r;
      if (!rec || typeof rec !== 'object' || rec.id == null) return null;
      const i = at.get(rid(rec.id));
      if (i !== undefined) {
        const b = base && base.get(rid(rec.id));
        cur[i] = b && !same(cur[i], b) ? mergeRecord(b, rec, cur[i]) : rec;
        continue;
      }
      if (!('a' in item)) { cur.push(rec); at.set(rid(rec.id), cur.length - 1); continue; }   // deleted there, changed here: keep
      let pos = 0;
      if (item.a != null) {
        const j = at.get(rid(item.a));
        pos = j === undefined ? cur.length : j + 1;
      }
      cur.splice(pos, 0, rec);
      at = index();
    }
    return JSON.stringify(cur);
  }

  function makePatch(baseText, nextText) {
    const full = { full: nextText == null ? null : nextText };
    if (baseText == null || nextText == null || baseText === nextText) return baseText === nextText ? { set: [], del: [] } : full;
    const baseList = parse(baseText), nextList = parse(nextText);
    const base = recordList(baseList), next = recordList(nextList);
    if (!base || !next) return full;
    const del = [];
    for (const [k, rec] of base) if (!next.has(k)) del.push([rec.id, recHash(rec)]);
    // The records both have must keep their order; else send it whole.
    const common = nextList.filter((x) => base.has(rid(x.id))).map((x) => rid(x.id));
    let p = 0;
    for (const x of baseList) if (next.has(rid(x.id))) { if (common[p] !== rid(x.id)) return full; p++; }
    const set = [];
    let prev = null;
    for (const rec of nextList) {
      const b = base.get(rid(rec.id));
      if (!b) set.push({ r: rec, a: prev });
      else if (JSON.stringify(b) !== JSON.stringify(rec)) set.push({ r: rec });
      prev = rec.id;
    }
    const patch = { set, del };
    if (JSON.stringify(patch).length > nextText.length * 0.6) return full;
    if (applyPatch(baseText, patch) !== nextText) return full;
    return patch;
  }

  const patchSize = (patch) => JSON.stringify(patch).length;

  if (typeof module === 'object' && module.exports) module.exports = { merge3, makePatch, applyPatch, hashText, patchSize };
  if (!root || !root.document) return;

  /* ------------------------------------------------------------ set-up -- */

  const doc = root.document;
  const config = root.SMART_RETAIL_CONFIG || {};
  const T = root.SRTransfer113;
  const Codec = root.SRTransferCodec113;
  const STATE_KEY = 'sr119-state';
  const DEVICE_KEY = 'sr119-device';
  const BOUND_KEY = 'SellerSmart.workspace113';
  const IDB_SYNC = { 'smart-retail-analytics91': 'analytics', 'uzum-analytics-pro': 'uzum' };
  const STORAGE_DEBOUNCE_MS = 800;
  const IDB_DEBOUNCE_MS = 2500;
  /* The ERP's analytics database announces a change every few seconds even
     when nobody works (its own bookkeeping), and it is sent as one packed
     blob: at most once a minute, and without showing "Yuborilmoqda". */
  const IDB_MIN_INTERVAL_MS = 60000;
  const REMOTE_DEBOUNCE_MS = 300;    // gather keys another device saved together
  const CATCHUP_MS = 120000;         // re-check erp119_head for missed events
  const RETRY_MAX_MS = 60000;
  const BATCH_BYTES = 4 * 1024 * 1024;

  const rawGet = Storage.prototype.getItem;
  const rawSet = Storage.prototype.setItem;
  const rawRemove = Storage.prototype.removeItem;
  const rawKey = Storage.prototype.key;
  const rawLength = Object.getOwnPropertyDescriptor(Storage.prototype, 'length').get;
  const store = root.localStorage;
  const lsGet = (k) => { try { return rawGet.call(store, k); } catch (_) { return null; } };
  const lsSet = (k, v) => { try { rawSet.call(store, k, v); } catch (_) { /* quota */ } };
  const lsKeys = () => { const a = []; const n = rawLength.call(store); for (let i = 0; i < n; i++) a.push(rawKey.call(store, i)); return a; };

  let resolveReady, rejectReady;
  const ready = new Promise((ok, no) => { resolveReady = ok; rejectReady = no; });
  ready.catch(() => {});
  /* The ERP (patched by server/erp119.mjs) asks erpUserId() which employee
     to open as (null: the administrator), and calls employeeSaved() after
     the owner saves an employee. */
  root.SRCloud119 = {
    ready,
    get status() { return statusInfo(); },
    erpUserId: () => erpUserId,
    employeeSaved: (employee, password, creating) => { employeeSaved(employee, password, creating).catch((e) => toast(String(e.message || e), true)); },
    verifyPassword: (username, password) => verifyPassword(username, password)
  };

  function say(text) {
    const el = doc.getElementById('message');
    if (el) el.textContent = text;
  }

  function fail(text) {
    rejectReady(new Error(text));
  }

  if (!T || !Codec || !root.supabase || !config.supabaseUrl || !config.supabaseAnonKey) {
    fail('Server sozlamasi topilmadi (app-config / supabase.js). / Нет настроек сервера.');
    return;
  }

  const client = root.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: { storageKey: 'sr119-auth', persistSession: true, autoRefreshToken: true }
  });

  const DEVICE = (() => {
    let id = lsGet(DEVICE_KEY);
    if (!id) { id = (root.crypto?.randomUUID?.() || String(Math.random()).slice(2)).slice(0, 36); lsSet(DEVICE_KEY, id); }
    return id;
  })();

  /* ------------------------------------------------------------- state -- */

  let ws = null;             // workspace id (owner's user id)
  let epoch = 0;             // goes up each time a backup is restored onto the server
  let wsOwner = false;       // this account owns the workspace (else: staff)
  let erpUserId = null;      // staff: the ERP employee this account opens as
  let userId = null;
  let email = '';
  // The id the ERP binds its local data to: a restore makes a new one, so
  // every device replaces its copy with the restored data.
  const wsId = () => (epoch ? ws + ':r' + epoch : ws);
  const known = new Map();   // server key -> { rev, value } as last agreed with the server
  const pending = new Set(); // server keys changed here and not yet accepted
  // Staff: keys the server keeps from this account (server/scope119.mjs).
  // Never sent; the IndexedDB databases stay on an employee's device.
  const withheld = new Set();
  /* Keys the server holds for other SellerSmart pages, never used by ERP
     119.3: the Uzum analytics page's state (copied in by erp119_seed from
     workspace_kv) can be several megabytes and alone fill the browser's
     localStorage quota ("exceeded the quota" while opening the ERP). They
     stay on the server untouched; this page neither downloads, stores nor
     writes them. */
  const SERVER_ONLY = new Set(['srerp_analytics_parent_state']);
  /* The interface language is this device's own setting, not workspace
     data (the old page did the same: public/assets/erp-page.js
     DEVICE_PREFERENCE): a cashier who chose Russian must not switch the
     owner's screen. It stays in this browser: never sent, never taken from
     the server (older copies there are ignored), kept when the ERP is
     loaded from the server, and left out of server restores. */
  const DEVICE_PREFERENCE = /^srerp_interface_language_v\d+$/;
  /* The return's recovery journal (storage101) describes this device's
     own half-written return; on another device it would restore that
     device's data to this one's old values. It stays here. */
  const DEVICE_JOURNALS = new Set(['srerp_returns_recovery_v101']);
  const deviceOnly = (key) => DEVICE_PREFERENCE.test(key) || DEVICE_JOURNALS.has(key);
  const staffSkips = (key) => SERVER_ONLY.has(key) || deviceOnly(key) || (!wsOwner && (withheld.has(key) || key.startsWith('idb:')));
  let lastToken = '';
  const remoteNewer = new Set();
  let owner = false;         // this tab holds the ERP's single-writer lock
  let mode = 'starting';     // starting | synced | pending | offline | error | auth
  let lastError = '';
  let paused = 0;
  let inflight = null;
  let timer = null;
  let retryMs = 2000;
  let idbDueAt = 0;          // the packed databases are not sent before this time
  const incoming = new Set();  // keys another device changed, to be fetched
  let incomingTimer = null;
  let pulling = false;
  let pullAgain = false;
  let pullRetryMs = 2000;
  const uiKeys = new Set();    // applied from another device, screen not redrawn yet
  let uiTimer = null;
  const visiblePending = () => { let n = 0; for (const k of pending) if (!k.startsWith('idb:')) n++; return n; };
  const nextDelay = () => (visiblePending() ? STORAGE_DEBOUNCE_MS : Math.max(IDB_DEBOUNCE_MS, idbDueAt - Date.now()));

  function loadState() {
    try { return JSON.parse(lsGet(STATE_KEY) || 'null') || {}; } catch (_) { return {}; }
  }
  function saveState() {
    const revs = {};
    for (const [k, v] of known) if (v.rev != null) revs[k] = v.rev;
    lsSet(STATE_KEY, JSON.stringify({ ws, epoch, owner: wsOwner, user: userId, revs, dirty: [...pending] }));
  }

  /* ----------------------------------------------------------- helpers -- */

  function setCookie(session) {
    const parts = ['sr-access-token=' + encodeURIComponent(session ? session.access_token : ''), 'Path=/', 'SameSite=Lax'];
    parts.push('Max-Age=' + (session ? Math.max(60, (session.expires_in || 3600)) : 0));
    if (root.location.protocol === 'https:') parts.push('Secure');
    doc.cookie = parts.join('; ');
  }

  function toLogin(reason) {
    setCookie(null);
    root.location.replace('/login.html' + (reason ? '?session=' + encodeURIComponent(reason) : ''));
  }

  function isNetworkError(error) {
    const text = String(error?.message || error || '');
    return !root.navigator.onLine || /fetch|network|timeout|Load failed|ECONN/i.test(text);
  }

  async function rpc(name, args) {
    const { data, error } = await client.rpc(name, args || {});
    if (error) throw Object.assign(new Error(error.message || name + ' failed'), { code: error.code, status: error.status });
    return data;
  }

  function toBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function fromBase64(text) {
    const s = atob(text);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  const spec = (id) => T.registry.find((x) => x.id === id);
  const serverKeyForIdb = (name) => IDB_SYNC[name] ? 'idb:' + IDB_SYNC[name] : null;

  // Reads one of the ERP's IndexedDB databases without creating it.
  function readDb(s) {
    return new Promise((resolve, reject) => {
      const result = { id: s.id, name: s.name, version: s.version, stores: Object.fromEntries(s.stores.map((n) => [n, []])) };
      let absent = false;
      const req = root.indexedDB.open(s.name);
      req.onupgradeneeded = () => { absent = true; req.transaction.abort(); };
      req.onerror = () => (absent ? resolve(result) : reject(req.error));
      req.onblocked = () => reject(new Error('Baza boshqa oynada band: ' + s.name));
      req.onsuccess = () => {
        const db = req.result;
        const present = s.stores.filter((n) => db.objectStoreNames.contains(n));
        if (!present.length) { db.close(); resolve(result); return; }
        const tx = db.transaction(present, 'readonly');
        for (const n of present) {
          const cur = tx.objectStore(n).openCursor();
          cur.onsuccess = () => { const c = cur.result; if (c) { result.stores[n].push({ key: c.key, value: c.value }); c.continue(); } };
        }
        tx.oncomplete = () => { db.close(); resolve(result); };
        tx.onerror = tx.onabort = () => { db.close(); reject(tx.error || new Error('IndexedDB o‘qilmadi: ' + s.name)); };
      };
    });
  }

  /* A packed database carries its creation time, so two packs of the same
     data differ byte for byte. sig is what is compared instead: the
     manifest's per-file sha256 list, which depends on the content only. */
  async function packDb(id) {
    const d = await readDb(spec(id));
    const { blob, manifest } = await Codec.pack({ stores: d.stores });
    const empty = Object.values(d.stores).every((rows) => !rows.length);
    return {
      value: toBase64(new Uint8Array(await blob.arrayBuffer())),
      sig: empty ? null : JSON.stringify(manifest.entries.map((e) => [e.path, e.sha256]))
    };
  }

  async function unpackDb(id, text) {
    const s = spec(id);
    const { snapshot } = await Codec.unpack(new Blob([fromBase64(text)]));
    const stores = Object.fromEntries(s.stores.map((n) => [n, Array.isArray(snapshot?.stores?.[n]) ? snapshot.stores[n] : []]));
    return { id: s.id, name: s.name, version: s.version, stores };
  }

  const emptyDb = (id) => { const s = spec(id); return { id: s.id, name: s.name, version: s.version, stores: Object.fromEntries(s.stores.map((n) => [n, []])) }; };

  // The current local value of a server key as it would be sent, and the
  // signature it is compared by (the value itself for localStorage keys).
  async function localValue(key) {
    if (key.startsWith('idb:')) return packDb(key.slice(4));
    const value = lsGet(key);
    return { value, sig: value };
  }

  /* -------------------------------------------------------- server I/O -- */

  /* An employee gets the workspace from the app server, cut to what the
     ERP's rules give them (server/kv119.mjs); erp119_kv itself is the
     owner's only. */
  async function fetchAll() {
    if (!wsOwner) {
      const { rows } = await api('/api/erp119/pull');
      withheld.clear();
      const shown = [];
      for (const r of rows || []) {
        if (r.withheld) withheld.add(r.key);
        else if (!SERVER_ONLY.has(r.key) && !deviceOnly(r.key)) shown.push(r);
      }
      return shown;
    }
    const rows = [];
    for (let from = 0; ; from += 200) {
      const { data, error } = await client.from('erp119_kv').select('key,value,revision').not('key', 'in', '(' + [...SERVER_ONLY].join(',') + ')').order('key').range(from, from + 199);
      if (error) throw Object.assign(new Error(error.message), { code: error.code });
      rows.push(...data.filter((r) => !deviceOnly(r.key)));
      if (data.length < 200) break;
    }
    return rows;
  }

  // Builds the ERP's snapshot from server rows. chat and imports always come
  // from this device; analytics/uzum from the server, or from this device if
  // the server has none yet and this device already belongs to the workspace.
  async function buildSnapshot(rows, { localFallback }) {
    const storage = {};
    const dbs = {};
    for (const r of rows) {
      if (r.key.startsWith('idb:')) dbs[r.key.slice(4)] = r.value;
      else if (T.keyAllowed(r.key)) storage[r.key] = r.value;
    }
    // This device's own settings stay as they are.
    for (const k of lsKeys()) {
      if (!deviceOnly(k)) continue;
      const v = lsGet(k);
      if (typeof v === 'string') storage[k] = v;
    }
    const databases = [];
    for (const s of T.registry) {
      if (s.id === 'chat' || s.id === 'imports') databases.push(await readDb(s));
      else if (dbs[s.id] != null) databases.push(await unpackDb(s.id, dbs[s.id]));
      else databases.push(localFallback ? await readDb(s) : emptyDb(s.id));
    }
    return { schema: 1, storage, databases, legacyPending: [] };
  }

  /* -------------------------------------------------------------- push -- */

  function schedule(delay) {
    root.clearTimeout(timer);
    timer = root.setTimeout(() => { timer = null; flush(); }, delay);
  }

  function updateMode() {
    if (mode === 'auth' || mode === 'error' || mode === 'offline') { render(); return; }
    mode = visiblePending() ? 'pending' : 'synced';
    render();
  }

  function flush() {
    if (inflight) return inflight;
    if (mode === 'restored') { render(); return Promise.resolve(); }
    if (!owner || paused || !ws || !pending.size) { updateMode(); return Promise.resolve(); }
    inflight = (async () => {
      try {
        await pushPending();
        retryMs = 2000;
        if (!pending.size) lastError = '';
        if (mode !== 'auth') mode = visiblePending() ? 'pending' : 'synced';
      } catch (error) {
        if (/workspace was restored/.test(error.message || '')) {
          // A backup was restored onto the server after this page loaded:
          // its edits belong to the old data. Stop; the chip asks to reload.
          mode = 'restored';
          lastError = 'Server baza zaxiradan tiklangan. Sahifani yangilang.';
          inflight = null;
          render();
          return;
        }
        if (error.code === 'PGRST301' || error.status === 401 || /JWT|jwt/.test(error.message)) {
          const { data } = await client.auth.refreshSession().catch(() => ({ data: {} }));
          if (!data?.session) mode = 'auth';
        } else {
          mode = isNetworkError(error) ? 'offline' : 'error';
        }
        lastError = String(error.message || error);
        schedule(retryMs);
        retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
      } finally {
        inflight = null;
        render();
      }
      if (pending.size && !timer && !paused) schedule(nextDelay());
    })();
    return inflight;
  }

  async function pushPending() {
    for (let round = 0; round < 4 && pending.size; round++) {
      const entries = [];
      let bytes = 0;
      const sigs = new Map();
      for (const key of [...pending]) {
        if (staffSkips(key)) { pending.delete(key); continue; }
        if (key.startsWith('idb:') && Date.now() < idbDueAt) continue;   // stays queued
        if (key.startsWith('idb:')) idbDueAt = Date.now() + IDB_MIN_INTERVAL_MS;
        const { value, sig } = await localValue(key);
        const k = known.get(key);
        if (k && k.sig !== undefined && k.sig === sig) { pending.delete(key); continue; }
        if (!k && sig == null) { pending.delete(key); continue; }
        sigs.set(key, sig);
        // A record list goes as the records that changed since the value
        // the server and this device last agreed on.
        const patch = key.startsWith('idb:') ? null
          : (k && k.rev != null && typeof k.value === 'string' ? makePatch(k.value, value) : { full: value });
        entries.push({ key, value, base: k ? k.rev : null, patch });
        bytes += (patch ? patchSize(patch) : (value ? value.length : 0)) + key.length;
        if (bytes > BATCH_BYTES || entries.length >= 200) break;
      }
      saveState();
      if (!entries.length) return;
      const sent = new Map(entries.map((e) => [e.key, e]));
      const dbEntries = entries.filter((e) => e.key.startsWith('idb:')).map(({ key, value, base }) => ({ key, value, base }));
      const recEntries = entries.filter((e) => !e.key.startsWith('idb:'));
      const results = [];
      if (dbEntries.length) results.push(...(await rpc('erp119_put', { p_entries: dbEntries, p_device: DEVICE, p_epoch: epoch }) || []));
      if (recEntries.length) results.push(...(await sendEntries(recEntries) || []));
      for (const r of results) {
        const e = sent.get(r.key);
        if (!e) continue;
        if (r.status === 'ok') {
          const isDb = r.key.startsWith('idb:');
          // Merged on the server with another device's edit: the result
          // comes back as a patch of what was sent (or whole).
          let agreed = e.value;
          if (!isDb && (r.patch || r.value !== undefined)) {
            agreed = r.patch ? applyPatch(e.value, r.patch) : r.value;
            if (r.patch && (agreed == null || hashText(agreed) !== r.sum)) agreed = await fetchWhole(r.key);
          }
          if (agreed === undefined) {
            // Result not known here: the next write goes whole and merges.
            known.set(r.key, { rev: r.revision, value: undefined, sig: undefined });
            remoteNewer.delete(r.key);
            continue;
          }
          known.set(r.key, { rev: r.revision, value: isDb ? undefined : agreed, sig: isDb ? sigs.get(r.key) : agreed });
          const now = (await localValue(r.key)).sig;
          if (now === sigs.get(r.key)) {
            if (!isDb && agreed !== e.value && agreed != null) writeLocal(r.key, agreed);
            pending.delete(r.key);
          } else if (!isDb && agreed !== e.value && agreed != null) {
            // Changed here again while the request was out: keep that edit
            // and the other device's records; it stays queued.
            const merged = merge3(e.value, now, agreed);
            if (merged != null && merged !== now) writeLocal(r.key, merged);
          }
          remoteNewer.delete(r.key);
        } else if (r.status === 'conflict') {
          await resolveConflict(r, e);
        } else if (r.status === 'forbidden') {
          pending.delete(r.key);
          known.set(r.key, { rev: known.get(r.key)?.rev ?? null, value: e.value, sig: sigs.get(r.key) });
          lastError = r.error || ('Bu hisobga ' + r.key + ' ni o‘zgartirish ruxsat etilmagan.');
        }
      }
      saveState();
    }
  }

  // An app server older than the record-level routes: whole values.
  let patchApi = true;

  async function sendEntries(entries) {
    if (patchApi) {
      try {
        return await api('/api/erp119/patch', { method: 'POST', body: JSON.stringify({ entries: entries.map((e) => ({ key: e.key, base: e.base, patch: e.patch })), device: DEVICE, epoch }) });
      } catch (error) {
        if (error.status !== 404) throw error;
        patchApi = false;
      }
    }
    const plain = entries.map(({ key, value, base }) => ({ key, value, base }));
    return wsOwner
      ? rpc('erp119_put', { p_entries: plain, p_device: DEVICE, p_epoch: epoch })
      : api('/api/erp119/put', { method: 'POST', body: JSON.stringify({ entries: plain, device: DEVICE, epoch }) });
  }

  // Writes a value the server agreed on into this device's copy.
  function writeLocal(key, value) {
    if (applyRemote([[key, value]])) { queueUi([key]); return; }
    T.assertWritable();
    root.localStorage.setItem(key, value);   // through the ERP's gate
    remoteNewer.add(key);
  }

  async function resolveConflict(r, sentEntry) {
    const key = r.key;
    const base = known.get(key);
    const theirs = r.value == null ? null : r.value;
    let merged;
    if (key.startsWith('idb:')) merged = sentEntry.value;   // whole-database blobs: this device wins
    else merged = merge3(base && base.value !== undefined ? base.value : null, sentEntry.value, theirs);
    // Next attempt is based on what the server has now. For an IndexedDB
    // blob there is no comparable signature of "theirs": leave it unknown
    // so the local database is re-sent.
    known.set(key, { rev: r.revision, value: theirs, sig: key.startsWith('idb:') ? undefined : theirs });
    if (!key.startsWith('idb:') && merged !== sentEntry.value && merged != null) {
      // The other side's records go into this device's copy now; the merged
      // value stays queued and is sent on top of the server's revision.
      writeLocal(key, merged);
    }
    if (merged === theirs) pending.delete(key);
    else pending.add(key);
  }

  function onInvalidated(event) {
    if (!owner) return;
    let visible = false;
    let added = false;
    for (const k of event?.keys || []) {
      let key = null;
      if (k.startsWith('idb:')) key = serverKeyForIdb(k.slice(4));
      else if (T.keyAllowed(k)) key = k;
      if (!key || staffSkips(key)) continue;
      if (!key.startsWith('idb:') && !pending.has(key)) {
        // Rewritten with the value the server already has (or just applied
        // from another device): nothing to send.
        const k0 = known.get(key);
        if (k0 && k0.sig !== undefined && lsGet(key) === k0.sig) continue;
      }
      pending.add(key);
      added = true;
      if (!key.startsWith('idb:')) visible = true;
    }
    if (!added) return;
    saveState();
    updateMode();
    if (visible) schedule(STORAGE_DEBOUNCE_MS);
    else if (!timer) schedule(nextDelay());
  }

  /* ---------------------------------------------------------- realtime -- */

  function subscribeRealtime() {
    client.channel('erp119-' + ws)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'erp119_head', filter: 'workspace_id=eq.' + ws }, (payload) => {
        const row = payload.new && payload.new.key ? payload.new : null;
        if (!row || row.device === DEVICE || staffSkips(row.key)) return;
        // The packed analytics/uzum databases change all the time and are
        // only loaded when the ERP opens; no prompt for them.
        if (row.key.startsWith('idb:') || row.deleted) return;
        const k = known.get(row.key);
        if (k && k.rev != null && Number(k.rev) >= Number(row.revision)) return;
        incoming.add(row.key);
        schedulePull(REMOTE_DEBOUNCE_MS);
      })
      .subscribe((status) => { if (status === 'SUBSCRIBED') catchUp(); });
  }

  function frameWindow() {
    try { return doc.getElementById('smartRetailErpFrame')?.contentWindow || null; } catch (_) { return null; }
  }

  // Writes values from the server into the ERP's storage without going
  // through its access gate (they are already what this account may hold)
  // and without announcing a write (nothing to send back).
  function applyRemote(rows) {
    const fw = frameWindow();
    if (!fw || typeof fw.sr119ApplyRemote !== 'function') return false;
    fw.sr119ApplyRemote(rows);
    return true;
  }

  function schedulePull(delay) {
    if (incomingTimer) return;
    incomingTimer = root.setTimeout(() => { incomingTimer = null; pullIncoming(); }, delay);
  }

  /* What changed in these keys since this device's copy: the app server
     answers with a record-level patch of the value this account holds
     (checked against its sum) or the whole value. */
  async function fetchChanges(keys) {
    if (!patchApi) return fetchKeys(keys);
    const rows = [];
    const ask = async (list) => {
      try {
        return await api('/api/erp119/changes?q=' + encodeURIComponent(JSON.stringify(list)));
      } catch (error) {
        if (error.status !== 404) throw error;
        patchApi = false;
        return null;
      }
    };
    for (let i = 0; i < keys.length; i += 100) {
      const part = keys.slice(i, i + 100);
      const r = await ask(part.map((key) => {
        const k = known.get(key);
        return { key, base: k && k.rev != null && typeof k.value === 'string' ? Number(k.rev) : null };
      }));
      if (!r) return fetchKeys(keys);
      const again = [];
      const take = (x) => {
        if (x.withheld) { if (!wsOwner) withheld.add(x.key); return; }
        if (x.same) return;
        if (x.patch) {
          const base = known.get(x.key)?.value;
          const v = typeof base === 'string' ? applyPatch(base, x.patch) : null;
          if (v != null && hashText(v) === x.sum) rows.push({ key: x.key, revision: x.revision, value: v });
          else again.push(x.key);
          return;
        }
        rows.push({ key: x.key, revision: x.revision, value: x.value });
      };
      for (const x of r.rows || []) take(x);
      if (again.length) {
        const whole = await ask(again.map((key) => ({ key, base: null })));
        if (!whole) return fetchKeys(keys);
        for (const x of whole.rows || []) if (!x.patch) take(x);
      }
    }
    return rows;
  }

  // The whole current value of one key (undefined: could not be fetched).
  async function fetchWhole(key) {
    try {
      const r = await api('/api/erp119/changes?q=' + encodeURIComponent(JSON.stringify([{ key, base: null }])));
      const x = (r.rows || [])[0];
      return x && !x.withheld && !x.patch ? x.value : undefined;
    } catch (_) { return undefined; }
  }

  async function fetchKeys(keys) {
    const rows = [];
    for (let i = 0; i < keys.length; i += 100) {
      const part = keys.slice(i, i + 100);
      if (wsOwner) {
        const { data, error } = await client.from('erp119_kv').select('key,value,revision').in('key', part);
        if (error) throw Object.assign(new Error(error.message), { code: error.code });
        rows.push(...data);
      } else {
        const r = await api('/api/erp119/pull?keys=' + encodeURIComponent(JSON.stringify(part)));
        for (const x of r.rows || []) {
          if (x.withheld) withheld.add(x.key);
          else rows.push(x);
        }
      }
    }
    return rows;
  }

  async function pullIncoming() {
    if (pulling) { pullAgain = true; return; }
    if (mode === 'restored' || !ws || !incoming.size) return;
    const fw = frameWindow();
    if (!fw || typeof fw.sr119ApplyRemote !== 'function') {
      // ERP without the hook (not booted yet, or an old cached page): the
      // old way, a prompt to reload.
      for (const k of incoming) remoteNewer.add(k);
      incoming.clear();
      render();
      return;
    }
    const all = [...incoming];
    incoming.clear();
    // A key changed here too: the next write gets a conflict and merges it.
    const keys = all.filter((k) => !pending.has(k));
    if (keys.length < all.length && owner) schedule(0);
    if (!keys.length) return;
    pulling = true;
    try {
      const rows = await fetchChanges(keys);
      const apply = [];
      for (const r of rows) {
        if (staffSkips(r.key) || r.key.startsWith('idb:') || !T.keyAllowed(r.key) || typeof r.value !== 'string') continue;
        if (pending.has(r.key)) continue;                     // changed here meanwhile: merged on the next write
        const k = known.get(r.key);
        if (k && k.rev != null && Number(k.rev) >= Number(r.revision)) continue;
        const local = lsGet(r.key);
        // An edit made here that is not queued yet: never overwrite it; the
        // write that follows merges both.
        if (k && k.sig !== undefined && local !== k.sig) { pending.add(r.key); continue; }
        known.set(r.key, { rev: r.revision, value: r.value, sig: r.value });
        remoteNewer.delete(r.key);
        if (local !== r.value) apply.push([r.key, r.value]);
      }
      if (apply.length) { applyRemote(apply); queueUi(apply.map((a) => a[0])); }
      saveState();
      if (pending.size && owner) schedule(nextDelay());
      pullRetryMs = 2000;
    } catch (error) {
      for (const k of keys) incoming.add(k);
      if (error.status === 401 || /JWT/i.test(error.message || '')) await client.auth.refreshSession().catch(() => {});
      root.setTimeout(() => schedulePull(0), pullRetryMs);
      pullRetryMs = Math.min(pullRetryMs * 2, RETRY_MAX_MS);
    } finally {
      pulling = false;
      render();
      if (pullAgain) { pullAgain = false; schedulePull(0); }
    }
  }

  // Changes this device missed (asleep, connection lost): erp119_head holds
  // only keys and revisions, so this check is small.
  async function catchUp() {
    if (!ws || !owner || mode === 'restored') return;
    try {
      const { data, error } = await client.from('erp119_head').select('key,revision,deleted').eq('workspace_id', ws);
      if (error) return;
      for (const h of data || []) {
        if (h.deleted || h.key.startsWith('idb:') || staffSkips(h.key)) continue;
        const k = known.get(h.key);
        if (k && k.rev != null && Number(k.rev) >= Number(h.revision)) continue;
        incoming.add(h.key);
      }
      if (incoming.size) schedulePull(0);
    } catch (_) { /* next time */ }
  }

  /* The ERP draws each screen from storage when it is shown: after values
     from another device are written, the open screen is shown again — but
     not while the user is typing or has a dialog open (that would lose
     their input); then a little later. */
  function queueUi(keys) {
    for (const k of keys) uiKeys.add(k);
    if (!uiTimer) uiTimer = root.setTimeout(refreshUi, 250);
  }

  function userBusy(fw) {
    const d = fw.document;
    if (d.querySelector('.modal.show, dialog[open], .swal2-container')) return true;
    const a = d.activeElement;
    if (!a || a === d.body) return false;
    if (a.isContentEditable || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT') return true;
    if (a.tagName === 'INPUT' && !/^(button|checkbox|radio|submit|reset|file|range|color)$/i.test(a.type) && a.value) return true;
    return false;
  }

  function refreshUi() {
    uiTimer = null;
    const fw = frameWindow();
    if (!fw || !uiKeys.size) { uiKeys.clear(); return; }
    let busy = doc.hidden;
    try { busy = busy || userBusy(fw); } catch (_) { /* */ }
    if (busy) { uiTimer = root.setTimeout(refreshUi, 1500); return; }
    const keys = [...uiKeys];
    uiKeys.clear();
    try {
      const d = fw.document;
      if (keys.includes(USERS_KEY)) fw.emp70?.revalidate?.();
      for (const name of ['srerp:products-changed', 'smart-retail-products-change', 'srerp:pos-data91', 'srerp:inventory102']) {
        fw.dispatchEvent(new fw.CustomEvent(name, { detail: { source: 'SR119', type: 'REMOTE', keys } }));
      }
      const section = d.querySelector('.view-section.active');
      const view = section?.id?.replace(/^view-/, '');
      if (view && typeof fw.switchView === 'function') {
        const boxes = [d.scrollingElement, section, ...section.querySelectorAll('.table-responsive')].filter(Boolean);
        const at = boxes.map((el) => [el, el.scrollTop, el.scrollLeft]);
        fw.switchView(view);
        for (const [el, top, left] of at) { el.scrollTop = top; el.scrollLeft = left; }
      }
    } catch (error) {
      console.warn('SellerSmart: ekranni yangilashda xato', error);
    }
  }

  /* ---------------------------------------------------------------- UI -- */

  let chip, menu;
  function render() {
    if (!doc.body || !ws) return;
    if (!chip) {
      chip = doc.createElement('button');
      chip.type = 'button';
      chip.id = 'sr119Status';
      chip.style.cssText = 'position:fixed;left:10px;bottom:10px;z-index:2147483600;border:0;border-radius:999px;padding:6px 12px;font:600 12px system-ui;color:#fff;box-shadow:0 2px 10px #0006;cursor:pointer;opacity:.92';
      chip.onclick = toggleMenu;
      doc.body.append(chip);
    }
    const n = visiblePending();
    const view = {
      starting: ['#475569', 'Ulanmoqda…'],
      synced: ['#15803d', '● Serverda saqlangan'],
      pending: ['#b45309', '● Yuborilmoqda: ' + n],
      offline: ['#475569', '● Internet yo‘q — navbatda: ' + n],
      error: ['#b91c1c', '● Saqlash xatosi — navbatda: ' + n],
      auth: ['#b91c1c', '● Qayta kiring — navbatda: ' + n],
      restored: ['#1d4ed8', '↻ Baza zaxiradan tiklandi — yangilash']
    }[mode] || ['#475569', mode];
    const newer = remoteNewer.size && mode !== 'restored';
    chip.style.background = newer ? '#1d4ed8' : view[0];
    chip.textContent = newer ? '↻ Boshqa qurilmada o‘zgarish bor — yangilash' : view[1];
    chip.title = lastError || '';
  }

  // Short notice above the status chip (employee accounts, chat import).
  function toast(text, bad) {
    if (!doc.body) return;
    const n = doc.createElement('div');
    n.setAttribute('role', bad ? 'alert' : 'status');
    n.style.cssText = 'position:fixed;left:10px;bottom:48px;z-index:2147483601;max-width:min(420px,calc(100vw - 20px));padding:10px 14px;border-radius:10px;font:13px/1.4 system-ui;color:#fff;box-shadow:0 6px 24px #0007;background:' + (bad ? '#b91c1c' : '#15803d');
    n.textContent = text;
    doc.body.append(n);
    root.setTimeout(() => n.remove(), bad ? 9000 : 5000);
  }

  function toggleMenu() {
    if (mode === 'restored') { root.location.reload(); return; }
    if (remoteNewer.size && !pending.size) { root.location.reload(); return; }
    if (menu) { menu.remove(); menu = null; return; }
    menu = doc.createElement('div');
    menu.style.cssText = 'position:fixed;left:10px;bottom:46px;z-index:2147483600;background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:12px;padding:12px;font:13px system-ui;min-width:240px;box-shadow:0 8px 30px #0008';
    const line = (t) => { const p = doc.createElement('div'); p.textContent = t; p.style.margin = '4px 0'; return p; };
    const button = (t, fn) => { const b = doc.createElement('button'); b.type = 'button'; b.textContent = t; b.style.cssText = 'display:block;width:100%;margin-top:8px;padding:8px;border:0;border-radius:8px;background:#334155;color:#fff;font:inherit;cursor:pointer'; b.onclick = fn; return b; };
    menu.append(line(email || ''), line('Navbatda: ' + pending.size + (owner ? '' : ' (faqat ko‘rish oynasi)')));
    if (lastError) menu.append(line(lastError));
    menu.append(button('Hozir yuborish', () => { retryMs = 2000; if (mode !== 'auth') mode = 'pending'; flush(); }));
    menu.append(button('Yangilash (serverdan qayta yuklash)', () => root.location.reload()));
    menu.append(button('Chiqish', signOut));
    doc.body.append(menu);
  }

  async function signOut() {
    idbDueAt = 0;   // send the analytics database now too
    if (pending.size) {
      await flush();
      if (pending.size && !root.confirm(pending.size + ' ta o‘zgarish hali serverga yetmadi. Ular shu qurilmada qoladi va keyingi kirishda yuboriladi. Chiqilsinmi?')) return;
    }
    await client.auth.signOut({ scope: 'local' }).catch(() => {});
    toLogin();
  }

  function statusInfo() {
    let rev = 0;
    for (const v of known.values()) if (v.rev != null && Number(v.rev) > rev) rev = Number(v.rev);
    const label = { synced: 'Serverda saqlangan', pending: 'Yuborilmoqda', offline: 'Internet yo‘q', error: 'Saqlash xatosi', auth: 'Qayta kirish kerak', starting: 'Ulanmoqda' }[mode] || mode;
    return { workspaceId: wsId(), state: mode, label, pending: pending.size, revision: rev };
  }

  /* --------------------------------------------------------- employees -- */

  const norm = (v) => String(v ?? '').trim().normalize('NFKC').toLowerCase();
  const USERS_KEY = 'srerp_auth_users_v6';

  function loginOf(mail) {
    const e = String(mail || '').toLowerCase();
    const suffix = '@' + String(config.staffEmailDomain || 'staff.sellersmart.uz').toLowerCase();
    return e.endsWith(suffix) ? e.slice(0, -suffix.length) : e;
  }

  /* A staff account opens the ERP as the active employee with the same
     login; the owner opens as the administrator (erpUserId stays null).
     Returns an error text when there is no such employee. */
  function resolveIdentity(usersText) {
    erpUserId = null;
    if (wsOwner) return '';
    let list = [];
    try { list = JSON.parse(usersText || '[]') || []; } catch (_) { list = []; }
    const login = loginOf(email);
    const me = Array.isArray(list) && list.find((u) => u && u.active !== false && !u.archived && norm(u.username) === login);
    if (!me) {
      return 'ERP xodimlari ro‘yxatida "' + login + '" loginli faol xodim yo‘q. Egasi ERP → Xodimlar oynasida shu login bilan xodim qo‘shsin (yoki blokdan chiqarsin).\n' +
        'В списке сотрудников ERP нет активного сотрудника с логином "' + login + '".';
    }
    erpUserId = me.id;
    return '';
  }

  async function bearer() {
    const { data } = await client.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) throw Object.assign(new Error('Sessiya tugagan, qayta kiring.'), { status: 401 });
    lastToken = token;
    return token;
  }

  /* The ERP checks a manager's password when they approve a discount on a
     cashier's device, synchronously. An employee's device no longer holds
     password hashes, so the server checks it (a short synchronous request).
     undefined: the owner's device checks locally as before. */
  function verifyPassword(username, password) {
    if (wsOwner) return undefined;
    try {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/erp119/verify', false);
      xhr.setRequestHeader('content-type', 'application/json');
      xhr.setRequestHeader('authorization', 'Bearer ' + lastToken);
      xhr.send(JSON.stringify({ username: String(username || ''), password: String(password || '') }));
      if (xhr.status !== 200) return false;
      return JSON.parse(xhr.responseText).ok === true;
    } catch (_) {
      return false;
    }
  }

  async function api(path, init = {}) {
    const res = await fetch(path, {
      ...init,
      headers: { authorization: 'Bearer ' + (await bearer()), ...(init.body && !(init.body instanceof Blob) ? { 'content-type': 'application/json' } : {}), ...(init.headers || {}) }
    });
    let data = {};
    try { data = await res.json(); } catch (_) { /* empty */ }
    if (!res.ok) throw Object.assign(new Error(data.error || 'HTTP ' + res.status), { status: res.status });
    return data;
  }

  /* The owner saved an employee in the ERP: their SellerSmart login (used
     on any other device) follows. A new employee with a password gets an
     account; a blocked or archived one is blocked; a new password is set. */
  /* Staff accounts made for the old ERP (/erp.html) live only in Supabase
     (profiles.erp_modules); ERP 119.3 opens a staff account as the ERP
     employee with the same login, so until the owner adds that employee in
     ERP → Xodimlar the account cannot open 119.3. Tell the owner which
     logins these are. Nothing is created automatically: the owner chooses
     each employee's role, warehouses and stores there. */
  async function staffNotInErp(usersText) {
    let list = [];
    try { list = JSON.parse(usersText || '[]') || []; } catch (_) { list = []; }
    const have = new Set((Array.isArray(list) ? list : [])
      .filter((u) => u && u.active !== false && !u.archived).map((u) => norm(u.username)));
    const { staff } = await api('/api/staff');
    const missing = (staff || []).filter((s) => s && s.active !== false && s.login && !have.has(norm(s.login))).map((s) => s.login);
    if (!missing.length || !doc.body) return;
    const box = doc.createElement('div');
    box.setAttribute('role', 'alert');
    box.style.cssText = 'position:fixed;right:10px;bottom:48px;z-index:2147483601;max-width:min(440px,calc(100vw - 20px));padding:12px 14px 12px 14px;border-radius:10px;font:13px/1.45 system-ui;color:#1f2937;background:#fef3c7;border:1px solid #f59e0b;box-shadow:0 6px 24px #0005';
    const close = doc.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Yopish');
    close.style.cssText = 'float:right;margin:-6px -6px 0 8px;border:0;background:none;font-size:20px;line-height:1;cursor:pointer;color:#92400e';
    close.onclick = () => box.remove();
    const text = doc.createElement('div');
    text.textContent = missing.length + ' ta xodim hisobi ERP 119.3 xodimlar ro‘yxatida yo‘q, shuning uchun ular ERP ga kira olmaydi: ' + missing.join(', ') +
      '. ERP → Xodimlar oynasida shu loginlar bilan xodim qo‘shing va rol/omborini tanlang (parolni ham shu yerda bering — SellerSmart hisobi shu parolga o‘tadi).\n' +
      'Сотрудники без карточки в ERP 119.3 не могут войти: ' + missing.join(', ') + '. Добавьте их в ERP → Сотрудники с тем же логином.';
    text.style.whiteSpace = 'pre-line';
    box.append(close, text);
    doc.body.append(box);
  }

  async function employeeSaved(employee, password, creating) {
    if (!wsOwner || !employee || employee.id === 'AUTH-ROOT-ADMIN') return;
    const login = norm(employee.username);
    const active = employee.active !== false && !employee.archived;
    if (!/^[a-z0-9_]{3,30}$/.test(login)) {
      if (creating || password) toast('ERP saqlandi, lekin "' + login + '" logini bilan SellerSmart hisobi ochilmadi: login 3–30 belgi, faqat kichik lotin harf, raqam va _ bo‘lsin.', true);
      return;
    }
    const { staff } = await api('/api/staff');
    const found = (staff || []).find((s) => s.login === login);
    if (!found) {
      if (!active) return;
      if (!password) {
        toast('"' + login + '" boshqa qurilmadan kirishi uchun xodimga parol kiriting (kamida 8 belgi) va saqlang.', true);
        return;
      }
      await api('/api/staff', { method: 'POST', body: JSON.stringify({ action: 'create', login, password, name: employee.fullName || login, modules: ['erp119'] }) });
      toast('Xodim hisobi yaratildi. Kirish: erp sahifasida login "' + login + '" va shu parol.');
      return;
    }
    const patch = { action: 'update', id: found.id, active, name: employee.fullName || login };
    if (password) patch.password = password;
    await api('/api/staff', { method: 'POST', body: JSON.stringify(patch) });
    toast(active ? (password ? 'Xodim paroli serverda ham yangilandi.' : 'Xodim hisobi yangilandi.') : 'Xodim hisobi bloklandi: u endi kira olmaydi.');
  }

  /* -------------------------------------------------------------- chat -- */

  /* The ERP's chat runs in "online" mode through this bridge to the chat
     server (server/chat119.mjs): same requests as its own server protocol,
     authenticated with the SellerSmart session instead of a cookie. */
  const chatBridge = {
    async request(path, options = {}) {
      const init = { method: options.method || 'GET' };
      if (options.body instanceof FormData) {
        const file = options.body.get('file');
        init.body = file;
        init.headers = { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name || 'file') };
      } else if (options.body) {
        init.body = options.body;
      }
      return api('/api/chat119' + path, init);
    },
    subscribe(fn) {
      let timer = 0;
      const channel = client.channel('erp119-chat-' + ws)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'erp119_chat_head', filter: 'workspace_id=eq.' + ws }, () => {
          root.clearTimeout(timer);
          timer = root.setTimeout(fn, 150);
        })
        .subscribe();
      return () => { client.removeChannel(channel); };
    },
    async downloadFile(id) {
      const res = await fetch('/api/chat119/files/' + encodeURIComponent(id), { headers: { authorization: 'Bearer ' + (await bearer()) } });
      if (!res.ok) { let m = ''; try { m = (await res.json()).error; } catch (_) { /* */ } throw Object.assign(new Error(m || 'Fayl ochilmadi.'), { status: res.status }); }
      return res.blob();
    }
  };

  // The chat this browser kept before the server existed moves to the
  // (empty) server chat once, with its files.
  async function importLocalChat() {
    const flag = 'sr119-chat-imported:' + ws;
    if (!wsOwner || lsGet(flag)) return;
    const local = await readDb(spec('chat'));
    const state = (local.stores.state || []).find((r) => r.key === 'main')?.value;
    if (!state || !Array.isArray(state.rooms) || !state.rooms.length) { lsSet(flag, 'empty'); return; }
    const { imported } = await api('/api/chat119/import', { method: 'POST', body: JSON.stringify({ state }) });
    if (imported) {
      let files = 0;
      for (const row of local.stores.files || []) {
        const f = row.value;
        if (!f || !f.id || !(f.blob instanceof Blob)) continue;
        try { await api('/api/chat119/import-file?id=' + encodeURIComponent(f.id), { method: 'POST', body: f.blob, headers: { 'content-type': 'application/octet-stream' } }); files++; } catch (_) { /* a file the chat no longer references */ }
      }
      toast('Bu qurilmadagi chat serverga ko‘chirildi (' + state.rooms.length + ' suhbat, ' + files + ' fayl).');
    }
    lsSet(flag, imported ? 'imported' : 'server-had-chat');
  }

  /* ----------------------------------------------------------- restore -- */

  async function restoreEntries(snapshot) {
    const entries = [];
    for (const [key, value] of Object.entries(snapshot?.storage || {})) {
      if (typeof value === 'string' && T.keyAllowed(key) && !deviceOnly(key)) entries.push({ key, value });
    }
    for (const d of snapshot?.databases || []) {
      const id = IDB_SYNC[d.name] || (Object.values(IDB_SYNC).includes(d.id) ? d.id : null);
      if (!id || !d.stores || Object.values(d.stores).every((rows) => !rows || !rows.length)) continue;
      const { blob } = await Codec.pack({ stores: d.stores });
      entries.push({ key: 'idb:' + id, value: toBase64(new Uint8Array(await blob.arrayBuffer())) });
    }
    return entries;
  }

  /* ---------------------------------------------------------- provider -- */

  function makeProvider() {
    return {
      protocol: 1,
      workspaceId: wsId(),
      chat: chatBridge,
      async pause() {
        paused++;
        if (inflight) await inflight;
        let released = false;
        return async () => { if (released) return; released = true; paused--; if (!paused && pending.size) schedule(0); };
      },
      async beforeHydrate() { if (inflight) await inflight; },
      async status() { return statusInfo(); },
      async exportWorkspace() {
        await flush();
        const rows = await fetchAll();
        const snapshot = await buildSnapshot(rows, { localFallback: false });
        for (const d of snapshot.databases) if (d.id === 'chat' || d.id === 'imports') Object.assign(d, emptyDb(d.id));
        const rev = rows.reduce((m, r) => Math.max(m, Number(r.revision) || 0), 0);
        return { complete: true, scope: 'workspace', workspaceId: wsId(), snapshot, snapshotId: 'erp119-' + rev, revision: rev };
      },
      /* Restore a ZIP backup onto the server (owner only, checked by the
         server): upload to a staging area, verify the count, then swap in
         one transaction (supabase/2026-11-28-erp119-team.sql). The data it
         replaces is archived on the server. */
      async stageRestore({ snapshot, operationId }) {
        if (!wsOwner) throw new Error('Zaxirani serverga faqat ish maydoni egasi tiklaydi.');
        await flush();
        const entries = await restoreEntries(snapshot);
        if (!entries.length) throw new Error('Zaxirada tiklanadigan ERP ma’lumoti yo‘q.');
        const stageId = root.crypto.randomUUID();
        await rpc('erp119_restore_begin', { p_stage: stageId, p_operation: operationId, p_expected: entries.length });
        try {
          for (let i = 0; i < entries.length;) {
            const batch = [];
            let bytes = 0;
            while (i < entries.length && batch.length < 200 && (bytes < BATCH_BYTES || !batch.length)) {
              bytes += entries[i].value.length + entries[i].key.length;
              batch.push(entries[i++]);
            }
            await rpc('erp119_restore_rows', { p_stage: stageId, p_entries: batch });
          }
          const check = await rpc('erp119_restore_verify', { p_stage: stageId });
          if (!check || check.verified !== true) throw new Error('Server zaxirani to‘liq qabul qilmadi (' + (check?.received ?? 0) + '/' + entries.length + ').');
        } catch (error) {
          await rpc('erp119_restore_abort', { p_stage: stageId }).catch(() => {});
          throw error;
        }
        return { operationId, verified: true, stageId };
      },
      async commitRestore({ operationId, stageId }) {
        const r = await rpc('erp119_restore_commit', { p_stage: stageId });
        // This page's data is now the old workspace: send nothing more.
        pending.clear();
        mode = 'restored';
        lastError = 'Server baza zaxiradan tiklandi. Sahifani yangilang.';
        lsSet(STATE_KEY, JSON.stringify({ ws, epoch: Number(r.epoch), user: userId, revs: {}, dirty: [] }));
        render();
        return { workspaceId: ws + ':r' + r.epoch, operationId, complete: true };
      },
      async restoreStatus(operationId) {
        const r = await rpc('erp119_restore_status', { p_operation: operationId });
        if (r?.state === 'committed') return { operationId, state: 'committed', complete: true, workspaceId: ws + ':r' + r.epoch };
        if (r?.state === 'staging' || r?.state === 'staged') return { operationId, state: r.state, complete: false };
        return { operationId, state: 'aborted', cleanupComplete: true, complete: false };
      }
    };
  }

  /* ------------------------------------------------------------- start -- */

  async function writerOwner() {
    if (!root.SRWriter101) return true;
    await root.SRWriter101.ready;
    return !!root.SRWriter101.owner;
  }

  function localHasErpData() {
    return lsKeys().some((k) => T.keyAllowed(k));
  }

  async function openOffline(state, why) {
    if (!state.ws || state.user !== userId) {
      fail('Serverga ulanib bo‘lmadi va bu qurilmada shu hisobning bazasi yo‘q. Internetni tekshirib, qayta oching.\n' + why);
      return;
    }
    ws = state.ws;
    epoch = Number(state.epoch) || 0;
    wsOwner = state.owner !== false;
    const who = resolveIdentity(lsGet(USERS_KEY));
    if (who) { fail(who); return; }
    for (const [k, rev] of Object.entries(state.revs || {})) known.set(k, { rev, value: undefined });
    for (const k of state.dirty || []) pending.add(k);
    owner = await writerOwner();
    T.registerProvider(makeProvider());
    await T.boot();
    mode = 'offline';
    lastError = why;
    T.subscribeInvalidation(onInvalidated);
    root.addEventListener('online', () => { mode = 'pending'; flush(); });
    resolveReady();
    render();
    schedule(5000);
  }

  async function start() {
    say('Hisob tekshirilmoqda… / Проверка аккаунта…');
    const { data: { session } } = await client.auth.getSession();
    if (!session) return toLogin('required');
    setCookie(session);
    lastToken = session.access_token;
    userId = session.user.id;
    email = session.user.email || '';
    client.auth.onAuthStateChange((event, s) => {
      if (s) { setCookie(s); lastToken = s.access_token; }
      if (event === 'SIGNED_OUT') { mode = 'auth'; render(); }
    });

    const state = loadState();
    let status;
    try {
      status = await rpc('erp119_status');
    } catch (error) {
      if (isNetworkError(error)) return openOffline(state, String(error.message || error));
      if (error.status === 401 || /JWT/i.test(error.message)) return toLogin('rejected');
      throw error;
    }
    if (!status || !status.workspace_id) return toLogin('rejected');
    if (!status.active) {
      fail('Hisobingiz faol emas yoki ERP ruxsati tugagan. Administratorga murojaat qiling.\nАккаунт не активен или доступ к ERP истёк.');
      return;
    }
    ws = status.workspace_id;
    epoch = Number(status.epoch) || 0;
    wsOwner = !!status.owner;

    // Unsent edits made before a backup was restored onto the server belong
    // to the old data: they are dropped (the server keeps the old data in
    // its archive), never written into the restored workspace.
    if (state.ws === ws && (Number(state.epoch) || 0) !== epoch && (state.dirty || []).length) {
      if (!root.confirm('Server baza zaxiradan tiklangan. Bu qurilmadagi ' + state.dirty.length + ' ta yuborilmagan o‘zgarish eski bazaga tegishli va bekor qilinadi.\n\nБаза на сервере восстановлена из резервной копии. Неотправленные изменения этого устройства будут отменены.')) {
        fail('Bekor qilindi. Avval ZIP zaxira oling, keyin qayta oching.');
        return;
      }
      state.dirty = [];
      state.revs = {};
      lsSet(STATE_KEY, JSON.stringify({ ...state, epoch }));
    }

    if (state.ws && state.ws !== ws && (state.dirty || []).length) {
      fail('Bu qurilmada boshqa hisobning serverga yetmagan ' + state.dirty.length + ' ta o‘zgarishi bor. Avval o‘sha hisob bilan kirib, ularni yuboring.\nНа устройстве есть неотправленные изменения другого аккаунта.');
      return;
    }

    owner = await writerOwner();
    T.registerProvider(makeProvider());

    if (!owner) {
      // Another tab is the ERP's writer; this one only reads.
      const who = resolveIdentity(lsGet(USERS_KEY));
      if (who) { fail(who); return; }
      await T.boot();
      mode = 'synced';
      subscribeRealtime();
      resolveReady();
      render();
      return;
    }

    // Unsent work from the last visit goes first, so the download below
    // cannot overwrite it.
    if (state.ws === ws && (state.dirty || []).length) {
      say('Oldingi o‘zgarishlar yuborilmoqda… / Отправка прошлых изменений…');
      for (const [k, rev] of Object.entries(state.revs || {})) known.set(k, { rev, value: undefined });
      for (const k of state.dirty) pending.add(k);
      try { await pushPending(); } catch (error) {
        if (isNetworkError(error)) return openOffline(state, String(error.message || error));
        throw error;
      }
      if (pending.size) {
        fail('Oldingi o‘zgarishlarni serverga yuborib bo‘lmadi: ' + (lastError || 'noma’lum xato') + '\nСтраница не будет перезаписана, пока изменения не отправлены.');
        return;
      }
    }

    if (!status.seeded && !Number(status.keys)) {
      say('Joriy ma’lumotlar ERP 119.3 ga nusxalanmoqda… / Копирование данных…');
      await rpc('erp119_seed');
    }

    say('Ma’lumotlar serverdan yuklanmoqda… / Загрузка данных с сервера…');
    const rows = await fetchAll();
    const who = resolveIdentity(rows.find((r) => r.key === USERS_KEY)?.value);
    if (who) { fail(who); return; }
    // An employee's device may still hold a full copy from before the
    // server cut it to their scope: drop what they no longer get.
    if (!wsOwner) for (const k of withheld) { try { rawRemove.call(store, k); } catch (_) { /* ignore */ } }
    for (const k of SERVER_ONLY) { try { rawRemove.call(store, k); } catch (_) { /* ignore */ } }
    const bound = lsGet(BOUND_KEY);
    const snapshot = await buildSnapshot(rows, { localFallback: bound === wsId() });

    let replaceLocal = false;
    if (localHasErpData() && bound !== wsId()) {
      if (bound) replaceLocal = true;   // another account's copy; its data is on the server
      else if (root.confirm('Bu qurilmada serverga ulanmagan lokal ERP bazasi bor. U serverdagi baza bilan almashtiriladi.\n\nLokal bazani saqlab qolish kerak bo‘lsa, "Bekor qilish"ni bosing va avval ZIP zaxira oling.\n\nНа устройстве есть локальная база. Заменить её базой с сервера?')) replaceLocal = true;
      else { fail('Lokal baza saqlab qolindi. Avval ZIP zaxira oling, keyin qayta oching.'); return; }
    }

    say('ERP tayyorlanmoqda… / Подготовка ERP…');
    await T.hydrateBeforeBoot(snapshot, wsId(), { replaceLocal });
    known.clear();
    pending.clear();
    for (const r of rows) known.set(r.key, { rev: r.revision, value: r.value, sig: r.key.startsWith('idb:') ? undefined : r.value });
    // The synced IndexedDB databases now hold the server's content (or this
    // device's, if the server had none): take their signatures as agreed,
    // and queue a database the server does not have yet.
    for (const id of Object.values(IDB_SYNC)) {
      const key = 'idb:' + id;
      if (staffSkips(key)) continue;
      const { sig } = await localValue(key);
      const k = known.get(key);
      if (k) known.set(key, { rev: k.rev, value: undefined, sig });
      else if (sig != null) pending.add(key);
    }
    saveState();

    await T.boot();
    T.subscribeInvalidation(onInvalidated);
    subscribeRealtime();
    root.addEventListener('online', () => { if (mode === 'offline') mode = 'pending'; flush(); catchUp(); });
    doc.addEventListener('visibilitychange', () => {
      if (doc.hidden) return;
      catchUp();
      if (uiKeys.size && !uiTimer) refreshUi();
    });
    root.setInterval(() => { if (!doc.hidden) catchUp(); }, CATCHUP_MS);
    mode = pending.size ? 'pending' : 'synced';
    resolveReady();
    render();
    if (pending.size) schedule(visiblePending() ? STORAGE_DEBOUNCE_MS : IDB_DEBOUNCE_MS);
    importLocalChat().catch((e) => toast('Lokal chatni serverga ko‘chirib bo‘lmadi: ' + (e.message || e), true));
    if (wsOwner) staffNotInErp(rows.find((r) => r.key === USERS_KEY)?.value).catch(() => { /* a notice only */ });
  }

  start().catch((error) => fail(String(error?.message || error)));
})(typeof window !== 'undefined' ? window : null);
