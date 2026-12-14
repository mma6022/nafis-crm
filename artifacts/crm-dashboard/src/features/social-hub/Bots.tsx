import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { Lock, Pencil, Plus, Trash2 } from 'lucide-react';
import { fa, faDate, messageError, shApi, type ShConnectView } from './api';
import { AfterConnect, Radio, Switch, Wizard } from './ui';
import { RedirectWizard } from './RedirectWizard';
import { ContactSyncWizard } from './ContactSyncWizard';
import { PlatformBots } from '@/features/social-bots/PlatformBots';
import { useSbMe } from '@/features/social-bots/api';

type Bot = { id: number; network: string; networkLabel: string; name: string; handle: string | null; unified: boolean; status: 'draft' | 'connected' | 'off' | 'pending_test'; managers: string[]; lastMessageAt: string | null };
type Legacy = { id: number; name: string; liveStatus: string; customers: number; moved: number; percent: number; redirectAuto: boolean; migratedAt: string | null; offAt: string | null; state: 'redirecting' | 'readonly' | 'off' };
type Data = { bots: Bot[]; legacy: Legacy[]; networks: { key: string; label: string }[]; redirectText: string; connectEnabled: boolean; redirectEnabled?: boolean; legacyFinish: boolean; connect?: ShConnectView; isSuperAdmin?: boolean; redirectDone?: boolean; redirectDoneAt?: string | null; redirectDisabledReason?: string | null; contactSync?: boolean; contactSyncViewer?: 'super' | 'team' | null };
const NET_LETTER: Record<string, string> = { bale: 'ب', eitaa: 'ا', telegram: 'ت', whatsapp: 'و', instagram: 'ای', rubika: 'ر' };
const STATUS: Record<Bot['status'], [string, string]> = { connected: ['متصل', 'ok'], draft: ['وصل نشده', ''], pending_test: ['منتظر آزمایش اتصال', 'amber'], off: ['خاموش', ''] };
const BotAt = ({ name }: { name: string | null | undefined }) => {
  const u = String(name ?? '').replace(/^@/, '').trim();
  return u ? <bdi dir="ltr">@{u}</bdi> : null;
};


