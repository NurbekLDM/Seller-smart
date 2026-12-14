/* ERP 119.3 on its own host (erp.<domain>), served by the same Node process.

   The vendor's file (releases/sellersmart-erp-119.3/SellerSmart_ERP_119_3.html)
   is kept byte for byte in the repository; this module patches it in memory
   when it is first requested:

     1. before its loader script, add the Supabase client and erp119/sync.js
        (the server storage adapter, see that file);
     2. make the loader wait for the adapter (SRCloud119.ready) before it
        starts the ERP iframe, so the ERP never boots on stale local data;
     3. give the loader's "taking long" notice more time, since the first
        open copies and downloads the whole workspace.

   Each patch anchors on an exact snippet of the vendor file and fails loudly
   if it is missing, so a new vendor release cannot silently run without
   the adapter.

   Routes on that host:
     /, /index.html          the patched ERP, behind the same session-cookie
                             gate as the main app (middleware.js)
     /login, /login.html     erp119/login.html
     /erp119/sync.js         the adapter
     /assets/app-config.js   Supabase URL = this host (Caddy proxies the
                             Supabase API on it), anon key from the env
     /assets/vendor/supabase.js   from public/

   Environment:
     ERP119_HOST   host name, e.g. erp.sellersmart.uz (unset: feature off)
     ERP119_HTML   vendor file, default the 119.3 release above */

import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

const LOADER_TAG = '<script id="portable-loader">';
const WAIT_ANCHOR = 'await SRWriter101.ready;';
const WATCHDOG_ANCHOR = "show('Yuklash cho‘zildi.";
/* Both pages name the config script; at serve time the tag is replaced by
   the config itself, inline. A separate /assets/app-config.js request is
   what content blockers drop ("config" in the path), and without it the
   page cannot reach the server at all. */
const CONFIG_TAG = '<script src="/assets/app-config.js"></script>';

/* The ERP itself (the gzip+base64 payload the loader unpacks into its
   iframe) is patched too, at three points of its employees module:

     - who opens the ERP: the local edition always signs in as the
       administrator; here the adapter names the employee (a staff account
       opens as its own ERP employee, with that employee's permissions);
     - after the owner saves an employee or changes their status, the
       adapter is told, so the employee's SellerSmart login follows
       (created with the password typed in the ERP, blocked with it).

   Each anchor must match exactly once, or the page is not served. */
