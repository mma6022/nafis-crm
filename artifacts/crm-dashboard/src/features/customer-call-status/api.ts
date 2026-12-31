/** customer call-status filter v1 client. OFF → GET /customer-call-status-filter/me is 404 → chips hidden. */
import { useQuery } from '@tanstack/react-query';

export type CustomerCallStatus = 'no_contact' | 'no_answer' | 'result:answered' | 'result:no_answer' | 'result:off_or_busy';
export const CALL_STATUS_FILTERS: Array<[CustomerCallStatus, string]> = [
  ['no_contact', 'بدون تماس'],
  ['no_answer', 'بی‌پاسخ'],
  // «نتیجه‌ی تماس» options of the call-log form (release 81): latest call record's result.
  ['result:answered', 'جواب داد'],
  ['result:no_answer', 'جواب نداد'],
  ['result:off_or_busy', 'خاموش یا اشغال'],
];
export const CALL_STATUS_TIPS: Partial<Record<CustomerCallStatus, string>> = {
  no_contact: 'هیچ تماس یا گزارش تماسی برای این مشتری ثبت نشده',
  no_answer: 'تماس گرفته شده ولی جواب نداده',
};
export const isCallStatusFilter = (v: string): v is CustomerCallStatus => CALL_STATUS_FILTERS.some(([k]) => k === v);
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