function onceReady(d: Data) { return Boolean(d.isSuperAdmin && d.connect?.tokenSaved && d.connect?.tested && d.redirectEnabled && !d.redirectDisabledReason && !d.redirectDone); }
export function BotsTab({ toast }: { toast: (t: string) => void }) {
  const q = useQuery<Data>({ queryKey: ['sh-bots'], queryFn: () => shApi('/bots'), retry: false });
  const sb = !!useSbMe().data?.bots; // t1154: messenger bots are connected from «ربات‌های پیام‌رسان‌ها» below; the old «به‌زودی» add wizard is hidden
  const [add, setAdd] = useState(false); const [redir, setRedir] = useState(false); const [err, setErr] = useState('');
  const [conn, setConn] = useState(false); const [campaign, setCampaign] = useState(false); const [paid, setPaid] = useState(false); const [cs, setCs] = useState(false);
  const [mig, setMig] = useState<Legacy | null>(null);
  const [del, setDel] = useState<Bot | null>(null); const [editB, setEditB] = useState<Bot | null>(null);
  const act = async (fn: () => Promise<unknown>, ok: string) => { setErr(''); try { await fn(); await q.refetch(); toast(ok); } catch (e) { setErr(messageError(e)); } };
  if (q.isLoading) return <p className="sh-sub">در حال دریافت…</p>;
  if (!q.data) return <p className="sh-err" role="alert">دریافت ربات‌ها انجام نشد.</p>;
  const d = q.data; const free = sb ? [] : d.networks.filter((n) => !d.bots.some((b) => b.network === n.key));
  return <>
    <div className="sh-sech"><span className="sh-chip tint">یک مشتری در همهٔ شبکه‌ها</span><span className="sh-sp" />
      {sb ? null : <button type="button" className="sh-btn pri sm" onClick={() => setAdd(true)} disabled={!free.length} data-testid="sh-bot-add"><Plus aria-hidden="true" />افزودن ربات</button>}</div>
    <div className="sh-grid sh-g2">
      {d.bots.map((b) => { const [st, cls] = STATUS[b.status]; return <article className="sh-card sh-botc" key={b.id} data-testid={`sh-bot-${b.network}`}>
        <div className="hd"><span className="sh-ava" aria-hidden="true">{NET_LETTER[b.network] ?? 'ر'}</span><div className="sh-sp"><h3 className="sh-h3">{b.name.includes(b.networkLabel) ? b.name : `${b.name}، ${b.networkLabel}`}</h3><div className="sh-sub" dir="auto" style={{ textAlign: 'right' }}>{b.handle ? <BotAt name={b.handle} /> : 'هنوز نشانی ندارد'}</div></div><span className={`sh-chip ${cls}`}>{st}</span></div>
        <dl><dt>مدیریت</dt><dd>{b.managers.length ? b.managers.join('، ') : 'مدیران'}</dd><dt>مشتریان</dt><dd>همهٔ کارشناس‌ها</dd><dt>آخرین پیام</dt><dd>{b.lastMessageAt ? faDate(b.lastMessageAt) : 'هنوز پیامی نیست'}</dd></dl>
        <div className="sh-row sh-wrap"><Link href={`/social-hub/bots/${b.id}/access`} className="sh-btn pri sh-sp" data-testid={`sh-bot-access-${b.id}`}>دسترسی‌ها</Link>
          {b.unified && b.network === 'bale' ? <>
            <button type="button" className="sh-btn sec" disabled={!d.connectEnabled} onClick={() => d.connectEnabled && setConn(true)} data-testid="sh-bot-connect">{d.connect?.tokenSaved ? 'ویرایش ربات' : 'اتصال ربات'}</button>
            {d.connect?.tokenSaved ? <button type="button" className="sh-btn sh-del" disabled={!d.connectEnabled} onClick={() => d.connectEnabled && setDel(b)} data-testid="sh-bot-delete"><Trash2 aria-hidden="true" />حذف ربات</button> : null}
            {d.isSuperAdmin && d.connect?.tokenSaved ? <button type="button" className="sh-btn sec" onClick={() => setPaid(true)} data-testid="sh-paid-open">ارسال پولی (سفیر)</button> : null}
            {d.contactSync ? <button type="button" className="sh-btn sec" onClick={() => setCs(true)} data-testid="sh-cs-open">شناسایی خودکار از دفترچه</button> : null}</>
            : <>
              <button type="button" className="sh-btn sec" onClick={() => setEditB(b)} data-testid={`sh-bot-edit-${b.id}`}>ویرایش ربات</button>
              <button type="button" className="sh-btn sh-del" onClick={() => setDel(b)} data-testid={`sh-bot-delete-${b.id}`}><Trash2 aria-hidden="true" />حذف ربات</button></>}</div>
      </article>; })}
      {free.length ? <button type="button" className="sh-addc" onClick={() => setAdd(true)} data-testid="sh-bot-add-card"><Plus aria-hidden="true" /><b>افزودن ربات یک شبکهٔ دیگر</b><span className="sh-sub">{free.map((n) => n.label).join('، ')}</span></button> : null}
    </div>
    {sb ? <PlatformBots toast={toast} /> : null}
    <div className="sh-sech" style={{ marginTop: 28 }}><div><h2 className="sh-h2">ربات‌های قدیمی</h2><div className="sh-sub">مشتری شناخته‌شده در ربات جدید دوباره احراز نمی‌شود</div></div>
      <span className="sh-row sh-wrap" style={{ justifyContent: 'flex-end' }}>
        {d.isSuperAdmin ? (d.redirectDone ? <button type="button" className="sh-btn pri sm" disabled data-testid="sh-redir-done">انجام شد {d.redirectDoneAt ? faDate(d.redirectDoneAt) : ''}</button>
          : d.connect?.tokenSaved && d.connect?.tested && d.redirectEnabled && !d.redirectDisabledReason ? <button type="button" className="sh-btn pri sm" onClick={() => setCampaign(true)} data-testid="sh-redir-open">ارسال پیام انتقال به ربات نفیس وام</button>
          : <span className="sh-ctl sh-off"><button type="button" className="sh-btn pri sm" disabled data-testid="sh-redir-open-off">ارسال پیام انتقال به ربات نفیس وام</button><span className="sh-chip sh-after" data-testid="sh-redir-after">{d.redirectDisabledReason || 'پس از اتصال ربات نفیس وام'}</span></span>) : null}
        <button type="button" className="sh-btn sec sm" onClick={() => setRedir(true)} data-testid="sh-redirect-edit"><Pencil aria-hidden="true" />ویرایش پیام هدایت</button>
      </span></div>
    {err ? <p className="sh-err" role="alert">{err}</p> : null}
    <div className="sh-tbl">
      <div className="sh-tr leg hd"><span>ربات</span><span>وضعیت</span><span>مشتریان منتقل‌شده</span><span>هدایت خودکار</span><span /></div>
      {!d.legacy.length ? <div className="sh-empty sh-sub">ربات قدیمی‌ای نیست.</div> : d.legacy.map((l) => <div className="sh-tr leg" key={l.id} data-testid="sh-legacy-row">
        <b>{l.name}</b>
        <span>{l.state === 'redirecting' ? <span className="sh-chip ok">هدایت فعال</span> : l.state === 'readonly' ? <span className="sh-chip"><Lock aria-hidden="true" />فقط‌خواندنی</span> : <span className="sh-chip">خاموش</span>}</span>
        {l.customers ? <span className="sh-legp"><span className="sh-bar" aria-hidden="true"><i style={{ width: `${l.percent}%` }} /></span><span className="sh-sub">{fa(l.moved)} از {fa(l.customers)} مشتری، {fa(l.percent)}٪</span></span> : <span className="sh-sub">مشتری ندارد</span>}
        {l.state === 'redirecting' ? <><span className={`sh-ctl${d.connectEnabled ? '' : ' sh-off'}`}><Switch on={l.redirectAuto} label="پیام هدایت" onChange={(v) => void act(() => shApi(`/legacy/${l.id}/redirect`, 'PUT', { on: v }), v ? 'هدایت خودکار روشن شد.' : 'هدایت خودکار خاموش شد.')} testId={`sh-legacy-auto-${l.id}`} />{d.connectEnabled ? null : <AfterConnect />}</span>
          <span className="sh-row sh-wrap" style={{ justifyContent: 'flex-end' }}><span className={`sh-ctl${onceReady(d) ? '' : ' sh-off'}`}><button type="button" className="sh-btn sec sm" disabled={!onceReady(d)} aria-disabled={!onceReady(d)} aria-describedby={onceReady(d) ? undefined : `sh-once-after-${l.id}`} onClick={() => { if (onceReady(d)) setCampaign(true); }} data-testid={`sh-legacy-once-${l.id}`}>ارسال یک‌باره</button>{onceReady(d) || d.redirectDone ? null : <span id={`sh-once-after-${l.id}`} className="sh-chip sh-after">{d.redirectDisabledReason || 'پس از اتصال ربات'}</span>}</span>
          {d.legacyFinish ? <button type="button" className="sh-btn ghost sm" onClick={() => setMig(l)} data-testid={`sh-legacy-finish-${l.id}`}>پایان انتقال</button> : null}</span></>
          : <><span className="sh-sub">{l.offAt ? `خاموش شدن: ${faDate(l.offAt)}` : 'خارج از این انتقال'}</span>
          {d.legacyFinish && l.state === 'readonly' ? <span className="sh-row" style={{ justifyContent: 'flex-end' }}><button type="button" className="sh-btn ghost sm" onClick={() => void act(() => shApi(`/legacy/${l.id}/migrated/undo`, 'POST'), 'انتقال بازگردانده شد؛ ربات قدیمی دوباره فعال است.')} data-testid={`sh-legacy-undo-${l.id}`}>بازگرداندن</button></span> : <span />}</>}
      </div>)}
    </div>
    {redir ? <RedirectEditor text={d.redirectText} onClose={() => setRedir(false)} onSaved={() => { setRedir(false); void q.refetch(); toast('پیام هدایت ذخیره شد.'); }} /> : null}
    {mig && d.legacyFinish ? <Wizard title="پایان انتقال" short onClose={() => setMig(null)} testId="sh-legacy-confirm" foot={<><button type="button" className="sh-btn pri" onClick={() => { const l = mig; setMig(null); void act(() => shApi(`/legacy/${l.id}/migrated`, 'POST'), 'ربات قدیمی فقط‌خواندنی شد.'); }} data-testid="sh-legacy-confirm-yes">پایان انتقال</button><button type="button" className="sh-btn ghost" onClick={() => setMig(null)} data-testid="sh-legacy-confirm-back">بازگشت</button></>}>
      <div className="sh-sumbox"><div className="sh-sumr"><span className="sh-lbl">ربات</span><b>{mig.name}</b></div><div className="sh-sumr"><span className="sh-lbl">فقط‌خواندنی از</span><b>{faDate(new Date().toISOString())}</b></div>
        <div className="sh-sumr"><span className="sh-lbl">خاموش شدن</span><b data-testid="sh-legacy-offdate">{faDate(new Date(Date.now() + 30 * 86400_000).toISOString())}</b></div>
        <div className="sh-sumr"><span className="sh-lbl">بازگرداندن</span><span>تا پیش از خاموش شدن، با «بازگرداندن» در همین ردیف</span></div></div></Wizard> : null}
    {add ? <AddBotWizard networks={free} baleStatus={d.bots.find((b) => b.network === 'bale')?.status ?? 'draft'} onClose={() => setAdd(false)} onSaved={() => { setAdd(false); void q.refetch(); toast('ربات به‌صورت پیش‌نویس ثبت شد.'); }} /> : null}
    {conn ? <ConnectWizard tokenSaved={Boolean(d.connect?.tokenSaved)} username={d.connect?.username ?? null} onClose={() => setConn(false)} onSaved={() => { setConn(false); void q.refetch(); toast('ذخیره شده'); }} /> : null}
    {del ? <DeleteBotWizard bot={del} username={d.connect?.username ?? null} onClose={() => setDel(null)} onDone={() => { setDel(null); void q.refetch(); toast('ربات حذف شد.'); }} /> : null}
    {editB ? <EditBotWizard bot={editB} onClose={() => setEditB(null)} onSaved={() => { setEditB(null); void q.refetch(); toast('ذخیره شد.'); }} /> : null}
    {campaign ? <RedirectWizard onClose={() => setCampaign(false)} toast={toast} /> : null}
    {cs ? <ContactSyncWizard onClose={() => setCs(false)} toast={toast} teamViewer={d.contactSyncViewer === 'team'} /> : null}
    {paid ? <PaidSendWizard onClose={() => setPaid(false)} toast={toast} /> : null}
  </>;
}
function RedirectEditor({ text, onClose, onSaved }: { text: string; onClose: () => void; onSaved: () => void }) {
  const [t, setT] = useState(text); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); setErr(''); try { await shApi('/redirect-text', 'PUT', { text: t }); onSaved(); } catch (e) { setErr(messageError(e)); } finally { setBusy(false); } };
  return <Wizard title="پیام هدایت به ربات جدید" onClose={onClose} testId="sh-redirect" foot={<><button type="button" className="sh-btn pri" disabled={busy} onClick={() => void save()}>ذخیره پیام</button><button type="button" className="sh-btn ghost" onClick={onClose}>انصراف</button></>}>
    <div className="sh-stack"><p className="sh-sub" style={{ margin: 0 }}>فقط برای مشتریانی که ربات قدیمی را شروع کرده‌اند.</p>
      <textarea className="sh-ta" rows={6} value={t} onChange={(e) => setT(e.target.value)} aria-label="متن پیام هدایت" /><span className="sh-sub">{fa([...t].length)} از ۱۰۰۰ نویسه</span>
      {err ? <p className="sh-err" role="alert">{err}</p> : null}</div></Wizard>;
}
function AddBotWizard({ networks, baleStatus, onClose, onSaved }: { networks: { key: string; label: string }[]; baleStatus: Bot['status']; onClose: () => void; onSaved: () => void }) {
  const [step, setStep] = useState(0); const [net, setNet] = useState(''); const [handle, setHandle] = useState('');
  const [access, setAccess] = useState<'like_bale' | 'managers'>('like_bale'); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); setErr(''); try { await shApi('/bots', 'POST', { network: net, handle: handle.trim() || null, access }); onSaved(); } catch (e) { setErr(messageError(e)); } finally { setBusy(false); } };
  const steps = ['شبکه', 'نشانی', 'دسترسی', 'اتصال']; const label = networks.find((n) => n.key === net)?.label ?? '';
  return <Wizard title="افزودن ربات" steps={steps} cur={step} onClose={onClose} testId="sh-addbot"
    foot={step === 3 ? <><button type="button" className="sh-btn pri" disabled={busy} onClick={() => void save()} data-testid="sh-addbot-save">ثبت پیش‌نویس</button><button type="button" className="sh-btn ghost" onClick={() => setStep(2)}>قبلی</button></>
      : <><button type="button" className="sh-btn pri" disabled={!net} onClick={() => setStep(step + 1)} data-testid="sh-addbot-next">ادامه</button><button type="button" className="sh-btn ghost" onClick={() => (step ? setStep(step - 1) : onClose())}>{step ? 'قبلی' : 'انصراف'}</button></>}>
    {step === 0 ? <div className="sh-stack" role="radiogroup" aria-label="شبکه">
      <Radio on={false} disabled title="بله" sub="ربات «نفیس وام» در بله" right={<span className={`sh-chip ${STATUS[baleStatus][1]}`}>{STATUS[baleStatus][0]}</span>} testId="sh-addbot-bale" />
      {networks.map((n) => <Radio key={n.key} on={false} disabled title={n.label} sub="به‌زودی" right={<span className="sh-chip">به‌زودی</span>} testId={`sh-addbot-${n.key}`} />)}</div>
    : step === 1 ? <label className="sh-frow"><span className="sh-lbl">نشانی ربات در {label} (اختیاری)</span><div className="sh-fld"><input dir="ltr" value={handle} maxLength={64} onChange={(e) => setHandle(e.target.value)} placeholder="@nafisvambot" /></div><span className="sh-sub">نام ربات: نفیس وام، {label}</span></label>
    : step === 2 ? <div className="sh-stack" role="radiogroup" aria-label="دسترسی"><Radio on={access === 'like_bale'} title="مثل ربات بله" sub="همان دسترسی‌های ربات بله کپی می‌شود" onClick={() => setAccess('like_bale')} /><Radio on={access === 'managers'} title="فقط مدیران" sub="بعداً در صفحهٔ دسترسی‌ها تغییر دهید" onClick={() => setAccess('managers')} /></div>
    : <div className="sh-stack">
      <div className="sh-sumbox"><div className="sh-sumr"><span className="sh-lbl">شبکه</span><b>{label}</b></div><div className="sh-sumr"><span className="sh-lbl">نشانی</span><b dir="ltr">{handle || '—'}</b></div><div className="sh-sumr"><span className="sh-lbl">دسترسی</span><b>{access === 'like_bale' ? 'مثل ربات بله' : 'فقط مدیران'}</b></div></div>
      {err ? <p className="sh-err" role="alert">{err}</p> : null}</div>}
  </Wizard>;
}

