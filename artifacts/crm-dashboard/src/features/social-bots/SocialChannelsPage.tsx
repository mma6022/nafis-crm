/* t1154 «انتشار در کانال‌ها» (flag.social_channels_v1). An expert pastes a ready text, ticks channels across messengers, picks a footer built
   from variables and confirms; our bots post to every ticked channel at once. Nothing is posted without the last-step confirm. */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Megaphone, Plus, RefreshCw, Trash2, Wand2 } from 'lucide-react';
import { CheckBox, Radio, Wizard, useShToast } from '@/features/social-hub/ui';
import { errText, fa, faDateTime, PlatformDot, POST_STATUS, sbApi, TARGET_ERR, useSbMe, type SbChannel, type SbFooter, type SbGrantRow, type SbPost, type SbPreview, type SbVar } from './api';
import '@/features/social-hub/social-hub.css';
import { Ltr, LtrLines } from './ltr';
import './social-bots.css';

type Tab = 'posts' | 'channels' | 'vars' | 'access';
export default function SocialChannelsPage() {
  const me = useSbMe(); const { toast, node } = useShToast();
  const [tab, setTab] = useState<Tab>(() => (new URLSearchParams(window.location.search).get('tab') as Tab) || 'posts');
  useEffect(() => { // r2 (Armita 9): pad the page bottom by the fixed bottom dock's height
    const upd = () => { const dock = [...document.querySelectorAll<HTMLElement>('nav, .gl-tabs, .app-sidebar, [class*=dock]')].find((n) => { const cs = getComputedStyle(n); const b = n.getBoundingClientRect(); return cs.position === 'fixed' && cs.display !== 'none' && b.height > 30 && b.width > innerWidth * 0.4 && b.bottom > innerHeight - 60 && b.top > innerHeight * 0.5; });
      document.documentElement.style.setProperty('--sbc-dock', dock ? Math.ceil(innerHeight - dock.getBoundingClientRect().top) + 'px' : '0px'); };
    upd(); window.addEventListener('resize', upd); const t = window.setTimeout(upd, 800);
    return () => { window.removeEventListener('resize', upd); window.clearTimeout(t); document.documentElement.style.removeProperty('--sbc-dock'); };
  }, []);
  if (me.isLoading) return null;
  const m = me.data;
  if (!m?.enabled || !m.channels || !(m.canPost || m.canVars || m.isSuper)) return <div className="sh sh-page" dir="rtl"><p className="sh-sub">این بخش در دسترس نیست.</p></div>;
  const tabs: Array<[Tab, string]> = [['posts', 'انتشارها'], ['channels', 'کانال‌ها'], ['vars', 'متغیرها و پانویس‌ها'], ...(m.isSuper ? [['access', 'دسترسی‌ها'] as [Tab, string]] : [])];
  return <div className="sh sh-page" dir="rtl" data-testid="sbc-page">
    <div className="sh-tabs sbc-tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={'sh-tab' + (tab === k ? ' on' : '')} onClick={() => setTab(k)} data-testid={'sbc-tab-' + k}>{l}</button>)}</div>
    <div role="tabpanel" style={{ marginTop: 20 }}>
      {tab === 'posts' ? <PostsTab canPost={!!m.canPost} toast={toast} /> : tab === 'channels' ? <ChannelsTab isSuper={!!m.isSuper} toast={toast} /> : tab === 'vars' ? <VarsTab toast={toast} /> : <AccessTab toast={toast} />}
    </div>{node}
  </div>;
}

