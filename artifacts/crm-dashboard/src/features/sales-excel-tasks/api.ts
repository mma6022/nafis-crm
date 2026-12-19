import { useQuery } from '@tanstack/react-query';

export interface SalesExcelMe {
  enabled: boolean;
  flag: string;
  permission?: string;
  canUse: boolean;
  canManageAccess: boolean;
  limits?: { maxBytes: number; maxRows: number };
}

export interface ExpertOption {
  id: number;
  name: string;
  userId: number | null;
}

export interface PlanOption {
  id: number;
  name: string;
  bankName: string | null;
}

export interface SalesExcelMeta {
  experts: ExpertOption[];
  plans: PlanOption[];
  today: string;
}

export interface MatchedApplication {
  applicationId: number;
  planId: number | null;
  planName: string;
  bankName: string | null;
  stage: string | null;
  status: string | null;
  salespersonIdSnapshot: number | null;
  salespersonNameSnapshot: string | null;
}

export interface ParsedExcelRow {
  rowIndex: number;
  status: 'matched' | 'unmatched' | 'duplicate';
  matchedBy: 'crm_id' | 'mobile' | null;
  rawMobile: string | null;
  normalizedMobile: string | null;
  rawCrmId: string | null;
  customerId: number | null;
  customerName: string | null;
  customerPhone: string | null;
  currentSalespersonId: number | null;
  currentSalespersonName: string | null;
  activeApplication: MatchedApplication | null;
  applications: MatchedApplication[];
  alreadyInTodayList: boolean;
  excelData: Record<string, string>;
}

export interface ParseExcelResult {
  fileName: string;
  headers: string[];
  detectedColumns: { mobileCol: number | null; crmIdCol: number | null };
  summary: { total: number; matched: number; unmatched: number; duplicate: number };
  rows: ParsedExcelRow[];
  experts: ExpertOption[];
  plans: PlanOption[];
  selectedPlanId: number | null;
  today: string;
  todayFa: string;
}

export interface ApplyItemInput {
  customerId: number;
  selected: boolean;
  newSalespersonId?: number | null;
  applicationId?: number | null;
  excelNote?: string | null;
}

export interface ApplyResponse {
  batchId: number;
  today: string;
  todayFa: string;
  expertsUpdated: number;
  tasksAdded: number;
  tasksSkippedDuplicate: number;
  tasksSkippedNoExpert: number;
  details: Array<{
    customerId: number;
    expertUpdated: boolean;
    taskStatus: 'added' | 'duplicate' | 'no_expert' | 'not_selected' | 'not_found';
    salespersonId: number | null;
    dpItemId: number | null;
  }>;
}

export interface AccessUserRow {
  id: number;
  username: string;
  fullName: string;
  role: string;
  hasRolePermission: boolean;
  hasDirectGrant: boolean;
  canUse: boolean;
}

async function jsonReq<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: 'include', ...init });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.message || body?.error || 'خطا در ارتباط با سرور');
  }
  return body as T;
}

export function useSalesExcelMe(enabled = true) {
  return useQuery<SalesExcelMe>({
    queryKey: ['sales-excel-tasks-me'],
    queryFn: () => jsonReq<SalesExcelMe>('/api/sales-excel-tasks/me'),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export function useSalesExcelMeta(enabled = true) {
  return useQuery<SalesExcelMeta>({
    queryKey: ['sales-excel-tasks-meta'],
    queryFn: () => jsonReq<SalesExcelMeta>('/api/sales-excel-tasks/meta'),
    enabled,
    staleTime: 60_000,
  });
}

export function useSalesExcelAccess(enabled = false) {
  return useQuery<{ users: AccessUserRow[] }>({
    queryKey: ['sales-excel-tasks-access'],
    queryFn: () => jsonReq<{ users: AccessUserRow[] }>('/api/sales-excel-tasks/access'),
    enabled,
    staleTime: 30_000,
  });
}

export async function parseSalesExcelFile(
  file: File,
  opts?: { planId?: number | null; mobileCol?: number | null; crmIdCol?: number | null },
): Promise<ParseExcelResult> {
  const fd = new FormData();
  fd.append('file', file);
  if (opts?.planId) fd.append('planId', String(opts.planId));
  if (opts?.mobileCol !== undefined) fd.append('mobileCol', opts.mobileCol === null ? 'none' : String(opts.mobileCol));
  if (opts?.crmIdCol !== undefined) fd.append('crmIdCol', opts.crmIdCol === null ? 'none' : String(opts.crmIdCol));
  return jsonReq<ParseExcelResult>('/api/sales-excel-tasks/parse', { method: 'POST', body: fd });
}

export async function applySalesExcelTasks(body: {
  fileName?: string;
  planId?: number | null;
  addToDailyTasks: boolean;
  taskNote?: string;
  items: ApplyItemInput[];
}): Promise<ApplyResponse> {
  return jsonReq<ApplyResponse>('/api/sales-excel-tasks/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function updateSalesExcelAccess(userId: number, granted: boolean): Promise<{ users: AccessUserRow[] }> {
  return jsonReq<{ users: AccessUserRow[] }>(`/api/sales-excel-tasks/access/${userId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ granted }),
  });
}

export async function downloadSalesExcelTemplate(): Promise<void> {
  const res = await fetch('/api/sales-excel-tasks/template.xlsx', { credentials: 'include' });
  if (!res.ok) throw new Error('دانلود فایل نمونه انجام نشد.');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'sales-customers-template.xlsx';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
