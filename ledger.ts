export const cutoff = '2026-02-28';
export const companies = { A: '甲公司', B: '乙公司' } as const;
export const identities = {
  finance: { name: '集团财务', companies: ['A', 'B'] },
  manager: { name: '甲公司薪酬专员', companies: ['A'] },
} as const;

export type Identity = keyof typeof identities;
type Company = keyof typeof companies;
type PayrollOrder = { id: string; company: Company; period: string; approvedCents: number };
type Receipt = {
  id: string;
  orderId: string;
  tradedOn: string;
  status: '成功' | '失败' | '处理中';
  direction: '发放' | '退回';
  cents: number;
};

const orders: PayrollOrder[] = [
  { id: 'A-2511-01', company: 'A', period: '2025-11', approvedCents: 760000 },
  { id: 'A-2512-01', company: 'A', period: '2025-12', approvedCents: 1370000 },
  { id: 'A-2601-01', company: 'A', period: '2026-01', approvedCents: 1000000 },
  { id: 'A-2602-01', company: 'A', period: '2026-02', approvedCents: 840000 },
  { id: 'B-2512-01', company: 'B', period: '2025-12', approvedCents: 1950000 },
  { id: 'B-2601-01', company: 'B', period: '2026-01', approvedCents: 2250000 },
];

const receipts: Receipt[] = [
  { id: 'BK-302', orderId: 'A-2512-01', tradedOn: '2026-01-03', status: '成功', direction: '退回', cents: 120000 },
  { id: 'BK-301', orderId: 'A-2512-01', tradedOn: '2025-12-29', status: '成功', direction: '发放', cents: 850000 },
  { id: 'BK-306', orderId: 'A-2601-01', tradedOn: '2026-01-24', status: '成功', direction: '发放', cents: 720000 },
  { id: 'BK-303', orderId: 'A-2512-01', tradedOn: '2026-01-04', status: '失败', direction: '发放', cents: 120000 },
  { id: 'BK-305', orderId: 'A-2512-01', tradedOn: '2026-01-07', status: '成功', direction: '发放', cents: 195000 },
  { id: 'BK-304', orderId: 'A-2512-01', tradedOn: '2026-01-05', status: '成功', direction: '发放', cents: 120000 },
  { id: 'BK-299', orderId: 'A-2511-01', tradedOn: '2025-11-28', status: '成功', direction: '发放', cents: 660000 },
  { id: 'BK-310', orderId: 'A-2511-01', tradedOn: '2026-02-02', status: '成功', direction: '退回', cents: 80000 },
  { id: 'BK-311', orderId: 'A-2602-01', tradedOn: '2026-02-26', status: '处理中', direction: '发放', cents: 760000 },
  { id: 'BK-312', orderId: 'A-2602-01', tradedOn: '2026-03-02', status: '成功', direction: '发放', cents: 760000 },
  { id: 'BK-340', orderId: 'B-2512-01', tradedOn: '2026-01-09', status: '成功', direction: '发放', cents: 1680000 },
  { id: 'BK-341', orderId: 'B-2601-01', tradedOn: '2026-01-31', status: '失败', direction: '发放', cents: 1800000 },
  { id: 'BK-342', orderId: 'B-2601-01', tradedOn: '2026-02-01', status: '成功', direction: '发放', cents: 1800000 },
];

export class QueryError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function validDate(value: string) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function companyScope(identity: Identity, company: string) {
  if (company && !Object.hasOwn(companies, company)) throw new QueryError(422, '企业无效');
  const allowed: readonly string[] = identities[identity].companies;
  if (company && !allowed.includes(company)) throw new QueryError(403, '当前身份无权查看该企业');
  return company ? [company] : [...allowed];
}

export function queryLedger(identity: Identity, params: URLSearchParams) {
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  const period = params.get('period') || '';
  const scope = companyScope(identity, params.get('company') || '');
  if ((from || to) && (!validDate(from) || !validDate(to) || from > to)) {
    throw new QueryError(422, '请填写有效的起止银行交易日');
  }
  if (period && !/^20\d{2}-(0[1-9]|1[0-2])$/.test(period)) throw new QueryError(422, '工资所属月无效');
  if (!period && !from) throw new QueryError(422, '请选择银行交易日期间或工资所属月');

  const selected = new Map(orders.filter(order => scope.includes(order.company) && (!period || order.period === period))
    .map(order => [order.id, order]));
  const returned = receipts.flatMap(receipt => {
    const order = selected.get(receipt.orderId);
    if (!order || receipt.status !== '成功' || receipt.tradedOn > cutoff
        || (from && (receipt.tradedOn < from || receipt.tradedOn > to))) return [];
    return [{ ...receipt, company: order.company, period: order.period,
      netCents: receipt.direction === '退回' ? -receipt.cents : receipt.cents }];
  }).sort((a, b) => a.tradedOn.localeCompare(b.tradedOn) || a.id.localeCompare(b.id));
  return {
    criteria: { from: from || null, to: to || null, period: period || null, companies: scope, cutoff },
    amountCents: returned.length ? returned.reduce((sum, receipt) => sum + receipt.netCents, 0) : null,
    receiptCount: returned.length,
    receipts: returned,
  };
}

export function lookupReceipt(identity: Identity, receiptId: string) {
  const receipt = receipts.find(item => item.id === receiptId && item.tradedOn <= cutoff);
  const order = receipt && orders.find(item => item.id === receipt.orderId);
  if (!receipt || !order || !companyScope(identity, '').includes(order.company)) {
    throw new QueryError(404, '回单不可查看');
  }
  return { receipt, order };
}
