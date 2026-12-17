const find = selector => document.querySelector(selector);
const identity = find('#identity');
const notice = find('#notice');
const chat = find('#chat');
const message = find('#message');
const log = find('#history');
const welcome = find('#welcome');
const query = find('#query');
const output = find('#output');
const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const labels = { A: '甲公司', B: '乙公司' };
const channels = new BroadcastChannel('oa-payroll');
let version = 0;
let queryVersion = 0;
let busy = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function api(path, options) {
  let response, data;
  try {
    response = await fetch('/api/' + path, options);
    data = await response.json();
  } catch {
    throw new Error('网络连接异常，请检查连接后重试。');
  }
  if (!response.ok) {
    if (response.status === 401 && path !== 'me') refresh();
    throw new Error(data.message || '查询失败，请重试。');
  }
  return data;
}

function receiptsTable(receipts) {
  const scroll = element('div', undefined, 'scroll');
  const table = document.createElement('table');
  const heading = table.createTHead().insertRow();
  for (const title of ['回单编号', '银行交易日', '企业', '所属月', '方向', '计入净额']) {
    heading.append(element('th', title));
  }
  const body = table.createTBody();
  for (const receipt of receipts) {
    const row = body.insertRow();
    const link = element('a', receipt.id);
    link.href = '/api/receipts/' + encodeURIComponent(receipt.id);
    link.target = '_blank';
    link.rel = 'noopener';
    row.insertCell().append(link);
    for (const value of [receipt.tradedOn, labels[receipt.company], receipt.period, receipt.direction,
      money.format(receipt.netCents / 100)]) row.insertCell().textContent = value;
    if (receipt.netCents < 0) row.lastChild.className = 'negative';
  }
  scroll.append(table);
  return scroll;
}

function renderResult(container, { criteria, amountCents, receiptCount, receipts }) {
  const { companies, from, to, period, cutoff } = criteria;
  const scope = companies.map(id => labels[id]).join('、');
  const basis = from ? (period ? '银行交易日与工资所属月交集' : '银行交易日') : '工资所属月累计';
  const range = from ? '交易日 ' + from + ' 至 ' + to : '银行交易日不限';
  const meta = [range, period && '工资所属月 ' + period, '账本截止 ' + cutoff, receiptCount + ' 笔回单'];
  container.className = 'result';
  container.replaceChildren(element('b', scope + ' · ' + basis), element('p', meta.filter(Boolean).join(' · '), 'meta'));
  if (amountCents === null) {
    container.append(element('b', '无有效发放记录'));
    return;
  }
  const details = element('details');
  const summary = element('summary', '净发放 ');
  const amount = element('span', money.format(amountCents / 100), 'amount');
  if (amountCents < 0) amount.classList.add('negative');
  summary.append(amount);
  details.append(summary, receiptsTable(receipts));
  details.ontoggle = () => {
    if (!details.open || !log.contains(details)) return;
    const bounds = log.getBoundingClientRect();
    const card = container.getBoundingClientRect();
    if (card.bottom > bounds.bottom || card.top < bounds.top) {
      log.scrollTop += card.top - bounds.top;
    }
  };
  container.append(details);
}

function updateSend() {
  find('#chat button').disabled = message.disabled || busy || !message.value.trim();
}

function setBusy(value) {
  busy = value;
  find('#reset').disabled = message.disabled || busy;
  log.setAttribute('aria-busy', String(value));
  updateSend();
}

function clearChat() {
  log.replaceChildren();
  welcome.hidden = false;
  message.value = '';
  message.placeholder = '输入你的问题…';
  setBusy(false);
}

function clearOutput() {
  queryVersion++;
  output.replaceChildren();
  output.className = '';
  query.querySelector('button').disabled = false;
}

