/* t1049/t1051/t1052 «ثبت به‌عنوان مدرک» (flag.bale_doc_tagging_v1, OFF by default → GET 404 → null → nothing renders, nothing else polls).
   Under a photo / file the customer sent: a small button opens a sheet with every active «تعریف مدارک» type whose input kind takes
   this media (images → image / image+file; other files → file / image+file within the admin's extensions). The operator picks one
   and the file is stored on the customer's profile, so later facility requests find it on file. Tagged media show a gold chip.
   Approved documents are never replaced from here. */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { bbFetch, BbError, bbUrl, fa, fd, type BbChat, type BbMessage } from './api';
import { I } from './ui';
import { BdoPicked, BdoSteps, BdoTabs, BdoTargetPicker, type BdtPicked } from './DocForOther';

export type BdtState = 'missing' | 'pending' | 'approved' | 'needs_fix' | 'stale';
export type BdtSlot = { type: string; label: string; kind: string; allowedExts: string[]; identity: boolean; state: BdtState; documentId: number | null; at: string | null; fromBale: { tagId: number; messageId: number; chatRow: number } | null; replaceable: boolean; returned?: { reason: string | null; at: string } | null };
export type BdtTag = { tagId: number; type: string; label: string; current: boolean; approved: boolean; canUntag: boolean; /** t1171u: set when the document was filed for ANOTHER customer (name null when the viewer has no access to that customer) */ forCustomer?: { id: number; name: string | null } | null };
export type BdtOther = { id: number; title: string; at: string; fromBale: boolean };
const OTHER_KEY = '__other__';
export type BdtData = { otherDocs?: BdtOther[]; enabled: true; linked: boolean; customerId: number | null; canTag: boolean; canView: boolean; slots: BdtSlot[]; tags: Record<string, BdtTag>; accepts: Record<string, string[]> };

export function useDocTags(chatId: number | null, on: boolean) {
  return useQuery<BdtData | null>({
    queryKey: ['bb-doc-tags', chatId], enabled: on && chatId != null, retry: false, staleTime: 15_000,
    queryFn: async () => { const r = await fetch(bbUrl(`/bale-bot/chats/${chatId}/doc-tags`), { credentials: 'include' }); if (!r.ok) return null; return (await r.json()) as BdtData; },
  });
}

export function isTaggableMessage(m: BbMessage): boolean {
  return m.dir === 'in' && !m.deleted && !!m.file && m.file.state === 'stored' && !!m.file.url && (m.kind === 'photo' || m.kind === 'document');
}
/** Catalog types this message may become (server decides from the input kinds); the type it already carries stays listed. */
const offered = (dt: BdtData, m: BbMessage, slots: BdtSlot[] = dt.slots) => { const a = new Set(dt.accepts?.[String(m.id)] ?? []); const t = dt.tags[String(m.id)]; if (t) a.add(t.type); return slots.filter((s) => a.has(s.type)); };

const STATE_FA: Record<BdtState, { t: string; c: string }> = {
  missing: { t: 'هنوز ثبت نشده', c: 'mut' },
  pending: { t: 'ثبت شده، در انتظار بررسی', c: 'g' },
  approved: { t: 'تأیید شده', c: 's' },
  needs_fix: { t: 'نیاز به اصلاح', c: 'r' },
  stale: { t: 'مربوط به اطلاعات هویتی قبلی', c: 'r' },
};

