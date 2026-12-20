/* t1154 «ربات‌های پیام‌رسان‌ها» inside «مدیریت فروش شبکه‌های اجتماعی» → ربات‌ها (flag.social_bots_v1). One shared bot per messenger;
   messages land in «ربات شبکه‌های اجتماعی». The key is typed only by the system admin into a masked field; it is tested (read-only getMe) before saving. */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Radio, Wizard } from '@/features/social-hub/ui';
import { errText, PlatformDot, sbApi, useSbMe, waBotApi, type SbPlatform, type SbPlatformKey, type WaBotConfig } from './api';
import { Ltr } from './ltr';
import { WhatsAppBotWizard } from './WhatsAppBotWizard';
import './social-bots.css';

const GUIDE: Record<string, string[]> = {
  telegram: ['در تلگرام ‎@BotFather‎ را باز کنید و /newbot را بزنید.', 'نام «نفیس وام» و یک نام کاربری که به bot ختم شود بدهید.', 'کلیدی که BotFather می‌دهد را کپی کنید و در گام بعد بچسبانید.', 'برای کانال: ربات را مدیر کانال تلگرام کنید و «ارسال پیام» را برایش روشن کنید.'],
  rubika: ['در روبیکا ‎@BotFather‎ (ربات‌ساز رسمی روبیکا) را باز کنید.', 'یک ربات تازه با نام «نفیس وام» بسازید.', 'کلید (توکن) ربات را کپی کنید و در گام بعد بچسبانید.', 'برای کانال: ربات را مدیر کانال روبیکا کنید.'],
  eitaa: ['ایتا ربات گفتگو ندارد؛ پیام مشتری از ایتا به صندوق نمی‌آید.', 'در eitaayar.ir وارد شوید و کانال ایتای مجموعه را در بخش «کانال‌ها» ثبت کنید.', 'در ایتا، «ایتایار» را مدیر همان کانال کنید.', 'از بخش API ایتایار، کلید را کپی کنید و در گام بعد بچسبانید.'],
};
const STATUS: Record<string, [string, string]> = { on: ['متصل', 'ok'], off: ['وصل نشده', ''], err: ['کلید پذیرفته نشد', 'amber'] };

