// TASK-08: an ERP 119.3 employee gets and changes only their scope, decided
// on the server with the ERP's own rules (server/scope119.mjs) — and the
// records outside it are never lost when they write.
//
//   node scripts/test-scope119.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createScope, erpInner, scopeSources, ScopeError, stripSecrets, verifyErpPassword } from '../server/scope119.mjs';

const html = readFileSync(new URL('../releases/sellersmart-erp-119.3/SellerSmart_ERP_119_3.html', import.meta.url), 'utf8');
const inner = erpInner(html);
const scope = createScope(scopeSources(inner));

// The ERP's own password function, for the parity check below.
const cryptoStart = inner.indexOf('<script id="employees70Crypto">');
const cryptoSrc = inner.slice(cryptoStart + '<script id="employees70Crypto">'.length, inner.indexOf('</script>', cryptoStart));
const cbox = { window: {}, TextEncoder, Uint8Array, Uint32Array, DataView, ArrayBuffer, Array, Number, Math, Error, Object, String, Symbol };
vm.createContext(cbox);
vm.runInContext(cryptoSrc, cbox);
const derive = cbox.window.emp70Crypto.derive;

const access = (scopeRule, extra = {}) => ({
  schema: 1, revision: 1, views: ['pos', 'wms', 'customers', 'accounting'], actions: ['pos.sell'], fields: {},
  scope: scopeRule, limits: { discount: 0 }, ...extra
});
const salt = 'a1b2c3d4';
const admin = { id: 'AUTH-ROOT-ADMIN', username: 'admin', fullName: 'Ega', role: 'ADMIN', active: true, passwordHash: { algorithm: 'PBKDF2-SHA256', iterations: 1000, salt, digest: derive('egaparol', salt, 1000) } };
const ali = { id: 'E1', username: 'ali', fullName: 'Ali', role: 'POS', active: true, sessionVersion: 2, pinHash: 'x', passwordHash: { algorithm: 'PBKDF2-SHA256', iterations: 1000, salt, digest: derive('aliparol', salt, 1000) }, access70: access({ warehouses: ['A'], stores: ['Do‘kon 1'], sales: 'own' }) };
const vali = { id: 'E2', username: 'vali', fullName: 'Vali', role: 'POS', active: true, access70: access({ warehouses: ['*'], stores: ['*'], sales: 'all' }) };
const boss = { id: 'E3', username: 'boss', fullName: 'Boshqaruvchi', role: 'ADMIN', active: true };
const gone = { id: 'E4', username: 'gone', fullName: 'Ketgan', role: 'POS', active: false, access70: access({ warehouses: ['*'], stores: ['*'], sales: 'all' }) };

const products = [
  { id: 'p1', sku: 'S1', warehouse: 'A', qty: 10, cost: 7000, price: 10000 },
  { id: 'p2', sku: 'S2', warehouse: 'B', qty: 4, cost: 9000, price: 15000 }
];
const sales = [
  { id: 's1', warehouse: 'A', store: 'Do‘kon 1', actorId: 'E1', total: 10000 },
  { id: 's2', warehouse: 'A', store: 'Do‘kon 1', actorId: 'E2', total: 20000 },
  { id: 's3', warehouse: 'B', store: 'Do‘kon 2', actorId: 'E1', total: 30000 }
];
const customers = [
  { id: 'c1', name: 'Mijoz 1', store: 'Do‘kon 1', phone: '901112233' },
  { id: 'c2', name: 'Mijoz 2', store: 'Do‘kon 2', phone: '907778899' }
];

function workspace() {
  return new Map([
    ['srerp_auth_users_v6', JSON.stringify([admin, ali, vali, boss, gone])],
    ['srerp_products', JSON.stringify(products)],
    ['srerp_sales', JSON.stringify(sales)],
    ['srerp_customers', JSON.stringify(customers)],
    ['srerp_ai_hub_v99', JSON.stringify({ chats: ['maxfiy'] })],
    ['srerp_uzum_market110_doʻkon', JSON.stringify({ payload: 'hisobot' })],
    ['srerp_analytics91_state', JSON.stringify({ x: 1 })],
    ['srerp_inventory_recovery_v86', JSON.stringify({ x: 1 })],
    ['srerp_theme', '"dark"'],
    ['idb:analytics', 'UEsDBBQ=']
  ]);
}

let n = 0;
const check = (name, fn) => { fn(); n += 1; console.log('PASS', name); };
const parse = (t) => JSON.parse(t);

/* --------------------------------------------------------------- read -- */

