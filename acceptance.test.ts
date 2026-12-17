import assert from 'node:assert/strict';
import { once } from 'node:events';
import { before, after, test } from 'node:test';
import { server } from './server.ts';

const live = process.env.PAYROLL_LIVE === '1';
const http = globalThis.fetch;
let url: string;
let cookie = '';
let mock: unknown;
let count = 0;

before(async () => {
  console.log(new Date().toISOString(), process.version, live ? '真实考场模型' : '模拟模型');
  if (live) {
    assert(process.env.MODEL_API_URL && process.env.MODEL_API_KEY, '未配置模型服务');
  } else {
    process.env.MODEL_API_URL = 'https://example.invalid/chat';
    process.env.MODEL_API_KEY = 'test';
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  url = 'http://127.0.0.1:' + address.port + '/api/';
  globalThis.fetch = async (input, init) => {
    assert.equal(input, process.env.MODEL_API_URL);
    count++;
    if (!live) return Response.json({ answer: JSON.stringify(mock) });
    const response = await http(input, init);
    const info = await response.clone().json().catch(() => null);
    console.log('模型 HTTP', response.status, '请求编号末八位', String(info?.request_id ?? '').slice(-8));
    return response;
  };
});
after(() => {
  globalThis.fetch = http;
  server.close();
  console.log('模型调用次数', count);
});

async function login(identity: string) {
  const previous = cookie;
  const res = await http(url + 'demo-login?identity=' + identity, { method: 'POST', headers: { cookie } });
  assert.equal(res.status, 200);
  cookie = res.headers.get('set-cookie')!.split(';')[0];
  assert.notEqual(cookie, previous);
  if (previous) assert.equal((await http(url + 'me', { headers: { cookie: previous } })).status, 401);
  assert.equal((await get('me')).identity, identity);
}

async function get(path: string, status = 200) {
  const res = await http(url + path, { headers: { cookie } });
  assert.equal(res.status, status);
  return res.json();
}

async function ask(message: string, intent: unknown, status = 200) {
  mock = intent;
  const start = count;
  const res = await http(url + 'assistant', {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  const data = await res.json();
  console.log(message, res.status, data.answer ?? data.message);
  assert.equal(count - start, 1);
  assert.equal(res.status, status);
  return data;
}

const jan = { from: '2026-01-01', to: '2026-01-31' };
const dec = { period: '2025-12' };
const company = { company: 'A' };

function check(question: string, filters: Record<string, string>, cents: number | null,
               ids: number[], mode = 'new') {
  test(question, async () => {
    const manual = await get('payroll?' + new URLSearchParams(filters));
    const data = await ask(question, {
      action: 'query', mode, company: null, from: null, to: null, period: null, ...filters,
    });
    assert.equal(data.type, 'result');
    const result = data.result;
    assert.deepEqual(result, manual);
    assert.deepEqual(result.criteria, {
      companies: filters.company ? [filters.company] : ['A', 'B'], cutoff: '2026-02-28',
      from: filters.from ?? null, to: filters.to ?? null, period: filters.period ?? null,
    });
    assert.equal(result.amountCents, cents);
    assert(data.answer.includes(cents === null ? '无有效回单' : (cents / 100).toFixed(2) + ' 元'));
    assert.equal(result.receiptCount, ids.length);
    assert.deepEqual(result.receipts.map((r: {id: string}) => r.id), ids.map(id => 'BK-' + id));
    let sum = 0;
    for (const row of result.receipts) {
      const { receipt, order } = await get('receipts/' + row.id);
      assert.equal(receipt.status, '成功');
      assert.equal(receipt.orderId, order.id);
      assert(receipt.tradedOn <= result.criteria.cutoff);
      assert(result.criteria.companies.includes(order.company));
      if (filters.period) assert.equal(order.period, filters.period);
      if (filters.from) assert(receipt.tradedOn >= filters.from && receipt.tradedOn <= filters.to);
      const netCents = receipt.direction === '退回' ? -receipt.cents : receipt.cents;
      assert.deepEqual(row, { ...receipt, company: order.company, period: order.period, netCents });
      sum += netCents;
    }
    assert.equal(ids.length ? sum : null, cents);
  });
}

// Tests run sequentially: consecutive follow-ups intentionally share one OA session.
test('甲公司专员登录和直接访问限制', async () => {
  await login('manager');
  await get('payroll?company=B&period=2025-12', 403);
  await get('receipts/BK-340', 404);
  await get('receipts/BK-312', 404);
});
check('甲公司2026年1月银行净发放多少？', { ...company, ...jan }, 915000, [302,304,305,306]);
check('其中属于2025年12月工资的有多少？', { ...company, ...jan, ...dec }, 195000, [302,304,305], 'refine');
check('这部分中仅看2026年1月3日至5日的银行交易呢？',
  { ...company, ...dec, from: '2026-01-03', to: '2026-01-05' }, 0, [302,304], 'refine');
check('甲公司2025年12月工资累计发了多少？', { ...company, ...dec }, 1045000, [301,302,304,305]);
check('甲公司2026年2月银行净发放多少？',
  { ...company, from: '2026-02-01', to: '2026-02-28' }, -80000, [310]);
check('甲公司2026年2月工资批次累计发了多少？', { ...company, period: '2026-02' }, null, []);
test('专员越权不返回任何金额和回单', async () => {
  const denied = await ask('查询乙公司2026年1月银行净发放', { action: 'query', company: 'B' }, 403);
  assert.deepEqual(Object.keys(denied), ['message']);
});
test('切换至集团财务，旧会话失效', () => login('finance'));
check('集团财务2026年1月银行净发放多少？', jan, 2595000, [302,304,305,340,306]);
test('切回专员，新会话中模糊提问必须澄清', async () => {
  await login('manager');
  const result = await ask('甲公司一月工资多少？', { action: 'clarify', missing: 'basis' });
  assert.equal(result.type, 'clarify');
  assert.deepEqual(result.options, ['按银行交易日期', '按工资所属月']);
  assert(!result.result);
});
check('按工资所属月', { ...company, period: '2026-01' }, 720000, [306]);
