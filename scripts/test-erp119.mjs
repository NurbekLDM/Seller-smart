/* Tests for ERP 119.3 server storage: the three-way merge in erp119/sync.js
   and the in-memory patch of the vendor HTML in server/erp119.mjs (run
   against the real release file, so a new vendor build that moves the
   anchors fails here, not in production). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { patchErp119Html, patchErp119Inner } from '../server/erp119.mjs';
import { chatCoreSource, loadChatCore, chatUsers, erpEmployeeFor, loginOf } from '../server/chat119.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

// sync.js is a browser script; load it the way a CommonJS host would.
const mod = { exports: {} };
new Function('module', readFileSync(root + 'erp119/sync.js', 'utf8'))(mod);
const { merge3, applyPatch, makePatch } = mod.exports;

// The interface language is this device's own setting: never synced.
{
  const src = readFileSync(root + 'erp119/sync.js', 'utf8');
  const m = /const DEVICE_PREFERENCE = (\/.*\/);/.exec(src);
  assert.ok(m, 'DEVICE_PREFERENCE defined');
  const re = new Function('return ' + m[1])();
  assert.ok(re.test('srerp_interface_language_v23') && re.test('srerp_interface_language_v7'));
  assert.ok(!re.test('srerp_products') && !re.test('srerp_interface_language_v23x'));
  assert.ok(/staffSkips = \(key\) => SERVER_ONLY\.has\(key\) \|\| deviceOnly\(key\)/.test(src), 'never sent nor applied');
  // The return's recovery journal stays on its device too.
  assert.ok(src.includes("const DEVICE_JOURNALS = new Set(['srerp_returns_recovery_v101']);"));
  assert.ok(src.includes('const deviceOnly = (key) => DEVICE_PREFERENCE.test(key) || DEVICE_JOURNALS.has(key);'));
}

const J = JSON.stringify;
const P = JSON.parse;
const base = J([{ id: 1, n: 'a' }, { id: 2, n: 'b' }, { id: 3, n: 'c' }]);

// Both sides add different records: both kept.
let m = P(merge3(base, J([...P(base), { id: 4 }]), J([...P(base), { id: 5 }])));
assert.deepEqual(m.map((r) => r.id).sort(), [1, 2, 3, 4, 5]);
// Each side edits a different record: both edits kept.
m = P(merge3(base, J([{ id: 1, n: 'A' }, { id: 2, n: 'b' }, { id: 3, n: 'c' }]), J([{ id: 1, n: 'a' }, { id: 2, n: 'B' }, { id: 3, n: 'c' }])));
assert.deepEqual(m, [{ id: 1, n: 'A' }, { id: 2, n: 'B' }, { id: 3, n: 'c' }]);
// Untouched records deleted on either side stay deleted.
m = P(merge3(base, J([{ id: 1, n: 'a' }, { id: 3, n: 'c' }]), J([{ id: 1, n: 'a' }, { id: 2, n: 'b' }])));
assert.deepEqual(m, [{ id: 1, n: 'a' }]);
// Deleted there but edited here: kept.
m = P(merge3(base, J([{ id: 1, n: 'X' }, { id: 2, n: 'b' }, { id: 3, n: 'c' }]), J([{ id: 2, n: 'b' }, { id: 3, n: 'c' }])));
assert.equal(m.find((r) => r.id === 1).n, 'X');
// Same record edited on both sides: this device wins.
m = P(merge3(base, J([{ id: 1, n: 'M' }, { id: 2, n: 'b' }, { id: 3, n: 'c' }]), J([{ id: 1, n: 'T' }, { id: 2, n: 'b' }, { id: 3, n: 'c' }])));
assert.equal(m[0].n, 'M');
// Same record, different fields on each side: both fields kept.
m = P(merge3(J([{ id: 1, qty: 5, price: 10, n: 'a' }]), J([{ id: 1, qty: 4, price: 10, n: 'a' }]), J([{ id: 1, qty: 5, price: 12, n: 'a', tag: 'x' }])));
assert.deepEqual(m, [{ id: 1, qty: 4, price: 12, n: 'a', tag: 'x' }]);
// A field removed on one side and untouched on the other stays removed.
m = P(merge3(J([{ id: 1, a: 1, b: 2 }]), J([{ id: 1, a: 9, b: 2 }]), J([{ id: 1, a: 1 }])));
assert.deepEqual(m, [{ id: 1, a: 9 }]);
// applyPatch on a newer copy, given the base: fields merged the same way.
{
  const n = 'x'.repeat(300), more = Array.from({ length: 5 }, (_, i) => ({ id: 10 + i, n }));
  const b0 = J([{ id: 1, qty: 5, price: 10 }, ...more]);
  const mine = J([{ id: 1, qty: 4, price: 10 }, ...more]);
  const cur = J([{ id: 1, qty: 5, price: 12 }, ...more]);
  const p = makePatch(b0, mine);
  assert.ok(!('full' in p));
  assert.deepEqual(P(applyPatch(cur, p, b0))[0], { id: 1, qty: 4, price: 12 });
  assert.deepEqual(P(applyPatch(cur, p))[0], { id: 1, qty: 4, price: 10 }, 'without a base: whole record');
}
// No base (offline edit across a reload): union.
m = P(merge3(null, J([{ id: 1 }, { id: 4 }]), J([{ id: 1 }, { id: 5 }])));
assert.deepEqual(m.map((r) => r.id).sort(), [1, 4, 5]);
// Not a record list: this device wins; one-sided changes pass through.
assert.equal(merge3('{"a":1}', '{"a":2}', '{"a":3}'), '{"a":2}');
assert.equal(merge3('x', 'x', 'y'), 'y');
assert.equal(merge3('x', 'z', 'x'), 'z');
assert.equal(merge3('x', null, 'y'), 'y');
assert.equal(merge3('x', 'm', null), 'm');
assert.equal(merge3('[1]', '[1,2]', '[1,3]'), '[1,2]');
assert.equal(merge3(null, J([{ id: 1 }, { id: 1 }]), J([{ id: 2 }])), J([{ id: 1 }, { id: 1 }]));

// Vendor HTML patch.
const EXCEL_OLD = "if(result.manifest?.scope==='erp-excel')fail('Excelni avval lokal ERPga tiklang, keyin to‘liq ZIP oling.');";
const OUTBOX_OLD = "||before.databases.find(d=>d.id==='analytics').stores.workspaces.some(r=>r.value?.outbox?.length))throw Error('Avval eski yuborish navbatini ZIP zaxiraga saqlab, mutaxassis bilan tekshiring.');";
const OUTBOX_NEW = ")throw Error('Avval eski yuborish navbatini ZIP zaxiraga saqlab, mutaxassis bilan tekshiring.');";
const EXCEL_NEW = "if(result.manifest?.scope==='erp-excel'){if(!provider())fail('Server ulanmagan.');result={...result,snapshot:root.SRExcelBackup114.merge(result.snapshot,validate(await driver.read()))};}";
const vendor = readFileSync(root + 'releases/sellersmart-erp-119.3/SellerSmart_ERP_119_3.html', 'utf8');
const patched = patchErp119Html(vendor, { syncVersion: 't', inner: false });
const loaderAt = patched.lastIndexOf('<script id="portable-loader">');
const head = patched.slice(0, loaderAt);
assert.ok(head.endsWith('<script src="/erp119/sync.js?v=t"></script>\n'), 'adapter injected right before the loader');
assert.ok(head.includes('<script src="/assets/vendor/supabase.js"></script>'));
assert.ok(head.includes('<script src="/assets/app-config.js"></script>'), 'config placeholder present');
assert.ok(patched.slice(loaderAt).includes('await SRWriter101.ready;if(window.SRCloud119)await window.SRCloud119.ready;'), 'loader waits for the adapter');
assert.ok(patched.slice(loaderAt).includes('},180000);'), 'watchdog widened');
assert.equal(patched.length - vendor.length > 0, true);
assert.equal(patched.replace(/<script src="\/assets\/app-config\.js"><\/script>\n<script src="\/assets\/vendor\/supabase\.js"><\/script>\n<script src="\/erp119\/sync\.js\?v=t"><\/script>\n/, '')
  .replace('if(window.SRCloud119)await window.SRCloud119.ready;', '').replace('},180000);', '},30000);')
  .replace(EXCEL_NEW, () => EXCEL_OLD).replace(OUTBOX_NEW, () => OUTBOX_OLD), vendor, 'nothing else changed');
assert.equal(patched.split(OUTBOX_OLD).length - 1, 0, 'loader: analytics queue no longer blocks the server load');
assert.equal(patched.split(EXCEL_NEW).length - 1, 1, 'loader engine: Excel restores through the server');
assert.throws(() => patchErp119Html('<html></html>', { inner: false }), /loader script not found/);
assert.throws(() => patchErp119Html('<html></html>'), /payload not found/);

// The ERP itself: identity and employee hooks, each anchor exactly once.
const TAG = '<script type="application/octet-stream" id="portable-payload">';
const unpack = (html) => {
  const at = html.lastIndexOf(TAG) + TAG.length;
  return gunzipSync(Buffer.from(html.slice(at, html.indexOf('</script>', at)).trim(), 'base64')).toString('utf8');
};
const inner = unpack(vendor);
const innerPatched = patchErp119Inner(inner);
assert.equal(innerPatched.split("sr119Hook('erpUserId')").length - 1, 1, 'identity hook');
assert.equal(innerPatched.split("sr119Hook('employeeSaved'").length - 1, 2, 'employee hooks');
assert.equal(innerPatched.split('function sr119Hook(').length - 1, 1);
assert.equal(innerPatched.split(EXCEL_NEW).length - 1, 1, 'ERP engine: Excel restores through the server');
assert.ok(!innerPatched.includes("selected.manifest?.scope==='erp-excel';"), 'server restore button allowed for Excel');
assert.equal(innerPatched.split('window.sr119ApplyRemote=function(rows)').length - 1, 1, 'live-update hook keeps the sync storage');
assert.ok(innerPatched.includes('const storage70=window.emp70.takeSyncStorage();window.sr119ApplyRemote='), 'hook set right where the ERP hands out its sync storage');
assert.ok(!innerPatched.includes("      document.documentElement.lang = currentLocale;\n      document.documentElement.setAttribute('data-language', currentLocale);"), 'language refresh no longer rewrites lang unconditionally');
assert.ok(innerPatched.includes("if (document.documentElement.lang !== currentLocale) document.documentElement.lang = currentLocale;"), 'lang written only when it changes');
// Returns: one window only, sales history opens the resolved receipt.
assert.ok(innerPatched.includes("addEventListener('show.bs.modal', e=>{e.preventDefault();window.openReturnModal();});"), 'old return dialog is never shown');
assert.ok(!innerPatched.includes("addEventListener('show.bs.modal', openReturnModal);"));
assert.ok(innerPatched.includes("hit=E().return101('resolveSale',{saleId:id})") && !innerPatched.includes("new bootstrap.Modal(modal).show();const el=document.getElementById('retSaleSelect')"), 'sales history resolves the sale to its receipt');
assert.ok(innerPatched.includes("const j={schema:101,v:2,id:plan.record?.id||uid(),status:'P',entries:entries.map(root.Return101Journal.pack)};"), 'return journal packed');

// Return recovery journal (storage101): small, and recovers exactly.
{
  const at = innerPatched.indexOf('function sig101(');
  const src = innerPatched.slice(at, innerPatched.indexOf('root.Return101Journal=', at));
  const ls = new Map();
  const journalKey = 'srerp_returns_recovery_v101';
  const keys = new Set(['srerp_sales', 'srerp_receipts_v13', 'srerp_returns_audit_v101', 'srerp_products']);
  const W = { recover: (fn) => fn() };
  const get = { call: (_, k) => (ls.has(k) ? ls.get(k) : null) };
  const set = { call: (_, k, v) => ls.set(k, v) };
  const remove = { call: (_, k) => ls.delete(k) };
  const J101 = new Function('keys', 'W', 'get', 'set', 'remove', 'journalKey', 'localStorage',
    src + 'return {sig101,pack101,recover2};')(keys, W, get, set, remove, journalKey, {});
  const sales = Array.from({ length: 2000 }, (_, i) => ({ id: 'S' + i, name: 'Mahsulot ' + i, qty: 2, receiptId: 'R' + i, lineId72: 'L' + i }));
  const salesAfter = sales.map((s) => (s.id === 'S7' ? { ...s, returnedQty: 1 } : s)).concat([{ id: 'S-RET', isReturn72: true, qty: -1 }]);
  const audit = [{ id: 'A1' }, { id: 'A2' }];
  const auditAfter = [{ id: 'A3' }, ...audit];
  const entries = [
    { key: 'srerp_sales', before: J(sales), after: J(salesAfter) },
    { key: 'srerp_returns_audit_v101', before: J(audit), after: J(auditAfter) },
    { key: 'srerp_receipts_v13', before: null, after: J([{ id: 'R1' }]) },
    { key: 'srerp_products', before: '[ {"id":"P1"} ]', after: J([{ id: 'P1', qty: 3 }]) }
  ];
  // A product with a big image whose stock moved: only the stock field kept.
  const img = 'data:image/png;base64,' + 'A'.repeat(300000);
  const prods = [{ id: 'P1', name: 'Choynak', qty: 9, image: img, tags: ['a'] }, { id: 'P2', qty: 1, image: img }];
  const prodsAfter = [{ qty: 10, id: 'P1', name: 'Choynak', image: img, extra: 1 }, prods[1]];
  entries.push({ key: 'srerp_cells', before: J(prods), after: J(prodsAfter) });
  keys.add('srerp_cells');
  const packed = entries.map(J101.pack101);
  assert.equal(packed[0].patch.off, 0, 'sales: rows appended at the end');
  assert.deepEqual(packed[0].patch.set.map((x) => x[0]), [7], 'sales: only the changed row kept');
  assert.deepEqual(packed[0].patch.set[0][2], {}, 'sales: the row only gained returnedQty; no old field to keep');
  assert.ok(J(packed[4]).length < 500, 'product with an image: journal holds no image (' + J(packed[4]).length + ' chars)');
  assert.deepEqual(packed[4].patch.set[0][2], { qty: 9, tags: ['a'] }, 'changed and removed fields kept, key order kept');
  assert.equal(packed[1].patch.off, 1, 'audit: new event in front');
  assert.equal(packed[1].patch.set.length, 0);
  assert.equal(packed[2].before, null, 'absent key: removed on recovery');
  assert.equal(packed[3].before, '[ {"id":"P1"} ]', 'not rebuildable byte for byte: full old value kept');
  const full = J({ schema: 101, id: 'x', status: 'P', entries });
  const small = J({ schema: 101, v: 2, id: 'x', status: 'P', entries: packed });
  assert.ok(small.length * 20 < full.length, `journal much smaller (${small.length} vs ${full.length})`);

  // Crash after some keys were written: everything goes back to before.
  const load = (which) => { ls.clear(); for (const x of entries) if (x[which] != null) ls.set(x.key, x[which]); };
  load('before'); ls.set('srerp_sales', entries[0].after); ls.set('srerp_receipts_v13', entries[2].after);
  ls.set(journalKey, small);
  J101.recover2(P(small));
  assert.equal(ls.get('srerp_sales'), entries[0].before, 'sales rebuilt exactly');
  assert.equal(ls.get('srerp_returns_audit_v101'), entries[1].before);
  assert.ok(!ls.has('srerp_receipts_v13'), 'key that did not exist is removed again');
  assert.equal(ls.get('srerp_products'), entries[3].before);
  assert.equal(ls.get('srerp_cells'), entries[4].before, 'record rebuilt field by field, byte for byte');
  assert.ok(!ls.has(journalKey), 'journal removed');

  // All written: rolled back too (status P = not finished).
  load('after'); ls.set(journalKey, small); J101.recover2(P(small));
  assert.equal(ls.get('srerp_sales'), entries[0].before);
  // Finished (C): nothing restored.
  load('after'); ls.set(journalKey, J({ ...P(small), status: 'C' })); J101.recover2(P(ls.get(journalKey)));
  assert.equal(ls.get('srerp_sales'), entries[0].after, 'committed return kept');
  // Someone else changed the key: stop, change nothing.
  load('after'); ls.set('srerp_sales', J([...salesAfter, { id: 'S-OTHER' }])); ls.set(journalKey, small);
  assert.throws(() => J101.recover2(P(small)), /ziddiyati/);
  assert.ok(ls.has(journalKey), 'journal kept for the administrator');
  // Tampered journal rejected.
  assert.throws(() => J101.recover2({ ...P(small), entries: [{ key: 'srerp_users', beforeSig: 'a', afterSig: 'b', before: null }] }), /noma’lum/);
}

assert.throws(() => patchErp119Inner(innerPatched), /found 0 times/, 'a patched ERP is not patched twice');
const full = patchErp119Html(vendor, { syncVersion: 't' });
assert.equal(unpack(full), innerPatched, 'served page carries the patched ERP');
assert.ok(unpack(full).startsWith('<!DOCTYPE html>') && unpack(full).includes('id="writer101"'), 'loader integrity check still passes');

// The ERP's chat core, as the chat server runs it.
const C = loadChatCore(chatCoreSource(vendor));
const employees = [
  { id: 'AUTH-ROOT-ADMIN', username: 'admin', fullName: 'Egasi', role: 'ADMIN', active: true },
  { id: 'E1', username: 'Kassir1', fullName: 'Ali', role: 'CUSTOM', active: true, access70: { views: ['pos', 'chat84'], actions: ['chat.send'], scope: { warehouses: ['*'], stores: ['*'] } } },
  { id: 'E2', username: 'old', fullName: 'Vali', role: 'CUSTOM', active: false, access70: { views: ['chat84'], actions: ['chat.send'] } },
  { id: 'E3', username: 'nochat', fullName: 'Gani', role: 'CUSTOM', active: true, access70: { views: ['pos'], actions: [] } }
];
assert.equal(erpEmployeeFor(employees, { owner: true }).id, 'AUTH-ROOT-ADMIN');
assert.equal(erpEmployeeFor(employees, { owner: false, login: 'kassir1' }).id, 'E1', 'login match ignores case');
assert.equal(erpEmployeeFor(employees, { owner: false, login: 'old' }), null, 'blocked employee does not open');
assert.equal(erpEmployeeFor(employees, { owner: false, login: 'admin2' }), null);
assert.equal(loginOf('Kassir1@staff.sellersmart.uz', 'staff.sellersmart.uz'), 'kassir1');
assert.equal(loginOf('a@b.uz', 'staff.sellersmart.uz'), 'a@b.uz');
const users = chatUsers(employees);
const [admin, ali, , gani] = users;
assert.equal(admin.role, 'admin');
assert.deepEqual(ali.permissions, ['chat.send']);
assert.deepEqual(gani.permissions, [], 'no chat view, no chat permission');
const state = C.empty();
const room = C.command(state, admin, users, { type: 'room.create', payload: { kind: 'group', title: 'Ombor', members: ['E1'] }, requestId: 'r1' });
const again = C.command(state, admin, users, { type: 'room.create', payload: { kind: 'group', title: 'Ombor', members: ['E1'] }, requestId: 'r1' });
assert.equal(again.id, room.id, 'same request id: same result (idempotent)');
assert.equal(state.rooms.length, 1);
C.command(state, ali, users, { type: 'message.send', payload: { roomId: room.id, text: 'Salom' }, requestId: 'm1' });
assert.equal(state.messages.length, 1);
assert.throws(() => C.command(state, gani, users, { type: 'message.send', payload: { roomId: room.id, text: 'x' }, requestId: 'm2' }), /ruxsat/i);
assert.equal(C.visible(state, gani).rooms.length, 0, 'a non-member sees no room');

console.log('test-erp119: merge, vendor patch, ERP hooks and chat core OK');
