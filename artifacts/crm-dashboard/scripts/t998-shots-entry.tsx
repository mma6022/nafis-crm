/** Local-only shot mount for FSD-37. Mocked APIs; never talks to live CRM. */
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../src/theme/nafis-theme.css';
import '../src/theme/tokens.css';
import CustomerSegmentsPage from '../src/features/customer-segments/CustomerSegmentsPage';

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

const session = {
  user: {
    id: 1, username: 'admin', fullName: 'مدیر سیستم', role: 'admin', roleName: 'مدیر',
    permissions: ['customers.update', 'customers.view', 'dashboard.view'],
    salespersonId: null, salespersonName: null, active: true, createdAt: '2026-01-01T00:00:00.000Z',
  },
};
const salespersons = [
  { id: 8, name: 'کاظمی', mobile: null, active: true, customerCount: 12 },
  { id: 2, name: 'حسنی', mobile: null, active: true, customerCount: 9 },
  { id: 3, name: 'قاسمی', mobile: null, active: true, customerCount: 7 },
];
const fields = [
  { key: 'name', label: 'نام', group: 'profile', type: 'text', ops: ['contains'], defaultColumn: true },
  { key: 'customerId', label: 'شناسه', group: 'profile', type: 'number', ops: ['eq'], defaultColumn: true },
  { key: 'phone', label: 'تلفن', group: 'profile', type: 'text', ops: ['contains'], defaultColumn: true, sensitive: 'phone' },
  { key: 'job', label: 'شغل', group: 'job', type: 'enum', ops: ['in'], defaultColumn: true },
  { key: 'status', label: 'وضعیت', group: 'profile', type: 'enum', ops: ['in'], defaultColumn: true },
  { key: 'city', label: 'شهر', group: 'profile', type: 'enum', ops: ['in'], defaultColumn: true },
  { key: 'ownerId', label: 'کارشناس', group: 'profile', type: 'enum', ops: ['in'], defaultColumn: true },
];
const row = (kind: 'customer' | 'unlinked_lead', customerId: number | null, values: Record<string, string>) => ({
  kind, customerId, leadKey: customerId != null ? `c-${customerId}` : 'lead-unlinked',
  values, sources: {} as Record<string, string>, sourceLabels: {} as Record<string, string>,
});
const rows = [
  row('customer', 101, { name: 'مریم رضایی', customerId: '101', phone: '۰۹۱۲***۴۵۶۷', job: 'کارمند', status: 'در جریان', city: 'تهران', ownerId: 'حسنی' }),
  row('customer', 102, { name: 'علی محمدی', customerId: '102', phone: '۰۹۱۳***۸۹۰۱', job: 'آزاد', status: 'در جریان', city: 'اصفهان', ownerId: 'قاسمی' }),
  row('customer', 103, { name: 'زهرا کاظمی', customerId: '103', phone: '۰۹۳۵***۱۱۲۲', job: 'خانه‌دار', status: 'لغو شده', city: 'مشهد', ownerId: 'کاظمی' }),
  row('unlinked_lead', null, { name: 'سهام لینک‌نشده', customerId: '', phone: '۰۹۰۰***۰۰۰۰', job: '—', status: '—', city: 'شیراز', ownerId: '—' }),
];

const orig = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
  if (path.includes('/api/auth/session')) return json(session);
  if (path.includes('/api/salespersons')) return json(salespersons);
  if (path.endsWith('/api/customer-segments/me')) return json({ enabled: true, flag: 'flag.customer_segments_v1', canView: true, canExport: true, scope: 'all' });
  if (path.includes('/api/customer-segments/meta')) {
    return json({
      groups: [{ id: 'profile', label: 'پروفایل' }, { id: 'job', label: 'شغل' }],
      fields, owners: salespersons.map((s) => ({ value: String(s.id), label: s.name })), tags: [], scope: 'all',
    });
  }
  if (path.includes('/api/customer-segments/values')) return json({ source: 'both', includeUnlinkedLeads: true, fields: [] });
  if (path.includes('/api/customer-segments/preview')) {
    let columns = ['name', 'customerId', 'job', 'status', 'city', 'ownerId'];
    try { const body = JSON.parse(String(init?.body || '{}')); if (Array.isArray(body.columns) && body.columns.length) columns = body.columns.filter((k: string) => k !== 'phone'); } catch { /* keep default */ }
    return json({ total: rows.length, page: 1, pageSize: 20, columns, rows, scope: 'all' });
  }
  if (path.endsWith('/api/daily-plans/staff-boost')) {
    const body = JSON.parse(String(init?.body || '{}')) as { items: Array<{ customerId: number; transferToSalespersonId?: number }> };
    const after = (window as unknown as { __T998_AFTER?: boolean }).__T998_AFTER === true;
    const results = body.items.map((it) => it.customerId === 103
      ? { customerId: 103, ok: false, error: 'no_owner', message: 'این مشتری کارشناس ندارد؛ اول او را به یک کارشناس منتقل کنید.' }
      : { customerId: it.customerId, ok: true, result: 'inserted', day: after ? '2026-12-03' : '2026-12-02', salespersonId: 2, salespersonName: 'حسنی',
          message: after ? 'چون بعد از ساعت ۱۸ است، به کارهای فردای حسنی اضافه شد.' : 'به کارهای امروز حسنی اضافه شد.' });
    const done = results.filter((r) => r.ok).length; const failed = results.length - done;
    const fa = (n: number) => String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
    const message = results.length === 1 ? results[0].message : failed ? `${fa(done)} مورد انجام شد، ${fa(failed)} مورد خطا داشت با علت.` : `${fa(done)} مورد انجام شد. ${results[0].message}`;
    return json({ ok: true, beforeCutoff: !after, afterClose: after, day: after ? '2026-12-03' : '2026-12-02', today: '2026-12-02', done, failed, message, results });
  }
  if (/\/api\/customers\/\d+$/.test(path) && init?.method === 'PATCH') return json({ id: 1, status: 'in_progress', priority: 2, salespersonName: 'حسنی' });
  return orig(input, init);
};

const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={qc}><CustomerSegmentsPage /></QueryClientProvider>,
);
