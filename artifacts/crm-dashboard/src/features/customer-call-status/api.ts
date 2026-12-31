/** customer call-status filter v1 client. OFF → GET /customer-call-status-filter/me is 404 → chips hidden. */
import { useQuery } from '@tanstack/react-query';

export type CustomerCallStatus = 'no_contact' | 'no_answer';
export const CALL_STATUS_FILTERS: Array<[CustomerCallStatus, string]> = [
  ['no_contact', 'بدون تماس'],
  ['no_answer', 'بی‌پاسخ'],
];
export const callStatusLabel = (v: string) => CALL_STATUS_FILTERS.find(([k]) => k === v)?.[1] ?? '';

export function useCallStatusFilterOn() {
  const q = useQuery({
    queryKey: ['customer-call-status-filter', 'me'],
    queryFn: async () => {
      try {
        const res = await fetch('/api/customer-call-status-filter/me', { credentials: 'include' });
        if (!res.ok) return false;
        const data = (await res.json()) as { enabled?: boolean };
        return data?.enabled === true;
      } catch {
        return false;
      }
    },
    retry: false,
    staleTime: 60_000,
  });
  return q.data === true;
}
