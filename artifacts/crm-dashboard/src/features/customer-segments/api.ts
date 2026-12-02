/* t878 گزارش مشتریان: flag.customer_segments_v1. While the flag is OFF the server answers enabled:false / 404. */
import { useQuery } from '@tanstack/react-query';

const base = () => (import.meta.env.BASE_URL || '/').replace(/\/$/, '');

export type SegmentsMe = { enabled: boolean; flag: string; canView: boolean; canExport: boolean; scope?: 'all' | 'own' | null; salespersonId?: number | null };
export type FieldOpt = { value: string; label: string };
export type FieldCat = {
  key: string; label: string; group: string; type: string;
  ops: string[]; options?: FieldOpt[]; defaultColumn?: boolean;
  sensitive?: 'phone' | 'national'; description?: string;
};
export type Condition = { field: string; op: string; values?: string[]; min?: string; max?: string };
export type MatchMode = 'all' | 'any';
export type SegmentQuery = { source: 'both' | 'file' | 'site'; includeUnlinkedLeads?: boolean; conditions: Condition[]; match?: MatchMode; columns?: string[] };
export type PublicRow = {
  kind: 'customer' | 'unlinked_lead'; customerId: number | null; leadKey: string;
  values: Record<string, string>; sources: Record<string, string>; sourceLabels: Record<string, string>;
};
export type Preview = { total: number; page: number; pageSize: number; columns: string[]; rows: PublicRow[]; scope?: 'all' | 'own' };
export type Meta = { groups: Array<{ id: string; label: string }>; fields: FieldCat[]; owners: FieldOpt[]; tags: Array<{ tag: string; label: string }>; scope?: 'all' | 'own' };
export type ValueOpt = { value: string; label: string; count: number };
export type FieldValues = { field: string; type: string; filled: number; empty: number; values: ValueOpt[]; min?: number | string; max?: number | string };
export type ValuesResponse = { source: 'both' | 'file' | 'site'; includeUnlinkedLeads: boolean; fields: FieldValues[] };

export function useSegmentsMe(enabled: boolean) {
  return useQuery<SegmentsMe>({
    queryKey: ['customer-segments-me'], enabled, retry: false, staleTime: 60_000,
    queryFn: async () => {
      const r = await fetch(`${base()}/api/customer-segments/me`, { credentials: 'include' });
      if (!r.ok) return { enabled: false, flag: 'flag.customer_segments_v1', canView: false, canExport: false };
      return (await r.json()) as SegmentsMe;
    },
  });
}

export async function fetchMeta(): Promise<Meta> {
  const r = await fetch(`${base()}/api/customer-segments/meta`, { credentials: 'include' });
  if (!r.ok) throw new Error(r.status === 404 ? 'این گزارش فعلاً فعال نیست.' : r.status === 403 ? 'این گزارش فقط برای مدیر، مدیر فروش و کارشناس است.' : 'خواندن فهرست فیلدها ممکن نشد.');
  return r.json() as Promise<Meta>;
}

export async function fetchPreview(q: SegmentQuery, page = 1, pageSize = 20): Promise<Preview> {
  const r = await fetch(`${base()}/api/customer-segments/preview`, {
    method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...q, page, pageSize }),
  });
  if (!r.ok) throw new Error(r.status === 404 ? 'این گزارش فعلاً فعال نیست.' : r.status === 403 ? 'این گزارش فقط برای مدیر، مدیر فروش و کارشناس است.' : 'پیش‌نمایش ساخته نشد.');
  return r.json() as Promise<Preview>;
}

export async function downloadExport(q: SegmentQuery, includePhones: boolean): Promise<void> {
  const r = await fetch(`${base()}/api/customer-segments/export`, {
    method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...q, includePhones }),
  });
  if (!r.ok) {
    const data = await r.json().catch(() => null) as { message?: string } | null;
    const msg = data && typeof data.message === 'string' ? data.message : '';
    throw new Error(r.status === 404 ? 'این گزارش فعلاً فعال نیست.' : r.status === 403 ? (msg || 'فقط مشتری‌های خودتان را می‌توانید ببینید یا خروجی بگیرید.') : 'خروجی اکسل ساخته نشد.');
  }
  const blob = await r.blob();
  const cd = r.headers.get('content-disposition') || '';
  const m = /filename="([^"]+)"/.exec(cd);
  const name = m?.[1] || 'gozaresh-moshtarian.xlsx';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}

