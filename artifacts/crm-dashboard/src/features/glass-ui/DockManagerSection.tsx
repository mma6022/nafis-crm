/**
 * t1105 «منوی پایین کارشناسان فروش» inside «مدیریت منوها» (Mohammad t534u). Plain admin only; rendered only while the server answers
 * GET /admin/expert-dock-config (404 while flag.crm_glass_expert_dock_v1 is OFF → nothing here). DISPLAY ONLY: which pages sit on the
 * salesperson dock and in what order, desktop and phone separately; every other page goes to «بیشتر». Never grants access.
 * Same save model as the menu: revision, 409 on a stale revision, audited in menu_config_audit. Style = the existing menu manager (mm-*).
 */
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Monitor, Plus, RotateCcw, Save, Smartphone, X } from 'lucide-react';
import { Modal } from '@/components/DataTools';
import { toast } from '@/hooks/use-toast';
import { GLASS_ME_KEY, MenuApiError, dockAdminApi, type AdminDockConfig, type DockConfig } from './api';
import { HREF_LABELS } from './menu-tree';
import { dockLabelOf } from './expert-dock-model';

const fa = (n: number) => n.toLocaleString('fa-IR');
const nameOf = (h: string) => (h === '/today' ? 'امروز' : dockLabelOf(h, HREF_LABELS));
const move = <T,>(arr: T[], i: number, d: number) => { const j = i + d; if (j < 0 || j >= arr.length) return arr; const a = [...arr]; [a[i], a[j]] = [a[j], a[i]]; return a; };
type Bp = 'desktop' | 'mobile';

