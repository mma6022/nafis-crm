/**
 * t1105 r3 «مدیریت منوها › منوی پایین کارشناسان فروش» (Mohammad t534u, Armita mockup expert-dock/admin.html, HANDOFF §8.12).
 * Plain admin only; rendered only while the server sends dockAdmin (flag.crm_glass_expert_dock_v1 ON → nothing here while OFF).
 * Two tabs: «گروه‌ها و آیتم‌های منو» (the existing page) and «منوی پایین کارشناسان فروش».
 * Each size (desktop / mobile) has «در منوی پایین (از راست به چپ)» and «در «بیشتر»»; a live preview on the side.
 * «امروز» is locked first («همیشه در منو»); «بیشتر» is a fixed last row and is never saved; a page in the dock is not repeated in «بیشتر».
 * Save model unchanged: revision, 409 on a stale revision, audit in menu_config_audit. DISPLAY ONLY — never grants access.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, GripVertical, RotateCcw, Save } from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import { GLASS_ME_KEY, MenuApiError, dockAdminApi, type AdminDockConfig, type DockConfig } from './api';
import { HREF_LABELS } from './menu-tree';
import { dockLabelOf, faDigits } from './expert-dock-model';
import { DockIc, TILE_ICON } from './ExpertDock';
import './dock-admin.css';

type Bp = 'desktop' | 'mobile';
const BPS: Bp[] = ['desktop', 'mobile'];
const BP_FA: Record<Bp, string> = { desktop: 'دسکتاپ', mobile: 'موبایل' };
const TODAY = '/today';
const nameOf = (h: string) => (h === TODAY ? 'امروز' : dockLabelOf(h, HREF_LABELS));
const iconOf = (h: string) => TILE_ICON[h] ?? 'dot';
const MSG = {
  today: '«امروز» از منوی پایین برداشته نمی‌شود.',
  mobFull: 'موبایل حداکثر ۴ صفحه در منوی پایین دارد؛ جایگاه آخر «بیشتر» است. اول یکی را بردارید.',
  deskFull: 'دسکتاپ حداکثر ۷ صفحه در منوی پایین دارد. اول یکی را بردارید.',
};

/** Tabs for «مدیریت منوها». Without dockAdmin (sub-flag OFF) the children render exactly as before — no tabs. */
export function MenuAdminTabs({ dockAdmin, children }: { dockAdmin: boolean; children: ReactNode }) {
  const [tab, setTab] = useState<'groups' | 'dock'>('groups');
  if (!dockAdmin) return <>{children}</>;
  return (
    <>
      <div className="dka-tabs" role="tablist" aria-label="بخش‌های مدیریت منوها" data-testid="menu-admin-tabs">
        <button type="button" role="tab" id="mm-tab-groups" aria-selected={tab === 'groups'} aria-controls="mm-pane-groups" onClick={() => setTab('groups')} data-testid="menu-admin-tab-groups">گروه‌ها و آیتم‌های منو</button>
        <button type="button" role="tab" id="mm-tab-dock" aria-selected={tab === 'dock'} aria-controls="mm-pane-dock" onClick={() => setTab('dock')} data-testid="menu-admin-tab-dock">منوی پایین کارشناسان فروش</button>
      </div>
      <div role="tabpanel" id="mm-pane-groups" aria-labelledby="mm-tab-groups" hidden={tab !== 'groups'} className="dka-pane">{children}</div>
      <div role="tabpanel" id="mm-pane-dock" aria-labelledby="mm-tab-dock" hidden={tab !== 'dock'} className="dka-pane"><DockManagerSection /></div>
    </>
  );
}

