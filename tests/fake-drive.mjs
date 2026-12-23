// Adds an in-memory Google Drive to the fake Sheets. Test-only.
import { FakeSheets } from './fake-sheets.mjs';
export class FakeGoogle extends FakeSheets {
  constructor() { super(); this.files = []; this.driveScopes = 0; this.dropAfterSave = 0;
    this.tab('Config', [['Key', 'Value'], ['Sack_Key', 'testkey123'], ['Sack_PIN', '9876'], ['Sack_Photo_Folder', 'FOLDER1']]); }
  async handle(url, opts) {
    if (url.startsWith('https://lh3.')) { this.calls.push(['GET', url]); return this.thumbs === 'broken' ? this.res(403, 'no') : new Response(this.files[0].bytes, { status: 200, headers: { 'Content-Type': 'image/jpeg' } }); }
    if (!url.startsWith('https://www.googleapis.com/')) return super.handle(url, opts);
    this.calls.push([opts.method || 'GET', url]); if (this.delayMs) await new Promise(r => setTimeout(r, this.delayMs));
    for (const f of this.fail) if (f.times > 0 && f.match.test((opts.method || 'GET') + ' ' + url)) { f.times--; return this.res(f.status, { error: { message: 'injected failure' } }); }
    if (url.includes('/upload/drive/v3/files')) {
      const raw = Buffer.from(opts.body), txt = raw.toString('latin1'), meta = JSON.parse(raw.toString('utf8').split('\r\n\r\n')[1].split('\r\n--')[0]);
      const second = txt.indexOf('\r\n\r\n', txt.indexOf('\r\n\r\n') + 4) + 4, end = txt.lastIndexOf('\r\n--');
      const f = { id: 'f' + (this.files.length + 1), ...meta, bytes: raw.subarray(second, end) }; this.files.push(f);
      if (this.dropAfterSave-- > 0) return this.res(503, 'connection lost after save');
      return this.res(200, { id: f.id, webViewLink: 'https://drive.google.com/file/d/' + f.id + '/view', size: String(f.bytes.length) });
    }
    const one = /\/drive\/v3\/files\/([^?]+)/.exec(url);
    if (one) { const f = this.files.find(x => x.id === one[1]); if (!f) return this.res(404, 'no file'); if (url.includes('fields=parents')) return this.res(200, { parents: f.parents, mimeType: 'image/jpeg', thumbnailLink: this.thumbs ? 'https://lh3.googleusercontent.com/abc=s220' : undefined }); if (opts.method === 'PATCH') { Object.assign(f, { name: JSON.parse(opts.body).name }); return this.res(200, { id: f.id }); } return new Response(f.bytes, { status: 200, headers: { 'Content-Type': 'image/jpeg' } }); }
    const pid = /value='([^']+)'/.exec(decodeURIComponent(url.replace(/\+/g, ' '))); const hit = this.files.filter(f => pid && f.appProperties.pid === pid[1]);
    return this.res(200, { files: hit.map(f => ({ id: f.id, webViewLink: 'https://drive.google.com/file/d/' + f.id + '/view' })) });
  }
}
