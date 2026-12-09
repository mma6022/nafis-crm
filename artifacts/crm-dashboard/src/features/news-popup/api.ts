/* t1113 «خبر فوری» + «اعلام عمومی»: one popup queue (plan news for experts + announcements). Both flags OFF → /news/pending is [] and nothing renders. */
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/goods-api';

export type PnField = { key: string; label: string; value: string; long?: boolean };
export type PnChange = { key: string; label: string; before: string; after: string; long?: boolean };
export type NewsItem =
  | { type: 'plan_new' | 'plan_edit'; key: string; id: number; planId: number; title: string; createdAt: string; facts: PnField[]; description: string; conditions: string; changes: PnChange[] }
  | { type: 'announcement'; key: string; id: number; title: string; body: string; createdAt: string; expiresAt: string | null; fromName: string | null };

export const NEWS_PENDING = ['news-pending'] as const;
export const fetchPending = () => api.get<{ items: NewsItem[] }>('/news/pending');
export const ackNews = (item: Pick<NewsItem, 'type' | 'id'>) => api.post<{ ok: true }>('/news/ack', { type: item.type, id: item.id });

export type AnnMe = { enabled: boolean; canPublish: boolean };
export const ANN_ME = ['ann-me'] as const;
export function useAnnMe(enabled = true) {
  return useQuery<AnnMe>({ queryKey: ANN_ME, queryFn: () => api.get<AnnMe>('/announcements/me').catch(() => ({ enabled: false, canPublish: false })), staleTime: 60_000, retry: false, enabled });
}

export type Audience = { mode: 'all' | 'roles' | 'teams' | 'users'; userIds?: number[]; roles?: string[]; teamIds?: number[] };
export type AudUser = { id: number; name: string; role: string; roleName: string; teamId: number | null; teamName: string | null };
export type AudDir = { users: AudUser[]; roles: Array<{ slug: string; name: string }>; teams: Array<{ id: number; name: string }> };
export type AnnRow = { id: number; title: string; body: string; audience: Audience; expiresAt: string | null; createdAt: string; withdrawnAt: string | null; fromName: string | null; total: number; acked: number; expired: boolean };
export type AnnRecipient = { userId: number; name: string; roleName: string; ackedAt: string | null };

/** Line level diff for the «تغییرات» view: lines only in `after` are additions, lines only in `before` are removals. */
export function lineDiff(before: string, after: string): { before: Array<{ t: string; kind: 'same' | 'del' }>; after: Array<{ t: string; kind: 'same' | 'add' }> } {
  const b = before.split('\n'), a = after.split('\n');
  const bs = new Set(b), as = new Set(a);
  return { before: b.map((t) => ({ t, kind: as.has(t) ? 'same' as const : 'del' as const })), after: a.map((t) => ({ t, kind: bs.has(t) ? 'same' as const : 'add' as const })) };
}
