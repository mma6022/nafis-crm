/** t1006 «برچسب‌های مشاوره» — client. All routes 404 while flag.consult_tags_v1 is OFF, except /me ({enabled:false}). */
import { useQuery, useQueryClient } from '@tanstack/react-query';

const base = () => (import.meta.env.BASE_URL || '/').replace(/\/$/, '');
export const ctUrl = (p: string) => `${base()}/api${p}`;

export class CtError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}

async function ctFetch<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const r = await fetch(ctUrl(path), {
    method: init?.method ?? (init?.body !== undefined ? 'POST' : 'GET'),
    credentials: 'include',
    headers: init?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const code = (data as { error?: string }).error;
    const msg = typeof (data as { message?: string }).message === 'string' ? (data as { message: string }).message.trim() : '';
    throw new CtError(msg || 'درخواست انجام نشد.', r.status, code);
  }
  return data as T;
}

export type CtTag = { id: number; label: string; color: string; active: boolean; sort: number; usage?: number; createdBy?: number | null; createdAt?: string };
export type CtLink = { id: number; label: string; color: string; active: boolean; addedBy: number | null; addedAt: string; source: string };
export type CtMe = { enabled: boolean; flag: string; canManage: boolean; paidAvailable?: boolean; limits: { labelMax: number; perCustomerMax: number; activeTagsMax: number } };
export type CtLastSend = { channel: string; status: string; error: string | null; at: string | null; messageId: number | null };
export type CtCustomer = { customerId: number; tags: CtLink[]; canEdit: boolean; hasBaleChat?: boolean; channel?: 'bale' | 'sms'; paidAvailable?: boolean; lastSend?: CtLastSend | null };
export type CtTemplate = { id: number | string; title: string; body: string; channel?: 'bale' | 'sms' | 'both'; tab?: string; kind?: string };

export const CT_COLORS = [
  { id: 'c1', bg: '#FDE6E3', fg: '#8C1A11', bd: '#F2B3AC', dot: '#C62F22', name: 'قرمز' },
  { id: 'c2', bg: '#FDEBD6', fg: '#8A3B05', bd: '#F3C79B', dot: '#C25A0B', name: 'نارنجی' },
  { id: 'c3', bg: '#FAF0C4', fg: '#665000', bd: '#E6D27A', dot: '#946F00', name: 'کهربایی' },
  { id: 'c4', bg: '#DCF2E5', fg: '#14573A', bd: '#9FD6B7', dot: '#1F7A4D', name: 'سبز' },
  { id: 'c5', bg: '#D6F0F2', fg: '#0C5560', bd: '#93D0D6', dot: '#0E7C8A', name: 'فیروزه‌ای' },
  { id: 'c6', bg: '#DCE6FB', fg: '#1B3A8A', bd: '#A9BEF0', dot: '#2F57C9', name: 'آبی' },
  { id: 'c7', bg: '#EAE2FA', fg: '#48268A', bd: '#C5B3EE', dot: '#6B43C4', name: 'بنفش' },
  { id: 'c8', bg: '#FBE0ED', fg: '#86204F', bd: '#EDAECB', dot: '#BD3A7A', name: 'صورتی' },
] as const;
export const CT_INACTIVE = { bg: '#EEF0F4', fg: '#4F5B75', bd: '#C9CEDF', dot: '#6B7488' };

/** CSS custom properties for a tag colour (the design's c1–c8 / inactive grey). */
export function ctVars(bg: string, active = true): Record<string, string> {
  if (!active) return { '--tg-bg': CT_INACTIVE.bg, '--tg-fg': CT_INACTIVE.fg, '--tg-bd': CT_INACTIVE.bd, '--tg-dot': CT_INACTIVE.dot };
  const hit = CT_COLORS.find((c) => c.bg.toLowerCase() === bg.toLowerCase());
  const c = hit ?? CT_COLORS[5];
  return { '--tg-bg': hit ? c.bg : bg, '--tg-fg': c.fg, '--tg-bd': c.bd, '--tg-dot': c.dot };
}

export function ctInk(bg: string, active = true): string {
  if (!active) return CT_INACTIVE.fg;
  const hit = CT_COLORS.find((c) => c.bg.toLowerCase() === bg.toLowerCase());
  return hit?.fg ?? '#1B3A8A';
}

export function useConsultTagsMe(enabled = true) {
  return useQuery<CtMe | null>({
    queryKey: ['consult-tags-me'],
    enabled,
    retry: false,
    staleTime: 30_000,
    queryFn: async () => {
      const r = await fetch(ctUrl('/consult-tags/me'), { credentials: 'include' });
      if (!r.ok) return null;
      const d = (await r.json()) as CtMe;
      return d;
    },
  });
}