async function refresh(selected) {
  const current = ++version;
  identity.disabled = true;
  identity.value = '';
  notice.textContent = selected ? '正在切换身份…' : '正在读取当前身份…';
  find('#cutoff').textContent = '';
  message.disabled = true;
  find('fieldset').disabled = find('#clear').disabled = true;
  for (const button of welcome.querySelectorAll('button')) button.disabled = true;
  query.reset();
  find('#company').replaceChildren(new Option('全部可见企业', ''));
  clearOutput();
  clearChat();
  try {
    if (selected) {
      await api('demo-login?identity=' + encodeURIComponent(selected), { method: 'POST' });
      channels.postMessage('login');
    }
    const profile = await api('me');
    if (current !== version) return;
    identity.value = profile.identity;
    find('#cutoff').textContent = '账本截止 ' + profile.cutoff;
    find('#company').append(...profile.companies.map(c => new Option(c.name, c.id)));
    notice.textContent = '';
    message.disabled = find('fieldset').disabled = find('#clear').disabled = false;
    for (const button of welcome.querySelectorAll('button')) button.disabled = false;
    setBusy(false);
  } catch (error) {
    if (current === version) notice.textContent = error.message;
  } finally {
    if (current === version) identity.disabled = false;
  }
}
identity.onchange = () => refresh(identity.value);
channels.onmessage = () => refresh();
window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });

function choice(parent, title, text) {
  const button = element('button', title);
  button.onclick = () => ask(text);
  parent.append(button);
}

async function ask(text) {
  if (message.disabled || busy || !text.trim()) return;
  const current = version;
  for (const old of log.querySelectorAll('.actions')) old.remove();
  welcome.hidden = true;
  const reply = element('div', '正在理解问题并查询账本…', 'reply loading');
  log.append(element('div', text, 'user'), reply);
  log.scrollTop = log.scrollHeight;
  message.value = '';
  setBusy(true);
  try {
    const data = await api('assistant', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text }),
    });
    if (current !== version) return;
    if (data.type === 'result') {
      renderResult(reply, data.result);
      message.placeholder = '继续追问或输入新问题…';
    } else {
      reply.className = 'reply';
      reply.textContent = data.answer;
      message.placeholder = '补充条件或重新提问…';
      if (data.options?.length) {
        const actions = element('div', undefined, 'actions');
        for (const option of data.options) choice(actions, option, option);
        reply.append(actions);
      }
    }
  } catch (error) {
    if (current !== version) return;
    reply.className = 'reply error';
    reply.textContent = error.message;
    const actions = element('div', undefined, 'actions');
    choice(actions, '重新查询', text);
    reply.append(actions);
  } finally {
    if (current === version) {
      setBusy(false);
      log.scrollTop = log.scrollHeight;
    }
  }
}

for (const button of welcome.querySelectorAll('button')) button.onclick = () => ask(button.textContent);
message.oninput = updateSend;
message.onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    chat.requestSubmit();
  }
};
chat.onsubmit = event => {
  event.preventDefault();
  ask(message.value.trim());
};
find('#reset').onclick = async () => {
  const current = version;
  setBusy(true);
  try {
    await api('assistant/reset', { method: 'POST' });
    if (current !== version) return;
    clearChat();
    notice.textContent = '';
    message.focus();
  } catch (error) {
    if (current === version) notice.textContent = error.message;
  } finally {
    if (current === version) setBusy(false);
  }
};

find('#clear').onclick = () => {
  for (const field of query.querySelectorAll('input,select')) field.value = '';
  clearOutput();
};
query.onsubmit = async event => {
  event.preventDefault();
  const current = ++queryVersion;
  output.className = 'loading';
  output.textContent = '正在查询账本…';
  query.querySelector('button').disabled = true;
  try {
    const result = await api('payroll?' + new URLSearchParams(new FormData(query)));
    if (current === queryVersion) renderResult(output, result);
  } catch (error) {
    if (current === queryVersion) {
      output.className = 'error';
      output.textContent = error.message;
    }
  } finally {
    if (current === queryVersion) query.querySelector('button').disabled = false;
  }
};
refresh();
