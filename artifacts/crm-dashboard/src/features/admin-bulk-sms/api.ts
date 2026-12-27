import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';

export type SmsMode = 'webservice' | 'pattern';
export type CampaignStatus = 'draft' | 'running' | 'paused' | 'completed' | 'canceled' | 'failed';

export type PatternVarMapping = {
  key: string;
  source: 'full_name' | 'first_name' | 'last_name' | 'plan_name' | 'salesperson_name' | 'mobile' | 'static';
  staticValue?: string;
};

export type AudienceFilter = {
  status?: string;
  stage?: string;
  plan_id?: string;
  team_id?: string;
  salesperson_id?: string;
  city?: string;
  q?: string;
  page?: number;
  pageSize?: number;
};

export type AudienceCustomer = {
  id: number;
  name: string;
  firstName: string;
  lastName: string;
  phone: string;
  status: string | null;
  stage: string | null;
  planId: number | null;
  planName: string | null;
  salespersonId: number | null;
  salespersonName: string | null;
  teamId: number | null;
  teamName: string | null;
  city: string | null;
};

export type FilterOption = { value: string; label: string };

export type AudienceResponse = {
  items: AudienceCustomer[];
  total: number;
  page: number;
  pageSize: number;
  options: {
    statuses: FilterOption[];
    stages: FilterOption[];
    plans: FilterOption[];
    teams: FilterOption[];
    salespersons: FilterOption[];
    cities: FilterOption[];
  };
};

export type ParseManualResponse = {
  valid: Array<{ key: string; mobile: string; name?: string }>;
  duplicates: Array<{ raw: string; key: string }>;
  invalid: Array<{ raw: string; reason: string }>;
};

export type PreviewSample = {
  customerId: number | null;
  displayName: string;
  mobile: string;
  planName: string;
  salespersonName: string;
  renderedMessage: string;
  renderedParams: Record<string, string>;
  smsPages: number;
};

export type PreviewResponse = {
  totalInput: number;
  validCount: number;
  duplicateCount: number;
  excludedCount: number;
  invalidCount: number;
  optedOutCount: number;
  smsPages: number;
  totalSmsParts: number;
  partsInfo: {
    chars: number;
    pages: number;
    isUnicode: boolean;
    singleLimit: number;
    multiLimit: number;
  };
  samples: PreviewSample[];
};

export type BulkSmsCampaign = {
  id: number;
  title: string;
  mode: SmsMode;
  body: string;
  patternCode: string;
  patternVars: PatternVarMapping[];
  senderNumber: string;
  status: CampaignStatus;
  totalCount: number;
  validCount: number;
  duplicateCount: number;
  excludedCount: number;
  smsPages: number;
  sentCount: number;
  failedCount: number;
  pendingCount: number;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
};

export type BulkSmsTemplate = {
  id: number;
  title: string;
  mode: SmsMode;
  body: string;
  patternCode: string;
  patternVars: PatternVarMapping[];
  createdAt: string;
  updatedAt: string;
};

export type BulkSmsMe = {
  enabled: boolean;
  canUse: boolean;
  defaultFromNumber: string;
  adminMobile: string | null;
};

/* ---------- Formatting & SMS segment helpers ---------- */

export const fa = (v: string | number | null | undefined): string =>
  String(v ?? '').replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);

export const faN = (n: number | null | undefined): string =>
  fa(String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '٬'));

export const toAsciiDigits = (v: string): string =>
  String(v ?? '')
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

const TZ = 'Asia/Tehran';
export const faDateTime = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
    timeZone: TZ,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(d);
  const time = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
    timeZone: TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
  return `${day} · ${time}`;
};

export function calculateSmsPartsClient(text: string) {
  const chars = [...(text ?? '')].length;
  const isUnicode = /[^\x00-\x7F]/.test(text ?? '');
  const singleLimit = isUnicode ? 70 : 160;
  const multiLimit = isUnicode ? 67 : 153;
  const pages = chars === 0 ? 0 : chars <= singleLimit ? 1 : Math.ceil(chars / multiLimit);
  return { chars, pages, isUnicode, singleLimit, multiLimit };
}

/* ---------- HTTP helpers ---------- */

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { message?: string; error?: string }).message || (data as { error?: string }).error || 'خطا در ارتباط با سرور');
  }
  return data as T;
}

/* ---------- React Query Hooks ---------- */

export const bulkSmsKeys = {
  me: ['admin-bulk-sms', 'me'] as const,
  audience: (f: AudienceFilter) => ['admin-bulk-sms', 'audience', f] as const,
  campaigns: ['admin-bulk-sms', 'campaigns'] as const,
  templates: ['admin-bulk-sms', 'templates'] as const,
};