function ConnectWizard({ tokenSaved, username, onClose, onSaved }: { tokenSaved: boolean; username: string | null; onClose: () => void; onSaved: () => void }) {
  const [token, setToken] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [tested, setTested] = useState<{ name: string | null; username: string | null } | null>(null);
  const test = async () => { setBusy(true); setErr(''); setTested(null);
    try { const r = await shApi<{ ok: true; bot: { name: string | null; username: string | null } }>('/bots/test', 'POST', { token }); setTested(r.bot); }
    catch (e) { setErr(messageError(e)); } finally { setBusy(false); } };
  const save = async () => { setBusy(true); setErr('');
    try { await shApi('/bots/connect', 'POST', { token }); onSaved(); }
    catch (e) { setErr(messageError(e)); } finally { setBusy(false); } };
  return <Wizard title={tokenSaved ? 'ویرایش ربات نفیس وام' : 'اتصال ربات نفیس وام'} short onClose={onClose} testId="sh-connect"
    foot={<><button type="button" className="sh-btn sec" disabled={busy || !token} onClick={() => void test()} data-testid="sh-connect-test">آزمایش اتصال</button>
      <button type="button" className="sh-btn pri" disabled={busy || !token} onClick={() => void save()} data-testid="sh-connect-save">ذخیره</button>
      <button type="button" className="sh-btn ghost" onClick={onClose}>انصراف</button></>}>
    <div className="sh-stack">
      {tokenSaved ? <div className="sh-chip ok" data-testid="sh-connect-saved">ذخیره شده{username ? <>، <BotAt name={username} /></> : null}</div> : null}
      <label className="sh-frow"><span className="sh-lbl">{tokenSaved ? 'کلید اتصال جدید' : 'کلید اتصال'}</span><div className="sh-fld"><input type="password" autoComplete="off" dir="ltr" value={token} onChange={(e) => setToken(e.target.value)} placeholder="@botfather" data-testid="sh-connect-token" /></div></label>
      {tokenSaved ? <p className="sh-sub" data-testid="sh-connect-hint">کلید فعلی نمایش داده نمی‌شود. برای عوض کردن ربات، کلید ربات درست را اینجا بچسبانید و ذخیره کنید؛ کلید قبلی جایگزین می‌شود. برای برداشتن کلید، «حذف ربات» را بزنید.</p> : null}
      {tested ? <p className="sh-sub">آزمایش موفق شد{tested.username ? `، @${tested.username}` : ''}.</p> : null}
      {err ? <p className="sh-err" role="alert">{err}</p> : null}
    </div>
  </Wizard>;
}