const PAYLOAD_TAG = '<script type="application/octet-stream" id="portable-payload">';
const INNER_PATCHES = [
  {
    name: 'identity',
    find: "function openAdmin118(){\n const list=users(),active=u=>u.role==='ADMIN'&&u.active!==false&&!u.archived;\n const admin=list.find(u=>u.id==='AUTH-ROOT-ADMIN'&&active(u))||list.find(active);\n if(!admin)throw Error('Faol administrator hisobi topilmadi.');",
    replace: "function sr119Hook(name,...args){try{const c=root.parent!==root&&root.parent.SRCloud119;if(c&&typeof c[name]==='function')return c[name](...args)}catch(e){console.warn('sr119',e)}}\nfunction openAdmin118(){\n const list=users(),active=u=>u.role==='ADMIN'&&u.active!==false&&!u.archived;\n const want119=sr119Hook('erpUserId');\n const admin=want119?list.find(u=>u.id===want119&&u.active!==false&&!u.archived):(list.find(u=>u.id==='AUTH-ROOT-ADMIN'&&active(u))||list.find(active));\n if(!admin)throw Error(want119?'Xodim hisobi ERP da topilmadi yoki bloklangan.':'Faol administrator hisobi topilmadi.');"
  },
  {
    name: 'employee-saved',
    find: 'put(UK,creating?[...users(),next]:users().map(u=>u.id===next.id?next:u));',
    replace: "put(UK,creating?[...users(),next]:users().map(u=>u.id===next.id?next:u));sr119Hook('employeeSaved',safeUser(next),input.password||'',creating);"
  },
  {
    // A manager approving a discount on a cashier's device: the employee's
    // device no longer holds password hashes (server/scope119.mjs), so the
    // server checks the password. Owner devices still check locally.
    name: 'approval-password',
    find: "username&&!verify(String(password||''),u.passwordHash)",
    replace: "username&&!((r=>r===undefined?verify(String(password||''),u.passwordHash):r===true)(sr119Hook('verifyPassword',u.username,String(password||''))))"
  },
  /* Excel backup restore while connected to the server. The vendor allows
     an Excel workbook only into a local (offline) ERP and refuses both
     paths once a server is connected, so on erp.<domain> an Excel backup
     could not be restored at all. Here the workbook is merged into the
     current data exactly as the local Excel restore does it
     (SRExcelBackup114.merge: ERP tables replaced; logins, permissions,
     chat and analytics kept) and the result goes through the server
     restore (staged, count-verified, the old data archived), the same path
     as a ZIP backup. Owner only (erp119_restore_owner on the server). */
  {
    name: 'excel-server-restore',
    find: "if(result.manifest?.scope==='erp-excel')fail('Excelni avval lokal ERPga tiklang, keyin to‘liq ZIP oling.');",
    replace: "if(result.manifest?.scope==='erp-excel'){if(!provider())fail('Server ulanmagan.');result={...result,snapshot:root.SRExcelBackup114.merge(result.snapshot,validate(await driver.read()))};}"
  },
  {
    name: 'excel-server-restore-button',
    find: "panel.querySelector('[data-server-restore]').disabled=!selected||!T.cloud||selected.manifest?.scope==='erp-excel';",
    replace: "panel.querySelector('[data-server-restore]').disabled=!selected||!T.cloud;"
  },
  {
    name: 'excel-server-restore-hint',
    find: "status(selected.manifest.scope==='erp-excel'?'Excel o‘qildi. Lokal bazaga tiklash tugmasini bosing.':",
    replace: "status(selected.manifest.scope==='erp-excel'?(T.cloud?'Excel o‘qildi. “Serverda yangi ish maydoniga tiklash” tugmasini bosing: ERP jadvallari almashadi, login, ruxsat, chat va analitika saqlanadi, eski baza serverda arxivlanadi.':'Excel o‘qildi. Lokal bazaga tiklash tugmasini bosing.'):"
  },
  {
    name: 'excel-server-restore-confirm',
    find: "if(!confirm('Serverda zaxiradan yangi ish maydoni yaratiladi. Davom etilsinmi?'))return;",
    replace: "if(!confirm(selected.manifest?.scope==='erp-excel'?'Serverdagi ERP jadvallari Excel zaxiradagi ma’lumotlar bilan almashtirilsinmi? Login, ruxsat, chat va analitika saqlanadi; joriy baza serverda arxivlanadi. Barcha qurilmalar yangilanadi.':'Serverda zaxiradan yangi ish maydoni yaratiladi. Davom etilsinmi?'))return;"
  },
  /* The ERP's analytics module (analytics91Core) queues an event id in its
     own "outbox" for every document it sees, to be sent to the vendor's
     analytics server — which SellerSmart does not run, so the queue never
     empties. Before loading the server copy the ERP refuses to start while
     that queue is not empty ("Avval eski yuborish navbatini ZIP zaxiraga
     saqlab..."), so every owner's ERP opened once and then failed on the
     next refresh. Here the whole analytics database is synced to the
     server as it is (erp119/sync.js, idb:analytics), events included, so
     that check is dropped; the chat queue and old sync queue checks stay. */
  {
    name: 'analytics-outbox-hydrate',
    find: "||before.databases.find(d=>d.id==='analytics').stores.workspaces.some(r=>r.value?.outbox?.length))throw Error('Avval eski yuborish navbatini ZIP zaxiraga saqlab, mutaxassis bilan tekshiring.');",
    replace: ")throw Error('Avval eski yuborish navbatini ZIP zaxiraga saqlab, mutaxassis bilan tekshiring.');"
  },
  /* Russian froze the ERP. The theme module (SRTheme116) watches <html>
     lang/data-language and repaints its button with innerHTML; in Russian
     the language module watches <body>, and every refresh() wrote lang and
     data-language again even when unchanged — an attribute write is a
     mutation even with the same value — so: refresh → lang → theme paint
     → innerHTML → refresh … without end (3000+ writes, page frozen).
     Written only when the value differs, the loop stops. */
  {
    name: 'i18n-lang-guard',
    find: "      document.documentElement.lang = currentLocale;\n      document.documentElement.setAttribute('data-language', currentLocale);\n      document.title = translate(originalTitle);",
    replace: "      if (document.documentElement.lang !== currentLocale) document.documentElement.lang = currentLocale;\n      if (document.documentElement.getAttribute('data-language') !== currentLocale) document.documentElement.setAttribute('data-language', currentLocale);\n      const title108 = translate(originalTitle);\n      if (document.title !== title108) document.title = title108;"
  },
  /* Returns (Qaytarish). The old Bootstrap dialog #modalReturn still opens
     from the POS button and from Sales history, and its show.bs.modal
     handler opens the new return window (Return101UI.openLegacy) on top:
     two dialogs at once, the old one dead (its submit goes to the new
     window's state). The old dialog is never shown now; only the new
     window opens. Sales history's "Qaytarish" on a sale line resolves the
     sale to its receipt (return101('resolveSale')) and opens that receipt
     with the line focused. The classic POS writes sales without that link
     (only orderId), which resolveSale refuses; Sales history's own model
     has already matched such a sale to its receipt and line, so that is
     used. A sale matched to no receipt gets the receipt list. Permission checks stay (window.openReturnModal is wrapped with
     pos.return; return101() checks pos.return and the view). */
  {
    name: 'return-modal-single',
    find: "document.getElementById('modalReturn').addEventListener('show.bs.modal', openReturnModal);",
    replace: "document.getElementById('modalReturn').addEventListener('show.bs.modal', e=>{e.preventDefault();window.openReturnModal();});"
  },
  {
    name: 'return-sales-history',
    find: "const modal=document.getElementById('modalReturn');if(!modal)return;new bootstrap.Modal(modal).show();const el=document.getElementById('retSaleSelect');if(el){if(![...el.options].some(o=>o.value===id))el.add(new Option((sale.name||sale.sku)+' · '+fmt(sale.total),id));el.value=id;el.dispatchEvent(new Event('change',{bubbles:true}))}}",
    replace: "const UI=root.Return101UI;if(!UI)return notify('Qaytarish oynasi yuklanmagan.',true);let hit;try{hit=E().return101('resolveSale',{saleId:id})}catch(e){const row=model().find(r=>r.receiptId&&r.lines.some(l=>l.sourceId===id)),line=row?.lines.find(l=>l.sourceId===id);if(row&&line)hit={receiptId:row.receiptId,lineId72:line.id};else{notify(e.message+' Chekni ro‘yxatdan tanlang.',true);UI.openLegacy();return}}UI.openReceipt(hit.receiptId);const input=[...document.querySelectorAll('[data-return101-line]')].find(x=>x.dataset.return101Line===hit.lineId72);if(input){input.closest('.ret101-row')?.scrollIntoView({block:'center'});if(!input.disabled){input.focus();input.select?.()}}}"
  },
  /* A return is written through a recovery journal (storage101): first the
     journal, then the changed keys, then the journal is marked done and
     removed. The journal held the whole old AND new copy of every changed
     key (sales, receipts, products, moves...), so on a device with a lot
     of history it needed twice that space at once and the return failed
     with "exceeded the quota". Now it holds, per key, signatures of the old
     and new value and only what the return changed: the old array is the
     new one minus the records the return added, and of a changed record
     (a product whose stock moved, with its image) only the fields that
     differ; the full old value only when that cannot be rebuilt exactly. Recovery rebuilds the old
     value from the current one and checks it against the signature; a key
     that matches neither old nor new still stops with the same conflict
     error. Journals in the old format are recovered as before. */
  {
    name: 'return-journal-recover',
    find: "function recover(){const raw=get.call(localStorage,journalKey);if(!raw)return;W.assert();let j;try{j=JSON.parse(raw)}catch(_){}",
    replace: "function sig101(v){if(v==null)return'null';let h1=0xdeadbeef,h2=0x41c6ce57;for(let i=0;i<v.length;i++){const c=v.charCodeAt(i);h1=Math.imul(h1^c,2654435761);h2=Math.imul(h2^c,1597334677);}h1=Math.imul(h1^(h1>>>16),2246822507)^Math.imul(h2^(h2>>>13),3266489909);h2=Math.imul(h2^(h2>>>16),2246822507)^Math.imul(h1^(h1>>>13),3266489909);return v.length+':'+(h2>>>0).toString(36)+'.'+(h1>>>0).toString(36);}\n"
      + "const plain101=o=>!!o&&typeof o==='object'&&!Array.isArray(o),has101=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);\n"
      + "function unpatch101(a,p){const b=a.slice(p.off,p.off+p.len);for(const e of p.set){if(e.length===2){b[e[0]]=e[1];continue;}const src=b[e[0]];if(!plain101(src))throw Error('Tiklash jurnali formati noto‘g‘ri.');const o={};for(const k of e[1])o[k]=has101(e[2],k)?e[2][k]:src[k];b[e[0]]=o;}return b;}\n"
      + "function pack101(x){const out={key:x.key,beforeSig:sig101(x.before),afterSig:sig101(x.after)};let b,a;try{b=x.before==null?null:JSON.parse(x.before);a=JSON.parse(x.after)}catch(_){}if(Array.isArray(b)&&Array.isArray(a)&&a.length>=b.length){const S=y=>JSON.stringify(y),as=a.map(S),bs=b.map(S);let best=null;for(const off of new Set([0,a.length-b.length])){const set=[];for(let i=0;i<b.length;i++)if(bs[i]!==as[off+i])set.push(i);if(!best||set.length<best.set.length)best={len:b.length,off,set};}best.set=best.set.map(i=>{const o=b[i],n=a[best.off+i];if(!plain101(o)||!plain101(n))return[i,o];const keys=Object.keys(o),changed={};for(const k of keys)if(!has101(n,k)||S(o[k])!==S(n[k]))changed[k]=o[k];return[i,keys,changed];});try{if(S(unpatch101(a,best))===x.before){out.patch=best;return out;}}catch(_){}}out.before=x.before;return out;}\n"
      + "function recover2(j){const bad=t=>{throw Error(t)},broken='Qaytarish tiklash jurnali buzilgan. Administrator tekshirsin.',format='Tiklash jurnali formati noto‘g‘ri.',conflict='Qaytarish tiklashida ma’lumot ziddiyati. Administrator tekshirsin.';if(j.schema!==101||!['P','C'].includes(j.status)||!Array.isArray(j.entries)||new Set(j.entries.map(x=>x?.key)).size!==j.entries.length)bad(broken);const todo=[];for(const x of j.entries){if(!x||!keys.has(x.key)||typeof x.beforeSig!=='string'||typeof x.afterSig!=='string')bad('Tiklash jurnalida noma’lum yozuv bor.');const p=x.patch;if(p!=null){if(!Number.isSafeInteger(p.len)||!Number.isSafeInteger(p.off)||p.len<0||p.off<0||!Array.isArray(p.set)||!p.set.every(e=>Array.isArray(e)&&Number.isSafeInteger(e[0])&&e[0]>=0&&e[0]<p.len&&(e.length===2||e.length===3&&Array.isArray(e[1])&&e[1].every(k=>typeof k==='string')&&plain101(e[2]))))bad(format);}else if(x.before!==null){let a;try{a=typeof x.before==='string'&&JSON.parse(x.before)}catch(_){}if(!Array.isArray(a))bad(format);}if(j.status!=='P')continue;const now=get.call(localStorage,x.key),s=sig101(now);if(s===x.beforeSig)continue;if(s!==x.afterSig)bad(conflict);let value=x.before;if(p!=null){let a;try{a=JSON.parse(now)}catch(_){}if(!Array.isArray(a)||a.length<p.off+p.len)bad(format);value=JSON.stringify(unpatch101(a,p));}if(sig101(value)!==x.beforeSig)bad(conflict);todo.push([x.key,value]);}W.recover(()=>{for(const[k,v]of todo.reverse()){if(v===null)remove.call(localStorage,k);else set.call(localStorage,k,v);}remove.call(localStorage,journalKey)});}\n"
      + "root.Return101Journal={pack:pack101,sig:sig101};\n"
      + "function recover(){const raw=get.call(localStorage,journalKey);if(!raw)return;W.assert();let j;try{j=JSON.parse(raw)}catch(_){}if(j&&j.v===2)return recover2(j);"
  },
  {
    name: 'return-journal-pack',
    find: "const j={schema:101,id:plan.record?.id||uid(),status:'P',entries};",
    replace: "const j={schema:101,v:2,id:plan.record?.id||uid(),status:'P',entries:entries.map(root.Return101Journal.pack)};"
  },
  {
    name: 'employee-status',
    find: "put(UK,users().map(x=>x.id===id?next:x));audit(archive?'ARCHIVE':'STATUS'",
    replace: "put(UK,users().map(x=>x.id===id?next:x));sr119Hook('employeeSaved',safeUser(next),'',false);audit(archive?'ARCHIVE':'STATUS'"
  },
  /* Live updates from other devices (erp119/sync.js applyRemote). The ERP
     hands one raw storage to a sync script while it starts
     (emp70.takeSyncStorage): writes through it skip the access gate and
     clear the employee projection cache, as a server sync needs. Its own
     legacy sync script takes it and then stops (SRSplitLegacySync118), so
     the storage is kept here for SellerSmart's adapter. It accepts only
     keys the transfer engine syncs. */
  {
    name: 'remote-apply-hook',
    find: "(function smartRetailServerSync() { const storage70=window.emp70.takeSyncStorage();",
    replace: "(function smartRetailServerSync() { const storage70=window.emp70.takeSyncStorage();window.sr119ApplyRemote=function(rows){const T=window.SRTransfer113;for(const r of rows||[]){const k=String(r[0]);if(!T||!T.keyAllowed(k))continue;if(r[1]==null)storage70.removeItem(k);else storage70.setItem(k,String(r[1]))}};"
  }
];