/** Under the media: the gold chip when tagged, else the small button (only for staff who may tag). */
export function DocTagUnder({ m, dt, onOpen }: { m: BbMessage; dt: BdtData | null | undefined; onOpen: (m: BbMessage) => void }) {
  if (!dt || !dt.linked || !isTaggableMessage(m)) return null;
  const tag = dt.tags[String(m.id)];
  if (tag) return <div className="bdt-under" data-testid={`bdt-under-${m.id}`}>
    <span className={`bdt-chip${tag.current ? '' : ' old'}`} data-testid="bdt-chip" title={tag.current ? undefined : 'فایل دیگری جای این مدرک ثبت شده است'}>
      <I n="check" />{tag.label}{tag.forCustomer ? <em className="for" title="این مدرک برای مشتری دیگری ثبت شده است">برای {tag.forCustomer.name ?? 'مشتری دیگر'} <bdi dir="ltr">#{fd(tag.forCustomer.id)}</bdi></em> : null}{tag.approved ? <em>تأیید شده</em> : !tag.current ? <em>جایگزین شده</em> : null}</span>
    {dt.canTag && !tag.approved ? <button type="button" className="bdt-lk" onClick={() => onOpen(m)} data-testid="bdt-change">تغییر</button> : null}
  </div>;
  if (!dt.canTag || !offered(dt, m).length) return null;
  return <div className="bdt-under"><button type="button" className="bdt-btn" onClick={() => onOpen(m)} data-testid={`bdt-btn-${m.id}`}><I n="doc" />ثبت به‌عنوان مدرک</button></div>;
}

/** Bottom sheet on phones, centred dialog on desktop. Step 1 pick → step 2 confirm a replacement (only if the slot already has a file). */
export function DocTagSheet({ m, chat, dt, onClose, toast }: { m: BbMessage; chat: BbChat; dt: BdtData; onClose: () => void; toast: (t: string) => void }) {
  const qc = useQueryClient();
  const tag = dt.tags[String(m.id)];
  const [pick, setPick] = useState<string | null>(tag?.type === OTHER_KEY ? null : tag?.type ?? null);
  const [oTitle, setOTitle] = useState('');
  const [oTouched, setOTouched] = useState(false);
  const isOther = pick === OTHER_KEY;
  const oErr = (() => { const t = oTitle.replace(/\s+/g, ' ').trim(); if (!t) return 'عنوان مدرک را بنویسید؛ مدرک «سایر» بدون عنوان ذخیره نمی‌شود.'; const n = [...t].length; if (n < 2 || n > 60) return 'عنوان مدرک باید بین ۲ تا ۶۰ نویسه باشد.'; if (/^(مدرک|مدارک)?(سایر|other|sayer)(مدرک|مدارک)?$/.test(t.replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[\u200c\s]+/g, '').toLowerCase())) return 'به‌جای «سایر» عنوان واقعی مدرک را بنویسید، مثلاً «عکس چک».'; return null; })();
  // t1171u «ثبت مدرک برای دیگران»: tab 1 = this customer (default), tab 2 = another existing customer (pick the customer, then the type)
  const tagFor = tag?.forCustomer ?? null;
  const [tab, setTab] = useState<'self' | 'other'>(tagFor ? 'other' : 'self');
  const [target, setTarget] = useState<BdtPicked | null>(tagFor ? { id: tagFor.id, name: tagFor.name ?? 'مشتری دیگر' } : null);
  const other = tab === 'other';
  const tq = useQuery<{ customer: { id: number; name: string }; slots: BdtSlot[] }>({ queryKey: ['bb-doc-tags-for', chat.id, target?.id], enabled: other && !!target, retry: false, staleTime: 5_000,
    queryFn: () => bbFetch('/bale-bot/chats/' + chat.id + '/doc-tags/for/' + target!.id) });
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  const url = m.file?.url ? bbUrl(m.file.url.replace(/^\/api/, '')) : null;
  const slotsNow = other ? (tq.data?.slots ?? []) : dt.slots;
  const opts = offered(dt, m, slotsNow);
  const slot = slotsNow.find((s) => s.type === pick) ?? null;
  // a message is filed for ONE customer; to file it for someone else its tag must be removed first (the server refuses otherwise)
  const tagHere = !!tag && (other ? !!tagFor && tagFor.id === target?.id : !tagFor);
  const tagElsewhere = !!tag && !tagHere;
  const same = tagHere && tag!.type === pick && tag!.current && !isOther;
  const showOpts = !tagElsewhere && (!other || (!!target && tq.isSuccess));
  const switchTab = (t: 'self' | 'other') => { setTab(t); setErrMsg(null); setPick(tag && (t === 'other' ? !!tagFor : !tagFor) && tag.type !== OTHER_KEY ? tag.type : null); };
  const replacing = !isOther && !!slot && !!slot.documentId && !same && !(slot.fromBale && slot.fromBale.messageId === m.id);
  const apply = (d: Partial<BdtData>) => qc.setQueryData(['bb-doc-tags', chat.id], (old: BdtData | null | undefined) => (old ? { ...old, ...d } : old));
  const save = async () => {
    if (!pick || busy) return; setBusy(true); setErrMsg(null);
    try {
      if (isOther && oErr) { setOTouched(true); setErrMsg(oErr); setBusy(false); return; }
      const forBody = other && target ? { forCustomerId: target.id } : {};
      const r = await bbFetch<{ slots: BdtSlot[]; tags: Record<string, BdtTag>; replaced: boolean } & Partial<BdtData>>(`/bale-bot/messages/${m.id}/doc-tag`, { body: isOther ? { type: OTHER_KEY, title: oTitle.trim(), ...forBody } : { type: pick, replace: replacing, ...forBody } });
      apply({ slots: r.slots, tags: r.tags, ...(r.otherDocs ? { otherDocs: r.otherDocs } : {}) }); void qc.invalidateQueries({ queryKey: ['bb-doc-tags', chat.id] }); void qc.invalidateQueries({ queryKey: ['bb-doc-tags-for', chat.id] });
      const what = isOther ? oTitle.trim() : slot?.label ?? 'مدرک';
      toast(other && target ? `${what} روی پرونده‌ی ${target.name} ثبت شد` : `${what} روی پرونده‌ی مشتری ثبت شد`); onClose();
    } catch (e) { setErrMsg(e instanceof BbError ? e.message : 'ثبت نشد. دوباره تلاش کنید.'); } finally { setBusy(false); }
  };
  const untag = async () => {
    if (!tag || busy) return; setBusy(true); setErrMsg(null);
    try {
      const r = await bbFetch<{ slots: BdtSlot[]; tags: Record<string, BdtTag> }>(`/bale-bot/doc-tags/${tag.tagId}/untag`, { body: {} });
      apply({ slots: r.slots, tags: r.tags }); toast('برچسب مدرک برداشته شد'); onClose();
    } catch (e) { setErrMsg(e instanceof BbError ? e.message : 'انجام نشد. دوباره تلاش کنید.'); } finally { setBusy(false); }
  };
  return <div className="mx cfx bdt-mx" data-bbdnd="" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="md cf bdt-md" role="dialog" aria-modal="true" aria-labelledby="bdt-t" data-testid="bdt-sheet">
      <div className="mh"><div className="t"><h2 id="bdt-t">این فایل کدام مدرک است؟</h2>{other ? <p>روی پرونده‌ی {target?.name ?? 'مشتری دیگری که انتخاب می‌کنید'} ذخیره می‌شود. مالک مشتری و تأیید پرونده عوض نمی‌شود.</p> : <p>روی پروفایل {chat.customer?.name ?? 'مشتری'} ذخیره می‌شود؛ در درخواست‌های تسهیلات بعدی دوباره خواسته نمی‌شود.</p>}</div>
        <button className="ib" type="button" onClick={onClose} aria-label="بستن"><I n="x" /></button></div>
      <div className="mb">
        <BdoTabs tab={tab} onTab={switchTab} disabled={busy} />
        <div className="bdt-pv">{url && m.kind === 'photo' ? <img src={url} alt="فایل مشتری" /> : <span className="bdt-pdf"><I n="doc" /><b>{m.file?.name ?? 'فایل'}</b></span>}</div>
        {other ? <div id="bdo-panel" role="tabpanel" aria-labelledby="bdo-tab-other" className="bdo-wiz">
          <BdoSteps step={target ? 2 : 1} />
          {target ? <BdoPicked target={target} toast={toast} locked={tagHere || tagElsewhere || busy} onChange={() => { setTarget(null); setPick(null); setErrMsg(null); }} />
            : <BdoTargetPicker chatId={chat.id} toast={toast} onPick={(t) => { setTarget(t); setPick(null); setErrMsg(null); }} />}
          {target && tq.isLoading ? <p className="bdt-hint" role="status">در حال گرفتن مدارک این مشتری…</p> : null}
          {target && tq.isError ? <p className="aerr" role="alert"><I n="alert" />به پرونده‌ی این مشتری دسترسی ندارید یا پیدا نشد.</p> : null}
        </div> : null}
        {replacing && other ? <p className="bdt-note" role="note" data-testid="bdt-replace-note"><I n="alert" />{other ? <><b>جایگزین مدرک فعلی می‌شود.</b>{' '}برای «{slot!.label}» {slot!.state === 'approved' ? 'قبلاً مدرکی تأییدشده ثبت شده است' : 'قبلاً فایلی ثبت شده است'}؛ فایل قبلی پاک نمی‌شود{slot!.state === 'approved' ? ' و تأیید آن دست نمی‌خورد' : ''}.</> : <>برای «{slot!.label}» قبلاً فایلی ثبت شده است. با «ثبت مدرک» این فایل جای آن را می‌گیرد. فایل قبلی پاک نمی‌شود.</>}</p> : null}
        {tagElsewhere ? <p className="bdt-note" role="note" data-testid="bdo-elsewhere"><I n="alert" />{tagFor ? `این فایل قبلاً برای «${tagFor.name ?? 'مشتری دیگر'}» ثبت شده است. اگر باید برای کس دیگری باشد، اول «برداشتن برچسب» را بزنید.` : 'این فایل قبلاً برای خود مشتریِ این گفتگو ثبت شده است. اگر باید برای کس دیگری باشد، اول «برداشتن برچسب» را بزنید.'}</p> : null}
        {showOpts ? [{ h: 'مدارک هویتی', l: opts.filter((s) => s.identity) }, { h: 'سایر مدارک', l: opts.filter((s) => !s.identity) }].filter((g) => g.l.length).map((g) => <div key={g.h} className="bdt-grp">
          <h4>{g.h}</h4>
          <ul className="bdt-opts" role="radiogroup" aria-label={g.h}>
          {g.l.map((s) => {
            const locked = false; // t1054u: an approved document can be replaced (new version)
            const mine = !!s.fromBale && s.fromBale.messageId === m.id;
            // Armita review: no «هنوز ثبت نشده» chip; a chip only for docs already on file (or this very file)
            // Armita review: no «هنوز ثبت نشده» chip on the own-customer tab; a chip only for docs already on file (or this very file)
            // Armita r2 (t1171): step 2 of «ثبت مدرک برای دیگران» shows the TARGET customer's state for every type, «ثبت نشده» included
            const st: { t: string; c: string } | null = mine ? { t: 'همین فایل', c: 'g' } : s.state === 'missing' ? (other ? { t: 'ثبت نشده', c: 'mut' } : null) : s.state === 'pending' ? { t: 'ثبت شده', c: 'g' } : STATE_FA[s.state];
            return <li key={s.type}><button type="button" role="radio" aria-checked={pick === s.type} disabled={locked || busy} className={`bdt-opt${pick === s.type ? ' on' : ''}${locked ? ' lock' : ''}`}
              onClick={() => { setPick(s.type); setErrMsg(null); }} data-testid={`bdt-opt-${s.type}`}>
              <span className="rd" aria-hidden="true" /><span className="nm">{s.label}</span>
              {st ? <span className={`chip ${st.c}`}>{locked ? <I n="lock" /> : null}{st.t}</span> : locked ? <span className="chip mut"><I n="lock" /></span> : null}</button></li>;
          })}
          </ul></div>) : null}
        {showOpts ? <div className="bdt-grp" data-testid="bdt-other-grp">
          <ul className="bdt-opts" role="radiogroup" aria-label="سایر">
            <li><button type="button" role="radio" aria-checked={isOther} disabled={busy} className={`bdt-opt${isOther ? ' on' : ''}`} onClick={() => { setPick(OTHER_KEY); setErrMsg(null); }} data-testid="bdt-opt-other">
              <span className="rd" aria-hidden="true" /><span className="nm">سایر</span><span className="chip mut">عنوان دلخواه</span></button></li>
          </ul>
          {isOther ? <div className="bdt-other-t" data-testid="bdt-other-title-box">
            <label htmlFor="bdt-other-title">عنوان مدرک <em>الزامی</em></label>
            <input id="bdt-other-title" value={oTitle} maxLength={80} autoFocus placeholder="مثلاً: عکس کارت بانکی، عکس چک، عکس سفته" onChange={(e) => { setOTitle(e.target.value); setErrMsg(null); }} onBlur={() => setOTouched(true)} aria-invalid={oTouched && !!oErr} data-testid="bdt-other-title" />
            <small className={oTouched && oErr ? 'bad' : ''}>{oTouched && oErr ? oErr : 'همین عنوان به‌جای «سایر» نمایش داده می‌شود. هر مشتری می‌تواند چند مدرک سایر با عنوان‌های مختلف داشته باشد.'}</small>
          </div> : <p className="m bdt-other-h">مدرکی که در فهرست نیست ولی ارزش نگه‌داری دارد؟ «سایر» را بزنید و عنوانش را بنویسید.</p>}
        </div> : null}
        {replacing && !other ? <p className="bdt-note" role="note" data-testid="bdt-replace-note"><I n="alert" />{other ? <><b>جایگزین مدرک فعلی می‌شود.</b>{' '}برای «{slot!.label}» {slot!.state === 'approved' ? 'قبلاً مدرکی تأییدشده ثبت شده است' : 'قبلاً فایلی ثبت شده است'}؛ فایل قبلی پاک نمی‌شود{slot!.state === 'approved' ? ' و تأیید آن دست نمی‌خورد' : ''}.</> : <>برای «{slot!.label}» قبلاً فایلی ثبت شده است. با «ثبت مدرک» این فایل جای آن را می‌گیرد. فایل قبلی پاک نمی‌شود.</>}</p> : null}
        {errMsg ? <p className="aerr" role="alert"><I n="alert" />{errMsg}</p> : null}
      </div>
      <div className="mf">
        <button type="button" className="btn pri" disabled={!pick || busy || same || tagElsewhere || (other && !target) || (isOther && !!oErr && oTouched)} onClick={() => void save()} data-testid="bdt-save">{busy ? '…' : replacing ? 'جایگزین کن و ثبت مدرک' : 'ثبت مدرک'}</button>
        {tag && tag.canUntag ? <button type="button" className="btn gh" disabled={busy} onClick={() => void untag()} data-testid="bdt-untag"><I n="x" />برداشتن برچسب</button> : null}
        <button type="button" className="btn lk" onClick={onClose}>انصراف</button>
      </div>
    </div></div>;
}

