import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { once } from 'node:events';
import { server } from './server.ts';

const http = globalThis.fetch;
let url: string;
const bank = { action: 'query', mode: 'new', company: 'A', from: '2026-01-01', to: '2026-01-31', period: null };
const batch = { ...bank, from: null, to: null, period: '2025-12' };
let reply: unknown;
const calls: string[] = [];

before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  url = 'http://127.0.0.1:' + address.port + '/api/';
  process.env.MODEL_API_URL = 'https://example.invalid/chat';
  process.env.MODEL_API_KEY = 'test';
  globalThis.fetch = async (input, init) => {
    assert.equal(input, process.env.MODEL_API_URL);
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test');
    const { messages } = JSON.parse(String(init?.body));
    calls.push(messages.at(-1).content);
    if (reply instanceof Error) throw reply;
    if (reply instanceof Response) return reply;
    return Response.json({ answer: JSON.stringify(reply) });
  };
});
after(() => {
  globalThis.fetch = http;
  server.close();
});

async function login(identity = 'manager', cookie = '') {
  const res = await http(url + 'demo-login?identity=' + identity, { method: 'POST', headers: { cookie } });
  return res.headers.get('set-cookie')!.split(';')[0];
}

async function ask(cookie: string, message: string, model: unknown, status = 200) {
  reply = model;
  const before = calls.length;
  const res = await http(url + 'assistant', {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, identity: 'finance', amountCents: 1 }),
  });
  const data = await res.json();
  assert.equal(res.status, status, JSON.stringify(data));
  assert.equal(calls.length - before, status === 401 || !message.trim() ? 0 : 1);
  if (calls.length > before) assert(calls.at(-1)!.includes(message));
  return data;
}

test('两种口径、其中交集、回单和手工查询一致，忽略伪造金额', async () => {
  const cookie = await login('finance');
  const first = await ask(cookie, '甲公司一月银行净发放', { ...bank, amountCents: 123 });
  assert.equal(first.result.amountCents, 915000);
  const manual = await http(url + 'payroll?company=A&from=2026-01-01&to=2026-01-31', { headers: { cookie } });
  assert.deepEqual(first.result, await manual.json());
  const sub = await ask(cookie, '其中十二月那批呢', { ...batch, mode: 'refine', company: 'all' });
  assert.equal(sub.result.amountCents, 195000);
  assert.deepEqual(sub.result.receipts.map((r: {id:string}) => r.id), ['BK-302', 'BK-304', 'BK-305']);
  assert.equal((await ask(cookie, '十二月批次累计', batch)).result.amountCents, 1045000);
  const changed = await ask(cookie, '换乙公司', { ...batch, mode: 'modify', company: 'B', period: null });
  assert.equal(changed.result.amountCents, 1680000);
});

test('澄清上下文、未登录、会话隔离、切换身份和越权', async () => {
  await ask('', '工资', bank, 401);
  const cookie = await login();
  await ask(cookie, '  ', bank, 422);
  const q = await ask(cookie, '一月工资多少', { action: 'clarify', missing: 'basis' });
  assert.equal(q.options.length, 2);
  const a = await ask(cookie, '按工资所属月', { ...batch, period: '2026-01' });
  assert.match(calls.at(-1)!, /一月工资多少/);
  assert.equal(a.result.amountCents, 720000);
  await ask(cookie, '乙公司呢', bank, 403);
  await ask(cookie, '另一家呢', { ...bank, company: 'B' }, 403);
  const other = await login('finance');
  assert.equal((await ask(other, '其中甲公司', { ...bank, mode: 'refine' })).type, 'clarify');
  const switched = await login('finance', cookie);
  await ask(cookie, '工资', bank, 401);
  assert.equal((await ask(switched, '其中甲公司', bank)).type, 'clarify');
});

test('超时、限流、非 JSON、错误结构与失败后上下文保留', async () => {
  const cookie = await login();
  await ask(cookie, '一月银行交易', bank);
  await ask(cookie, '重试', new DOMException('timeout', 'TimeoutError'), 504);
  await ask(cookie, '重试', new Response('', { status: 429 }), 429);
  await ask(cookie, '重试', new Response('bad'), 502);
  await ask(cookie, '重试', Response.json({ answer: 'bad' }), 502);
  await ask(cookie, '重试', { ...bank, company: 'unknown' }, 502);
  await ask(cookie, '重试', { ...bank, from: '2026-02-30' }, 422);
  const sub = await ask(cookie, '其中十二月的', { ...batch, mode: 'refine' });
  assert.equal(sub.result.amountCents, 195000);
});