function PostsTab({ canPost, toast }: { canPost: boolean; toast: (t: string) => void }) {
  const q = useQuery<{ posts: SbPost[] }>({ queryKey: ['sbc-posts'], queryFn: () => sbApi('/posts'), retry: false, enabled: canPost, refetchInterval: 5000 });
  const [wiz, setWiz] = useState(false);
  const retry = async (pid: number, tid: number) => { try { await sbApi('/posts/' + pid + '/targets/' + tid + '/retry', 'POST'); await q.refetch(); toast('دوباره در صف انتشار است.'); } catch (e) { toast(errText(e)); } };
  if (!canPost) return <p className="sh-sub">برای انتشار در کانال‌ها از مدیر سیستم دسترسی بگیرید.</p>;
  return <>
    <div className="sh-sech"><div className="sh-sub">یک متن، هم‌زمان در کانال‌های بله، تلگرام، روبیکا و ایتا</div><span className="sh-sp" />
      <button type="button" className="sh-btn pri sm" onClick={() => setWiz(true)} data-testid="sbc-new"><Megaphone aria-hidden="true" />انتشار تازه</button></div>
    {!q.data ? <p className="sh-sub">در حال دریافت…</p> : !q.data.posts.length ? <div className="sh-empty sh-sub">هنوز چیزی منتشر نشده است.</div>
      : <div className="sb-tbl">{q.data.posts.map((p) => { const [st, cls] = POST_STATUS[p.status]; return <article key={p.id} className="sb-post" data-testid={'sbc-post-' + p.id}>
        <div className="sh-row" style={{ gap: 8 }}><span className={'sh-chip ' + cls}>{st}</span><span className="sh-sub">{faDateTime(p.createdAt)}{p.by ? ' · ' + p.by : ''}</span></div>
        <div className="b"><LtrLines text={p.body} /></div>
        <div className="sb-tg">{p.targets.map((t) => <span key={t.id} className={'x ' + t.status} title={t.errorCode ? (TARGET_ERR[t.errorCode] ?? t.errorCode) : undefined}><PlatformDot p={t.platform} size={16} />{t.title}{t.status === 'failed' ? ' · ' + (TARGET_ERR[t.errorCode ?? ''] ?? 'ناموفق') : t.status === 'queued' ? ' · در صف' : ''}
          {t.status === 'failed' && canPost ? <button type="button" className="sb-retry" onClick={() => void retry(p.id, t.id)} data-testid={'sbc-retry-' + t.id}><RefreshCw aria-hidden="true" />انتشار دوباره در {t.platformLabel}</button> : null}</span>)}</div>
      </article>; })}</div>}
    {wiz ? <ComposeWizard onClose={() => setWiz(false)} onDone={(n) => { setWiz(false); void q.refetch(); toast('در ' + fa(n) + ' کانال در صف انتشار است.'); }} /> : null}
  </>;
}

/** Variable picker: inserts {{key}} at the caret so nobody types a bot id by hand. */
function VarPicker({ vars, onPick }: { vars: SbVar[]; onPick: (key: string) => void }) {
  return <div className="sh-stack" style={{ gap: 6 }}><span className="sh-lbl">متغیرها (برای افزودن بزنید)</span>
    <div className="sb-vars">{vars.map((v) => <button key={v.key} type="button" className="sb-var" onClick={() => onPick(v.key)} title={v.value || 'هنوز مقدار ندارد'} data-testid={'sbc-var-' + v.key}>{v.label}{!v.value ? <small>(خالی)</small> : null}</button>)}</div></div>;
}
function insertAt(el: HTMLTextAreaElement | null, text: string, set: (s: string) => void, cur: string) {
  const tok = '{{' + text + '}}';
  if (!el) { set(cur + tok); return; }
  const a = el.selectionStart ?? cur.length, b = el.selectionEnd ?? cur.length; const n = cur.slice(0, a) + tok + cur.slice(b); set(n);
  requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + tok.length, a + tok.length); });
}