export function PlatformBots({ toast }: { toast: (t: string) => void }) {
  const qc = useQueryClient();
  const meQ = useSbMe();
  const isSuper = Boolean(meQ.data?.isSuper);
  const q = useQuery<{ platforms: SbPlatform[] }>({ queryKey: ['sb-platforms'], queryFn: () => sbApi('/platforms'), retry: false });
  const waQ = useQuery<WaBotConfig>({ queryKey: ['wa-bot-config'], queryFn: () => waBotApi('/config'), enabled: isSuper, retry: false });
  const [wiz, setWiz] = useState<SbPlatformKey | '' | null>(null);
  const [off, setOff] = useState<SbPlatform | null>(null);
  const [waWiz, setWaWiz] = useState(false);
  const [waOff, setWaOff] = useState(false);
  if (!q.data) return null;
  const list = q.data.platforms;
  const waCfg = waQ.data ?? null;
  const done = (t: string) => {
    void qc.invalidateQueries({ queryKey: ['sb-platforms'] });
    void qc.invalidateQueries({ queryKey: ['sb-me'] });
    void qc.invalidateQueries({ queryKey: ['wa-bot-config'] });
    void q.refetch();
    if (isSuper) void waQ.refetch();
    toast(t);
  };
  return <section style={{ marginTop: 28 }} data-testid="sb-platforms">
    <div className="sh-sech"><div><h2 className="sh-h2">ربات‌های پیام‌رسان‌ها</h2><div className="sh-sub">پیام همهٔ پیام‌رسان‌ها در «ربات شبکه‌های اجتماعی» می‌آید و از همان‌جا جواب داده می‌شود</div></div><span className="sh-sp" />
      {list.some((p) => p.canConnect) ? <button type="button" className="sh-btn pri sm" onClick={() => setWiz('')} data-testid="sb-add"><Plus aria-hidden="true" />اتصال پیام‌رسان</button> : null}</div>
    <div className="sb-grid">
      {list.map((p) => {
        if (p.key === 'whatsapp') {
          const waConnected = waCfg ? waCfg.connected : p.connected;
          const waStatusKey = waCfg ? waCfg.status : p.status;
          const [st, cls] = STATUS[waStatusKey] ?? STATUS.off;
          return <article key={p.key} className="sb-card" data-testid="sb-card-whatsapp">
            <div className="hd">
              <PlatformDot p="whatsapp" size={34} />
              <div className="sh-sp">
                <h3>ربات واتساپ</h3>
                <div className="sh-sub" dir="auto" style={{ textAlign: 'right' }}>
                  {waCfg?.phoneNumberId ? <>شناسهٔ شماره: <bdi dir="ltr">{waCfg.phoneNumberId}</bdi></> : (waConnected ? 'متصل' : 'هنوز وصل نشده')}
                </div>
              </div>
              <span className={'sh-chip ' + cls}>{st}</span>
            </div>
            <div className="sh-row sh-wrap" style={{ gap: 6 }}>
              <span className="sh-chip tint">صندوق پیام</span>
              <span className="sh-chip"><bdi dir="ltr">Meta Cloud API</bdi></span>
            </div>
            <p>اتصال رسمی ربات واتساپ از طریق پنل توسعه‌دهندگان متا (<bdi dir="ltr">Meta Cloud API</bdi>) برای دریافت و پاسخ به پیام مشتریان در صندوق.</p>
            {isSuper ? <div className="sh-row sh-wrap">
              <button type="button" className="sh-btn sec sm" onClick={() => setWaWiz(true)} data-testid="sb-connect-whatsapp">
                {waConnected ? 'ویرایش تنظیمات' : 'وصل کردن ربات واتساپ'}
              </button>
              {waConnected ? <button type="button" className="sh-btn sh-del sm" onClick={() => setWaOff(true)} data-testid="sb-off-whatsapp">قطع اتصال</button> : null}
            </div> : null}
          </article>;
        }
        const [st, cls] = p.blocked ? ['فعلاً ممکن نیست', ''] : STATUS[p.status] ?? STATUS.off;
        return <article key={p.key} className={'sb-card' + (p.blocked ? ' blocked' : '')} data-testid={'sb-card-' + p.key}>
          <div className="hd"><PlatformDot p={p.key} size={34} /><div className="sh-sp"><h3>{p.botLabel}</h3><div className="sh-sub" dir="auto" style={{ textAlign: 'right' }}>{p.username ? <bdi dir="ltr">@{p.username.replace(/^@/, '')}</bdi> : 'هنوز وصل نشده'}</div></div><span className={'sh-chip ' + cls}>{st}</span></div>
          <div className="sh-row sh-wrap" style={{ gap: 6 }}>{p.inbox ? <span className="sh-chip tint">صندوق پیام</span> : <span className="sh-chip">بدون صندوق پیام</span>}{p.channel ? <span className="sh-chip tint">انتشار در کانال</span> : null}</div>
          <p><Ltr text={p.blocked ?? p.note} /></p>
          {p.canConnect ? <div className="sh-row sh-wrap">
            <button type="button" className="sh-btn sec sm" onClick={() => setWiz(p.key)} data-testid={'sb-connect-' + p.key}>{p.connected ? 'عوض کردن کلید' : 'اتصال'}</button>
            {p.connected ? <button type="button" className="sh-btn sh-del sm" onClick={() => setOff(p)} data-testid={'sb-off-' + p.key}>قطع اتصال</button> : null}</div> : null}
        </article>;
      })}
    </div>
    {wiz !== null ? <ConnectWizard platforms={list} initial={wiz || null} onClose={() => setWiz(null)} onDone={(l) => { setWiz(null); done(l + ' وصل شد.'); }} /> : null}
    {waWiz ? <WhatsAppBotWizard config={waCfg} onClose={() => setWaWiz(false)} onDone={() => { setWaWiz(false); done('تنظیمات ربات واتساپ ذخیره شد.'); }} toast={toast} /> : null}
    {waOff ? <Wizard title="قطع اتصال ربات واتساپ" short onClose={() => setWaOff(false)} testId="sb-wa-off"
      foot={<><button type="button" className="sh-btn sh-delfill" onClick={async () => { setWaOff(false); try { await waBotApi('/disconnect', 'POST'); done('ربات واتساپ قطع شد.'); } catch (e) { toast(errText(e)); } }} data-testid="sb-wa-off-confirm">قطع اتصال</button><button type="button" className="sh-btn ghost" onClick={() => setWaOff(false)}>بازگشت</button></>}>
      <p className="sh-sub" style={{ margin: 0 }}>کلیدها و توکن‌های ربات واتساپ پاک می‌شوند و پیام تازه از واتساپ دریافت نمی‌شود. گفتگوهای قبلی در صندوق می‌مانند.</p></Wizard> : null}
    {off ? <Wizard title={'قطع اتصال ' + off.botLabel} short onClose={() => setOff(null)} testId="sb-off"
      foot={<><button type="button" className="sh-btn sh-delfill" onClick={async () => { const p = off; setOff(null); try { await sbApi('/platforms/' + p.key + '/disconnect', 'POST'); done(p.botLabel + ' قطع شد.'); } catch (e) { toast(errText(e)); } }}>قطع اتصال</button><button type="button" className="sh-btn ghost" onClick={() => setOff(null)}>بازگشت</button></>}>
      <p className="sh-sub" style={{ margin: 0 }}>کلید پاک می‌شود و پیام تازه از {off.label} نمی‌آید. گفتگوهای قبلی در صندوق می‌مانند.</p></Wizard> : null}
  </section>;
}