function DeleteBotWizard({ bot, username, onClose, onDone }: { bot: Bot; username: string | null; onClose: () => void; onDone: () => void }) {
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const unified = bot.unified && bot.network === 'bale';
  const go = async () => { setBusy(true); setErr(''); try { await shApi(`/bots/${bot.id}`, 'DELETE'); onDone(); } catch (e) { setErr(messageError(e)); } finally { setBusy(false); } };
  return <Wizard title={`حذف ربات ${unified ? 'نفیس وام' : bot.name}`} short onClose={onClose} testId="sh-bot-del"
    foot={<><button type="button" className="sh-btn sh-delfill" disabled={busy} onClick={() => void go()} data-testid="sh-bot-del-yes">بله، حذف شود</button>
      <button type="button" className="sh-btn ghost" onClick={onClose} data-testid="sh-bot-del-no">انصراف</button></>}>
    <div className="sh-stack">
      {unified
        ? <><p style={{ margin: 0, fontWeight: 700 }}>ربات{username ? <> <BotAt name={username} /></> : null} حذف می‌شود: کلید ذخیره‌شدهٔ آن از سیستم پاک می‌شود و دیگر پیام نمی‌گیرد و پیام نمی‌فرستد. پیام‌های خودکار هم فرستاده نمی‌شوند.</p>
          <p className="sh-sub" style={{ margin: 0 }}>گفتگوها و مشتری‌های قبلی پاک نمی‌شوند. این کار برگرداندنی نیست؛ بعد از حذف می‌توانید ربات درست را وصل کنید.</p></>
        : <><p style={{ margin: 0, fontWeight: 700 }}>این ربات هنوز به جایی وصل نیست و فقط یک پیش‌نویس است. حذف می‌شود.</p>
          <p className="sh-sub" style={{ margin: 0 }}>این کار برگرداندنی نیست؛ بعد از حذف می‌توانید دوباره یک ربات برای این شبکه اضافه کنید.</p></>}
      {err ? <p className="sh-err" role="alert" data-testid="sh-bot-del-err">{err}</p> : null}
    </div></Wizard>;
}
function EditBotWizard({ bot, onClose, onSaved }: { bot: Bot; onClose: () => void; onSaved: () => void }) {
  const [handle, setHandle] = useState((bot.handle ?? '').replace(/^@/, '')); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); setErr(''); try { await shApi(`/bots/${bot.id}`, 'PATCH', { handle: handle.trim() || null }); onSaved(); } catch (e) { setErr(messageError(e)); } finally { setBusy(false); } };
  return <Wizard title={`ویرایش ${bot.name}`} short onClose={onClose} testId="sh-bot-edit"
    foot={<><button type="button" className="sh-btn pri" disabled={busy} onClick={() => void save()} data-testid="sh-bot-edit-save">ذخیره</button>
      <button type="button" className="sh-btn ghost" onClick={onClose}>انصراف</button></>}>
    <div className="sh-stack"><label className="sh-frow"><span className="sh-lbl">نشانی ربات در {bot.networkLabel} (اختیاری)</span>
      <div className="sh-fld"><input dir="ltr" value={handle} maxLength={64} onChange={(e) => setHandle(e.target.value)} placeholder="@nafisvambot" data-testid="sh-bot-edit-handle" /></div></label>
      {err ? <p className="sh-err" role="alert">{err}</p> : null}</div></Wizard>;
}

