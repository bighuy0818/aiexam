const find = selector => document.querySelector(selector);
const login = find('#login');
const query = find('#query');
const output = find('#output');
const status = find('#status');
const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const labels = { A: '甲公司', B: '乙公司' };
let queryVersion = 0;

async function api(path, options) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.message);
  return result;
}

async function loadIdentity() {
  const profile = await api('/api/me');
  find('#identity').textContent = `当前身份：${profile.name} · 账本截止 ${profile.cutoff}`;
  find('#company').replaceChildren(new Option('全部可见企业', ''),
    ...profile.companies.map(company => new Option(company.name, company.id)));
  query.hidden = false;
}

login.addEventListener('submit', async event => {
  event.preventDefault();
  const loginButton = login.querySelector('button');
  loginButton.disabled = true;
  queryVersion++;
  query.hidden = true;
  output.replaceChildren();
  status.textContent = '';
  try {
    await api('/api/demo-login?' + new URLSearchParams(new FormData(login)), { method: 'POST' });
    await loadIdentity();
  } catch (error) {
    find('#identity').textContent = error.message;
  } finally {
    loginButton.disabled = false;
  }
});

query.addEventListener('submit', async event => {
  event.preventDefault();
  const version = ++queryVersion;
  output.replaceChildren();
  status.textContent = '查询中…';
  try {
    const result = await api('/api/payroll?' + new URLSearchParams(new FormData(query)));
    if (version !== queryVersion) return;
    const { criteria, amountCents, receiptCount, receipts } = result;
    const scope = criteria.companies.map(id => labels[id]).join('、');
    const bankWindow = criteria.from ? `${criteria.from} 至 ${criteria.to}` : '截至账本截止日累计';
    const total = amountCents === null ? '—（无记录）' : money.format(amountCents / 100);
    status.textContent = `${scope} · 银行交易：${bankWindow} · 工资所属月：${criteria.period ?? '不限'} · 净发放 ${total} · ${receiptCount} 条回单`;
    if (!receipts.length) return;
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = '查看发放回单';
    details.append(summary);
    const table = document.createElement('table');
    const heading = table.createTHead().insertRow();
    for (const title of ['回单编号', '银行交易日', '企业', '所属月', '方向', '计入净额']) {
      const cell = document.createElement('th');
      cell.textContent = title;
      heading.append(cell);
    }
    const body = table.createTBody();
    for (const receipt of receipts) {
      const row = body.insertRow();
      const link = document.createElement('a');
      link.href = '/api/receipts/' + encodeURIComponent(receipt.id);
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = receipt.id;
      row.insertCell().append(link);
      for (const value of [receipt.tradedOn, labels[receipt.company], receipt.period, receipt.direction,
        money.format(receipt.netCents / 100)]) {
        row.insertCell().textContent = value;
      }
    }
    details.append(table);
    output.append(details);
  } catch (error) {
    if (version === queryVersion) status.textContent = error.message;
  }
});
loadIdentity().catch(() => {});
