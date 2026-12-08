import { readFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { companies, cutoff, identities, lookupReceipt, queryLedger, QueryError, type Identity } from './ledger.ts';

const sessions = new Map<string, Identity>();
const pages = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
} as const;

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

export const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const sid = /(?:^|;\s*)oa_demo=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    const identity = sid ? sessions.get(sid) : undefined;
    if (req.method === 'GET' && Object.hasOwn(pages, url.pathname)) {
      const [file, type] = pages[url.pathname as keyof typeof pages];
      res.writeHead(200, { 'Content-Type': type });
      res.end(await readFile(new URL(file, import.meta.url)));
    } else if (req.method === 'POST' && url.pathname === '/api/demo-login') {
      const selected = url.searchParams.get('identity') ?? '';
      if (!Object.hasOwn(identities, selected)) throw new QueryError(422, '请选择有效的演示身份');
      if (sid) sessions.delete(sid);
      const newId = randomUUID();
      sessions.set(newId, selected as Identity);
      res.setHeader('Set-Cookie', `oa_demo=${newId}; Path=/; HttpOnly; SameSite=Lax`);
      send(res, 200, { ok: true });
    } else if (req.method === 'GET' && url.pathname === '/api/me') {
      if (!identity) throw new QueryError(401, '请先选择演示身份');
      send(res, 200, {
        name: identities[identity].name,
        companies: identities[identity].companies.map(id => ({ id, name: companies[id] })),
        cutoff,
      });
    } else if (req.method === 'GET' && url.pathname === '/api/payroll') {
      if (!identity) throw new QueryError(401, '请先选择演示身份');
      send(res, 200, queryLedger(identity, url.searchParams));
    } else if (req.method === 'GET' && /^\/api\/receipts\/[A-Z0-9-]+$/.test(url.pathname)) {
      if (!identity) throw new QueryError(401, '请先选择演示身份');
      send(res, 200, lookupReceipt(identity, url.pathname.split('/').at(-1)!));
    } else {
      send(res, 404, { message: '此地址不可用' });
    }
  } catch (error) {
    if (error instanceof QueryError) send(res, error.status, { message: error.message });
    else if (!res.headersSent) send(res, 500, { message: '系统暂时不可用' });
    else res.destroy();
  }
});

if (import.meta.main) {
  const port = Number(process.env.PORT || 3100);
  server.listen(port, '127.0.0.1', () => console.log(`OA 薪酬查询：http://127.0.0.1:${port}`));
}