/* t1007: paid Bale business send («سفیر»). Super-admin only. The key is write-only (masked field, never shown back). */
type PaidStatus = { flagOn: boolean; keySaved: boolean; keyUpdatedAt: string | null; dailyCap: number; attemptsToday: number; sharedBotReady: boolean; botIdKnown: boolean; available: boolean };
function PaidSendWizard({ onClose, toast }: { onClose: () => void; toast: (m: string) => void }) {
  const q = useQuery<PaidStatus>({ queryKey: ['sh-paid'], queryFn: () => shApi('/paid-send'), retry: false });
  const [key, setKey] = useState(''); const [cap, setCap] = useState<string>(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); setErr('');
    try { const body: Record<string, unknown> = {}; if (key) body.key = key; if (cap !== '') body.dailyCap = Number(cap);
      await shApi('/paid-send', 'PUT', body); setKey(''); setCap(''); await q.refetch(); toast('ذخیره شد.'); }
    catch (e) { setErr(messageError(e)); } finally { setBusy(false); } };
  const st = q.data;
  return <Wizard title="ارسال پولی بله (سفیر)" short onClose={onClose} testId="sh-paid"
    foot={<><button type="button" className="sh-btn pri" disabled={busy || (!key && cap === '')} onClick={() => void save()} data-testid="sh-paid-save">ذخیره</button>
      <button type="button" className="sh-btn ghost" onClick={onClose}>بستن</button></>}>
    <div className="sh-stack">
      <p className="sh-sub" style={{ margin: 0 }}>برای مشتری‌ای که هیچ ربات بله‌ای را شروع نکرده، پیام متنی از ربات نفیس وام به شمارهٔ موبایلش می‌رود و هزینه از اعتبار پنل کسب‌وکار بله کم می‌شود.</p>
      {st ? <div className="sh-row sh-wrap">
        <span className={`sh-chip ${st.keySaved ? 'ok' : ''}`} data-testid="sh-paid-key">{st.keySaved ? 'کلید سفیر ذخیره شده' : 'کلید سفیر ذخیره نشده'}</span>
        <span className={`sh-chip ${st.flagOn ? 'ok' : ''}`}>{st.flagOn ? 'روشن' : 'خاموش'}</span>
        <span className="sh-chip" data-testid="sh-paid-cap">امروز {fa(st.attemptsToday)} از {fa(st.dailyCap)}</span></div> : null}
      <label className="sh-frow"><span className="sh-lbl">{st?.keySaved ? 'کلید سفیر جدید (Api Access Key)' : 'کلید سفیر (Api Access Key)'}</span><div className="sh-fld"><input type="password" autoComplete="off" dir="ltr" value={key} onChange={(e) => setKey(e.target.value)} data-testid="sh-paid-key-input" /></div></label>
      {st?.keySaved ? <p className="sh-sub" style={{ margin: 0 }}>کلید فعلی نمایش داده نمی‌شود؛ کلید تازه جایگزین آن می‌شود.</p> : null}
      <label className="sh-frow"><span className="sh-lbl">سقف روزانهٔ پیام پولی</span><div className="sh-fld"><input inputMode="numeric" dir="ltr" value={cap} placeholder={st ? String(st.dailyCap) : ''} onChange={(e) => setCap(e.target.value.replace(/[^0-9]/g, ''))} data-testid="sh-paid-cap-input" /></div></label>
      {err ? <p className="sh-err" role="alert">{err}</p> : null}
    </div>
  </Wizard>;
}