test('负净额、截止日、无记录和不相交的追问', async () => {
  const cookie = await login();
  const feb = await ask(cookie, '二月银行交易', { ...bank, from: '2026-02-01', to: '2026-02-28' });
  assert.equal(feb.result.amountCents, -80000);
  assert.equal((await ask(cookie, '其中一月交易', { ...bank, mode: 'refine' })).type, 'clarify');
  const empty = await ask(cookie, '二月那批工资', { ...batch, period: '2026-02' });
  assert.equal(empty.result.amountCents, null);
  assert.equal(empty.result.receiptCount, 0);
});

test('追问取日期交集，非法边界不会被上轮日期覆盖', async () => {
  const cookie = await login();
  await ask(cookie, '一月银行交易', bank);
  await ask(cookie, '其中某段时间', { ...bank, mode: 'refine', from: '2025-11-31' }, 422);
  const narrowed = await ask(cookie, '其中一月六日到二月底', {
    ...bank, mode: 'refine', from: '2026-01-06', to: '2026-02-28',
  });
  assert.equal(narrowed.result.criteria.to, '2026-01-31');
  assert.equal(narrowed.result.amountCents, 915000);
  assert.equal(narrowed.result.receiptCount, 2);
});

test('新对话清除上轮条件，保留会话身份', async () => {
  const cookie = await login();
  await ask(cookie, '甲公司一月交易', bank);
  const reset = await http(url + 'assistant/reset', { method: 'POST', headers: { cookie } });
  assert.equal(reset.status, 200);
  assert.equal((await ask(cookie, '其中十二月的', { ...batch, mode: 'refine' })).type, 'clarify');
  await ask(cookie, '乙公司呢', { ...bank, company: 'B' }, 403);
});

test('模型返回无效月份或倒置日期时，追问不能被当作有效的范围冲突', async () => {
  const cookie = await login();
  await ask(cookie, '十二月那批', batch);
  await ask(cookie, '其中某月', { ...batch, mode: 'refine', period: '2026-13' }, 422);
  await ask(cookie, '其中一月交易', { ...bank, mode: 'refine' });
  await ask(cookie, '其中一段', { ...bank, mode: 'refine', from: bank.to, to: bank.from }, 422);
});

test('模型断网、服务端错误、缺少配置，均不返回账本', async () => {
  const cookie = await login();
  for (const error of [new TypeError('network'), new Response('unavailable', { status: 503 })]) {
    const data = await ask(cookie, '查工资', error, 502);
    assert.deepEqual(Object.keys(data), ['message']);
  }
  const key = process.env.MODEL_API_KEY;
  delete process.env.MODEL_API_KEY;
  try {
    const res = await http(url + 'assistant', {
      method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '查工资' }),
    });
    assert.equal(res.status, 503);
    assert.deepEqual(Object.keys(await res.json()), ['message']);
  } finally {
    process.env.MODEL_API_KEY = key;
  }
});

test('请求未完成时拒绝并发查询，切换身份后不返回旧身份结果', { timeout: 5000 }, async () => {
  const cookie = await login('finance');
  const original = globalThis.fetch;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  globalThis.fetch = async () => {
    started.resolve();
    await release.promise;
    return Response.json({ answer: JSON.stringify({ ...bank, company: 'B' }) });
  };
  const send = () => http(url + 'assistant', {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '乙公司一月银行交易' }),
  });
  try {
    const pending = send();
    await started.promise;
    assert.equal((await send()).status, 409);
    const next = await login('manager', cookie);
    release.resolve();
    const res = await pending;
    assert.equal(res.status, 401);
    assert.deepEqual(Object.keys(await res.json()), ['message']);
    assert.equal((await http(url + 'receipts/BK-340', { headers: { cookie: next } })).status, 404);
  } finally {
    release.resolve();
    globalThis.fetch = original;
  }
});