/* The loader page runs its own copy of the transfer engine, and the ERP
   frame uses that one (transferRuntime113: "if(shared)"), so the server
   restore of an Excel backup is patched there too (see the inner patch of
   the same name). */
const OUTER_PATCHES = INNER_PATCHES.filter((p) => ['excel-server-restore', 'analytics-outbox-hydrate'].includes(p.name));

function patchOuter(source) {
  let out = source;
  for (const p of OUTER_PATCHES) {
    const count = out.split(p.find).length - 1;
    if (count !== 1) throw new Error(`erp119: loader patch point "${p.name}" found ${count} times (expected 1)`);
    out = out.replace(p.find, () => p.replace);
  }
  return out;
}

export function patchErp119Inner(inner) {
  let out = inner;
  for (const p of INNER_PATCHES) {
    const count = out.split(p.find).length - 1;
    if (count !== 1) throw new Error(`erp119: ERP patch point "${p.name}" found ${count} times (expected 1)`);
    out = out.replace(p.find, () => p.replace);
  }
  return out;
}

function patchPayload(source) {
  const at = source.lastIndexOf(PAYLOAD_TAG);
  if (at < 0) throw new Error('erp119: ERP payload not found in the vendor HTML');
  const start = at + PAYLOAD_TAG.length;
  const end = source.indexOf('</script>', start);
  const inner = gunzipSync(Buffer.from(source.slice(start, end).trim(), 'base64')).toString('utf8');
  const packed = gzipSync(Buffer.from(patchErp119Inner(inner), 'utf8'), { level: 9 }).toString('base64');
  return source.slice(0, start) + packed + source.slice(end);
}