const PANEL_FA: Record<BdtState, string> = { missing: 'ثبت نشده', pending: 'ثبت شده', approved: 'تأیید شده', needs_fix: 'نیاز به اصلاح', stale: 'قدیمی؛ دوباره لازم است' };
const RET_TIP = 'عودت برای اصلاح؛ ربات بله دفعه‌ی بعد همین مدرک را از مشتری می‌خواهد';
const done = (s: BdtSlot) => (s.state === 'pending' || s.state === 'approved') && !s.returned; // Armita r2: returned ≠ complete
function SlotRow({ s, onJump, chatId, canReturn }: { s: BdtSlot; onJump: (id: number) => void; chatId?: number | null; canReturn?: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false); const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    if (!chatId || busy) return; setBusy(true); setErr(null);
    try {
      const r = await bbFetch<Partial<BdtData>>(`/bale-bot/chats/${chatId}/customer-docs/${s.type}/return`, { body: { reason: reason.trim() || null } });
      qc.setQueryData(['bb-doc-tags', chatId], (old: BdtData | null | undefined) => (old ? { ...old, ...r } : old));
      setOpen(false); setReason('');
    } catch (e) { setErr(e instanceof BbError ? e.message : 'ثبت نشد.'); } finally { setBusy(false); }
  };
  const onFile = done(s) || s.state === 'needs_fix' || s.state === 'stale';
  return <li className={`st-${s.returned ? 'needs_fix' : s.state}`} data-testid={`bdt-slot-${s.type}`}>
  <span className="ic" aria-hidden="true"><I n={s.returned ? 'alert' : done(s) ? 'check' : s.state === 'missing' ? 'doc' : 'alert'} /></span>
  <span className="tx"><b>{s.label}</b><small>{PANEL_FA[s.state]}{s.fromBale ? '، از گفتگوی بله' : ''}</small>
    {s.returned ? <small className="bdt-ret bdt-retchip" data-testid={`bdt-returned-${s.type}`} title={RET_TIP} tabIndex={0} aria-label={`${s.returned.reason ? `عودت برای اصلاح: ${s.returned.reason}. ` : "عودت برای اصلاح. "}${RET_TIP}`}>{s.returned.reason || "عودت برای اصلاح"}</small> : null}
    {canReturn && chatId && onFile && !s.returned && !open ? <button type="button" className="bdt-lk bdt-retbtn" onClick={() => setOpen(true)} data-testid={`bdt-return-${s.type}`}>عودت برای اصلاح</button> : null}
  </span>
  {s.fromBale ? <button type="button" className="bdt-lk" onClick={() => onJump(s.fromBale!.messageId)}>دیدن پیام</button> : null}
  {open ? <span className="bdt-retform full" data-testid={`bdt-return-form-${s.type}`}>
    <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="دلیل عودت (الزامی)" aria-label="دلیل عودت" required data-testid={`input-bdt-return-${s.type}`} />
    <button type="button" className="bdt-lk bdt-retok" disabled={busy || !reason.trim()} onClick={() => void submit()} data-testid={`button-bdt-return-confirm-${s.type}`}>ثبت عودت</button>
    <button type="button" className="bdt-lk bdt-retcancel" onClick={() => setOpen(false)}>انصراف</button>
    {err ? <small className="bdt-ret">{err}</small> : null}
  </span> : null}
