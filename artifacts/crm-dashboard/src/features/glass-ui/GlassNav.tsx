/**
 * t1082 «ظاهر شیشه‌ای» — glass sidebar (272px, rail 96px), accordion of the 7 groups, rail flyouts, search, avatar menu,
 * and on phones the glass tab bar + «بیشتر» sheet with the same groups. Rendered ONLY while flag.crm_glass_ui_v1 is ON.
 * Items come in already permission-filtered (CrmShell navItems → buildGlassMenu); this file never adds an item.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import {
  BarChart3, ChevronDown, Monitor, Moon, Sun, ChevronsLeft, ChevronsRight, Coins, Filter, Folder, List, ListChecks, LogOut, MessagesSquare, MoreHorizontal, Pencil, Search,
  Settings, SlidersHorizontal, Star, UsersRound, X, type LucideIcon,
} from 'lucide-react';
import { UserAvatar } from '@/components/UserAvatar';
import { useThemePref } from '@/theme/DarkThemeBoot';
import { THEME_LABELS, THEME_PREFS, type ThemePref } from '@/theme/dark-theme';
import { MENU_ADMIN_HREF, activeGroupOf, type GlassGroup } from './menu-tree';
import './glass.css';

export const GROUP_ICONS: Record<string, LucideIcon> = {
  check: ListChecks, funnel: Filter, users: UsersRound, chat: MessagesSquare, money: Coins, chart: BarChart3, gear: Settings, folder: Folder, star: Star, list: List,
};
export const groupIcon = (k: string): LucideIcon => GROUP_ICONS[k] ?? Folder;

type Item = { href: string; label: string; icon: LucideIcon };
type Props<T extends Item> = {
  groups: GlassGroup<T>[];
  location: string;
  isActive: (href: string) => boolean;
  renderLink: (item: T, mobile: boolean, compact?: boolean) => ReactNode;
  phone: boolean;
  /** t1082 r2: phone tab bar hrefs in order — the bottom-nav-v2 per-role default (admin / expert); missing items are skipped. */
  phoneTabs?: string[][];
  user: { id?: string | number; name: string; roleName: string } | null;
  menuAdmin: boolean;
  onProfile: () => void;
  onLogout: () => void;
  logoutPending: boolean;
  logoUrl: string;
  /** e.g. the assistant-dock slot, shown above the user card */
  extra?: ReactNode;
  /** t1082 r3: phone «بیشتر» sheet — assistant + chat slots (they do not fit in the 390 top bar) */
  sheetExtra?: ReactNode;
};

/** Tab labels = bottom-nav-v2 wording (HANDOFF §3.10). */
export const TAB_LABELS: Record<string, string> = { '/today': 'امروز', '/': 'امروز', '/payment-orders': 'دستور پرداخت', '/loan-applications': 'پرونده‌ها', '/customers': 'مشتری‌ها', '/bale-bot': 'ربات بله', '/internal-chat': 'داخلی' };
const RAIL_KEY = 'nafis.glass.rail';
const readRail = () => { try { return localStorage.getItem(RAIL_KEY) === '1'; } catch { return false; } };
const fa = (n: number) => n.toLocaleString('fa-IR');

function useOutside(open: boolean, refs: Array<React.RefObject<HTMLElement | null>>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!refs.some((r) => r.current?.contains(e.target as Node))) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', onDown); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** «نمای برنامه» — the ONE theme control under glass (Armita r2): the same three choices as the old account-menu switcher
 *  (روشن / تیره / مطابق سیستم), same per-user preference. The old three-way switch in the top-bar account menu is hidden under glass. */