export async function fetchValues(q: Pick<SegmentQuery, 'source' | 'includeUnlinkedLeads'>): Promise<ValuesResponse> {
  const r = await fetch(`${base()}/api/customer-segments/values`, {
    method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: q.source, includeUnlinkedLeads: q.includeUnlinkedLeads }),
  });
  if (!r.ok) throw new Error(r.status === 404 ? 'این گزارش فعلاً فعال نیست.' : r.status === 403 ? 'این گزارش فقط برای مدیر، مدیر فروش و کارشناس است.' : 'خواندن مقدارهای فیلتر ممکن نشد.');
  return r.json() as Promise<ValuesResponse>;
}

export type StaffBoostItem = { customerId: number; reason?: string; transferToSalespersonId?: number };
export type StaffBoostItemResult = {
  customerId: number; ok: boolean; result?: string; error?: string; message: string;
  day?: string; salespersonId?: number | null; salespersonName?: string; transferred?: boolean;
};
export type StaffBoostResponse = {
  ok: true; beforeCutoff: boolean; afterClose: boolean; day: string; today: string;
  done: number; failed: number; message: string; results: StaffBoostItemResult[];
};

export async function staffBoost(items: StaffBoostItem[]): Promise<StaffBoostResponse> {
  const r = await fetch(`${base()}/api/daily-plans/staff-boost`, {
    method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ items }),
  });
  const data = await r.json().catch(() => null) as { message?: string; error?: string } & Partial<StaffBoostResponse> | null;
  if (r.status === 403) throw new Error((data && data.message) || 'فقط مدیر یا مدیر فروش می‌تواند این کار را انجام دهد.');
  if (r.status === 404) throw new Error((data && data.message) || '«کارهای امروز» فعال نیست.');
  if (!r.ok) throw new Error((data && (data.message || data.error)) || 'گذاشتن در کارهای امروز ممکن نشد.');
  return data as StaffBoostResponse;
}

export type CustomerPatchBody = { priority?: number | null; status?: 'in_progress' | 'cancelled' | 'completed'; salespersonId?: number | null };
export type CustomerPatchOutcome =
  | { ok: true; transferred?: boolean; salespersonName?: string | null; status?: string; priority?: number | null }
  | { ok: false; message: string; code?: string; needsReason?: boolean };

export async function patchCustomer(id: number, body: CustomerPatchBody): Promise<CustomerPatchOutcome> {
  const r = await fetch(`${base()}/api/customers/${id}`, {
    method: 'PATCH', credentials: 'include', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => null) as { message?: string; error?: string; code?: string; salespersonName?: string | null; status?: string; priority?: number | null } | null;
  if (r.status === 409 && data?.code === 'reactivation_required') {
    return { ok: false, message: data.message || data.error || 'برای فعال‌سازی دوباره باید دلیل بنویسید.', code: 'reactivation_required', needsReason: true };
  }
  if (!r.ok) return { ok: false, message: data?.message || data?.error || 'تغییر ذخیره نشد.', code: data?.code };
  const transferred = Boolean(r.headers.get('x-nafis-customer-transferred') || r.headers.get('x-nafis-customer-transferred-to'));
  return { ok: true, transferred, salespersonName: data?.salespersonName ?? null, status: data?.status, priority: data?.priority ?? null };
}

export async function reactivateCustomer(id: number, reason: string): Promise<CustomerPatchOutcome> {
  const r = await fetch(`${base()}/api/customers/${id}/reactivate`, {
    method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reason, source: 'admin_page' }),
  });
  const data = await r.json().catch(() => null) as { message?: string; error?: string; code?: string; status?: string } | null;
  if (!r.ok) return { ok: false, message: data?.message || data?.error || 'فعال‌سازی دوباره ذخیره نشد.', code: data?.code };
  return { ok: true, status: data?.status };
}
