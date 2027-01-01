// Test-only: serves the real Worker over http with an in-memory Sheet, for tests/pallets.e2e.py.
import http from 'node:http';
import worker from '../worker.js';
import { TAB } from '../pallets.js';
import { FakeSheets, makeEnv } from './fake-sheets.mjs';
const env = makeEnv(); let s = new FakeSheets(); s.install();
http.createServer(async (q, a) => {
  if (q.url === '/__reset') { s.uninstall(); s = new FakeSheets(); s.install(); return a.end('ok'); }
  if (q.url === '/__fail') { s.failNext(new RegExp(TAB + ':append'), 503); return a.end('ok'); }
  if (q.url === '/__rows') return a.end(JSON.stringify(s.tabs.has(TAB) ? s.objects(TAB) : []));
  const c = []; for await (const x of q) c.push(x);
  const r = await worker.fetch(new Request('http://localhost:8799' + q.url, { method: q.method, headers: q.headers, body: c.length ? Buffer.concat(c) : undefined }), env);
  a.writeHead(r.status, Object.fromEntries(r.headers)); a.end(Buffer.from(await r.arrayBuffer()));
}).listen(8799);