export function ComposeWizard({ onClose, onDone, initial }: { onClose: () => void; onDone: (n: number) => void; initial?: { step?: number; text?: string; ids?: number[]; footer?: number | null } }) {
  const ch = useQuery<{ channels: SbChannel[] }>({ queryKey: ['sbc-channels'], queryFn: () => sbApi('/channels'), retry: false });
  const vq = useQuery<{ vars: SbVar[]; footers: SbFooter[] }>({ queryKey: ['sbc-vars'], queryFn: () => sbApi('/vars'), retry: false });
  const [step, setStep] = useState(initial?.step ?? 0); const [text, setText] = useState(initial?.text ?? '');
  const [ids, setIds] = useState<number[]>(initial?.ids ?? []); const [footer, setFooter] = useState<number | null>(initial?.footer ?? null);
  const [pv, setPv] = useState<SbPreview | null>(null); const [sure, setSure] = useState(false); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const channels = ch.data?.channels ?? []; const vars = vq.data?.vars ?? []; const footers = vq.data?.footers ?? [];
  const groups = useMemo(() => { const g = new Map<string, SbChannel[]>(); for (const c of channels) g.set(c.platformLabel, [...(g.get(c.platformLabel) ?? []), c]); return [...g.entries()]; }, [channels]);
  const loadPreview = async () => { setBusy(true); setErr(''); try { setPv(await sbApi<SbPreview>('/posts/preview', 'POST', { text, footerId: footer, channelIds: ids })); setStep(3); } catch (e) { setErr(errText(e)); } finally { setBusy(false); } };
  const send = async () => { setBusy(true); setErr(''); try { await sbApi('/posts', 'POST', { text, footerId: footer, channelIds: ids, confirm: true }); onDone(ids.length); } catch (e) { setErr(errText(e)); } finally { setBusy(false); } };
  const steps = ['متن', 'کانال‌ها', 'پانویس', 'پیش‌نمایش', 'تأیید'];
  const back = <><button type="button" className="sh-btn ghost" onClick={() => (step ? setStep(step - 1) : onClose())}>{step ? '→ قبلی' : 'انصراف'}</button><span className="sh-sp" /></>;
  const foot = step === 0 ? <>{back}<button type="button" className="sh-btn pri" disabled={!text.trim()} onClick={() => setStep(1)} data-testid="sbc-next">ادامه ←</button></>
    : step === 1 ? <>{back}<button type="button" className="sh-btn pri" disabled={!ids.length} onClick={() => setStep(2)} data-testid="sbc-next">ادامه ({fa(ids.length)} کانال) ←</button></>
    : step === 2 ? <>{back}<button type="button" className="sh-btn pri" disabled={busy} onClick={() => void loadPreview()} data-testid="sbc-next">پیش‌نمایش ←</button></>
    : step === 3 ? <>{back}<button type="button" className="sh-btn pri" disabled={!pv?.ok} onClick={() => setStep(4)} data-testid="sbc-next">ادامه ←</button></>
    : <>{back}<button type="button" className="sh-btn pri" disabled={!sure || busy} onClick={() => void send()} data-testid="sbc-send"><Megaphone aria-hidden="true" />انتشار در {fa(ids.length)} کانال</button></>;
  return <Wizard title="انتشار تازه" steps={steps} cur={step} onClose={onClose} testId="sbc-wz" foot={foot}>
    {step === 0 ? <div className="sh-stack">
      <label className="sh-frow"><span className="sh-lbl">متن آماده</span><TokenArea taRef={ta} value={text} onChange={setText} vars={vars} placeholder="متن اطلاعیه یا تبلیغ را اینجا بچسبانید" testId="sbc-text" /></label>
      <span className="sh-sub">{fa([...text].length)} نویسه · پانویس در گام سوم اضافه می‌شود</span>
      <VarPicker vars={vars} onPick={(k) => insertAt(ta.current, k, setText, text)} /></div>
    : step === 1 ? <div className="sh-stack">
      {!channels.length ? <p className="sh-sub">هنوز کانالی ثبت نشده است؛ مدیر سیستم از زبانهٔ «کانال‌ها» اضافه می‌کند.</p> : null}
      <div className="sh-row" style={{ gap: 8 }}><button type="button" className="sh-btn ghost sm" onClick={() => setIds(channels.filter((c) => c.ready).map((c) => c.id))}>همهٔ کانال‌های آماده</button><button type="button" className="sh-btn ghost sm" onClick={() => setIds([])}>هیچ‌کدام</button></div>
      {groups.map(([label, list]) => <div key={label} className="sh-stack" style={{ gap: 6 }}><span className="sh-lbl">{label}</span><div className="sb-chlist">
        {list.map((c) => { const on = ids.includes(c.id); return <button key={c.id} type="button" role="checkbox" aria-checked={on} disabled={!c.ready} className={'sb-chrow' + (on ? ' on' : '')} onClick={() => setIds(on ? ids.filter((x) => x !== c.id) : [...ids, c.id])} data-testid={'sbc-ch-' + c.id}>
          <PlatformDot p={c.platform} /><span className="t"><b>{c.title}</b><bdi dir="ltr">{c.chatRef}</bdi></span>{c.ready ? (c.status === 'err' ? <span className="sh-chip amber">ربات مدیر کانال نیست</span> : on ? <span className="sh-chip ok">انتخاب شد</span> : null) : <span className="sh-chip">ربات وصل نیست</span>}</button>; })}</div></div>)}</div>
    : step === 2 ? <div className="sh-stack" role="radiogroup" aria-label="پانویس">
      <Radio on={footer === null} title="بدون پانویس" onClick={() => setFooter(null)} testId="sbc-footer-none" />
      {footers.map((f) => <Radio key={f.id} on={footer === f.id} title={f.title} sub={<Ltr text={f.body.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (_m, k: string) => vars.find((v) => v.key === k)?.value || '«' + (vars.find((v) => v.key === k)?.label ?? k) + '»')} />} onClick={() => setFooter(f.id)} testId={'sbc-footer-' + f.id} />)}
      {err ? <p className="sh-err" role="alert">{err}</p> : null}</div>
    : step === 3 ? <div className="sh-stack">
      {pv ? <><div className="sb-prev" data-testid="sbc-preview"><LtrLines text={pv.display ?? pv.text} /></div><span className="sh-sub">{fa(pv.chars)} نویسه</span>
        <div className="sb-tg">{pv.channels.map((c) => <span key={c.id} className="x"><PlatformDot p={c.platform} size={16} />{c.title}</span>)}</div>
        {pv.missing?.length ? <p className="sb-warn" role="status" data-testid="sbc-missing">این متغیرها هنوز مقدار ندارند و در پست خالی می‌مانند: {pv.missing.map((k) => vars.find((v) => v.key === k)?.label ?? k).join('، ')}</p> : null}
        {pv.problems.length ? <ul className="sb-probs" data-testid="sbc-problems">{pv.problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}</> : null}</div>
    : <div className="sh-stack"><div className="sh-sumbox">
        <div className="sh-sumr"><span className="sh-lbl">کانال‌ها</span><b>{fa(ids.length)} کانال در {fa(new Set(pv?.channels.map((c) => c.platform)).size)} پیام‌رسان</b></div>
        <div className="sh-sumr"><span className="sh-lbl">پانویس</span><b>{footers.find((f) => f.id === footer)?.title ?? 'بدون پانویس'}</b></div>
        <div className="sh-sumr"><span className="sh-lbl">زمان</span><b>همین حالا، هم‌زمان</b></div></div>
      <CheckBox on={sure} label="متن را خواندم؛ در همهٔ کانال‌های انتخاب‌شده منتشر شود." onChange={setSure} testId="sbc-sure" />
      <p className="sh-sub" style={{ margin: 0 }}>پست منتشرشده را باید در خود پیام‌رسان ویرایش یا حذف کرد.</p>
      {err ? <p className="sh-err" role="alert">{err}</p> : null}</div>}
  </Wizard>;
}

