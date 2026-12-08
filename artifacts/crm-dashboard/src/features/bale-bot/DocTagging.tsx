/* t1049/t1051/t1052 «ثبت به‌عنوان مدرک» (flag.bale_doc_tagging_v1, OFF by default → GET 404 → null → nothing renders, nothing else polls).
   Under a photo / file the customer sent: a small button opens a sheet with every active «تعریف مدارک» type whose input kind takes
   this media (images → image / image+file; other files → file / image+file within the admin's extensions). The operator picks one
   and the file is stored on the customer's profile, so later facility requests find it on file. Tagged media show a gold chip.
   Approved documents are never replaced from here. */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { bbFetch, BbError, bbUrl, fa, type BbChat, type BbMessage } from './api';
import { I } from './ui';

export type BdtState = 'missing' | 'pending' | 'approved' | 'needs_fix' | 'stale';
export type BdtSlot = { type: string; label: string; kind: string; allowedExts: string[]; identity: boolean; state: BdtState; documentId: number | null; at: string | null; fromBale: { tagId: number; messageId: number; chatRow: number } | null; replaceable: boolean };
export type BdtTag = { tagId: number; type: string; label: string; current: boolean; approved: boolean; canUntag: boolean };
export type BdtData = { enabled: true; linked: boolean; customerId: number | null; canTag: boolean; canView: boolean; slots: BdtSlot[]; tags: Record<string, BdtTag>; accepts: Record<string, string[]> };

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
const offered = (dt: BdtData, m: BbMessage) => { const a = new Set(dt.accepts?.[String(m.id)] ?? []); const t = dt.tags[String(m.id)]; if (t) a.add(t.type); return dt.slots.filter((s) => a.has(s.type)); };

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
      <I n="check" />{tag.label}{tag.approved ? <em>تأیید شده</em> : !tag.current ? <em>جایگزین شده</em> : null}</span>
    {dt.canTag && !tag.approved ? <button type="button" className="bdt-lk" onClick={() => onOpen(m)} data-testid="bdt-change">تغییر</button> : null}
  </div>;
  if (!dt.canTag || !offered(dt, m).length) return null;
  return <div className="bdt-under"><button type="button" className="bdt-btn" onClick={() => onOpen(m)} data-testid={`bdt-btn-${m.id}`}><I n="doc" />ثبت به‌عنوان مدرک</button></div>;
}

