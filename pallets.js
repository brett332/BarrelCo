// Winchester Hauling driver signup page: GET /pallets and POST /pallets/signup.
//
// Cards and flyers carry a QR code to https://winchesterhauling.com/pallets?c=NUMBER. NUMBER says which spot or person the card
// came from, so the /pallets path and the c parameter must keep working once anything is printed.
//
// Signups go to the Pallet_Signups tab (made on first use). A failure is shown to the driver AND logged to the Debug tab. The Debug
// tab can be read without a login (GET /debug), so a name, number or email is never written there.
//
// The page shows no phone number, email or pay rate on purpose (Brett, Jan 1 2027; the rate waits on CHEP).

export const TAB = 'Pallet_Signups';
export const HEAD = ['Id', 'CreatedAt', 'Name', 'Cell', 'Email', 'Zip', 'Vehicle', 'PalletsPerWeek', 'PayBy', 'Code', 'TextOk', 'ConsentWords', 'Status'];
export const VEHICLES = ['Pickup', 'Pickup and trailer', 'Van', 'Box truck', 'Flatbed', 'Something else'];
export const WEEKLY = ['1 to 10', '11 to 25', '26 to 50', 'More than 50', 'Not sure yet'];
export const PAY = ['Cash App', 'Venmo', 'PayPal', 'None of these'];
export const CONSENT = 'Text me about collecting pallets for Winchester Hauling. Message and data rates may apply. Reply STOP to stop.';
const HOST = /^(www\.)?winchesterhauling\.com$/i;

const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function cleanCode(v) {
  const s = clean(v, 40).toUpperCase().replace(/^#/, '');
  return /^[A-Z0-9-]{1,12}$/.test(s) ? s : '';
}

// Returns { row } or { field, message }.
export function check(b) {
  const bad = (field, message) => ({ field, message });
  const name = clean(b.name, 80);
  if (name.length < 2) return bad('name', 'Enter your name.');
  let d = String(b.cell == null ? '' : b.cell).replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(d)) return bad('cell', 'Enter a 10-digit cell number.');
  const email = clean(b.email, 120).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return bad('email', 'Check the email address, or leave it blank.');
  const zip = clean(b.zip, 10);
  if (!/^\d{5}$/.test(zip)) return bad('zip', 'Enter a 5-digit ZIP code.');
  if (!VEHICLES.includes(b.vehicle)) return bad('vehicle', 'Choose what you drive.');
  if (!WEEKLY.includes(b.weekly)) return bad('weekly', 'Choose about how many a week.');
  if (!PAY.includes(b.pay)) return bad('pay', 'Choose how you want to be paid.');
  const code = cleanCode(b.code);
  if (clean(b.code, 40) && !code) return bad('code', 'Check the code, or leave it blank.');
  if (b.textOk !== true && !email) return bad('textOk', 'Check the box so we can text you, or add an email.');
  return { row: { name, cell: `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`, email, zip, vehicle: b.vehicle, weekly: b.weekly, pay: b.pay, code, textOk: b.textOk === true } };
}

const sheetUrl = (env, rest) => `https://sheets.googleapis.com/v4/spreadsheets/${env.SHEET_ID}${rest}`;

// Returns the tab's rows. Makes the tab and its header row when they are missing.
async function readTab(env, token, deps) {
  let rows;
  try {
    rows = (await deps.sheetsFetch(env, token, sheetUrl(env, `/values/${TAB}`), {}, `read ${TAB}`)).values || [];
  } catch (e) {
    if (e.status !== 400 || !/Unable to parse range/i.test(e.body || '')) throw e;
    try {
      await deps.sheetsFetch(env, token, sheetUrl(env, ':batchUpdate'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests: [{ addSheet: { properties: { title: TAB } } }] }) }, `create tab ${TAB}`);
    } catch (x) { if (!/already exists/i.test(x.body || '')) throw x; }
    rows = [];
  }
  if (!rows.length) { await deps.appendRow(env, token, TAB, HEAD, true); rows = [HEAD]; }
  return rows;
}