export function DockManagerSection() {
  const qc = useQueryClient();
  const [server, setServer] = useState<AdminDockConfig | null | undefined>(undefined);
  const [draft, setDraft] = useState<DockConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const load = () => dockAdminApi.get().then((s) => { setServer(s); setDraft(s ? (s.config ?? { version: 1, desktop: [...s.defaults.desktop], mobile: [...s.defaults.mobile] }) : null); })
    .catch(() => setServer(null));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const baseline = useMemo(() => (server ? JSON.stringify(server.config ?? { version: 1, desktop: server.defaults.desktop, mobile: server.defaults.mobile }) : ''), [server]);
  if (!server || !draft) return null; // sub-flag OFF (404) or still loading
  const dirty = JSON.stringify(draft) !== baseline;
  const setList = (bp: Bp, f: (l: string[]) => string[]) => setDraft({ ...draft, [bp]: f(draft[bp]) });
  const save = async () => {
    setSaving(true);
    try { await dockAdminApi.save(draft, server.revision); toast({ description: 'منوی پایین کارشناسان برای همه ذخیره شد.' }); await load(); void qc.invalidateQueries({ queryKey: GLASS_ME_KEY }); }
    catch (e) { toast({ description: e instanceof MenuApiError ? e.message : 'ذخیره انجام نشد.', variant: 'destructive' }); }
    finally { setSaving(false); }
  };
  const doReset = async () => {
    setSaving(true);
    try { await dockAdminApi.reset(); toast({ description: 'منوی پایین به پیش‌فرض برگشت.' }); await load(); void qc.invalidateQueries({ queryKey: GLASS_ME_KEY }); }
    catch (e) { toast({ description: e instanceof MenuApiError ? e.message : 'انجام نشد.', variant: 'destructive' }); }
    finally { setSaving(false); }
  };
  const col = (bp: Bp) => {
    const list = draft[bp]; const max = server.max[bp];
    const free = server.candidates.filter((h) => !list.includes(h));
    const Icon = bp === 'desktop' ? Monitor : Smartphone;
    return (
      <section className="mm-dock-col" data-testid={`dock-admin-${bp}`} aria-label={bp === 'desktop' ? 'منوی پایین دسکتاپ' : 'منوی پایین موبایل'}>
        <div className="mm-dock-head"><span className="mm-gicon"><Icon size={18} aria-hidden="true" /></span><b>{bp === 'desktop' ? 'دسکتاپ' : 'موبایل'}</b><small className="mm-count">{fa(list.length)} از {fa(max)} جایگاه</small></div>
        <ol className="mm-dock-list">
          {list.map((h, i) => (
            <li key={h} className="mm-row mm-irow" data-testid={`dock-admin-${bp}-item-${h}`}>
              <span className="mm-dock-n" aria-hidden="true">{fa(i + 1)}</span>
              <span className="mm-rname">{nameOf(h)}</span>
              <button type="button" className="mm-ib" aria-label={`${nameOf(h)}: یک جایگاه به راست`} disabled={i === 0} onClick={() => setList(bp, (l) => move(l, i, -1))}><ArrowUp size={16} /></button>
              <button type="button" className="mm-ib" aria-label={`${nameOf(h)}: یک جایگاه به چپ`} disabled={i === list.length - 1} onClick={() => setList(bp, (l) => move(l, i, 1))}><ArrowDown size={16} /></button>
              <button type="button" className="mm-ib mm-del" aria-label={`${nameOf(h)}: انتقال به «بیشتر»`} title="انتقال به «بیشتر»" disabled={list.length <= 1} onClick={() => setList(bp, (l) => l.filter((x) => x !== h))}><X size={16} /></button>
            </li>
          ))}
        </ol>
        <label className="mm-dock-add">
          <Plus size={16} aria-hidden="true" />
          <select className="mm-select" aria-label="افزودن صفحه به منوی پایین" value="" disabled={list.length >= max || free.length === 0} data-testid={`dock-admin-${bp}-add`}
            onChange={(e) => { const v = e.target.value; if (v) setList(bp, (l) => [...l, v]); }}>
            <option value="">{list.length >= max ? 'همه‌ی جایگاه‌ها پر است' : 'افزودن صفحه…'}</option>
            {free.map((h) => <option key={h} value={h}>{nameOf(h)}</option>)}
          </select>
        </label>
        <div className="mm-dock-prev" aria-hidden="true">{list.map((h) => <span key={h}>{nameOf(h)}</span>)}<span className="more">بیشتر</span></div>
      </section>
    );
  };
  return (
    <div className="mm-card" data-testid="dock-admin">
      <div className="mm-card-head">
        <b>منوی پایین کارشناسان فروش</b>
        <div className="mm-actions">
          {dirty ? <span className="mm-dirty" role="status">تغییرات ذخیره نشده</span> : null}
          <button type="button" className="mm-btn" onClick={() => setConfirmReset(true)} disabled={saving} data-testid="dock-admin-reset"><RotateCcw size={18} aria-hidden="true" />بازگشت به پیش‌فرض</button>
          <button type="button" className="mm-btn mm-gold" onClick={save} disabled={saving || !dirty} data-testid="dock-admin-save"><Save size={18} aria-hidden="true" />{saving ? 'در حال ذخیره…' : 'ذخیره برای همه'}</button>
        </div>
      </div>
      <p className="mm-hint">صفحه‌های منوی پایین و جای هرکدام را جدا برای دسکتاپ و موبایل انتخاب کنید (از راست به چپ). بقیه‌ی صفحه‌ها در «بیشتر» می‌آیند. کارشناس فقط صفحه‌هایی را می‌بیند که به آن‌ها دسترسی دارد.</p>
      <div className="mm-dock-grid">{col('desktop')}{col('mobile')}</div>
      {confirmReset ? (
        <Modal title="منوی پایین به پیش‌فرض برگردد؟" onClose={() => setConfirmReset(false)} testId="dock-admin-confirm">
          <p className="mm-confirm-text">ترتیب پیش‌فرض برای همه‌ی کارشناسان فروش نمایش داده می‌شود.</p>
          <div className="form-footer">
            <button type="button" className="btn btn-primary" data-testid="dock-admin-confirm-yes" onClick={() => { setConfirmReset(false); void doReset(); }}>بازگشت به پیش‌فرض</button>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirmReset(false)}>انصراف</button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
