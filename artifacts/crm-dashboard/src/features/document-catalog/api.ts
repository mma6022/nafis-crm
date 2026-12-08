/* t1050 «تعریف مدارک» (flag.bale_doc_tagging_v1). OFF → /me {enabled:false}, every other call 404 → nothing renders. */
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/goods-api';

export type DcKind = 'typed' | 'image' | 'file' | 'image_file';
export type DcValueType = 'text' | 'number' | 'amount' | 'phone';
export type DcType = { id: number; key: string; name: string; kind: DcKind; valueType: DcValueType | null; allowedExts: string[]; active: boolean; sortOrder: number; system: boolean };
export type DcMe = { enabled: boolean; canManage?: boolean };
export type PlanReq = { party: 'borrower' | 'guarantor'; key: string; required: boolean; sortOrder: number };
export type CheckItem = { party: 'borrower' | 'guarantor'; key: string; name: string; kind: DcKind; valueType: DcValueType | null; allowedExts: string[]; required: boolean; pinned?: boolean; returnReason?: string | null;
  state: 'missing' | 'on_file' | 'approved' | 'needs_fix'; value: string | null; file: { store: string; id: number; name: string; mime: string } | null; fromBale: boolean; at: string | null };
export type Checklist = { enabled: true; hasPlanSelection: boolean; items: CheckItem[]; canEdit: boolean; hasGuarantor: boolean; maxBytes: { image: number; file: number }; advanceBlock?: { party: 'borrower' | 'guarantor'; key: string; name: string; state: string }[] };

export const DC_ME = ['dc-me'] as const;
export function useDcMe(enabled = true) {
  return useQuery<DcMe>({ queryKey: DC_ME, queryFn: () => api.get<DcMe>('/document-catalog/me').catch(() => ({ enabled: false })), staleTime: 60_000, retry: false, enabled });
}
export const KIND_FA: Record<DcKind, string> = { typed: 'تایپی (مقدار)', image: 'فقط عکس', file: 'فقط فایل', image_file: 'عکس یا فایل' };
export const KIND_HINT: Record<DcKind, string> = {
  typed: 'کارشناس مقدار را تایپ می‌کند؛ مثل مبلغ حقوق یا تلفن ثابت.',
  image: 'فقط عکس JPG، PNG یا WebP پذیرفته می‌شود.',
  file: 'هر سندی مثل PDF، اکسل یا ورد؛ می‌توانید پسوندها را محدود کنید.',
  image_file: 'هم عکس و هم فایل پذیرفته می‌شود.',
};
export const VT_FA: Record<DcValueType, string> = { text: 'متن', number: 'عدد', amount: 'مبلغ (تومان)', phone: 'شماره تلفن' };
export const kindLabel = (t: Pick<DcType, 'kind' | 'valueType' | 'allowedExts'>) =>
  t.kind === 'typed' ? `تایپی، ${VT_FA[t.valueType ?? 'text']}` : t.allowedExts.length && t.kind !== 'image' ? `${KIND_FA[t.kind]}، ${t.allowedExts.join('، ')}` : KIND_FA[t.kind];
export const acceptAttr = (t: Pick<DcType, 'kind' | 'allowedExts' | 'key'>) => {
  const id = /^(national_card_|birth_cert_p)/.test(t.key);
  const img = id ? 'image/jpeg,image/png' : 'image/jpeg,image/png,image/webp';
  if (t.kind === 'image') return img;
  if (id) return `${img},application/pdf`;
  const files = t.allowedExts.length ? t.allowedExts.map((e) => `.${e}`).join(',') : '';
  return t.kind === 'file' ? files || undefined : files ? `${img},${files}` : undefined;
};
export const faNum = (n: string | number) => String(n).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[+d]);
export const showValue = (vt: DcValueType | null, v: string | null) => {
  if (!v) return '';
  if (vt === 'amount') return `${faNum(Number(v).toLocaleString('en-US').replace(/,/g, '٬'))} تومان`;
  return faNum(v);
};
