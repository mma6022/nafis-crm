import { useState } from 'react';
import './consult-tags.css';
import { ctApi, useConsultTags, useCustomerConsultTags, useInvalidateConsultTags, useConsultTagsMe, CtError, type CtLastSend } from './api';
import { CtDialog, TagChip, TagChips, TagPicker } from './chips';
import { fd } from '@/features/bale-bot/api';

export function CustomerTagBar({ customerId }: { customerId: number }) {
  const me = useConsultTagsMe();
  const q = useCustomerConsultTags(customerId, !!me.data?.enabled);
  const tagsQ = useConsultTags({ enabled: !!me.data?.enabled && !!q.data?.canEdit });
  const inv = useInvalidateConsultTags();
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<number[]>([]);
  const [err, setErr] = useState('');
  if (!me.data?.enabled || !q.data) return null;
  const tags = q.data.tags;
  const current = tags.map((t) => t.id);
  const max = me.data.limits?.perCustomerMax ?? 20;
  const save = async () => {
    try { await ctApi.setCustomer(customerId, sel); inv(); setErr(''); setOpen(false); } catch (e) { setErr(e instanceof CtError ? e.message : 'ذخیره نشد.'); }
  };
  const last = q.data.lastSend;
  const ed = q.data.canEdit;
  const all = [...(tagsQ.data?.tags ?? []).filter((t) => t.active || sel.includes(t.id))];
  return (
    <div className="ct-root" data-testid="ct-customer-bar">
      <div className="ct-trw">
        <span className="lbl">تگ‌ها</span>
        <div className="tl2">{tags.length ? tags.map((t) => <TagChip key={t.id} tag={t} lg />) : <span className="ct-tg lg none"><span className="tx">بدون تگ</span></span>}</div>
        {ed ? <button type="button" className="ct-addtag" onClick={() => { setSel(current); setOpen(true); }} data-testid="ct-customer-add"><span className="pb">{tags.length ? 'ویرایش تگ‌ها' : '+ تگ'}</span></button> : null}
      </div>
      {err && !open ? <p className="ct-err">{err}</p> : null}
      {last ? <LastSendBanner last={last} /> : null}
      {open && ed ? (
        <CtDialog title="تگ‌های مشتری" onClose={() => setOpen(false)} testid="ct-customer-edit"
          footer={<><button type="button" className="ct-btn pri" onClick={() => void save()}>ذخیره</button><button type="button" className="ct-btn ghost" onClick={() => setOpen(false)}>انصراف</button></>}>
          {sel.length ? <p className="ct-lim">{fd(sel.length)} از {fd(max)} تگ</p> : null}
          <TagPicker tags={all} selected={sel} onToggle={(id) => setSel((s) => s.includes(id) ? s.filter((x) => x !== id) : s.length >= max ? s : [...s, id])} max={max} />
          {err ? <p className="ct-err" role="alert">{err}</p> : null}
        </CtDialog>
      ) : null}
    </div>
  );
}

function LastSendBanner({ last }: { last: CtLastSend }) {
  if (last.status === 'sent') return <p className="ct-okline">{last.channel === 'sms' ? 'پیامک از طریق سفیر ارسال شد' : 'پیام در بله ارسال شد'}</p>;
  if (last.status !== 'failed') return null;
  return (
    <div className="ct-failine" data-testid="ct-last-send-fail"><span>{last.error || 'ارسال انجام نشد.'}</span></div>
  );
}

export function LastConsultTags({ customerId }: { customerId: number }) {
  const me = useConsultTagsMe();
  const q = useCustomerConsultTags(customerId, !!me.data?.enabled);
  if (!me.data?.enabled || !q.data?.tags.length) return null;
  return (
    <div className="ct-root" data-testid="ct-last-consult-tags">
      <span className="ct-hint">تگ‌های مشاوره</span>
      <TagChips tags={q.data.tags} max={8} />
    </div>
  );
}
