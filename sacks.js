// ─────────────────────────────────────────────────────────────────────────────
// Coffee sack intake (Dec 23 2026)  -  page: sacks.html
//
// GET  /sacks/list    -> {ok, styles:[...]}
// POST /sacks/style   {id, country, want, size, desc, qtyA, qtyB, note, source} -> {ok, code}   (same id twice = same row)
// POST /sacks/photo?id=..&side=front|back&pid=..&retry=0|1   (body = image bytes) -> {ok, url}  (same pid twice = same file)
// POST /sacks/login  {pin} -> {ok, key}                    (PIN = Config row Sack_PIN; slowed down after wrong tries)
// POST /sacks/read   {image: data URL} -> {ok, country, kind, cover, text, looks}   (free Workers AI; reads ONE side)
// POST /sacks/swap   {id} -> {ok}                         (front and back were the wrong way round: links and file names swap)
// POST /sacks/edit   {id, type?, qtyA?, qtyB?} -> {ok}     (only what is sent changes)
// GET  /sacks/img?id=..&side=front|back -> the picture;  /sacks/img?f=[Drive file id][&size=thumb] skips the Sheet read, so a wall of pictures cannot use up the Sheets quota
// POST /sacks/status  {id, status:'Active'|'Removed'} -> {ok}
//
// Styles live in the Sheet tab Sack_Styles (made on first use); photos go to the Drive folder in Config row Sack_Photo_Folder.
// Every call except login needs header X-Auth-Token = Config row Sack_Key. Every failure is returned to the page AND logged to the Debug
// tab (app='sacks'); the page keeps its own copy of a photo until this file confirms it is saved.
// ─────────────────────────────────────────────────────────────────────────────
export const TAB = 'Sack_Styles';
export const HEAD = ['Id', 'Code', 'Country', 'Num', 'Size', 'Description', 'QtyA', 'QtyB', 'Source', 'Note', 'FrontPhoto', 'BackPhoto', 'FrontFileId', 'BackFileId', 'Status', 'CreatedAt', 'Type'];
export const TYPES = ['Jute', 'Sisal'];                // jute is the usual brown burlap; sisal is lighter, coarser, wider fibers
const COL = Object.fromEntries(HEAD.map((h, i) => [h, i]));
const KNOWN = { colombia: 'COL', brazil: 'BRA', ethiopia: 'ETH', guatemala: 'GUA', honduras: 'HON', peru: 'PER', mexico: 'MEX', 'costa rica': 'COS',
  nicaragua: 'NIC', 'el salvador': 'ELS', kenya: 'KEN', rwanda: 'RWA', uganda: 'UGA', tanzania: 'TAN', burundi: 'BUR', indonesia: 'INO', india: 'INA',
  'papua new guinea': 'PNG', vietnam: 'VIE', 'dominican republic': 'DOM', ecuador: 'ECU', bolivia: 'BOL', congo: 'CON', yemen: 'YEM', panama: 'PAN',
  'no country shown': 'UNK', 'plain, no art': 'PLN' };
const MAX_BYTES = 25 * 1024 * 1024;

export function prefixFor(country) {
  const k = String(country || '').trim().toLowerCase();
  if (KNOWN[k]) return KNOWN[k];
  const letters = k.replace(/[^a-z]/g, '').toUpperCase();
  if (letters.length < 2) return 'UNK';
  const p = letters.slice(0, 3).padEnd(3, 'X');
  return Object.values(KNOWN).includes(p) ? ('X' + letters.slice(0, 2)) : p;   // never share letters with a different country
}

class Bad extends Error { constructor(status, code, msg) { super(msg); this.status = status; this.code = code; } }
const s = v => String(v === undefined || v === null ? '' : v).trim();
const clip = (v, n) => s(v).slice(0, n);
const qty = v => { const t = s(v); if (!t) return 0; if (!/^\d{1,5}$/.test(t)) throw new Bad(400, 'bad_qty', `Quantity must be a whole number (got "${t.slice(0, 20)}")`); return parseInt(t, 10); };
const sackType = v => { const t = s(v); if (t && !TYPES.includes(t)) throw new Bad(400, 'bad_type', 'Type must be Jute or Sisal'); return t; };
const colL = i => String.fromCharCode(65 + i);