function ChannelsTab({ isSuper, toast }: { isSuper: boolean; toast: (t: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery<{ channels: SbChannel[] }>({ queryKey: ['sbc-channels'], queryFn: () => sbApi('/channels'), retry: false });
  const [add, setAdd] = useState(false);
  const act = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); await qc.invalidateQueries({ queryKey: ['sbc-channels'] }); toast(ok); } catch (e) { toast(errText(e)); } };
  return <>
    <div className="sh-sech"><div><h2 className="sh-h2">کانال‌های ما</h2><div className="sh-sub">ربات هر پیام‌رسان باید مدیر کانال آن پیام‌رسان باشد</div></div><span className="sh-sp" />
      {isSuper ? <button type="button" className="sh-btn pri sm" onClick={() => setAdd(true)} data-testid="sbc-ch-add"><Plus aria-hidden="true" />افزودن کانال</button> : null}</div>
    {!q.data ? <p className="sh-sub">در حال دریافت…</p> : !q.data.channels.length ? <div className="sh-empty sh-sub">هنوز کانالی ثبت نشده است.</div>
      : <div className="sb-chlist">{q.data.channels.map((c) => <div key={c.id} className="sb-chrow" data-testid={'sbc-chrow-' + c.id}><PlatformDot p={c.platform} /><span className="t"><b>{c.title}</b><bdi dir="ltr">{c.chatRef}</bdi></span>
        {!c.ready ? <span className="sh-chip">ربات {c.platformLabel} وصل نیست</span> : c.status === 'ok' ? <span className="sh-chip ok">ربات به کانال دسترسی دارد</span> : c.status === 'err' ? <span className="sh-chip amber">ربات مدیر کانال نیست</span> : <span className="sh-chip">بررسی نشده</span>}
        {isSuper ? <><button type="button" className="sh-btn ghost sm" onClick={() => void act(() => sbApi('/channels/' + c.id + '/check', 'POST'), 'بررسی شد.')} title="فقط بررسی؛ پیامی فرستاده نمی‌شود"><RefreshCw aria-hidden="true" />بررسی</button>
          <button type="button" className="sh-btn sh-del sm" onClick={() => void act(() => sbApi('/channels/' + c.id, 'DELETE'), 'کانال برداشته شد.')} aria-label={'برداشتن ' + c.title}><Trash2 aria-hidden="true" /></button></> : null}</div>)}</div>}
    {add ? <AddChannelWizard onClose={() => setAdd(false)} onDone={() => { setAdd(false); void qc.invalidateQueries({ queryKey: ['sbc-channels'] }); toast('کانال اضافه شد.'); }} /> : null}
  </>;
}
export function AddChannelWizard({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const me = useSbMe(); const plats = (me.data?.platforms ?? []).filter((p) => p.channel);
  const [step, setStep] = useState(0); const [p, setP] = useState(''); const [title, setTitle] = useState(''); const [ref, setRef] = useState(''); const [err, setErr] = useState('');
  const cur = plats.find((x) => x.key === p);
  const save = async () => { setErr(''); try { await sbApi('/channels', 'POST', { platform: p, title, chatRef: ref }); onDone(); } catch (e) { setErr(errText(e)); } };
  return <Wizard title="افزودن کانال" steps={['پیام‌رسان', 'مشخصات', 'تأیید']} cur={step} onClose={onClose} testId="sbc-addch"
    foot={step < 2 ? <><button type="button" className="sh-btn ghost" onClick={() => (step ? setStep(step - 1) : onClose())}>{step ? '→ قبلی' : 'انصراف'}</button><span className="sh-sp" /><button type="button" className="sh-btn pri" disabled={step === 0 ? !p : !title.trim() || !ref.trim()} onClick={() => setStep(step + 1)} data-testid="sbc-addch-next">ادامه ←</button></>
      : <><button type="button" className="sh-btn ghost" onClick={() => setStep(1)}>→ قبلی</button><span className="sh-sp" /><button type="button" className="sh-btn pri" onClick={() => void save()} data-testid="sbc-addch-save">افزودن</button></>}>
    {step === 0 ? <div className="sh-stack" role="radiogroup" aria-label="پیام‌رسان">{plats.map((x) => <Radio key={x.key} on={p === x.key} title={x.label} sub={x.connected ? 'ربات وصل است' : 'ربات هنوز وصل نیست؛ بعداً هم می‌شود وصل کرد'} onClick={() => setP(x.key)} testId={'sbc-addch-' + x.key} />)}</div>
      : step === 1 ? <div className="sh-stack">
        <label className="sh-frow"><span className="sh-lbl">نام کانال</span><div className="sh-fld"><input value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} placeholder="کانال نفیس وام" /></div></label>
        <label className="sh-frow"><span className="sh-lbl">آیدی کانال در {cur?.label}</span><div className="sh-fld"><input dir="ltr" value={ref} maxLength={64} onChange={(e) => setRef(e.target.value)} placeholder={p === 'rubika' ? 'c0XXXX (شناسهٔ کانال)' : '@nafisvam'} /></div></label>
        <p className="sh-sub" style={{ margin: 0 }}><Ltr text={p === 'eitaa' ? 'کانال باید در پنل ایتایار ثبت شده باشد و ایتایار مدیر آن باشد.' : 'ربات ' + (cur?.label ?? '') + ' را مدیر این کانال کنید و اجازهٔ ارسال پیام را روشن کنید.'} /></p></div>
      : <div className="sh-stack"><div className="sh-sumbox"><div className="sh-sumr"><span className="sh-lbl">پیام‌رسان</span><b>{cur?.label}</b></div><div className="sh-sumr"><span className="sh-lbl">نام</span><b>{title}</b></div><div className="sh-sumr"><span className="sh-lbl">آیدی</span><bdi dir="ltr">{ref}</bdi></div></div>{err ? <p className="sh-err" role="alert">{err}</p> : null}</div>}
  </Wizard>;
}

