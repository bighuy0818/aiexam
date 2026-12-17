// Optional UI regression. Only the model transport is simulated.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { server } from '../server.ts';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const jan = { action: 'query', mode: 'new', company: 'A', from: '2026-01-01', to: '2026-01-31', period: null };
const replies = [
  jan,
  { ...jan, mode: 'refine', from: null, to: null, period: '2025-12' },
  { action: 'clarify', missing: 'basis' },
  { ...jan, from: null, to: null, period: '2026-01' },
  429,
  { ...jan, from: '2026-01-03', to: '2026-01-05' },
];
process.env.MODEL_API_URL = 'https://example.invalid/chat';
process.env.MODEL_API_KEY = 'test';
const http = globalThis.fetch;
globalThis.fetch = async (input) => {
  assert.equal(input, process.env.MODEL_API_URL);
  const next = replies.shift();
  if (next === 429) return new Response('', { status: 429 });
  return Response.json({ answer: JSON.stringify(next) });
};
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  browser = await chromium.launch();
  console.log(new Date().toISOString(), 'Chromium', browser.version(), '模拟模型');
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const find = selector => page.locator(selector);
  const click = selector => find(selector).click();
  async function check(selector, pattern) {
    const text = await find(selector).innerText();
    assert.match(text, pattern);
    console.log(text.replaceAll('\n', ' '));
  }
  async function manual(pattern) {
    const done = page.waitForResponse(r => r.url().includes('/api/payroll?'));
    await click('#query button');
    await done;
    await find('#output:not(.loading)').waitFor();
    await check('#output', pattern);
  }
  async function question(input, pattern) {
    const done = page.waitForResponse(r => r.url().endsWith('/api/assistant'));
    if (input.startsWith('#')) await click(input);
    else {
      await find('#message').fill(input);
      await find('#message').press('Enter');
    }
    await done;
    await find('#history .loading').waitFor({ state: 'hidden' });
    await check('#history > :last-child', pattern);
  }
  await page.goto('http://127.0.0.1:' + server.address().port);
  await find('#identity').selectOption('manager');
  await question('#welcome button:first-child', /9,150\.00/);
  await question('其中去年12月那批呢？', /1,950\.00/);
  await click('#history .result:last-child .amount');
  const rows = find('#history .result:last-child tbody tr');
  assert.deepEqual(await rows.locator('a').allTextContents(), ['BK-302','BK-304','BK-305']);
  assert.deepEqual(await rows.locator('td:last-child').allTextContents(), ['-¥1,200.00','¥1,200.00','¥1,950.00']);
  const popup = page.waitForEvent('popup');
  await rows.first().locator('a').click();
  const detail = await popup;
  assert.match(await detail.innerText('body'), /A-2512-01/);
  await detail.close();
  await click('#reset');
  await find('#welcome').waitFor();
  await question('甲公司一月工资多少？', /按银行交易日期/);
  await question('#history .actions button:last-child', /7,200\.00/);
  await question('1月3日至5日银行净发放', /重新查询/);
  await question('#history .error button', /¥0\.00/);
  await manual(/9,150\.00/);
  await click('#output summary');
  assert.equal(await find('#output tbody tr').count(), 4);
  await click('#clear');
  await manual(/请选择银行/);
  await find('[name=period]').fill('2026-02');
  await manual(/无有效/);
  await click('#clear');
  await find('[name=from]').fill('2026-02-01');
  await find('[name=to]').fill('2026-02-28');
  await manual(/-¥800\.00/);
  await page.setViewportSize({ width: 375, height: 810 });
  await click('#history .result:last-child summary');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await find('#message').fill('草稿');
  await find('#identity').selectOption('finance');
  await find('#company option[value=B]').waitFor({ state: 'attached' });
  assert.equal(await find('#history').innerText(), '');
  assert.equal(await find('#output').innerText(), '');
  assert.equal(await find('#message').inputValue(), '');
  await manual(/25,950\.00/);
  assert.equal(replies.length, 0);
  assert.deepEqual(errors, []);
  console.log('PASS');
} finally {
  await browser?.close();
  globalThis.fetch = http;
  server.close();
}