export function useConsultTags(opts?: { includeInactive?: boolean; enabled?: boolean }) {
  const all = !!opts?.includeInactive;
  return useQuery<{ tags: CtTag[]; canManage: boolean } | null>({
    queryKey: ['consult-tags', all ? 'all' : 'active'],
    enabled: opts?.enabled !== false,
    retry: false,
    queryFn: async () => {
      const r = await fetch(ctUrl(`/consult-tags${all ? '?includeInactive=1' : ''}`), { credentials: 'include' });
      if (r.status === 404) return null;
      if (!r.ok) throw new CtError('دریافت تگ‌ها انجام نشد.', r.status);
      return r.json();
    },
  });
}

export function useCustomerConsultTags(customerId: number | null | undefined, enabled = true) {
  const id = customerId && customerId > 0 ? customerId : 0;
  return useQuery<CtCustomer | null>({
    queryKey: ['consult-tags-customer', id],
    enabled: enabled && id > 0,
    retry: false,
    queryFn: async () => {
      const r = await fetch(ctUrl(`/consult-tags/customers/${id}`), { credentials: 'include' });
      if (r.status === 404 || r.status === 403) return null;
      if (!r.ok) throw new CtError('دریافت تگ‌های مشتری انجام نشد.', r.status);
      return r.json();
    },
  });
}

export function useConsultTemplates(channel: 'bale' | 'sms', customerId?: number | null, enabled = true) {
  return useQuery<{ channel: string; items: CtTemplate[]; hiddenBaleOnly: number; quick: CtTemplate[] } | null>({
    queryKey: ['consult-tags-templates', channel, customerId ?? 0],
    enabled,
    retry: false,
    queryFn: async () => {
      const q = new URLSearchParams({ channel });
      if (customerId) q.set('customerId', String(customerId));
      const r = await fetch(ctUrl(`/consult-tags/templates?${q}`), { credentials: 'include' });
      if (!r.ok) return { channel, items: [], hiddenBaleOnly: 0, quick: [] };
      return r.json();
    },
  });
}

export const ctApi = {
  create: (body: { label: string; color?: string; sort?: number }) => ctFetch<{ tag: CtTag }>('/consult-tags', { method: 'POST', body }),
  update: (id: number, body: { label?: string; color?: string; sort?: number; active?: boolean }) => ctFetch<{ tag: CtTag }>(`/consult-tags/${id}`, { method: 'PATCH', body }),
  remove: (id: number) => ctFetch<{ deleted: boolean; deactivated: boolean; usage: number }>(`/consult-tags/${id}`, { method: 'DELETE' }),
  reorder: (ids: number[]) => ctFetch<{ tags: CtTag[] }>('/consult-tags/reorder', { method: 'POST', body: { ids } }),
  setCustomer: (customerId: number, tagIds: number[]) => ctFetch<CtCustomer>(`/consult-tags/customers/${customerId}`, { method: 'PUT', body: { tagIds } }),
  addCustomer: (customerId: number, tagId: number) => ctFetch<CtCustomer>(`/consult-tags/customers/${customerId}/tags`, { method: 'POST', body: { tagId } }),
  removeCustomer: (customerId: number, tagId: number) => ctFetch<CtCustomer>(`/consult-tags/customers/${customerId}/tags/${tagId}`, { method: 'DELETE' }),
  getChat: (chatId: number) => ctFetch<CtCustomer & { chatId: number; via: string }>(`/consult-tags/chats/${chatId}`),
  setChat: (chatId: number, tagIds: number[]) => ctFetch<CtCustomer & { chatId: number }>(`/consult-tags/chats/${chatId}`, { method: 'PUT', body: { tagIds } }),
  addChat: (chatId: number, tagId: number) => ctFetch<CtCustomer & { chatId: number }>(`/consult-tags/chats/${chatId}/tags`, { method: 'POST', body: { tagId } }),
  removeChat: (chatId: number, tagId: number) => ctFetch<CtCustomer & { chatId: number }>(`/consult-tags/chats/${chatId}/tags/${tagId}`, { method: 'DELETE' }),
  sendConsult: (customerId: number, text: string) => ctFetch<{ chatId: number; channel: 'bale' | 'sms'; message: { id: number; status: string | null; failReason?: string | null; errorCode?: string | null; retryable?: boolean } }>(`/bale-bot/customers/${customerId}/consult-message`, { method: 'POST', body: { text } }),
};

export function useInvalidateConsultTags() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['consult-tags'] });
    void qc.invalidateQueries({ queryKey: ['consult-tags-customer'] });
    void qc.invalidateQueries({ queryKey: ['consult-tags-me'] });
    void qc.invalidateQueries({ queryKey: ['bb-chats'] });
    void qc.invalidateQueries({ queryKey: ['bb-chat'] });
  };
}