check('an employee gets only the products of their warehouse, all fields kept', () => {
  const v = workspace();
  const got = parse(scope.project(v, ali, 'srerp_products', v.get('srerp_products')));
  assert.deepEqual(got.map((p) => p.id), ['p1']);
  assert.equal(got[0].cost, 7000, 'cost stays: the POS needs it to price a sale (TASK-12)');
});

check('"own sales" scope: only their own sales in their warehouse and store', () => {
  const v = workspace();
  const got = parse(scope.project(v, ali, 'srerp_sales', v.get('srerp_sales')));
  assert.deepEqual(got.map((s) => s.id), ['s1']);
});

check('customers: only their store', () => {
  const v = workspace();
  assert.deepEqual(parse(scope.project(v, ali, 'srerp_customers', v.get('srerp_customers'))).map((c) => c.id), ['c1']);
});

check('an employee with every warehouse and all sales sees everything', () => {
  const v = workspace();
  assert.equal(parse(scope.project(v, vali, 'srerp_products', v.get('srerp_products'))).length, 2);
  assert.equal(parse(scope.project(v, vali, 'srerp_sales', v.get('srerp_sales'))).length, 3);
});

check('keys the ERP never shows an employee are withheld', () => {
  const v = workspace();
  for (const key of ['srerp_ai_hub_v99', 'srerp_uzum_market110_doʻkon', 'srerp_analytics91_state', 'srerp_inventory_recovery_v86', 'idb:analytics']) {
    assert.equal(scope.project(v, vali, key, v.get(key)), null, key);
  }
  assert.equal(scope.project(v, ali, 'srerp_theme', v.get('srerp_theme')), '"dark"');
});

check('the employee list reaches the device without password hashes, salts or PINs', () => {
  const v = workspace();
  const text = scope.project(v, ali, 'srerp_auth_users_v6', v.get('srerp_auth_users_v6'));
  assert.ok(!/passwordHash|digest|pinHash|salt/.test(text), text);
  const list = parse(text);
  assert.equal(list.find((u) => u.id === 'E1').sessionVersion, 2, 'own session version kept (the ERP checks it)');
  assert.deepEqual(list.find((u) => u.id === 'E1').access70.scope.warehouses, ['A'], 'own permissions kept');
  assert.equal(list.length, 5, 'colleagues stay listed (chat directory)');
  assert.deepEqual(stripSecrets([{ a: 1, token: 'x', apiSecret: 'y' }]), [{ a: 1 }]);
});

check('a blocked employee gets nothing', () => {
  const v = workspace();
  assert.throws(() => scope.project(v, gone, 'srerp_products', v.get('srerp_products')), ScopeError);
});

check('an employee the owner made ERP administrator sees everything', () => {
  const v = workspace();
  assert.equal(parse(scope.project(v, boss, 'srerp_products', v.get('srerp_products'))).length, 2);
  assert.ok(scope.project(v, boss, 'srerp_ai_hub_v99', v.get('srerp_ai_hub_v99')) != null);
});

/* -------------------------------------------------------------- write -- */

check('a sale in their warehouse: their record changes, the hidden warehouse is kept', () => {
  const v = workspace();
  const mine = parse(scope.project(v, ali, 'srerp_products', v.get('srerp_products')));
  mine[0].qty = 9;
  const stored = parse(scope.merge(v, ali, 'srerp_products', v.get('srerp_products'), JSON.stringify(mine)));
  assert.deepEqual(stored.map((p) => [p.id, p.qty]), [['p1', 9], ['p2', 4]]);
  assert.equal(stored[1].cost, 9000);
});

check('new sale by the employee is added, others’ sales kept', () => {
  const v = workspace();
  const mine = parse(scope.project(v, ali, 'srerp_sales', v.get('srerp_sales')));
  mine.push({ id: 's4', warehouse: 'A', store: 'Do‘kon 1', actorId: 'E1', total: 5000 });
  const stored = parse(scope.merge(v, ali, 'srerp_sales', v.get('srerp_sales'), JSON.stringify(mine)));
  assert.deepEqual(stored.map((s) => s.id).sort(), ['s1', 's2', 's3', 's4']);
});

check('changing a record of another warehouse is refused', () => {
  const v = workspace();
  const forged = [products[0], { ...products[1], qty: 0 }];
  assert.throws(() => scope.merge(v, ali, 'srerp_products', v.get('srerp_products'), JSON.stringify(forged)), ScopeError);
});