function VarsTab({ toast }: { toast: (t: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery<{ vars: SbVar[]; footers: SbFooter[]; canEdit: boolean }>({ queryKey: ['sbc-vars'], queryFn: () => sbApi('/vars'), retry: false });
  const [draft, setDraft] = useState<Record<string, string>>({}); const [fw, setFw] = useState<SbFooter | 'new' | null>(null);
  if (!q.data) return <p className="sh-sub">در حال دریافت…</p>;
  const { vars, footers, canEdit } = q.data; const dirty = Object.keys(draft).length > 0;
  const save = async () => { try { await sbApi('/vars', 'PUT', { vars: Object.entries(draft).map(([key, value]) => ({ key, value })) }); setDraft({}); await qc.invalidateQueries({ queryKey: ['sbc-vars'] }); toast('متغیرها ذخیره شد.'); } catch (e) { toast(errText(e)); } };
  const fill = async () => { try { await sbApi('/vars/autofill', 'POST'); await qc.invalidateQueries({ queryKey: ['sbc-vars'] }); toast('آیدی ربات‌های وصل پر شد.'); } catch (e) { toast(errText(e)); } };
  return <>
    <div className="sh-sech"><div><h2 className="sh-h2">متغیرها</h2><div className="sh-sub">در متن و پانویس به‌جای تایپ آیدی‌ها از این‌ها استفاده می‌شود</div></div><span className="sh-sp" />
      {canEdit ? <><button type="button" className="sh-btn ghost sm" onClick={() => void fill()} data-testid="sbc-vars-fill"><Wand2 aria-hidden="true" />پر کردن از ربات‌های وصل</button><button type="button" className="sh-btn pri sm" disabled={!dirty} onClick={() => void save()} data-testid="sbc-vars-save">ذخیرهٔ تغییرات</button></> : <span className="sh-chip">فقط مشاهده</span>}</div>
    <div>{vars.map((v) => <div key={v.key} className="sb-vrow"><span><b>{v.label}</b><br /><code><bdi dir="ltr">{'{{' + v.key + '}}'}</bdi></code></span>
      <div className="sh-fld"><input dir="auto" disabled={!canEdit} value={draft[v.key] ?? v.value} placeholder="خالی" onChange={(e) => setDraft({ ...draft, [v.key]: e.target.value })} data-testid={'sbc-varv-' + v.key} /></div></div>)}</div>
    <div className="sh-sech" style={{ marginTop: 28 }}><div><h2 className="sh-h2">پانویس‌های آماده</h2><div className="sh-sub">زیر هر انتشار می‌آید؛ مثلاً معرفی پیام‌رسان‌های ما</div></div><span className="sh-sp" />
      {canEdit ? <button type="button" className="sh-btn pri sm" onClick={() => setFw('new')} data-testid="sbc-footer-add"><Plus aria-hidden="true" />پانویس تازه</button> : null}</div>
    {!footers.length ? <div className="sh-empty sh-sub">هنوز پانویسی نیست.</div> : <div className="sb-tbl">{footers.map((f) => <article key={f.id} className="sb-post"><div className="sh-row"><b className="sh-sp">{f.title}</b>{canEdit ? <button type="button" className="sh-btn ghost sm" onClick={() => setFw(f)}>ویرایش</button> : null}</div><div className="b"><LtrLines text={f.body} /></div></article>)}</div>}
    {fw ? <FooterWizard footer={fw === 'new' ? null : fw} vars={vars} onClose={() => setFw(null)} onDone={() => { setFw(null); void qc.invalidateQueries({ queryKey: ['sbc-vars'] }); toast('پانویس ذخیره شد.'); }} /> : null}
  </>;
}
export function FooterWizard({ footer, vars, onClose, onDone }: { footer: SbFooter | null; vars: SbVar[]; onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = useState(footer?.title ?? ''); const [body, setBody] = useState(footer?.body ?? ''); const [err, setErr] = useState(''); const ta = useRef<HTMLTextAreaElement>(null);
  const save = async () => { setErr(''); try { await sbApi(footer ? '/footers/' + footer.id : '/footers', footer ? 'PATCH' : 'POST', { title, body }); onDone(); } catch (e) { setErr(errText(e)); } };
  const rendered = body.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (_m, k: string) => vars.find((v) => v.key === k)?.value || '«' + (vars.find((v) => v.key === k)?.label ?? k) + '»');
  return <Wizard title={footer ? 'ویرایش پانویس' : 'پانویس تازه'} onClose={onClose} testId="sbc-footer"
    foot={<><button type="button" className="sh-btn pri" disabled={!title.trim() || !body.trim()} onClick={() => void save()} data-testid="sbc-footer-save">ذخیره</button>
      {footer ? <button type="button" className="sh-btn ghost" onClick={async () => { try { await sbApi('/footers/' + footer.id, 'DELETE'); onDone(); } catch (e) { setErr(errText(e)); } }}>بایگانی</button> : null}
      <button type="button" className="sh-btn ghost" onClick={onClose}>انصراف</button></>}>
    <div className="sh-stack">
      <label className="sh-frow"><span className="sh-lbl">عنوان</span><div className="sh-fld"><input value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} placeholder="پیام‌رسان‌های ما" /></div></label>
      <label className="sh-frow"><span className="sh-lbl">متن پانویس</span><textarea ref={ta} className="sh-ta" rows={4} value={body} onChange={(e) => setBody(e.target.value)} data-testid="sbc-footer-body" /></label>
      <VarPicker vars={vars} onPick={(k) => insertAt(ta.current, k, setBody, body)} />
      {body ? <><span className="sh-lbl">پیش‌نمایش</span><div className="sb-prev"><LtrLines text={rendered} /></div></> : null}
      {err ? <p className="sh-err" role="alert">{err}</p> : null}</div>
  </Wizard>;
}

function AccessTab({ toast }: { toast: (t: string) => void }) {
  const q = useQuery<{ users: SbGrantRow[] }>({ queryKey: ['sbc-grants'], queryFn: () => sbApi('/grants'), retry: false });
  const [rows, setRows] = useState<SbGrantRow[] | null>(null);
  const list = rows ?? q.data?.users ?? [];
  const set = (id: number, k: 'canPost' | 'canVars', v: boolean) => setRows(list.map((r) => (r.id === id ? { ...r, [k]: v } : r)));
  const save = async () => { try { const r = await sbApi<{ users: SbGrantRow[] }>('/grants', 'PUT', { users: list }); setRows(r.users); toast('دسترسی‌ها ذخیره شد.'); } catch (e) { toast(errText(e)); } };
  const cell = (r: SbGrantRow, k: 'canPost' | 'canVars', label: string) => { const locked = k === 'canPost' ? !!r.alwaysPost : !!r.alwaysVars; const on = locked || r[k];
    return <label className={'sb-gc' + (locked ? ' locked' : '')} title={locked ? 'همیشه دسترسی دارد' : undefined}>
      <input type="checkbox" checked={on} disabled={locked} aria-label={r.name + ' — ' + label + (locked ? ' (همیشه دسترسی دارد)' : '')} onChange={(e) => set(r.id, k, e.target.checked)} data-testid={'sbc-g-' + (k === 'canPost' ? 'post' : 'vars') + '-' + r.id} />
      {locked ? <span className="sb-lock" aria-hidden="true" title="همیشه دسترسی دارد"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="11" width="14" height="9" rx="2.5" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg></span> : null}</label>; };
  return <>
    <div className="sh-sech"><div><h2 className="sh-h2">دسترسی‌ها</h2><div className="sh-sub">مدیر سیستم، مدیر فروش و هرکس «همهٔ گفتگوها» را می‌بیند همیشه می‌تواند منتشر کند</div></div><span className="sh-sp" /><button type="button" className="sh-btn pri sm" disabled={!rows} onClick={() => void save()} data-testid="sbc-grants-save">ذخیرهٔ تغییرات</button></div>
    <div className="sb-gr" style={{ fontWeight: 700 }}><span>کاربر</span><span>انتشار در کانال</span><span>تغییر متغیرها</span></div>
    {list.map((r) => <div key={r.id} className="sb-gr"><span>{r.name}{r.alwaysPost || r.alwaysVars ? <span className="sb-role">({r.role === 'sales_manager' ? 'مدیر فروش' : r.role === 'admin' ? 'مدیر سامانه' : r.role})</span> : null}</span>{cell(r, 'canPost', 'انتشار در کانال')}{cell(r, 'canVars', 'تغییر متغیرها')}</div>)}
  </>;
}

/** t1154 r2 (Armita, 12): {{key}} tokens typed/inserted in the text are shown as Persian chips («آیدی ربات بله»). The real textarea keeps the raw text;
 *  a mirrored layer behind it draws the same text with chips, and the textarea text itself is transparent (caret stays visible). */
function TokenArea({ taRef, value, onChange, vars, placeholder, testId }: { taRef: React.RefObject<HTMLTextAreaElement | null>; value: string; onChange: (v: string) => void; vars: SbVar[]; placeholder: string; testId: string }) {
  const mirror = useRef<HTMLDivElement>(null);
  const parts = value.split(/(\{\{\s*[a-z0-9_]+\s*\}\})/g);
  const sync = () => { if (mirror.current && taRef.current) { mirror.current.scrollTop = taRef.current.scrollTop; mirror.current.scrollLeft = taRef.current.scrollLeft; } };
  return <div className="sb-tok">
    <div className="sh-ta sb-tok-m" aria-hidden="true" ref={mirror}>{parts.map((p, i) => { const m = /^\{\{\s*([a-z0-9_]+)\s*\}\}$/.exec(p); if (!m) return <Fragment key={i}>{p}</Fragment>;
      const v = vars.find((x) => x.key === m[1]); return <span key={i} className={'sb-tokc' + (v ? '' : ' bad')}>{v?.label ?? m[1]}</span>; })}{value.endsWith('\n') ? '\n' : null}</div>
    <textarea ref={taRef} className="sh-ta sb-tok-t" rows={8} value={value} onChange={(e) => onChange(e.target.value)} onScroll={sync} placeholder={placeholder} data-testid={testId} spellCheck={false} />
  </div>;
}
