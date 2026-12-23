// ─────────────────────────────────────────────────────────────────────────────
// Coffee sack intake (Dec 23 2026)  -  page: sacks.html
//
// GET  /sacks/list    -> {ok, styles:[...]}
// POST /sacks/style   {id, country, want, size, desc, qtyA, qtyB, note, source} -> {ok, code}   (same id twice = same row)
// POST /sacks/photo?id=..&side=front|back&pid=..&retry=0|1   (body = image bytes) -> {ok, url}  (same pid twice = same file)
// POST /sacks/status  {id, status:'Active'|'Removed'} -> {ok}
//
// Styles live in the Sheet tab Sack_Styles (made on first use); photos go to the Drive folder in Config row Sack_Photo_Folder.
// Every call needs header X-Auth-Token = Config row Sack_Key. Every failure is returned to the page AND logged to the Debug
// tab (app='sacks'); the page keeps its own copy of a photo until this file confirms it is saved.
// ─────────────────────────────────────────────────────────────────────────────
export const TAB = 'Sack_Styles';
export const HEAD = ['Id', 'Code', 'Country', 'Num', 'Size', 'Description', 'QtyA', 'QtyB', 'Source', 'Note', 'FrontPhoto', 'BackPhoto', 'FrontFileId', 'BackFileId', 'Status', 'CreatedAt'];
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
const colL = i => String.fromCharCode(65 + i);

let cfgCache = null;                                   // {at, sheet, cfg}; one minute, so a burst of photos is not a burst of Config reads
export function _resetCache() { cfgCache = null; }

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
    if (!cfg.Sack_Key) { cfgCache = null; throw new Bad(503, 'not_set_up', 'Config tab has no Sack_Key row'); }
    if (!deps.sameToken(request.headers.get('X-Auth-Token'), cfg.Sack_Key)) return deps.json({ ok: false, error: 'unauthorized', detail: 'This link is not valid. Open the page from the original link.' }, 401);

    const route = url.pathname + ' ' + request.method;

    if (route === '/sacks/list GET') {
      const rows = (await read()) || [];
      return deps.json({ ok: true, styles: rows.slice(1).filter(r => r[0]).map(r => ({ id: s(r[0]), code: s(r[1]), country: s(r[2]), size: s(r[4]), desc: s(r[5]), qtyA: s(r[6]), qtyB: s(r[7]), source: s(r[8]), note: s(r[9]), front: s(r[10]), back: s(r[11]), status: s(r[14]) || 'Active', at: s(r[15]) })) });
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
      await deps.appendRow(env, token, TAB, [id, code, country, n, clip(b.size, 20), clip(b.desc, 200), qa, qb, clip(b.source, 60) || "Zeke's Coffee", clip(b.note, 500), '', '', '', '', 'Active', new Date().toISOString()], true);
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