export function GlassThemeSwitch({ userId }: { userId: string | number | undefined }) {
  const [pref, setPref] = useThemePref(userId);
  const icons: Record<ThemePref, LucideIcon> = { light: Sun, dark: Moon, system: Monitor };
  return (
    <div className="gl-theme" role="radiogroup" aria-label="نمای برنامه" data-testid="glass-theme-switch">
      <span className="gl-theme-title" aria-hidden="true">نمای برنامه</span>
      <div className="gl-theme-seg">
        {THEME_PREFS.map((t) => {
          const Icon = icons[t];
          return (
            <button key={t} type="button" role="radio" aria-checked={pref === t} className={`gl-theme-opt${pref === t ? ' on' : ''}`} data-testid={`glass-theme-${t}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setPref(t); }}>
              <Icon size={15} aria-hidden="true" /><span>{THEME_LABELS[t]}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function AvatarMenu({ user, menuAdmin, onProfile, onLogout, logoutPending, close }: { user: NonNullable<Props<Item>['user']>; menuAdmin: boolean; onProfile: () => void; onLogout: () => void; logoutPending: boolean; close: () => void }) {
  return (
    <div className="gl-avatar-menu" role="menu" aria-label="منوی حساب کاربری" data-testid="glass-avatar-menu">
      <div className="gl-am-head"><UserAvatar userId={user.id == null ? null : Number(user.id)} name={user.name} size={40} /><div><b>{user.name}</b><span>{user.roleName}</span></div></div>
      <GlassThemeSwitch userId={user.id} />
      {menuAdmin ? <Link href={MENU_ADMIN_HREF} className="gl-am-item" role="menuitem" onClick={close} data-testid="glass-am-menus"><SlidersHorizontal size={18} aria-hidden="true" />مدیریت منوها</Link> : null}
      <button type="button" className="gl-am-item" role="menuitem" onClick={() => { close(); onProfile(); }} data-testid="glass-am-profile"><Pencil size={18} aria-hidden="true" />ویرایش کاربر</button>
      <button type="button" className="gl-am-item gl-am-logout" role="menuitem" disabled={logoutPending} onClick={onLogout} data-testid="glass-am-logout"><LogOut size={18} aria-hidden="true" />{logoutPending ? 'در حال خروج…' : 'خروج'}</button>
    </div>
  );
}

function Accordion<T extends Item>({ groups, isActive, renderLink, mobile, openId, setOpenId, activeId, prefix }: {
  groups: GlassGroup<T>[]; isActive: (h: string) => boolean; renderLink: Props<T>['renderLink']; mobile: boolean; openId: string | null; setOpenId: (id: string | null) => void; activeId: string | null; prefix: string;
}) {
  return <>{groups.map((g) => {
    const Icon = groupIcon(g.icon); const open = openId === g.id; const listId = `${prefix}gl-g-${g.id}`;
    return (
      <section key={g.id} className={`gl-group${open ? ' open' : ''}${activeId === g.id ? ' has-active' : ''}`} data-testid={`${prefix}glass-group-${g.id}`}>
        <button type="button" className="gl-group-head" aria-expanded={open} aria-controls={listId} onClick={() => setOpenId(open ? null : g.id)} data-testid={`${prefix}glass-group-toggle-${g.id}`}>
          <Icon className="gl-gicon" aria-hidden="true" /><span>{g.label}</span>
          <small className="gl-gcount" aria-label={`${fa(g.items.length)} مورد`}>{fa(g.items.length)}</small>
          <ChevronDown className="gl-chev" aria-hidden="true" />
        </button>
        {open ? <div id={listId} className="gl-items" role="list">{g.items.map((i) => <div role="listitem" key={i.href} className={isActive(i.href) ? 'is-active' : undefined}>{renderLink(i, mobile)}</div>)}</div> : null}
      </section>
    );
  })}</>;
}

export function GlassNav<T extends Item>(p: Props<T>) {
  const { groups, isActive, renderLink, location, phone, user } = p;
  const activeId = activeGroupOf(groups, isActive);
  const [openId, setOpenId] = useState<string | null>(activeId);
  // Only the current page's group opens by itself; the open state is not saved (HANDOFF §4.4).
  useEffect(() => { setOpenId(activeId); }, [activeId, location]);
  const [rail, setRailState] = useState(readRail);
  const setRail = (v: boolean) => { setRailState(v); try { localStorage.setItem(RAIL_KEY, v ? '1' : '0'); } catch { /* ignore */ } };
  const [flyout, setFlyout] = useState<string | null>(null);
  const [flyTop, setFlyTop] = useState(0);
  const [amOpen, setAmOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [q, setQ] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const flyRef = useRef<HTMLDivElement>(null), railRef = useRef<HTMLElement>(null), amRef = useRef<HTMLDivElement>(null), sheetRef = useRef<HTMLDivElement>(null), moreBtnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { setFlyout(null); setAmOpen(false); setMoreOpen(false); setQ(''); }, [location]);
  useOutside(Boolean(flyout), [flyRef, railRef], () => setFlyout(null));
  useOutside(amOpen, [amRef], () => setAmOpen(false));
  useOutside(moreOpen, [sheetRef, moreBtnRef], () => setMoreOpen(false));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (rail) setRail(false);
      e.preventDefault(); window.setTimeout(() => searchRef.current?.focus(), 0);
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [rail]); // eslint-disable-line react-hooks/exhaustive-deps
  const flat = useMemo(() => groups.flatMap((g) => g.items.map((i) => ({ item: i, group: g.label }))), [groups]);
  const hits = q.trim() ? flat.filter(({ item }) => item.label.includes(q.trim())) : null;
  const am = user && amOpen ? <AvatarMenu user={user} menuAdmin={p.menuAdmin} onProfile={p.onProfile} onLogout={p.onLogout} logoutPending={p.logoutPending} close={() => setAmOpen(false)} /> : null;

  if (phone) {
    // Tab bar (bottom-nav-v2 order): امروز · دستور پرداخت · پرونده‌ها · ربات بله · بیشتر — only items the user can already see.
    const all = groups.flatMap((g) => g.items);
    const pick = (...hrefs: string[]) => hrefs.map((h) => all.find((i) => i.href === h)).find(Boolean);
    const tabs = (p.phoneTabs ?? [['/today', '/'], ['/payment-orders'], ['/loan-applications', '/customers'], ['/bale-bot', '/internal-chat']]).map((hs) => pick(...hs)).filter((x): x is T => Boolean(x));
    const moreActive = !tabs.some((t) => isActive(t.href));
    return (
      <>
        <nav className="gl-tabs" aria-label="ناوبری اصلی" data-testid="glass-tabs">
          {tabs.map((t) => <div key={t.href} className={`gl-tab${isActive(t.href) ? ' on' : ''}`}>{renderLink({ ...t, label: TAB_LABELS[t.href] ?? t.label }, true)}</div>)}
          <button ref={moreBtnRef} type="button" className={`gl-tab gl-tab-more${moreOpen || moreActive ? ' on' : ''}`} aria-haspopup="dialog" aria-expanded={moreOpen} onClick={() => setMoreOpen((o) => !o)} data-testid="glass-more">
            <MoreHorizontal aria-hidden="true" /><span>بیشتر</span>
          </button>
        </nav>
        {moreOpen ? (
          <div className="gl-sheet-wrap">
            <div className="gl-sheet-backdrop" aria-hidden="true" onClick={() => setMoreOpen(false)} />
            <div ref={sheetRef} className="gl-sheet" role="dialog" aria-modal="true" aria-label="بیشتر" data-testid="glass-more-sheet">
              <div className="gl-sheet-grip" aria-hidden="true" />
              <header className="gl-sheet-head"><b>بیشتر</b><button type="button" className="gl-icon-btn" aria-label="بستن" onClick={() => setMoreOpen(false)}><X size={20} aria-hidden="true" /></button></header>
              {user ? (
                <div className="gl-sheet-account">
                  <UserAvatar userId={user.id == null ? null : Number(user.id)} name={user.name} size={40} /><div className="gl-sa-name"><b>{user.name}</b><span>{user.roleName}</span></div>
                  <GlassThemeSwitch userId={user.id} />
                </div>
              ) : null}
              {p.sheetExtra}
              <div className="gl-sheet-groups"><Accordion groups={groups} isActive={isActive} renderLink={renderLink} mobile openId={openId} setOpenId={setOpenId} activeId={activeId} prefix="m-" /></div>
              <div className="gl-sheet-foot">
                {p.menuAdmin ? <Link href={MENU_ADMIN_HREF} className="gl-am-item" data-testid="glass-sheet-menus"><SlidersHorizontal size={18} aria-hidden="true" />مدیریت منوها</Link> : null}
                <button type="button" className="gl-am-item" onClick={() => { setMoreOpen(false); p.onProfile(); }}><Pencil size={18} aria-hidden="true" />ویرایش کاربر</button>
                <button type="button" className="gl-am-item gl-am-logout" disabled={p.logoutPending} onClick={p.onLogout}><LogOut size={18} aria-hidden="true" />{p.logoutPending ? 'در حال خروج…' : 'خروج'}</button>
              </div>
            </div>
          </div>
        ) : null}
      </>
    );
  }

  const flyGroup = flyout ? groups.find((g) => g.id === flyout) : null;
  return (
    <aside ref={railRef} className={`gl-side${rail ? ' rail' : ''}`} data-testid="glass-sidebar" data-rail={rail ? '1' : '0'}>
      <div className="gl-brand">
        <span className="gl-logo" aria-hidden="true">ن</span>
        {rail ? null : <b className="gl-brand-name">نفیس وام</b>}
        <button type="button" className="gl-icon-btn gl-collapse" aria-label={rail ? 'باز کردن منو' : 'جمع کردن منو'} title={rail ? 'باز کردن منو' : 'جمع کردن منو'} onClick={() => { setFlyout(null); setRail(!rail); }} data-testid="glass-rail-toggle">
          {rail ? <ChevronsLeft aria-hidden="true" /> : <ChevronsRight aria-hidden="true" />}
        </button>
      </div>
      {rail ? (
        <nav className="gl-rail" aria-label="ناوبری اصلی">
          {groups.map((g) => {
            const Icon = groupIcon(g.icon);
            return (
              <button key={g.id} type="button" className={`gl-rail-btn${flyout === g.id ? ' open' : ''}${activeId === g.id ? ' has-active' : ''}`} aria-label={g.label} title={g.label} aria-haspopup="menu" aria-expanded={flyout === g.id}
                onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setFlyTop(Math.max(14, Math.min(r.top - 8, window.innerHeight - 120))); setFlyout(flyout === g.id ? null : g.id); }} data-testid={`glass-rail-${g.id}`}>
                <Icon aria-hidden="true" />{activeId === g.id ? <i className="gl-dot" aria-hidden="true" /> : null}
              </button>
            );
          })}
        </nav>
      ) : (
        <>
          <label className="gl-search">
            <Search size={18} aria-hidden="true" />
            <input ref={searchRef} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="جستجو در منو" aria-label="جستجو در منو" data-testid="glass-search"
              onKeyDown={(e) => { if (e.key === 'Escape') { setQ(''); (e.target as HTMLInputElement).blur(); } }} />
            <kbd aria-hidden="true">/</kbd>
          </label>
          <nav className="gl-nav" aria-label="ناوبری اصلی">
            {hits ? (
              <div className="gl-items gl-hits" role="list" data-testid="glass-search-results">
                {hits.length ? hits.map(({ item, group }) => <div role="listitem" key={item.href} className="gl-hit">{renderLink(item, false)}<small>{group}</small></div>) : <p className="gl-empty">موردی پیدا نشد.</p>}
              </div>
            ) : <Accordion groups={groups} isActive={isActive} renderLink={renderLink} mobile={false} openId={openId} setOpenId={setOpenId} activeId={activeId} prefix="" />}
          </nav>
        </>
      )}
      {flyGroup ? (
        <div ref={flyRef} className="gl-flyout" role="menu" aria-label={flyGroup.label} style={{ top: flyTop }} data-testid={`glass-flyout-${flyGroup.id}`}>
          <b className="gl-fly-title">{flyGroup.label}</b>
          <div className="gl-items">{flyGroup.items.map((i) => <div role="menuitem" key={i.href} className={isActive(i.href) ? 'is-active' : undefined}>{renderLink(i, false)}</div>)}</div>
        </div>
      ) : null}
      {p.extra}{/* t1082 r3: also in the collapsed rail (icon only, via CSS) */}
      {user ? (
        <div ref={amRef} className="gl-user-wrap">
          {am}
          <button type="button" className="gl-user" aria-haspopup="menu" aria-expanded={amOpen} onClick={() => setAmOpen((o) => !o)} data-testid="glass-user-card" title={user.name}>
            <UserAvatar userId={user.id == null ? null : Number(user.id)} name={user.name} size={rail ? 40 : 38} />
            {rail ? null : <span className="gl-user-txt"><b>{user.name}</b><small>{user.roleName}</small></span>}
            {rail ? null : <ChevronDown className="gl-chev" aria-hidden="true" />}
          </button>
        </div>
      ) : null}
    </aside>
  );
}