export function patchErp119Html(source, { syncVersion = '', inner = true } = {}) {
  if (inner) source = patchPayload(source);
  if (source.lastIndexOf(LOADER_TAG) < 0) throw new Error('erp119: loader script not found in the vendor HTML');
  if (source.indexOf(WAIT_ANCHOR, source.lastIndexOf(LOADER_TAG)) < 0) throw new Error('erp119: loader wait point not found in the vendor HTML');
  source = patchOuter(source);
  const loaderAt = source.lastIndexOf(LOADER_TAG);

  let loader = source.slice(loaderAt);
  loader = loader.replace(WAIT_ANCHOR, WAIT_ANCHOR + 'if(window.SRCloud119)await window.SRCloud119.ready;');
  // The watchdog is cosmetic (it only shows a notice); widen it if present.
  const watchdogAt = loader.indexOf(WATCHDOG_ANCHOR);
  if (watchdogAt >= 0) {
    const end = loader.indexOf('},30000);', watchdogAt);
    if (end >= 0 && end - watchdogAt < 400) loader = loader.slice(0, end) + '},180000);' + loader.slice(end + '},30000);'.length);
  }

  const inject =
    CONFIG_TAG + '\n' +
    '<script src="/assets/vendor/supabase.js"></script>\n' +
    `<script src="/erp119/sync.js${syncVersion ? '?v=' + syncVersion : ''}"></script>\n`;
  return source.slice(0, loaderAt) + inject + loader;
}

