import assert from 'node:assert/strict';
import worker from '../worker.js';
import { TAB, HEAD, CONSENT, cleanCode } from '../pallets.js';
import { FakeSheets, makeEnv } from './fake-sheets.mjs';

const env = makeEnv(); let sheets; const results = [];
const good = (o = {}) => ({ name: 'Joe Test', cell: '(410) 555-0123', email: '', zip: '21230', vehicle: 'Pickup', weekly: '1 to 10', pay: 'Cash App', code: '101', textOk: true, ...o });
const post = (b, e = env, host = 'https://w') => worker.fetch(new Request(host + '/pallets/signup', { method: 'POST', body: typeof b === 'string' ? b : JSON.stringify(b) }), e);
const get = u => worker.fetch(new Request(u), env);
const j = async r => ({ ...(await r.json()), status: r.status });
const rows = () => sheets.tabs.has(TAB) ? sheets.objects(TAB) : [];
async function test(name, fn) {
  sheets = new FakeSheets(); sheets.install();
  try { await fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name + ' :: ' + e.message]); } finally { sheets.uninstall(); }
}
await test('page loads, fills the code in, shows no contact details or rate', async () => {
  const r = await get('https://w/pallets?c=101'); const t = await r.text();
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /text\/html/); assert.match(t, /id="code" value="101"/);
  assert.ok(!/\d{3}[-. ]\d{3}[-. ]\d{4}|mailto:|tel:|\$1/.test(t)); assert.equal(sheets.calls.length, 0);
});
await test('a hostile code never reaches the page', async () => {
  const t = await (await get('https://w/pallets?c=' + encodeURIComponent('"><script>x</script>'))).text();
  assert.match(t, /id="code" value=""/); assert.equal(cleanCode('#ab-9'), 'AB-9'); assert.equal(cleanCode('$&'), '');
});
await test('first signup makes the tab and saves every field', async () => {
  const r = await j(await post(good({ email: 'Joe@Example.com' }))); assert.deepEqual(r, { ok: true, status: 200 });
  assert.deepEqual(sheets.tabs.get(TAB)[0], HEAD); const o = rows()[0]; assert.equal(rows().length, 1);
  assert.deepEqual([o.Name, o.Cell, o.Email, o.Zip, o.Vehicle, o.PalletsPerWeek, o.PayBy, o.Code, o.TextOk, o.ConsentWords, o.Status],
    ['Joe Test', '410-555-0123', 'joe@example.com', '21230', 'Pickup', '1 to 10', 'Cash App', '101', 'Yes', CONSENT, 'New']);
});
await test('same cell again is kept and marked', async () => {
  await post(good()); await post(good({ cell: '1 410 555 0123' })); assert.deepEqual(rows().map(o => o.Status), ['New', 'Signed up again']);
});
await test('bad input names the field and saves nothing', async () => {
  for (const [f, o] of [['name', { name: ' ' }], ['cell', { cell: '555-0123' }], ['cell', { cell: '0005550123' }], ['email', { email: 'joe@' }], ['zip', { zip: '2123' }],
    ['vehicle', { vehicle: 'Boat' }], ['weekly', { weekly: '' }], ['pay', { pay: '' }], ['code', { code: '1 <b>' }], ['textOk', { textOk: false }], ['textOk', { textOk: 'true' }]]) {
    const r = await j(await post(good(o))); assert.equal(r.status, 400, f); assert.equal(r.field, f); assert.ok(r.message);
  }
  for (const b of ['', 'nope', '[]', 'null']) assert.equal((await post(b)).status, 400);
  assert.equal((await post('x'.repeat(6000))).status, 413); assert.equal(rows().length, 0);
});
await test('email alone is enough, and no consent is recorded', async () => {
  assert.equal((await post(good({ textOk: false, email: 'a@b.co' }))).status, 200); assert.equal(rows()[0].TextOk, 'No'); assert.equal(rows()[0].ConsentWords, '');
});
await test('a formula in the name is stored as plain text', async () => {
  await post(good({ name: '=HYPERLINK("x")' })); const c = sheets.calls.filter(c => c[1].includes(TAB + ':append')); assert.ok(c.length && c.every(x => /valueInputOption=RAW/.test(x[1])));
});
await test('hidden box filled: kept and marked', async () => { await post(good({ website: 'x' })); assert.match(rows()[0].Status, /bot/); });
await test('FORCED: write fails, driver is told, logged once, no personal details in the log', async () => {
  await post(good()); sheets.failNext(new RegExp(TAB + ':append'), 503); const r = await j(await post(good({ name: 'Secret Name', cell: '4435550199' })));
  assert.equal(r.status, 502); assert.equal(r.ok, false); assert.ok(r.message); assert.equal(rows().length, 1);
  const d = sheets.objects('Debug'); assert.equal(d.length, 1); assert.equal(d[0].app, 'pallets'); assert.ok(!/Secret|0199/.test(JSON.stringify(d)));
});
await test('FORCED: read fails, never a success', async () => {
  sheets.failNext(new RegExp('GET .*' + TAB), 500); const r = await j(await post(good())); assert.equal(r.status, 502); assert.equal(sheets.objects('Debug').length, 1);
});
await test('happy path logs nothing', async () => { await post(good()); assert.equal(sheets.objects('Debug').length, 0); });
await test('rate limit refuses with a message', async () => {
  const r = await j(await post(good(), { ...env, PALLET_LIMIT: { limit: async () => ({ success: false }) } })); assert.equal(r.status, 429); assert.ok(r.message); assert.equal(rows().length, 0);
});
await test('on winchesterhauling.com only this page answers', async () => {
  const h = 'https://winchesterhauling.com'; const r = await get(h + '/?c=7'); assert.equal(r.status, 302); assert.equal(r.headers.get('location'), h + '/pallets?c=7');
  for (const p of ['/inventory', '/debug', '/wishlist', '/sacks/list', '/public/shop']) assert.equal((await get(h + p)).status, 404, p);
  assert.equal((await worker.fetch(new Request(h + '/ai', { method: 'POST', body: '{}' }), env)).status, 404);
  assert.equal(sheets.calls.length, 0); assert.equal((await post(good(), env, h)).status, 200);
});
await test('the BarrelCo tools still answer on their own address', async () => { assert.equal((await get('https://w/inventory')).status, 200); assert.equal((await get('https://w/pallets/signup')).status, 405); });
for (const r of results) console.log(...r);
const bad = results.filter(r => r[0] === 'FAIL').length; console.log(`${results.length - bad}/${results.length} passed`); process.exit(bad ? 1 : 0);