</li>;
}
/** «مدارک مشتری»: the five identity slots (with progress) and every other catalog document already on the customer's profile. */
export function DocPanel({ dt, onJump, compact, chatId }: { dt: BdtData; onJump: (messageId: number) => void; compact?: boolean; chatId?: number | null }) {
  if (!dt.linked || !dt.canView) return null;
  const idn = dt.slots.filter((s) => s.identity), other = dt.slots.filter((s) => !s.identity);
  const n = idn.filter(done).length, otherOn = other.filter((s) => s.state !== 'missing' && !s.returned), otherMissing = other.length - otherOn.length;
  return <div className={`sec bdt-panel${compact ? ' cmp' : ''}`} data-testid="bdt-panel">
    <h3>مدارک هویتی مشتری <span className="bdt-cnt">{fa(n)} از {fa(idn.length)}</span></h3>
    <div className="bar bdt-bar" aria-hidden="true"><i style={{ width: `${(n / Math.max(1, idn.length)) * 100}%` }} /></div>
    <ul className="bdt-slots">{idn.map((s) => <SlotRow key={s.type} s={s} onJump={onJump} chatId={chatId} canReturn={dt.canTag} />)}</ul>
    <h3 className="bdt-h2">سایر مدارک <span className="bdt-cnt">{fa(otherOn.length)} ثبت شده</span></h3>
    {otherOn.length ? <ul className="bdt-slots">{otherOn.map((s) => <SlotRow key={s.type} s={s} onJump={onJump} chatId={chatId} canReturn={dt.canTag} />)}</ul> : null}
    {dt.otherDocs?.length ? <><h3 className="bdt-h2" data-testid="bdt-other-docs-h">مدارک دیگر (سایر) <span className="bdt-cnt">{fa(dt.otherDocs.length)} ثبت شده</span></h3>
      <ul className="bdt-slots">{dt.otherDocs.map((o) => <li key={o.id} className="st-pending" data-testid={`bdt-other-doc-${o.id}`}><span className="ic" aria-hidden="true"><I n="check" /></span><span className="tx"><b>{o.title}</b><small>ثبت شده{o.fromBale ? '، از گفتگوی بله' : ''}</small></span></li>)}</ul></> : null}
    {otherMissing ? <p className="m">{fa(otherMissing)} نوع مدرک دیگر در «تعریف مدارک» هنوز برای این مشتری ثبت نشده است.</p> : null}
    {dt.canTag && n < idn.length ? <p className="m">زیر عکس یا فایلی که مشتری فرستاده «ثبت به‌عنوان مدرک» را بزنید.</p> : null}
  </div>;
}