export function createErp119({ root, publicDir, gate, env }) {
  // One host, or several separated by commas (e.g. a second name for testing).
  const hosts = String(env.ERP119_HOST || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (!hosts.length) return null;
  const host = hosts.join(',');
  const htmlPath = String(env.ERP119_HTML || '').trim()
    || join(root, 'releases', 'sellersmart-erp-119.3', 'SellerSmart_ERP_119_3.html');
  const dir = join(root, 'erp119');
  const files = new Map([
    ['/erp119/sync.js', [join(dir, 'sync.js'), 'text/javascript; charset=utf-8']],
    ['/assets/vendor/supabase.js', [join(publicDir, 'assets', 'vendor', 'supabase.js'), 'text/javascript; charset=utf-8']]
  ]);

  let page = null; // { body, etag, key }

  async function patchedPage() {
    const [src, sync] = await Promise.all([stat(htmlPath), stat(join(dir, 'sync.js'))]);
    const key = `${src.size}-${Math.floor(src.mtimeMs)}-${Math.floor(sync.mtimeMs)}`;
    if (page && page.key === key) return page;
    const html = patchErp119Html(await readFile(htmlPath, 'utf8'), {
      syncVersion: Math.floor(sync.mtimeMs).toString(36)
    });
    const at = html.indexOf(CONFIG_TAG);
    page = { head: html.slice(0, at), tail: html.slice(at + CONFIG_TAG.length), key };
    return page;
  }

  function inlineConfig(url) {
    return '<script>' + configScript(url).replace(/</g, '\\u003c') + '</script>';
  }

  function baseHeaders(secure) {
    const h = {
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'SAMEORIGIN',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'permissions-policy': 'camera=(self), microphone=(), geolocation=()',
      'cache-control': 'private, no-cache'
    };
    if (secure) h['strict-transport-security'] = 'max-age=63072000';
    return h;
  }

  function configScript(url) {
    return `/* Generated by server/erp119.mjs. */
window.SMART_RETAIL_CONFIG = ${JSON.stringify({
      supabaseUrl: `${url.protocol}//${url.host}`,
      supabaseAnonKey: String(env.SUPABASE_PUBLIC_KEY || env.SUPABASE_ANON_KEY || '').trim(),
      staffEmailDomain: String(env.STAFF_EMAIL_DOMAIN || 'staff.sellersmart.uz').trim()
    }, null, 2)};