export function useBulkSmsMe(enabled = true) {
  return useQuery<BulkSmsMe>({
    queryKey: bulkSmsKeys.me,
    queryFn: () => apiJson<BulkSmsMe>('/api/admin/bulk-sms/me'),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export function useBulkSmsAudience(filter: AudienceFilter, enabled = true) {
  const qs = new URLSearchParams();
  if (filter.status) qs.set('status', filter.status);
  if (filter.stage) qs.set('stage', filter.stage);
  if (filter.plan_id) qs.set('plan_id', filter.plan_id);
  if (filter.team_id) qs.set('team_id', filter.team_id);
  if (filter.salesperson_id) qs.set('salesperson_id', filter.salesperson_id);
  if (filter.city) qs.set('city', filter.city);
  if (filter.q) qs.set('q', filter.q);
  if (filter.page) qs.set('page', String(filter.page));
  if (filter.pageSize) qs.set('pageSize', String(filter.pageSize));
  return useQuery<AudienceResponse>({
    queryKey: bulkSmsKeys.audience(filter),
    queryFn: () => apiJson<AudienceResponse>(`/api/admin/bulk-sms/audience?${qs.toString()}`),
    enabled,
  });
}

export function useBulkSmsCampaigns(enabled = true) {
  return useQuery<{ items: BulkSmsCampaign[] }>({
    queryKey: bulkSmsKeys.campaigns,
    queryFn: () => apiJson<{ items: BulkSmsCampaign[] }>('/api/admin/bulk-sms/campaigns'),
    enabled,
    refetchInterval: (q) => {
      const items = q.state.data?.items ?? [];
      return items.some((c) => c.status === 'running') ? 3000 : false;
    },
  });
}

export function useBulkSmsTemplates(enabled = true) {
  return useQuery<{ items: BulkSmsTemplate[] }>({
    queryKey: bulkSmsKeys.templates,
    queryFn: () => apiJson<{ items: BulkSmsTemplate[] }>('/api/admin/bulk-sms/templates'),
    enabled,
  });
}

export function useParseManualMutation() {
  return useMutation<ParseManualResponse, Error, { text?: string; file?: File }>({
    mutationFn: async ({ text, file }) => {
      if (file) {
        const fd = new FormData();
        fd.append('file', file);
        return apiJson<ParseManualResponse>('/api/admin/bulk-sms/parse-manual', {
          method: 'POST',
          body: fd,
        });
      }
      return apiJson<ParseManualResponse>('/api/admin/bulk-sms/parse-manual', {
        method: 'POST',
        body: JSON.stringify({ text: text ?? '' }),
      });
    },
  });
}

export function usePreviewMutation() {
  return useMutation<PreviewResponse, Error, { selection: unknown; message: unknown }>({
    mutationFn: (payload) =>
      apiJson<PreviewResponse>('/api/admin/bulk-sms/preview', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
  });
}

export function useTestSendMutation() {
  return useMutation<
    { ok: boolean; providerMessageId?: string; error?: string; mobile?: string },
    Error,
    { targetMobile: string; message: unknown; sampleRecipient?: unknown }
  >({
    mutationFn: (payload) =>
      apiJson('/api/admin/bulk-sms/test-send', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
  });
}

export function useCreateCampaignMutation() {
  const qc = useQueryClient();
  return useMutation<BulkSmsCampaign, Error, { title: string; confirmed: boolean; selection: unknown; message: unknown }>({
    mutationFn: (payload) =>
      apiJson<BulkSmsCampaign>('/api/admin/bulk-sms/campaigns', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: bulkSmsKeys.campaigns });
    },
  });
}

export function useCampaignActionMutation() {
  const qc = useQueryClient();
  return useMutation<BulkSmsCampaign, Error, { id: number; action: 'pause' | 'resume' | 'cancel' }>({
    mutationFn: ({ id, action }) =>
      apiJson<BulkSmsCampaign>(`/api/admin/bulk-sms/campaigns/${id}/${action}`, {
        method: 'POST',
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: bulkSmsKeys.campaigns });
    },
  });
}

export function useSaveTemplateMutation() {
  const qc = useQueryClient();
  return useMutation<
    BulkSmsTemplate,
    Error,
    { id?: number; title: string; mode: SmsMode; body: string; patternCode: string; patternVars: PatternVarMapping[] }
  >({
    mutationFn: ({ id, ...rest }) =>
      apiJson<BulkSmsTemplate>(
        id ? `/api/admin/bulk-sms/templates/${id}` : '/api/admin/bulk-sms/templates',
        {
          method: id ? 'PUT' : 'POST',
          body: JSON.stringify(rest),
        },
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: bulkSmsKeys.templates });
    },
  });
}

export function useDeleteTemplateMutation() {
  const qc = useQueryClient();
  return useMutation<{ ok: boolean }, Error, number>({
    mutationFn: (id) =>
      apiJson<{ ok: boolean }>(`/api/admin/bulk-sms/templates/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: bulkSmsKeys.templates });
    },
  });
}