// ── reading a sack photo ────────────────────────────────────────────────────
export const READ_MODELS = { gemma: '@cf/google/gemma-4-26b-a4b-it', mistral: '@cf/mistralai/mistral-small-3.1-24b-instruct', scout: '@cf/meta/llama-4-scout-17b-16e-instruct' };
const READ_ORDER = ['gemma', 'mistral'];                 // measured Dec 23 2026 on 23 real photos: gemma 22/23 countries, mistral 20/23; the second only runs if the first fails
const COUNTRY_NAMES = Object.keys(KNOWN).slice(0, -2).map(k => k.replace(/\b[a-z]/g, c => c.toUpperCase()));
const READ_PROMPT = `This photo shows ONE side of a used burlap coffee sack hanging in the middle of the picture. Report only what is printed on that hanging sack. Other sacks may lie in front of it or at the bottom edge of the picture: ignore everything printed on them. Ignore the floor, barrels, hands, folds, seams, stains and handwriting.
Reply with one JSON object and nothing else:
{"text":"the printed words you can read, in order, up to 40 words",
"country":"the country where the coffee was GROWN, in English, or empty",
"why":"the printed words that show the country, or empty",
"kind":"blank | text | logo | picture",
"cover":0-100,
"looks":"3 to 8 words describing the design so a person could recognise it, for example: green parrot, red letters"}
country: use a printed country name or its usual form (Brasil is Brazil, Cafe de Colombia is Colombia, Mexico, Peru). If no country is printed, use a well known coffee region or exporter that is printed (Yirgacheffe or Sidamo is Ethiopia, Sumatra or Mandheling or Gayo or Java is Indonesia, Huehuetenango or Antigua is Guatemala, Santos is Brazil, Chiapas is Mexico, Marcala is Honduras, Huila is Colombia). Do not work the country out from the name of a company, cooperative, certifier, importer or roaster, or from the destination. If nothing printed shows it, use an empty string. Never guess from the picture.
kind: blank = nothing printed. text = only words, numbers or lot marks. logo = words plus a small emblem, seal, stripe or border. picture = a drawing or large decorative artwork (animal, plant, mountain, person, map, big ornamental lettering).
cover: percent of the sack side covered by artwork, not counting plain words.`;
export function parseRead(raw) {
  const txt = typeof raw === 'string' ? raw : raw && typeof raw === 'object' ? JSON.stringify(raw) : '';
  const a = txt.indexOf('{'), z = txt.lastIndexOf('}'); if (a < 0 || z <= a) throw new Error('The reader gave no usable answer');
  let o; try { o = JSON.parse(txt.slice(a, z + 1)); } catch (_) { throw new Error('The reader gave a garbled answer'); }
  const kind = s(o.kind).toLowerCase(); if (!['blank', 'text', 'logo', 'picture'].includes(kind)) throw new Error('The reader gave an incomplete answer');
  let c = s(o.country).toLowerCase().replace(/[^a-z ]/g, '').trim(); if (['none', 'empty', 'unknown', 'na', 'not printed', 'null'].includes(c)) c = '';
  c = ({ brasil: 'brazil', 'republica dominicana': 'dominican republic', 'democratic republic of the congo': 'congo', 'democratic republic of congo': 'congo', 'dr congo': 'congo', 'viet nam': 'vietnam', papua: 'papua new guinea', sumatra: 'indonesia' })[c] || c;
  const known = COUNTRY_NAMES.find(n => n.toLowerCase() === c);
  const cover = Math.max(0, Math.min(100, parseInt(o.cover, 10) || 0));
  const flat = x => s(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const seen = flat(o.why) + ' ' + flat(o.text), printed = !!known && [c, ...(c === 'brazil' ? ['brasil'] : []), ...(c === 'papua new guinea' ? ['png', 'p.n.g'] : [])].some(w => seen.includes(w));   // the name itself is on the sack, not worked out from a region
  return { printed, country: known || c.replace(/\b[a-z]/g, x => x.toUpperCase()).slice(0, 40), why: clip(o.why, 120), text: clip(o.text, 400), kind, cover: kind === 'blank' ? 0 : cover, looks: clip(o.looks, 80) };
}
async function readSack(env, image, model) {
  if (!env.AI) throw new Bad(503, 'reader_off', 'The photo reader is not switched on');
  if (READ_MODELS[model]) return readWith(env, image, model);
  try { return await readWith(env, image, READ_ORDER[0]); }
  catch (e) { if (e instanceof Bad) throw e; console.error('[sacks] first reader failed, trying the second:', e.message); return readWith(env, image, READ_ORDER[1]); }
}
async function readWith(env, image, model) {
  const id = READ_MODELS[model];
  let out;
  try { out = await env.AI.run(id, { messages: [{ role: 'user', content: [{ type: 'text', text: READ_PROMPT }, { type: 'image_url', image_url: { url: image } }] }], max_tokens: 700, temperature: 0, ...(model === 'gemma' ? { chat_template_kwargs: { enable_thinking: false } } : {}) }); }
  catch (e) { const m = String(e && e.message || e); if (/neuron|daily|allocation|4006|3036/i.test(m)) throw new Bad(429, 'reader_limit', "Today's free photo reading is used up. It starts again at 7 PM or 8 PM Eastern."); throw new Error('Photo reader: ' + m); }
  const raw = out && (out.response !== undefined ? out.response : out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content);
  return { ...parseRead(raw), usage: out && out.usage };
}

const tries = new Map();                               // wrong PINs per address in this Worker instance; the SACK_LOGIN_LIMIT binding backs it up
async function login(request, env, cfg, deps) {
  const b = await body(request), ip = s(request.headers.get('CF-Connecting-IP')) || 'unknown', now = Date.now();
  if (!cfg.Sack_PIN || !cfg.Sack_Key) throw new Bad(503, 'not_set_up', 'Config tab has no Sack_PIN or Sack_Key row');
  const t = (tries.get(ip) || []).filter(x => now - x < 600000);
  const lim = env.SACK_LOGIN_LIMIT ? await env.SACK_LOGIN_LIMIT.limit({ key: ip }) : { success: true };
  if (t.length >= 8 || !lim.success) return deps.json({ ok: false, error: 'slow_down', detail: 'Too many tries. Wait a few minutes.' }, 429);
  if (!deps.sameToken(s(b.pin), cfg.Sack_PIN)) { t.push(now); tries.set(ip, t); return deps.json({ ok: false, error: 'wrong_pin', detail: 'Wrong PIN' }, 403); }
  tries.delete(ip); return deps.json({ ok: true, key: cfg.Sack_Key });
}

let cfgCache = null;                                   // {at, sheet, cfg}; one minute, so a burst of photos is not a burst of Config reads
export function _resetCache() { cfgCache = null; tries.clear(); }

export async function handleSacks(request, env, deps) {
  const url = new URL(request.url);
  let token = null;
  try {
    token = await deps.token(env);
    const base = `https://sheets.googleapis.com/v4/spreadsheets/${env.SHEET_ID}`;
    const read = async () => {
      try { return (await deps.sheetsFetch(env, token, `${base}/values/${TAB}`, {}, `read ${TAB}`)).values || []; }
      catch (e) { if (/Unable to parse range/i.test(e.body || '')) return null; throw e; }
    };
    if (!cfgCache || cfgCache.sheet !== env.SHEET_ID || Date.now() - cfgCache.at > 60000) cfgCache = { at: Date.now(), sheet: env.SHEET_ID, cfg: await deps.readConfig(env, token) };
    const cfg = cfgCache.cfg;
    if (url.pathname === '/sacks/login' && request.method === 'POST') return await login(request, env, cfg, deps);
    if (!cfg.Sack_Key) { cfgCache = null; throw new Bad(503, 'not_set_up', 'Config tab has no Sack_Key row'); }
    if (!deps.sameToken(request.headers.get('X-Auth-Token'), cfg.Sack_Key)) return deps.json({ ok: false, error: 'unauthorized', detail: 'Enter the PIN' }, 401);

    const route = url.pathname + ' ' + request.method;

    if (route === '/sacks/list GET') {
      const rows = (await read()) || [];
      return deps.json({ ok: true, styles: rows.slice(1).filter(r => r[0]).map(r => ({ id: s(r[0]), code: s(r[1]), country: s(r[2]), size: s(r[4]), desc: s(r[5]), qtyA: s(r[6]), qtyB: s(r[7]), source: s(r[8]), note: s(r[9]), front: s(r[10]), back: s(r[11]), status: s(r[14]) || 'Active', at: s(r[15]), type: s(r[COL.Type]) })) });
    }

    if (route === '/sacks/style POST') {
      const b = await body(request);
      const id = s(b.id); if (!/^[\w-]{8,60}$/.test(id)) throw new Bad(400, 'bad_id', 'Missing style id');
      const country = clip(b.country, 60); if (!country) throw new Bad(400, 'no_country', 'Pick a country (or "No country shown")');
      const qa = qty(b.qtyA), qb = qty(b.qtyB);
      let rows = await read();
      if (rows === null) {
        try { await deps.sheetsFetch(env, token, `${base}:batchUpdate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requests: [{ addSheet: { properties: { title: TAB, gridProperties: { frozenRowCount: 1 } } } }] }) }, `create ${TAB}`); }
        catch (e) { if (!/already exists/i.test(e.body || '')) throw e; }
        rows = [];
      }
      if (!rows.length) { await deps.appendRow(env, token, TAB, HEAD, true); rows = [HEAD]; }
      const old = rows.find((r, i) => i > 0 && r[0] === id);
      if (old) return deps.json({ ok: true, code: s(old[1]), already: true });
      const pre = prefixFor(country);
      const used = new Set(rows.slice(1).filter(r => s(r[1]).replace(/\d+$/, '') === pre).map(r => parseInt(r[3], 10)));   // removed styles keep their number: a code never changes meaning
      let n = parseInt(b.want, 10);
      if (!(n > 0 && n < 10000) || used.has(n)) n = Math.max(0, ...[...used].filter(Number.isFinite)) + 1;
      const code = pre + n;
      await deps.appendRow(env, token, TAB, [id, code, country, n, clip(b.size, 20), clip(b.desc, 200), qa, qb, clip(b.source, 60) || "Zeke's Coffee", clip(b.note, 500), '', '', '', '', 'Active', new Date().toISOString(), sackType(b.type)], true);
      return deps.json({ ok: true, code });
    }

    if (route === '/sacks/photo POST') {
      const id = s(url.searchParams.get('id')), side = s(url.searchParams.get('side')), pid = s(url.searchParams.get('pid'));
      if (side !== 'front' && side !== 'back') throw new Bad(400, 'bad_side', 'side must be front or back');
      if (!/^[\w-]{8,60}$/.test(pid)) throw new Bad(400, 'bad_pid', 'Missing photo id');
      const mime = s(request.headers.get('Content-Type')).split(';')[0].toLowerCase();
      if (!/^image\/[a-z0-9.+-]+$/.test(mime)) throw new Bad(400, 'not_image', `Not a photo (${mime || 'no type'})`);
      const folder = cfg.Sack_Photo_Folder; if (!folder) throw new Bad(503, 'not_set_up', 'Config tab has no Sack_Photo_Folder row');
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (!bytes.length) throw new Bad(400, 'empty_photo', 'The photo arrived empty');
      if (bytes.length > MAX_BYTES) throw new Bad(413, 'too_big', 'Photo is over 25 MB');
      const rows = (await read()) || [];
      const i = rows.findIndex((r, k) => k > 0 && r[0] === id);
      if (i < 0) throw new Bad(404, 'no_style', 'That style is not in the sheet');
      const urlCol = side === 'front' ? COL.FrontPhoto : COL.BackPhoto, idCol = side === 'front' ? COL.FrontFileId : COL.BackFileId;
      if (s(rows[i][urlCol])) return deps.json({ ok: true, url: s(rows[i][urlCol]), already: true });
      const dt = await deps.token(env, 'https://www.googleapis.com/auth/drive');
      let file = null;
      if (url.searchParams.get('retry') === '1') {       // an earlier try may have reached Drive before the connection dropped
        const q = new URLSearchParams({ q: `appProperties has { key='pid' and value='${pid}' } and trashed=false`, fields: 'files(id,webViewLink)', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
        file = ((await deps.sheetsFetch(env, dt, `https://www.googleapis.com/drive/v3/files?${q}`, {}, 'look for photo in Drive')).files || [])[0] || null;
      }
      if (!file) {
        const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif' }[mime] || 'img';
        const meta = { name: `${s(rows[i][COL.Code])}_${side}.${ext}`, parents: [folder], appProperties: { pid, style: id, side } };
        const mark = 'sack' + pid;
        const enc = new TextEncoder();
        const head = enc.encode(`--${mark}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${mark}\r\nContent-Type: ${mime}\r\n\r\n`), tail = enc.encode(`\r\n--${mark}--`);
        const all = new Uint8Array(head.length + bytes.length + tail.length); all.set(head); all.set(bytes, head.length); all.set(tail, head.length + bytes.length);
        file = await deps.sheetsFetch(env, dt, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink,size', { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${mark}` }, body: all }, 'save photo to Drive');
        if (!file.id) throw new Error('Drive did not confirm the photo');
        if (file.size !== undefined && Number(file.size) !== bytes.length) throw new Error(`Drive saved ${file.size} of ${bytes.length} bytes`);
      }
      const link = file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`;
      const put = (c, v) => deps.sheetsFetch(env, token, `${base}/values/${encodeURIComponent(`${TAB}!${colL(c)}${i + 1}:${colL(c)}${i + 1}`)}?valueInputOption=RAW`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values: [[v]] }) }, `link ${side} photo`);
      await put(idCol, file.id); await put(urlCol, link);   // the link goes last: a filled link means fully done
      return deps.json({ ok: true, url: link });
    }

    if (route === '/sacks/read POST') {
      const b = await body(request);
      if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]{100,}$/.test(typeof b.image === 'string' ? b.image.slice(0, 400) : '')) throw new Bad(400, 'not_image', 'No photo to read');
      if (b.image.length > 3000000) throw new Bad(413, 'too_big', 'Photo is too big to read');
      return deps.json({ ok: true, ...(await readSack(env, b.image, b.model)) });
    }

    if (route === '/sacks/img GET' && url.searchParams.get('f')) {
      const f = url.searchParams.get('f'); if (!/^[\w-]{5,80}$/.test(f)) throw new Bad(400, 'bad_file', 'Bad photo id');
      const dt = await deps.token(env, 'https://www.googleapis.com/auth/drive'), auth = { headers: { Authorization: `Bearer ${dt}` } };
      const meta = await deps.sheetsFetch(env, dt, `https://www.googleapis.com/drive/v3/files/${f}?supportsAllDrives=true&fields=parents,mimeType,thumbnailLink`, {}, 'find photo in Drive');
      if (!(meta.parents || []).includes(cfg.Sack_Photo_Folder) || !/^image\//.test(meta.mimeType || '')) throw new Bad(404, 'no_photo', 'That is not a sack photo');
      let d = null;
      if (url.searchParams.get('size') === 'thumb' && meta.thumbnailLink) { try { d = await fetch(meta.thumbnailLink.replace(/=s\d+[^=]*$/, '=s480'), auth); } catch (e) { console.error('[sacks] small picture failed, sending the full one:', e.message); } }
      if (!d || !d.ok) d = await fetch(`https://www.googleapis.com/drive/v3/files/${f}?alt=media&supportsAllDrives=true`, auth);
      if (!d.ok) throw new Error(`Drive ${d.status} opening the photo`);
      return new Response(d.body, { headers: { 'Content-Type': d.headers.get('Content-Type') || 'image/jpeg', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'private, max-age=86400' } });
    }

    if (route === '/sacks/edit POST') {
      const b = await body(request), set = [];
      if (b.type !== undefined) set.push([COL.Type, sackType(b.type)]);
      if (b.qtyA !== undefined) set.push([COL.QtyA, qty(b.qtyA)]);
      if (b.qtyB !== undefined) set.push([COL.QtyB, qty(b.qtyB)]);
      if (!set.length) throw new Bad(400, 'nothing', 'Nothing to change');
      const rows = (await read()) || [], i = rows.findIndex((r, k) => k > 0 && r[0] === s(b.id));
      if (i < 0) throw new Bad(404, 'no_style', 'That style is not in the sheet');
      if (s(rows[0][COL.Type]) !== 'Type') set.push([COL.Type, 'Type', 1]);    // the tab was made before this column existed
      for (const [c, v, row] of set) await deps.sheetsFetch(env, token, `${base}/values/${encodeURIComponent(`${TAB}!${colL(c)}${row || i + 1}:${colL(c)}${row || i + 1}`)}?valueInputOption=RAW`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values: [[v]] }) }, 'save the change');
      return deps.json({ ok: true });
    }

    if (route === '/sacks/img GET' || route === '/sacks/swap POST') {
      const b = request.method === 'POST' ? await body(request) : { id: url.searchParams.get('id') };
      const rows = (await read()) || [], i = rows.findIndex((r, k) => k > 0 && r[0] === s(b.id));
      if (i < 0) throw new Bad(404, 'no_style', 'That style is not in the sheet');
      const r = rows[i], dt = await deps.token(env, 'https://www.googleapis.com/auth/drive');
      if (request.method === 'GET') {
        const f = s(r[url.searchParams.get('side') === 'back' ? COL.BackFileId : COL.FrontFileId]); if (!f) throw new Bad(404, 'no_photo', 'No photo on that side');
        const d = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${dt}` } });
        if (!d.ok) throw new Error(`Drive ${d.status} opening the photo`);
        return new Response(d.body, { headers: { 'Content-Type': d.headers.get('Content-Type') || 'image/jpeg', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'private, max-age=86400' } });
      }
      const vals = [r[COL.BackPhoto], r[COL.FrontPhoto], r[COL.BackFileId], r[COL.FrontFileId]].map(s);   // FrontPhoto, BackPhoto, FrontFileId, BackFileId
      await deps.sheetsFetch(env, token, `${base}/values/${encodeURIComponent(`${TAB}!${colL(COL.FrontPhoto)}${i + 1}:${colL(COL.BackFileId)}${i + 1}`)}?valueInputOption=RAW`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values: [vals] }) }, 'swap front and back');
      for (const [f, side] of [[vals[2], 'front'], [vals[3], 'back']]) if (f) await deps.sheetsFetch(env, dt, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f)}?supportsAllDrives=true&fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: `${s(r[COL.Code])}_${side}.jpg`, appProperties: { side } }) }, 'rename photo in Drive');
      return deps.json({ ok: true, front: vals[0], back: vals[1] });
    }

    if (route === '/sacks/status POST') {
      const b = await body(request); const st = s(b.status);
      if (!['Active', 'Removed'].includes(st)) throw new Bad(400, 'bad_status', 'Unknown status');
      const rows = (await read()) || []; const i = rows.findIndex((r, k) => k > 0 && r[0] === s(b.id));
      if (i < 0) throw new Bad(404, 'no_style', 'That style is not in the sheet');
      const c = colL(COL.Status);
      await deps.sheetsFetch(env, token, `${base}/values/${encodeURIComponent(`${TAB}!${c}${i + 1}:${c}${i + 1}`)}?valueInputOption=RAW`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values: [[st]] }) }, 'set status');
      return deps.json({ ok: true });
    }
    return deps.json({ ok: false, error: 'not_found' }, 404);
  } catch (e) {
    const bad = e instanceof Bad;
    const msg = `${request.method} ${url.pathname}: ${e && e.message || e}`;
    console.error('[sacks]', msg);
    if (token) { try { await deps.appendRow(env, token, 'Debug', ['sacks', msg.slice(0, 900), new Date().toISOString()], true); } catch (x) { console.error('[sacks] could not write Debug row:', x && x.message); } }
    return deps.json({ ok: false, error: bad ? e.code : 'server_error', detail: String(e && e.message || e).slice(0, 300) }, bad ? e.status : (e && e.status === 429 ? 429 : 502));
  }
}
async function body(request) { try { return (await request.json()) || {}; } catch (_) { throw new Bad(400, 'bad_json', 'Unreadable request'); } }
