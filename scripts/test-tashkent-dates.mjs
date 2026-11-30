// TASK-21: service and account dates are Asia/Tashkent days, whatever time
// zone the admin's computer uses. Pulls the helpers out of public/admin.html
// and public/app.html and checks the boundary before / at / after.
//
//   node scripts/test-tashkent-dates.mjs            (any TZ; run under several)
//   node -e "process.env.TZ='America/New_York'; import('./scripts/test-tashkent-dates.mjs')"
//   (on Windows the TZ variable only takes effect when set inside node)

import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const admin = readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.html', import.meta.url), 'utf8');

const start = admin.indexOf('var TASHKENT_MS');
const end = admin.indexOf('function localDateString');
assert.ok(start > 0 && end > start, 'helpers not found in admin.html');
const helpers = new Function(admin.slice(start, end) +
  '; return { tashkentDay, showDay, dayStartIso, dayEndIso };')();
const dayMatch = app.match(/function day\(v, isEnd\) \{[\s\S]*?\n    \}/);
assert.ok(dayMatch, 'day() not found in app.html');
const appDay = new Function(dayMatch[0] + '; return day;')();

const { tashkentDay, showDay, dayStartIso, dayEndIso } = helpers;
// Same rule as service_allowed(): starts_at <= now and expires_at > now.
const allowed = (startsAt, expiresAt, now) =>
  (!startsAt || Date.parse(startsAt) <= now) && (!expiresAt || Date.parse(expiresAt) > now);

let n = 0;
const check = (name, fn) => { fn(); n += 1; console.log('PASS', name); };

check('start of 2026-12-01 is 2026-11-30T19:00Z', () => {
  assert.equal(dayStartIso('2026-12-01'), '2026-11-30T19:00:00.000Z');
});
check('end date 2026-12-31 runs through that Tashkent day', () => {
  assert.equal(dayEndIso('2026-12-31'), '2026-12-31T19:00:00.000Z');
});
check('expiry boundary: before / at / after', () => {
  const exp = dayEndIso('2026-12-31');
  const at = Date.parse('2026-12-31T19:00:00Z'); // 2027-01-01 00:00 Tashkent
  assert.equal(allowed(null, exp, at - 1000), true, '23:59:59 Tashkent still open');
  assert.equal(allowed(null, exp, at), false, '00:00 next day closed');
  assert.equal(allowed(null, exp, at + 1000), false, 'after closed');
});
check('start boundary: before / at / after', () => {
  const st = dayStartIso('2026-12-01');
  const at = Date.parse('2026-11-30T19:00:00Z');
  assert.equal(allowed(st, null, at - 1000), false);
  assert.equal(allowed(st, null, at), true);
  assert.equal(allowed(st, null, at + 1000), true);
});
check('stored end date shows as the same day it was typed', () => {
  assert.equal(tashkentDay(dayEndIso('2026-12-31'), true), '2026-12-31');
  assert.equal(showDay(dayEndIso('2026-12-31'), true), '31.12.2026');
  assert.equal(appDay(dayEndIso('2026-12-31'), true), '31.12.2026');
  assert.equal(tashkentDay(dayStartIso('2026-12-01')), '2026-12-01');
  assert.equal(appDay(dayStartIso('2026-12-01')), '01.12.2026');
});
check('old values (23:59:59 local) still show their own day', () => {
  // Saved before the fix from a Tashkent browser.
  assert.equal(showDay('2026-12-31T18:59:59.000Z', true), '31.12.2026');
});
check('bad input is refused, not turned into a date', () => {
  for (const bad of ['', '2026-13-40', '31.12.2026', 'abc', null]) {
    assert.equal(dayEndIso(bad), null, String(bad));
  }
});

console.log(`${n} checks passed (TZ=${process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone})`);