/** Bottom sheet on phones, centred dialog on desktop. Step 1 pick → step 2 confirm a replacement (only if the slot already has a file). */
export function DocTagSheet({ m, chat, dt, onClose, toast }: { m: BbMessage; chat: BbChat; dt: BdtData; onClose: () => void; toast: (t: string) => void }) {
  const qc = useQueryClient();
  const tag = dt.tags[String(m.id)];
  const [pick, setPick] = useState<string | null>(tag?.type ?? null);
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  const url = m.file?.url ? bbUrl(m.file.url.replace(/^\/api/, '')) : null;
  const opts = offered(dt, m);
  const slot = dt.slots.find((s) => s.type === pick) ?? null;
  const same = !!tag && tag.type === pick && tag.current;
  const replacing = !!slot && !!slot.documentId && !same && !(slot.fromBale && slot.fromBale.messageId === m.id);
  const apply = (d: Partial<BdtData>) => qc.setQueryData(['bb-doc-tags', chat.id], (old: BdtData | null | undefined) => (old ? { ...old, ...d } : old));
  const save = async () => {
    if (!pick || busy) return; setBusy(true); setErrMsg(null);
    try {
      const r = await bbFetch<{ slots: BdtSlot[]; tags: Record<string, BdtTag>; replaced: boolean }>(`/bale-bot/messages/${m.id}/doc-tag`, { body: { type: pick, replace: replacing } });
      apply({ slots: r.slots, tags: r.tags }); void qc.invalidateQueries({ queryKey: ['bb-doc-tags', chat.id] });
      toast(`${slot?.label ?? 'مدرک'} روی پرونده‌ی مشتری ثبت شد`); onClose();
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
      <div className="mh"><div className="t"><h2 id="bdt-t">این فایل کدام مدرک است؟</h2><p>روی پروفایل {chat.customer?.name ?? 'مشتری'} ذخیره می‌شود؛ در درخواست‌های تسهیلات بعدی دوباره خواسته نمی‌شود.</p></div>
        <button className="ib" type="button" onClick={onClose} aria-label="بستن"><I n="x" /></button></div>
      <div className="mb">
        <div className="bdt-pv">{url && m.kind === 'photo' ? <img src={url} alt="فایل مشتری" /> : <span className="bdt-pdf"><I n="doc" /><b>{m.file?.name ?? 'فایل'}</b></span>}</div>
        {[{ h: 'مدارک هویتی', l: opts.filter((s) => s.identity) }, { h: 'سایر مدارک', l: opts.filter((s) => !s.identity) }].filter((g) => g.l.length).map((g) => <div key={g.h} className="bdt-grp">
          <h4>{g.h}</h4>
          <ul className="bdt-opts" role="radiogroup" aria-label={g.h}>
          {g.l.map((s) => {
            const locked = s.state === 'approved' && !(tag && tag.type === s.type);
            const mine = !!s.fromBale && s.fromBale.messageId === m.id;
            const st = mine ? { t: 'همین فایل', c: 'g' } : STATE_FA[s.state];
            return <li key={s.type}><button type="button" role="radio" aria-checked={pick === s.type} disabled={locked || busy} className={`bdt-opt${pick === s.type ? ' on' : ''}${locked ? ' lock' : ''}`}
              onClick={() => { setPick(s.type); setErrMsg(null); }} data-testid={`bdt-opt-${s.type}`}>
              <span className="rd" aria-hidden="true" /><span className="nm">{s.label}</span>
              <span className={`chip ${st.c}`}>{locked ? <I n="lock" /> : null}{st.t}</span></button></li>;
          })}
          </ul></div>)}
        {replacing ? <p className="bdt-note" role="note" data-testid="bdt-replace-note"><I n="alert" />برای «{slot!.label}» قبلاً فایلی ثبت شده است. با «ثبت مدرک» این فایل جای آن را می‌گیرد. فایل قبلی پاک نمی‌شود.</p> : null}
        {opts.some((s) => s.state === 'approved') ? <p className="bdt-hint">مدرکِ تأییدشده از این‌جا عوض نمی‌شود.</p> : null}
        {errMsg ? <p className="aerr" role="alert"><I n="alert" />{errMsg}</p> : null}
      </div>
      <div className="mf">
        <button type="button" className="btn pri" disabled={!pick || busy || same} onClick={() => void save()} data-testid="bdt-save">{busy ? '…' : replacing ? 'جایگزین کن و ثبت مدرک' : 'ثبت مدرک'}</button>
        {tag && tag.canUntag ? <button type="button" className="btn gh" disabled={busy} onClick={() => void untag()} data-testid="bdt-untag"><I n="x" />برداشتن برچسب</button> : null}
        <button type="button" className="btn lk" onClick={onClose}>انصراف</button>
      </div>
    </div></div>;
}

const PANEL_FA: Record<BdtState, string> = { missing: 'ثبت نشده', pending: 'ثبت شده', approved: 'تأیید شده', needs_fix: 'نیاز به اصلاح', stale: 'قدیمی؛ دوباره لازم است' };
const done = (s: BdtSlot) => s.state === 'pending' || s.state === 'approved';
const SlotRow = ({ s, onJump }: { s: BdtSlot; onJump: (id: number) => void }) => <li className={`st-${s.state}`} data-testid={`bdt-slot-${s.type}`}>
  <span className="ic" aria-hidden="true"><I n={done(s) ? 'check' : s.state === 'missing' ? 'doc' : 'alert'} /></span>
  <span className="tx"><b>{s.label}</b><small>{PANEL_FA[s.state]}{s.fromBale ? '، از گفتگوی بله' : ''}</small></span>
  {s.fromBale ? <button type="button" className="bdt-lk" onClick={() => onJump(s.fromBale!.messageId)}>دیدن پیام</button> : null}
</li>;
/** «مدارک مشتری»: the five identity slots (with progress) and every other catalog document already on the customer's profile. */
export function DocPanel({ dt, onJump, compact }: { dt: BdtData; onJump: (messageId: number) => void; compact?: boolean }) {
  if (!dt.linked || !dt.canView) return null;
  const idn = dt.slots.filter((s) => s.identity), other = dt.slots.filter((s) => !s.identity);
  const n = idn.filter(done).length, otherOn = other.filter((s) => s.state !== 'missing'), otherMissing = other.length - otherOn.length;
  return <div className={`sec bdt-panel${compact ? ' cmp' : ''}`} data-testid="bdt-panel">
    <h3>مدارک هویتی مشتری <span className="bdt-cnt">{fa(n)} از {fa(idn.length)}</span></h3>
    <div className="bar bdt-bar" aria-hidden="true"><i style={{ width: `${(n / Math.max(1, idn.length)) * 100}%` }} /></div>
    <ul className="bdt-slots">{idn.map((s) => <SlotRow key={s.type} s={s} onJump={onJump} />)}</ul>
    <h3 className="bdt-h2">سایر مدارک <span className="bdt-cnt">{fa(otherOn.length)} ثبت شده</span></h3>
    {otherOn.length ? <ul className="bdt-slots">{otherOn.map((s) => <SlotRow key={s.type} s={s} onJump={onJump} />)}</ul> : null}
    {otherMissing ? <p className="m">{fa(otherMissing)} نوع مدرک دیگر در «تعریف مدارک» هنوز برای این مشتری ثبت نشده است.</p> : null}
    {dt.canTag && n < idn.length ? <p className="m">زیر عکس یا فایلی که مشتری فرستاده «ثبت به‌عنوان مدرک» را بزنید.</p> : null}
  </div>;
}

/** Phones and narrow screens (customer pane hidden): one line above the thread that opens the panel. */
export function DocStrip({ dt, onOpen }: { dt: BdtData; onOpen: () => void }) {
  if (!dt.linked || !dt.canView) return null;
  const idn = dt.slots.filter((s) => s.identity); const n = idn.filter(done).length;
  const other = dt.slots.filter((s) => !s.identity && s.state !== 'missing').length;
  return <button type="button" className={`bdt-strip${n === idn.length ? ' full' : ''}`} onClick={onOpen} data-testid="bdt-strip">
    <I n="doc" /><span>مدارک مشتری</span><b>هویتی {fa(n)} از {fa(idn.length)}{other ? `، سایر ${fa(other)}` : ''}</b><I n="chev" /></button>;
}

export function DocPanelSheet({ dt, onClose, onJump }: { dt: BdtData; onClose: () => void; onJump: (id: number) => void }) {
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return <div className="mx cfx bdt-mx" data-bbdnd="" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="md cf bdt-md" role="dialog" aria-modal="true" aria-label="مدارک مشتری" data-testid="bdt-panel-sheet">
      <div className="mb"><DocPanel dt={dt} onJump={(id) => { onClose(); onJump(id); }} /></div>
      <div className="mf"><button type="button" className="btn gh" onClick={onClose}>بستن</button></div>
    </div></div>;
}

export function jumpToMessage(id: number) {
  const el = document.getElementById(`bbm-${id}`); if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('bdt-flash'); setTimeout(() => el.classList.remove('bdt-flash'), 1600);
}