function ConnectWizard({ platforms, initial, onClose, onDone }: { platforms: SbPlatform[]; initial: SbPlatformKey | null; onClose: () => void; onDone: (label: string) => void }) {
  const [step, setStep] = useState(initial ? 1 : 0); const [p, setP] = useState<SbPlatformKey | null>(initial);
  const [token, setToken] = useState(''); const [tested, setTested] = useState<{ name: string | null; username: string | null } | null>(null);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const cur = platforms.find((x) => x.key === p);
  const test = async () => { setBusy(true); setErr(''); setTested(null); try { const r = await sbApi<{ bot: { name: string | null; username: string | null } }>('/platforms/' + p + '/test', 'POST', { token }); setTested(r.bot); setStep(3); } catch (e) { setErr(errText(e)); } finally { setBusy(false); } };
  const save = async () => { setBusy(true); setErr(''); try { await sbApi('/platforms/' + p + '/connect', 'POST', { token }); setToken(''); onDone(cur?.botLabel ?? ''); } catch (e) { setErr(errText(e)); } finally { setBusy(false); } };
  const steps = ['پیام‌رسان', 'راهنما', 'کلید اتصال', 'تأیید'];
  const prevBtn = (to: () => void, first: boolean) => <button type="button" className="sh-btn ghost" onClick={to}>{first ? 'انصراف' : '→ قبلی'}</button>;
  const foot = step === 0 ? <>{prevBtn(onClose, true)}<span className="sh-sp" /><button type="button" className="sh-btn pri" disabled={!p} onClick={() => setStep(1)} data-testid="sb-wz-next">ادامه ←</button></>
    : step === 1 ? <>{prevBtn(() => (initial ? onClose() : setStep(0)), !!initial)}<span className="sh-sp" /><button type="button" className="sh-btn pri" onClick={() => setStep(2)} data-testid="sb-wz-next">کلید را دارم ←</button></>
    : step === 2 ? <>{prevBtn(() => setStep(1), false)}<span className="sh-sp" /><button type="button" className="sh-btn pri" disabled={busy || !token.trim()} onClick={() => void test()} data-testid="sb-wz-test">{busy ? 'در حال آزمایش…' : 'آزمایش اتصال ←'}</button></>
    : <>{prevBtn(() => setStep(2), false)}<span className="sh-sp" /><button type="button" className="sh-btn pri" disabled={busy} onClick={() => void save()} data-testid="sb-wz-save">ذخیره و روشن کردن</button></>;
  return <Wizard title="اتصال پیام‌رسان" steps={steps} cur={step} onClose={onClose} testId="sb-wz" foot={foot}>
    {step === 0 ? <div className="sh-stack" role="radiogroup" aria-label="پیام‌رسان">
      {platforms.filter((x) => x.key !== 'bale').map((x) => x.connected && x.canConnect
        ? <div key={x.key} className="sh-rd sb-connected" data-testid={'sb-wz-connected-' + x.key}><span className="rb"><b>{x.botLabel}</b><span>وصل است{x.username ? <> · <bdi dir="ltr">@{x.username.replace(/^@/, '')}</bdi></> : null}</span></span><span className="sh-chip ok">متصل</span>
          <button type="button" className="sh-btn sec sm" onClick={() => { setP(x.key); setStep(1); }} data-testid={'sb-wz-' + x.key}>عوض کردن کلید</button></div>
        : <Radio key={x.key} on={p === x.key} disabled={!x.canConnect} title={x.botLabel} sub={x.blocked ?? (x.inbox ? 'صندوق پیام + انتشار در کانال' : 'فقط انتشار در کانال')}
        right={x.blocked ? <span className="sh-chip">فعلاً ممکن نیست</span> : null} onClick={() => setP(x.key)} testId={'sb-wz-' + x.key} />)}
    </div>
    : step === 1 ? <div className="sh-stack"><div className="sh-row" style={{ gap: 10 }}><PlatformDot p={p!} /><b>{cur?.botLabel}</b></div><ol className="sb-steps">{(GUIDE[p!] ?? []).map((s) => <li key={s}><Ltr text={s} /></li>)}</ol></div>
    : step === 2 ? <div className="sh-stack">
      <label className="sh-frow"><span className="sh-lbl">کلید اتصال {cur?.label}</span><div className="sh-fld"><input type="password" autoComplete="off" spellCheck={false} dir="ltr" value={token} onChange={(e) => setToken(e.target.value)} placeholder="••••••••••" data-testid="sb-wz-token" /></div></label>
      <p className="sh-sub" style={{ margin: 0 }}>کلید فقط اینجا وارد می‌شود، رمزگذاری‌شده ذخیره می‌شود و دیگر نمایش داده نمی‌شود. آزمایش اتصال هیچ پیامی نمی‌فرستد.</p>
      {err ? <p className="sh-err" role="alert">{err}</p> : null}</div>
    : <div className="sh-stack"><div className="sh-sumbox">
        <div className="sh-sumr"><span className="sh-lbl">پیام‌رسان</span><b>{cur?.label}</b></div>
        <div className="sh-sumr"><span className="sh-lbl">ربات</span><b>{tested?.name ?? '—'}{tested?.username ? <> · <bdi dir="ltr">@{tested.username}</bdi></> : null}</b></div>
        <div className="sh-sumr"><span className="sh-lbl">پیام مشتری</span><span>{cur?.inbox ? 'در «ربات شبکه‌های اجتماعی» با برچسب «' + cur.botLabel + '»' : 'ندارد (فقط انتشار در کانال)'}</span></div>
        <div className="sh-sumr"><span className="sh-lbl">پاسخ خودکار</span><span>ندارد؛ هر پیام را کارشناس خودش می‌فرستد</span></div></div>
      {err ? <p className="sh-err" role="alert">{err}</p> : null}</div>}
  </Wizard>;
}
