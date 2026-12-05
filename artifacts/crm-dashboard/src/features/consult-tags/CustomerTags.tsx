import { useState } from 'react';
import './consult-tags.css';
import { ctApi, useConsultTags, useCustomerConsultTags, useInvalidateConsultTags, useConsultTagsMe, CtError, type CtLastSend } from './api';
import { TagChips, TagPicker } from './chips';

export function CustomerTagBar({ customerId }: { customerId: number }) {
  const me = useConsultTagsMe();
  const q = useCustomerConsultTags(customerId, !!me.data?.enabled);
  const tagsQ = useConsultTags({ enabled: !!me.data?.enabled && !!q.data?.canEdit });
  const inv = useInvalidateConsultTags();
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState('');
  if (!me.data?.enabled || !q.data) return null;
  const tags = q.data.tags;
  const selected = tags.filter((t) => t.active).map((t) => t.id);
  const toggle = async (id: number) => {
    try {
      if (selected.includes(id)) await ctApi.removeCustomer(customerId, id);
      else await ctApi.addCustomer(customerId, id);
      inv(); setErr('');
    } catch (e) { setErr(e instanceof CtError ? e.message : 'ذخیره نشد.'); }
  };
  const last = q.data.lastSend;
  return (
    <div className="ct-root" data-testid="ct-customer-bar">
      <div className="ct-row">
        <TagChips tags={tags} max={8} onRemove={q.data.canEdit ? (id) => void toggle(id) : undefined} />
        {q.data.canEdit ? <button type="button" className="ct-btn" onClick={() => setOpen((v) => !v)} data-testid="ct-customer-add">+ تگ</button> : null}
      </div>
      {open && q.data.canEdit ? <TagPicker tags={tagsQ.data?.tags ?? []} selected={selected} onToggle={(id) => void toggle(id)} max={20} /> : null}
      {err ? <p className="ct-err">{err}</p> : null}
      {last ? <LastSendBanner last={last} /> : null}
    </div>
  );
}

function LastSendBanner({ last }: { last: CtLastSend }) {
  if (last.status === 'sent') return <p className="ct-ok">{last.channel === 'sms' ? 'پیامک از طریق سفیر ارسال شد' : 'پیام در بله ارسال شد'}</p>;
  if (last.status !== 'failed') return null;
  return (
    <div className="ct-fail" data-testid="ct-last-send-fail">
      <p>{last.error || 'ارسال انجام نشد.'}</p>
    </div>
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