export function DockManagerSection() {
  const qc = useQueryClient();
  const [server, setServer] = useState<AdminDockConfig | null | undefined>(undefined);
  const [draft, setDraft] = useState<DockConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [pv, setPv] = useState<Bp>('desktop');
  const [msg, setMsg] = useState<Partial<Record<Bp, { text: string; ok: boolean }>>>({});
  const drag = useRef<{ bp: Bp; h: string } | null>(null);
  const load = () => dockAdminApi.get().then((s) => { setServer(s); setDraft(s ? (s.config ?? { version: 1, desktop: [...s.defaults.desktop], mobile: [...s.defaults.mobile] }) : null); })
    .catch(() => setServer(null));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const baseline = useMemo(() => (server ? JSON.stringify(server.config ?? { version: 1, desktop: server.defaults.desktop, mobile: server.defaults.mobile }) : ''), [server]);
  if (!server || !draft) return null;
  const dirty = JSON.stringify(draft) !== baseline;
  const say = (bp: Bp, text: string, ok = false) => { setMsg((m) => ({ ...m, [bp]: { text, ok } })); window.setTimeout(() => setMsg((m) => ({ ...m, [bp]: undefined })), 3600); };
  const setList = (bp: Bp, l: string[]) => setDraft({ ...draft, [bp]: l });
  const pool = (bp: Bp) => server.candidates.filter((h) => h !== '/internal-chat' && h !== '/chat' && !draft[bp].includes(h));

  const move = (bp: Bp, h: string, d: number) => {
    const L = draft[bp]; const i = L.indexOf(h); const j = i + d;
    if (h === TODAY || i < 0 || j < 1 || j >= L.length) return; // nothing goes before «امروز»
    const a = [...L]; [a[i], a[j]] = [a[j], a[i]]; setList(bp, a);
  };
  const toMore = (bp: Bp, h: string) => {
    if (h === TODAY) { say(bp, MSG.today); return; }
    setList(bp, draft[bp].filter((x) => x !== h)); say(bp, `«${nameOf(h)}» به «بیشتر» رفت.`, true);
  };
  const toDock = (bp: Bp, h: string) => {
    const L = draft[bp];
    if (L.length >= server.max[bp]) { say(bp, bp === 'mobile' ? MSG.mobFull : MSG.deskFull); return; }
    setList(bp, [...L, h]); say(bp, `«${nameOf(h)}» به منوی پایین اضافه شد.`, true);
  };
  const drop = (bp: Bp, target: string) => {
    const d = drag.current; drag.current = null;
    if (!d || d.bp !== bp || d.h === target || target === TODAY || d.h === TODAY) return;
    const L = [...draft[bp]]; const from = L.indexOf(d.h); let to = L.indexOf(target);
    if (from < 0 || to < 1) return;
    L.splice(from, 1); to = L.indexOf(target); L.splice(to + (from < to ? 1 : 0), 0, d.h); setList(bp, L);
  };
  const save = async () => {
    setSaving(true);
    try { await dockAdminApi.save(draft, server.revision); toast({ description: 'منوی پایین کارشناسان فروش ذخیره شد.' }); await load(); void qc.invalidateQueries({ queryKey: GLASS_ME_KEY }); }
    catch (e) { toast({ description: e instanceof MenuApiError ? e.message : 'ذخیره انجام نشد.', variant: 'destructive' }); }
    finally { setSaving(false); }
  };
  // §8.12: «بازگشت به پیش‌فرض» only resets the draft; it applies when «ذخیره» is pressed.
  const resetDraft = () => { setDraft({ version: 1, desktop: [...server.defaults.desktop], mobile: [...server.defaults.mobile] }); toast({ description: 'پیش‌فرض برگشت؛ برای اعمال «ذخیره» را بزنید.' }); };

  const row = (bp: Bp, h: string, i: number, inDock: boolean) => {
    const L = draft[bp]; const lock = h === TODAY && inDock;
    return (
      <li key={h} className={`dka-row${inDock ? '' : ' pool'}`} data-testid={`dock-admin-${bp}-${inDock ? 'in' : 'more'}-${h}`}
        draggable={inDock && !lock}
        onDragStart={(e) => { if (!inDock || lock) { e.preventDefault(); return; } drag.current = { bp, h }; e.dataTransfer.effectAllowed = 'move'; }}
        onDragOver={(e) => { if (drag.current && drag.current.bp === bp && inDock && h !== TODAY) e.preventDefault(); }}
        onDrop={(e) => { e.preventDefault(); drop(bp, h); }}>
        <span className="dka-grip" aria-hidden="true"><GripVertical size={18} /></span>
        <span className="dka-pos" aria-hidden="true">{inDock ? faDigits(i + 1) : ''}</span>
        <span className="dka-ti" aria-hidden="true"><DockIc n={iconOf(h)} /></span>
        <span className="dka-nm">{nameOf(h)}{lock ? <span className="dka-tag">همیشه در منو</span> : null}</span>
        <span className="dka-ctl">
          {inDock ? <>
            <button type="button" className="dka-mini" aria-label={`انتقال «${nameOf(h)}» به راست`} disabled={lock || i <= 1} onClick={() => move(bp, h, -1)}><ChevronUp size={18} /></button>
            <button type="button" className="dka-mini" aria-label={`انتقال «${nameOf(h)}» به چپ`} disabled={lock || i === L.length - 1} onClick={() => move(bp, h, 1)}><ChevronDown size={18} /></button>
          </> : null}
          <button type="button" role="switch" className="dka-sw" aria-checked={inDock} disabled={lock}
            aria-label={lock ? `«امروز» همیشه در منوی پایین است` : `نمایش «${nameOf(h)}» در منوی پایین ${BP_FA[bp]}`}
            title={lock ? MSG.today : undefined}
            onClick={() => (inDock ? toMore(bp, h) : toDock(bp, h))} data-testid={`dock-admin-${bp}-switch-${h}`} />
        </span>
      </li>
    );
  };
  const list = (bp: Bp) => {
    const L = draft[bp]; const rest = pool(bp); const m = msg[bp];
    const cap = bp === 'mobile' ? `${faDigits(L.length)} از ${faDigits(server.max.mobile)} صفحه + «بیشتر»` : `${faDigits(L.length)} صفحه + «بیشتر»`;
    return (
      <section className="mm-card dka-card" data-testid={`dock-admin-${bp}`} aria-label={`منوی پایین ${BP_FA[bp]}`}>
        <div className="dka-ch"><h2>{BP_FA[bp]}</h2><span className={`dka-cap${bp === 'mobile' && L.length >= server.max.mobile ? ' full' : ''}`}>{cap}</span></div>
        <div className="dka-sec">در منوی پایین (از راست به چپ)</div>
        <ul className="dka-list">
          {L.map((h, i) => row(bp, h, i, true))}
          <li className="dka-row dka-fixed" data-testid={`dock-admin-${bp}-fixed-more`}>
            <span className="dka-grip" aria-hidden="true"><GripVertical size={18} /></span>
            <span className="dka-pos" aria-hidden="true">{faDigits(L.length + 1)}</span>
            <span className="dka-ti" aria-hidden="true"><DockIc n="more" /></span>
            <span className="dka-nm">بیشتر<span className="dka-tag gold">{bp === 'mobile' ? 'ثابت، همیشه آخرین جایگاه' : 'ثابت، همیشه آخرین آیتم'}</span></span>
            <span className="dka-ctl" />
          </li>
        </ul>
        <div className="dka-sec">در «بیشتر»</div>
        <ul className="dka-list">
          {rest.length ? rest.map((h) => row(bp, h, -1, false)) : <li className="dka-row empty">همه‌ی صفحه‌ها در منوی پایین هستند</li>}
        </ul>
        {m ? <div className={`dka-msg${m.ok ? ' ok' : ''}`} role="status">{m.text}</div> : null}
      </section>
    );
  };
  const preview = (bp: Bp) => {
    const L = draft[bp]; const rest = pool(bp);
    return (
      <div className={`dka-stage ${bp === 'desktop' ? 'desk' : 'mob'}`} hidden={pv !== bp} data-testid={`dock-admin-preview-${bp}`}>
        <div className="dka-more-mini"><b>داخل «بیشتر»</b><div className="dka-chips">{rest.length ? rest.map((h) => <span key={h}><DockIc n={iconOf(h)} />{nameOf(h)}</span>) : <span>خالی</span>}</div></div>
        <div className="dka-dock-wrap">
          <nav className={`xd-dock dka-dock ${bp === 'mobile' ? 'mob' : ''}`} aria-label={`پیش‌نمایش منوی پایین ${BP_FA[bp]}`} style={{ ['--xd-cols' as string]: L.length } as CSSProperties}>
            {L.map((h) => (
              <span key={h} className={`xd-i${h === '/payment-orders' ? ' two' : ''}`} aria-current={h === TODAY ? 'page' : undefined}>
                <span className="xd-ic"><DockIc n={iconOf(h)} /></span><span className="xd-lb">{nameOf(h)}</span>
              </span>
            ))}
            <span className="xd-i xd-mo"><span className="xd-ic"><DockIc n="more" /></span><span className="xd-lb">بیشتر</span></span>
          </nav>
        </div>
      </div>
    );
  };
  return (
    <div className="dka" data-testid="dock-admin">
      <div className="dka-bar">
        <p className="mm-hint">صفحه‌های منوی پایین و جای هرکدام را جدا برای دسکتاپ و موبایل انتخاب کنید (از راست به چپ). بقیه‌ی صفحه‌ها در «بیشتر» می‌آیند. کارشناس فقط صفحه‌هایی را می‌بیند که به آن‌ها دسترسی دارد.</p>
        <div className="mm-actions">
          {dirty ? <span className="mm-dirty" role="status" data-testid="dock-admin-dirty">تغییرات ذخیره‌نشده</span> : null}
          <button type="button" className="mm-btn" onClick={resetDraft} disabled={saving} data-testid="dock-admin-reset"><RotateCcw size={18} aria-hidden="true" />بازگشت به پیش‌فرض</button>
          <button type="button" className="mm-btn mm-gold" onClick={save} disabled={saving || !dirty} data-testid="dock-admin-save"><Save size={18} aria-hidden="true" />{saving ? 'در حال ذخیره…' : 'ذخیره'}</button>
        </div>
      </div>
      <div className="dka-layout">
        <div className="dka-lists">{list('desktop')}{list('mobile')}</div>
        <div className="dka-pv-col xd-scope">
          <section className="mm-card dka-pv" aria-labelledby="dka-pv-h">
            <h2 id="dka-pv-h">پیش‌نمایش زنده
              <span className="dka-pv-switch" role="group" aria-label="اندازه‌ی پیش‌نمایش">
                {BPS.map((b) => <button key={b} type="button" aria-pressed={pv === b} onClick={() => setPv(b)}>{BP_FA[b]}</button>)}
              </span>
            </h2>
            {preview('desktop')}{preview('mobile')}
          </section>
        </div>
      </div>
    </div>
  );
}