`;
  }

  return {
    host,
    htmlPath,
    matches: (url) => hosts.includes(url.hostname.toLowerCase()),
    async handle(req, res, url, pathname) {
      const secure = url.protocol === 'https:';
      const headers = baseHeaders(secure);
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { ...headers, allow: 'GET, HEAD' });
        return res.end();
      }

      if (pathname === '/' || pathname === '/index.html') {
        // gate() answers the request itself (redirect to /login.html) when
        // the session cookie is missing or refused.
        if (await gate(req, res, url, headers)) return;
        const p = await patchedPage();
        const etag = `W/"erp119-${p.key}-${Buffer.from(url.host).toString('hex')}"`;
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, { ...headers, etag });
          return res.end();
        }
        const body = Buffer.from(p.head + inlineConfig(url) + p.tail);
        res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-length': body.length, etag });
        return res.end(req.method === 'HEAD' ? undefined : body);
      }

      if (pathname === '/login' || pathname === '/login.html') {
        const html = (await readFile(join(dir, 'login.html'), 'utf8')).replace(CONFIG_TAG, inlineConfig(url));
        const body = Buffer.from(html);
        res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-length': body.length });
        return res.end(req.method === 'HEAD' ? undefined : body);
      }

      if (pathname === '/assets/app-config.js') {
        const body = configScript(url);
        res.writeHead(200, { ...headers, 'content-type': 'text/javascript; charset=utf-8', 'content-length': Buffer.byteLength(body) });
        return res.end(req.method === 'HEAD' ? undefined : body);
      }

      const file = files.get(pathname);
      if (!file) {
        res.writeHead(404, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
        return res.end('404 Not Found');
      }
      const info = await stat(file[0]);
      res.writeHead(200, { ...headers, 'content-type': file[1], 'content-length': info.size });
      if (req.method === 'HEAD') return res.end();
      createReadStream(file[0]).on('error', () => res.destroy()).pipe(res);
    }
  };
}