/** Phones and narrow screens (customer pane hidden): one line above the thread that opens the panel. */
export function DocStrip({ dt, onOpen }: { dt: BdtData; onOpen: () => void }) {
  if (!dt.linked || !dt.canView) return null;
  const idn = dt.slots.filter((s) => s.identity); const n = idn.filter(done).length;
  const other = dt.slots.filter((s) => !s.identity && s.state !== 'missing' && !s.returned).length;
  return <button type="button" className={`bdt-strip${n === idn.length ? ' full' : ''}`} onClick={onOpen} data-testid="bdt-strip">
    <I n="doc" /><span>مدارک مشتری</span><b>هویتی {fa(n)} از {fa(idn.length)}{other ? `، سایر ${fa(other)}` : ''}</b><I n="chev" /></button>;
}

export function DocPanelSheet({ dt, onClose, onJump, chatId }: { dt: BdtData; onClose: () => void; onJump: (id: number) => void; chatId?: number | null }) {
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return <div className="mx cfx bdt-mx" data-bbdnd="" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="md cf bdt-md" role="dialog" aria-modal="true" aria-label="مدارک مشتری" data-testid="bdt-panel-sheet">
      <div className="mb"><DocPanel dt={dt} onJump={(id) => { onClose(); onJump(id); }} chatId={chatId} /></div>
      <div className="mf"><button type="button" className="btn gh" onClick={onClose}>بستن</button></div>
    </div></div>;
}

export function jumpToMessage(id: number) {
  const el = document.getElementById(`bbm-${id}`); if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('bdt-flash'); setTimeout(() => el.classList.remove('bdt-flash'), 1600);
}