async function signup(request, env, deps) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (env.PALLET_LIMIT && !(await env.PALLET_LIMIT.limit({ key: ip })).success) {
    return deps.json({ ok: false, error: 'slow_down', message: 'Too many tries. Wait a minute and try again.' }, 429);
  }
  const raw = await request.text();
  if (raw.length > 5000) return deps.json({ ok: false, error: 'too_big', message: 'That was too long. Shorten it and try again.' }, 413);
  let b;
  try { b = JSON.parse(raw); } catch (_) { b = null; }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return deps.json({ ok: false, error: 'bad_request', message: 'Something went wrong. Reload the page and try again.' }, 400);
  const c = check(b);
  if (c.field) return deps.json({ ok: false, error: 'invalid', field: c.field, message: c.message }, 400);
  // People never see this box; form-filling bots do. Kept and marked, never thrown away, in case a browser filled it by itself.
  const bot = !!clean(b.website, 200);
  let token = null;
  try {
    token = await deps.token(env);
    const rows = await readTab(env, token, deps);
    const at = rows[0].indexOf('Cell');
    const seen = at >= 0 && rows.some((r, i) => i > 0 && r[at] === c.row.cell);
    const r = c.row;
    const done = await deps.appendRow(env, token, TAB, [crypto.randomUUID(), new Date().toISOString(), r.name, r.cell, r.email, r.zip, r.vehicle, r.weekly,
      r.pay, r.code, r.textOk ? 'Yes' : 'No', r.textOk ? CONSENT : '', bot ? 'Check: may be a bot' : seen ? 'Signed up again' : 'New'], true);
    if (!done || !done.updates || done.updates.updatedRows !== 1) throw new Error('the sheet did not confirm the new row');
    return deps.json({ ok: true });
  } catch (e) {
    const msg = `/pallets/signup failed: ${String(e && e.message || e)}`.slice(0, 900);
    console.error('[pallets]', msg);
    if (token) {
      try { await deps.appendRow(env, token, 'Debug', ['pallets', msg, new Date().toISOString()], true); }
      catch (x) { console.error('[pallets] could not write Debug row:', x && x.message); }
    }
    return deps.json({ ok: false, error: 'not_saved', message: 'We couldn’t save that. Please try again in a few minutes.' }, 502);
  }
}

// Returns a Response, or null when the request isn't for this page. On the winchesterhauling.com address nothing else in this
// Worker may answer, because the rest of it is the BarrelCo tools.
export async function handlePallets(request, env, deps) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const ours = HOST.test(url.hostname);
  if (path === '/pallets/signup') {
    if (request.method === 'POST') return signup(request, env, deps);
    return deps.json({ ok: false, error: 'method_not_allowed' }, 405);
  }
  if (path === '/pallets' && (request.method === 'GET' || request.method === 'HEAD')) return page(url.searchParams.get('c'));
  if (ours && path === '/') return Response.redirect(`https://${url.hostname}/pallets${url.search}`, 302);
  return ours ? new Response('Not found', { status: 404 }) : null;
}

const opts = list => '<option value="">Choose one</option>' + list.map(x => `<option>${x}</option>`).join('');