check('adding a record in a warehouse they do not have is refused', () => {
  const v = workspace();
  const forged = [products[0], { id: 'p9', sku: 'S9', warehouse: 'B', qty: 1 }];
  assert.throws(() => scope.merge(v, ali, 'srerp_products', v.get('srerp_products'), JSON.stringify(forged)), ScopeError);
});

check('deleting the whole list keeps the records outside their scope', () => {
  const v = workspace();
  const stored = parse(scope.merge(v, ali, 'srerp_products', v.get('srerp_products'), null));
  assert.deepEqual(stored.map((p) => p.id), ['p2']);
});

check('replacing a list with something else is refused while it holds hidden records', () => {
  const v = workspace();
  assert.throws(() => scope.merge(v, ali, 'srerp_products', v.get('srerp_products'), '{"x":1}'), ScopeError);
});

check('a withheld key cannot be written, nor created', () => {
  const v = workspace();
  assert.throws(() => scope.merge(v, vali, 'srerp_ai_hub_v99', v.get('srerp_ai_hub_v99'), '{}'), ScopeError);
  assert.throws(() => scope.merge(v, vali, 'srerp_analytics91_new', null, '{"x":1}'), ScopeError);
  assert.throws(() => scope.merge(v, vali, 'idb:uzum', null, 'AAAA'), ScopeError);
  assert.throws(() => scope.merge(v, vali, 'srerp_auth_users_v6', v.get('srerp_auth_users_v6'), '[]'), ScopeError);
});

check('settings an employee may keep are written as sent', () => {
  const v = workspace();
  assert.equal(scope.merge(v, ali, 'srerp_theme', v.get('srerp_theme'), '"light"'), '"light"');
});

check('round trip: what the employee reads, written back unchanged, changes nothing', () => {
  const v = workspace();
  for (const key of ['srerp_products', 'srerp_sales', 'srerp_customers']) {
    const mine = scope.project(v, ali, key, v.get(key));
    const stored = scope.merge(v, ali, key, v.get(key), mine);
    const ids = (t) => parse(t).map((r) => r.id).sort();
    assert.deepEqual(ids(stored), ids(v.get(key)), key);
  }
});

check('accounting: only their store; writing back what they read keeps the other store', () => {
  const v = workspace();
  const book = {
    schema: 1, revision: 1,
    stores: [{ id: 'st1', name: 'Do‘kon 1', entityId: 'en1', active: true }, { id: 'st2', name: 'Do‘kon 2', entityId: 'en2', active: true }],
    entities: [{ id: 'en1', name: 'MChJ 1' }, { id: 'en2', name: 'MChJ 2' }],
    months: [{ id: 'm1', storeId: 'st1', month: '2026-11' }, { id: 'm2', storeId: 'st2', month: '2026-11' }],
    expenses: [], payments: [], profiles: [], adjustments: [], locks: [], audit: []
  };
  v.set('srerp_accounting_pro_v80', JSON.stringify(book));
  const mine = scope.project(v, ali, 'srerp_accounting_pro_v80', v.get('srerp_accounting_pro_v80'));
  const seen = parse(mine);
  assert.deepEqual(seen.stores.map((s) => s.id), ['st1']);
  assert.deepEqual(seen.months.map((m) => m.id), ['m1']);
  const stored = parse(scope.merge(v, ali, 'srerp_accounting_pro_v80', v.get('srerp_accounting_pro_v80'), mine));
  assert.deepEqual(stored.stores.map((s) => s.id), ['st1', 'st2']);
  assert.deepEqual(stored.months.map((m) => m.id).sort(), ['m1', 'm2']);
  // Changing a month needs finance.monthly, which ali does not have.
  seen.months[0].note = 'x';
  assert.throws(() => scope.merge(v, ali, 'srerp_accounting_pro_v80', v.get('srerp_accounting_pro_v80'), JSON.stringify(seen)), ScopeError);
});

/* ------------------------------------------------------------ password -- */

check('server password check equals the ERP’s own PBKDF2', () => {
  assert.equal(verifyErpPassword('aliparol', ali.passwordHash), true);
  assert.equal(verifyErpPassword('noto‘g‘ri', ali.passwordHash), false);
  assert.equal(verifyErpPassword('egaparol', { ...admin.passwordHash, iterations: 'x' }), false);
  assert.equal(verifyErpPassword('egaparol', null), false);
});

check('the employee of a staff login is found by username; a blocked one is not', () => {
  const v = workspace();
  assert.equal(scope.employee(v, 'ALI ')?.id, 'E1');
  assert.equal(scope.employee(v, 'gone'), null);
});

console.log(`${n} checks passed`);