function page(c) {
  return new Response(HTML.replace('%CODE%', cleanCode(c)), { headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" } });
}

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Get paid for blue pallets | Winchester Hauling</title>
<meta name="description" content="Collect blue pallets around Baltimore and get paid by Cash App, Venmo or PayPal. Join the list.">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Anton&family=Archivo:wght@500;700&display=swap">
<style>
*{box-sizing:border-box}
body{margin:0;background:#fff;color:#111;font:500 17px/1.45 Archivo,Arial,sans-serif}
.in{max-width:560px;margin:0 auto;padding:0 20px}
.top{background:#0B3FA8;color:#fff;padding:32px 0 30px}
h1{margin:0;font:400 clamp(46px,14vw,68px)/1.1 Anton,Impact,sans-serif;text-transform:uppercase}
.top p{margin:14px 0 0;font-size:19px}
h2{margin:0 0 14px;font-size:25px;line-height:1.25}
form{padding:28px 0 34px}
.f{margin-bottom:18px}
label{display:block;font-weight:700;margin-bottom:6px}
.opt{font-weight:500;color:#555}
input,select{width:100%;height:50px;padding:0 12px;border:1.5px solid #6b6b6b;border-radius:4px;background:#fff;color:#111;font:inherit}
input:focus,select:focus,button:focus-visible{outline:3px solid #0B3FA8;outline-offset:2px}
.bad{border-color:#b00020;border-width:2px}
.err{color:#b00020;font-weight:700;margin:6px 0 0}
.ck{display:flex;gap:12px;align-items:flex-start;font-size:16px;font-weight:500;padding:8px 0}
.ck input{width:26px;height:26px;flex:none;margin:0}
button{width:100%;min-height:56px;border:0;border-radius:4px;background:#0B3FA8;color:#fff;font:700 20px/1.2 Archivo,Arial,sans-serif;cursor:pointer}
button:disabled{background:#566;cursor:default}
.note{font-size:15px;color:#555;margin:12px 0 0}
.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.how{background:#eef2fa;padding:28px 0 34px}
.how ul{margin:0;padding-left:20px}.how li{margin-bottom:10px}
[hidden]{display:none}
#done{padding:34px 0 44px}
</style>
</head>
<body>
<div class="top"><div class="in">
<h1>Get paid for blue pallets</h1>
<p>Pick them up around Baltimore, drop them at our spot, and get paid by Cash App, Venmo or PayPal. We’re opening soon. Join the list and we’ll tell you where, when and how much.</p>
</div></div>
<main class="in">
<form id="f" novalidate>
<h2>Join the list</h2>
<div class="f"><label for="name">Name</label><input id="name" autocomplete="name" maxlength="80"></div>
<div class="f"><label for="cell">Cell number</label><input id="cell" type="tel" autocomplete="tel" maxlength="24"></div>
<div class="f"><label for="email">Email <span class="opt">(optional)</span></label><input id="email" type="email" autocomplete="email" maxlength="120"></div>
<div class="f"><label for="zip">ZIP code you work in</label><input id="zip" inputmode="numeric" autocomplete="postal-code" maxlength="5"></div>
<div class="f"><label for="vehicle">What do you drive?</label><select id="vehicle">${opts(VEHICLES)}</select></div>
<div class="f"><label for="weekly">Blue pallets you could bring in a week</label><select id="weekly">${opts(WEEKLY)}</select></div>
<div class="f"><label for="pay">How do you want to be paid?</label><select id="pay">${opts(PAY)}</select></div>
<div class="f"><label for="code">Code on your card or flyer <span class="opt">(if you have one)</span></label><input id="code" value="%CODE%" autocomplete="off" maxlength="13"></div>
<div class="hp" aria-hidden="true"><label for="website">Leave this empty</label><input id="website" tabindex="-1" autocomplete="off"></div>
<div class="f"><label class="ck" for="textOk"><input id="textOk" type="checkbox"><span>${CONSENT}</span></label></div>
<button id="go">Join the list</button>
<p id="msg" class="err" role="alert" hidden></p>
<p class="note">We use this to contact you about collecting pallets.</p>
<noscript><p class="err">This form needs JavaScript turned on in your browser.</p></noscript>
</form>
<div id="done" tabindex="-1" hidden><h2>You’re on the list</h2><p>We’ll contact you before we open with the address, hours and pay. Please hold off on collecting until then.</p></div>
</main>
<div class="how"><div class="in">
<h2>How it will work</h2>
<ul>
<li>Only take pallets you have permission to take. Stay away from big-box and chain stores.</li>
<li>Stack them in fives at the drop-off spot and text us a photo.</li>
<li>We check the count, then pay you through the app you picked.</li>
<li>Leave no trash and no other pallets.</li>
</ul>
</div></div>
<script>
(function(){
var f=document.getElementById('f'),go=document.getElementById('go'),msg=document.getElementById('msg'),ids=['name','cell','email','zip','vehicle','weekly','pay','code','website'];
function $(i){return document.getElementById(i)}
function clear(){msg.hidden=true;document.querySelectorAll('.bad').forEach(function(e){e.classList.remove('bad');e.removeAttribute('aria-invalid');e.removeAttribute('aria-describedby')});var o=$('ferr');if(o)o.remove()}
function show(field,text){var e=field&&$(field);if(!e){msg.textContent=text;msg.hidden=false;return}
e.classList.add('bad');e.setAttribute('aria-invalid','true');e.setAttribute('aria-describedby','ferr');var p=document.createElement('p');p.id='ferr';p.className='err';p.setAttribute('role','alert');p.textContent=text;e.closest('.f').appendChild(p);e.focus()}
var busy=false;
f.addEventListener('submit',function(ev){ev.preventDefault();if(busy)return;busy=true;clear();var b={textOk:$('textOk').checked};ids.forEach(function(i){b[i]=$(i).value});
go.disabled=true;go.textContent='Saving…';
fetch('/pallets/signup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}).then(function(r){return r.json()}).then(function(r){
if(r&&r.ok===true){f.hidden=true;$('done').hidden=false;$('done').focus();return}
show(r&&r.field,(r&&r.message)||'We couldn’t save that. Please try again in a few minutes.')
}).catch(function(){show('','We couldn’t save that. Check your connection and try again.')}).then(function(){busy=false;go.disabled=false;go.textContent='Join the list'})});
})();
</script>
</body>
</html>`;
