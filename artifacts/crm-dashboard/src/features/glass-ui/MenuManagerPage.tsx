/**
 * t1082 «مدیریت منوها» (/settings/menus) — plain admin only, flag.crm_glass_ui_v1 ON only (server: 404 while OFF, 403 for anyone else).
 * DISPLAY ONLY: show/hide, delete (soft, restorable), reorder, move between groups, per-role visibility, rename, reset to default.
 * It never grants access — an item enabled for a role still needs that role's server permission to appear, and a hidden item's route stays reachable.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, FolderPlus, GripVertical, RotateCcw, Save, Trash2, Undo2 } from 'lucide-react';
import NotFound from '@/pages/not-found';
import { Modal } from '@/components/DataTools';
import { toast } from '@/hooks/use-toast';
import { GLASS_ME_KEY, menuAdminApi, useGlassMe, MenuApiError, type AdminMenuConfig, type MenuConfig, type MenuGroupCfg, type MenuItemCfg, type MenuRole } from './api';
import { DEFAULT_GROUPS, HREF_LABELS, MENU_ADMIN_HREF, REMOVED_LABELS } from './menu-tree';
import { groupIcon } from './GlassNav';
import { MenuAdminTabs } from './DockManagerSection';
import './menu-manager.css';

const ROLES: Array<{ id: MenuRole; label: string }> = [{ id: 'expert', label: 'کارشناس' }, { id: 'sales_manager', label: 'مدیر فروش' }, { id: 'admin', label: 'مدیر' }];
const ALL_ROLES: MenuRole[] = ['expert', 'sales_manager', 'admin'];
const fa = (n: number) => n.toLocaleString('fa-IR');
const defaultConfig = (defs: AdminMenuConfig['defaults']['groups'] = DEFAULT_GROUPS): MenuConfig => ({
  version: 1,
  groups: defs.map((g) => ({ id: g.id, label: g.label, icon: g.icon, hidden: false, roles: [...ALL_ROLES], items: g.hrefs.map((href) => ({ href, label: null, hidden: false, roles: [...ALL_ROLES], removed: false })) })),
});
/** Pages added in code after the last save join their default group (same rule as the live menu). */
function withNewPages(cfg: MenuConfig, defs: AdminMenuConfig['defaults']['groups']): MenuConfig {
  const have = new Set(cfg.groups.flatMap((g) => g.items.map((i) => i.href)));
  const groups = cfg.groups.map((g) => ({ ...g, items: [...g.items] }));
  for (const d of defs) for (const href of d.hrefs) if (!have.has(href)) (groups.find((g) => g.id === d.id) ?? groups[groups.length - 1]).items.push({ href, label: null, hidden: false, roles: [...ALL_ROLES], removed: false });
  return { version: 1, groups };
}
const locked = (href: string) => href === MENU_ADMIN_HREF;
const move = <T,>(arr: T[], i: number, d: number) => { const j = i + d; if (j < 0 || j >= arr.length) return arr; const a = [...arr]; [a[i], a[j]] = [a[j], a[i]]; return a; };

function Toggle({ on, onChange, label, disabled, testId }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; testId?: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} title={label} disabled={disabled} className={`mm-toggle${on ? ' on' : ''}`} onClick={() => onChange(!on)} data-testid={testId}><span /></button>;
}
function RoleChips({ roles, onChange, lockAdmin }: { roles: MenuRole[]; onChange: (r: MenuRole[]) => void; lockAdmin?: boolean }) {
  return <div className="mm-roles" role="group" aria-label="نقش‌ها">{ROLES.map((r) => {
    const on = roles.includes(r.id); const dis = lockAdmin && r.id === 'admin';
    return <button key={r.id} type="button" aria-pressed={on} disabled={dis} className={`mm-role${on ? ' on' : ''}`} onClick={() => onChange(on ? roles.filter((x) => x !== r.id) : ALL_ROLES.filter((x) => x === r.id || roles.includes(x)))}>{r.label}</button>;
  })}</div>;
}

export default function MenuManagerPage() {
  const me = useGlassMe(true);
  const qc = useQueryClient();
  const [server, setServer] = useState<AdminMenuConfig | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [draft, setDraft] = useState<MenuConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<null | { kind: 'item'; g: number; i: number } | { kind: 'reset' } | { kind: 'group'; g: number }>(null);
  const enabled = me.data?.enabled === true;
  const load = () => menuAdminApi.get().then((s) => { setServer(s); setDraft(withNewPages(s.config ?? defaultConfig(s.defaults.groups), s.defaults.groups)); setErr(null); }).catch((e: unknown) => setErr(e instanceof Error ? e.message : 'بارگذاری نشد.'));
  useEffect(() => { if (enabled && me.data?.menuAdmin) void load(); }, [enabled, me.data?.menuAdmin]); // eslint-disable-line react-hooks/exhaustive-deps
  const baseline = useMemo(() => (server ? JSON.stringify(withNewPages(server.config ?? defaultConfig(server.defaults.groups), server.defaults.groups)) : ''), [server]);
  const dirty = Boolean(draft && server && JSON.stringify(draft) !== baseline);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h); return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  if (me.isLoading) return <div className="mm-page" aria-busy="true" />;
  if (!enabled) return <NotFound />;
  if (!me.data?.menuAdmin) return <div className="mm-page"><div className="mm-card mm-denied" role="alert" data-testid="menu-admin-denied">این صفحه فقط برای مدیر است.</div></div>;
  if (err && !draft) return <div className="mm-page"><div className="mm-card mm-denied" role="alert">{err}</div></div>;
  if (!draft || !server) return <div className="mm-page" aria-busy="true"><div className="mm-card mm-skel" /></div>;

  const setG = (g: number, f: (x: MenuGroupCfg) => MenuGroupCfg) => setDraft({ ...draft, groups: draft.groups.map((x, k) => (k === g ? f(x) : x)) });
  const setI = (g: number, i: number, f: (x: MenuItemCfg) => MenuItemCfg) => setG(g, (x) => ({ ...x, items: x.items.map((y, k) => (k === i ? f(y) : y)) }));
  const moveItemTo = (g: number, i: number, to: string) => {
    const item = draft.groups[g].items[i]; const t = draft.groups.findIndex((x) => x.id === to); if (t < 0 || t === g) return;
    setDraft({ ...draft, groups: draft.groups.map((x, k) => (k === g ? { ...x, items: x.items.filter((_, j) => j !== i) } : k === t ? { ...x, items: [...x.items, item] } : x)) });
  };
  const addGroup = () => {
    let n = 1; while (draft.groups.some((g) => g.id === `g${n}`)) n++;
    setDraft({ ...draft, groups: [...draft.groups, { id: `g${n}`, label: `دسته‌ی تازه ${fa(n)}`, icon: 'folder', hidden: false, roles: [...ALL_ROLES], items: [] }] });
  };
  const removed = draft.groups.flatMap((g, gi) => g.items.map((it, ii) => ({ it, gi, ii, group: g.label }))).filter((x) => x.it.removed);
  const save = async () => {
    setSaving(true);
    try { await menuAdminApi.save(draft, server.revision); toast({ description: 'منو برای همه ذخیره شد.' }); await load(); void qc.invalidateQueries({ queryKey: GLASS_ME_KEY }); }
    catch (e) { toast({ description: e instanceof MenuApiError ? e.message : 'ذخیره انجام نشد.', variant: 'destructive' }); }
    finally { setSaving(false); }
  };
  const doReset = async () => {
    setSaving(true);
    try { await menuAdminApi.reset(); toast({ description: 'منو به پیش‌فرض برگشت.' }); await load(); void qc.invalidateQueries({ queryKey: GLASS_ME_KEY }); }
    catch (e) { toast({ description: e instanceof MenuApiError ? e.message : 'انجام نشد.', variant: 'destructive' }); }
    finally { setSaving(false); }
  };

  return (
    <div className="mm-page" data-testid="page-menu-admin">
      <MenuAdminTabs dockAdmin={Boolean(me.data?.dockAdmin)}>{/* t1105 r3: second tab «منوی پایین کارشناسان فروش»; no tabs while flag.crm_glass_expert_dock_v1 is OFF */}
      <div className="mm-bar">
        <p className="mm-hint">ترتیب، دسته و نمایش منو را برای هر نقش تنظیم کنید. این تنظیمات فقط نمایش را عوض می‌کند و به کسی دسترسی تازه نمی‌دهد.</p>
        <div className="mm-actions">
          {dirty ? <span className="mm-dirty" role="status">تغییرات ذخیره نشده</span> : null}
          <button type="button" className="mm-btn" onClick={() => setConfirm({ kind: 'reset' })} disabled={saving} data-testid="menu-admin-reset"><RotateCcw size={18} aria-hidden="true" />بازگشت به پیش‌فرض</button>
          <button type="button" className="mm-btn mm-gold" onClick={save} disabled={saving || !dirty} data-testid="menu-admin-save"><Save size={18} aria-hidden="true" />{saving ? 'در حال ذخیره…' : 'ذخیره برای همه'}</button>
        </div>
      </div>
      <div className="mm-card">
        <div className="mm-card-head"><b>گروه‌ها و آیتم‌های منو</b><button type="button" className="mm-btn mm-ghost" onClick={addGroup} data-testid="menu-admin-add-group"><FolderPlus size={18} aria-hidden="true" />گروه جدید</button></div>
        {draft.groups.map((g, gi) => {
          const Icon = groupIcon(g.icon); const live = g.items.filter((i) => !i.removed);
          const hasLocked = g.items.some((i) => locked(i.href));
          return (
            <section key={g.id} className={`mm-group${g.hidden ? ' is-off' : ''}`} data-testid={`menu-admin-group-${g.id}`}>
              <div className="mm-row mm-grow">
                <GripVertical className="mm-grip" size={18} aria-hidden="true" />
                <span className="mm-gicon"><Icon size={18} aria-hidden="true" /></span>
                <input className="mm-name" value={g.label} aria-label="نام گروه" maxLength={40} onChange={(e) => setG(gi, (x) => ({ ...x, label: e.target.value }))} />
                <small className="mm-count">{fa(live.length)} آیتم</small>
                <RoleChips roles={g.roles} onChange={(roles) => setG(gi, (x) => ({ ...x, roles }))} lockAdmin={hasLocked} />
                <Toggle on={!g.hidden} label={g.hidden ? 'نمایش گروه' : 'پنهان کردن گروه'} disabled={hasLocked} onChange={(v) => setG(gi, (x) => ({ ...x, hidden: !v }))} />
                <button type="button" className="mm-ib" aria-label="بالا" disabled={gi === 0} onClick={() => setDraft({ ...draft, groups: move(draft.groups, gi, -1) })}><ArrowUp size={17} /></button>
                <button type="button" className="mm-ib" aria-label="پایین" disabled={gi === draft.groups.length - 1} onClick={() => setDraft({ ...draft, groups: move(draft.groups, gi, 1) })}><ArrowDown size={17} /></button>
                <button type="button" className="mm-ib mm-del" aria-label="حذف گروه" title={g.items.length ? 'اول آیتم‌های این گروه را به گروه دیگری ببرید' : 'حذف گروه'} disabled={g.items.length > 0} onClick={() => setConfirm({ kind: 'group', g: gi })}><Trash2 size={17} /></button>
              </div>
              {g.items.map((it, ii) => it.removed ? null : (
                <div key={it.href} className={`mm-row mm-irow${it.hidden ? ' is-off' : ''}`} data-testid={`menu-admin-item-${it.href}`}>
                  <GripVertical className="mm-grip" size={16} aria-hidden="true" />
                  <input className="mm-name mm-iname" value={it.label ?? ''} placeholder={HREF_LABELS[it.href] ?? it.href} aria-label={`نام نمایشی ${HREF_LABELS[it.href] ?? ''}`} maxLength={60} onChange={(e) => setI(gi, ii, (x) => ({ ...x, label: e.target.value || null }))} />
                  {locked(it.href) ? <span className="mm-lockchip">فقط مدیر</span> : null}
                  <RoleChips roles={it.roles} onChange={(roles) => setI(gi, ii, (x) => ({ ...x, roles }))} lockAdmin={locked(it.href)} />
                  <select className="mm-select" aria-label="انتقال به گروه" value={g.id} onChange={(e) => moveItemTo(gi, ii, e.target.value)}>
                    {draft.groups.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                  </select>
                  <Toggle on={!it.hidden} label={it.hidden ? 'نمایش آیتم' : 'پنهان کردن آیتم'} disabled={locked(it.href)} onChange={(v) => setI(gi, ii, (x) => ({ ...x, hidden: !v }))} />
                  <button type="button" className="mm-ib" aria-label="بالا" disabled={ii === 0} onClick={() => setG(gi, (x) => ({ ...x, items: move(x.items, ii, -1) }))}><ArrowUp size={16} /></button>
                  <button type="button" className="mm-ib" aria-label="پایین" disabled={ii === g.items.length - 1} onClick={() => setG(gi, (x) => ({ ...x, items: move(x.items, ii, 1) }))}><ArrowDown size={16} /></button>
                  <button type="button" className="mm-ib mm-del" aria-label="حذف آیتم" disabled={locked(it.href)} onClick={() => setConfirm({ kind: 'item', g: gi, i: ii })} data-testid={`menu-admin-del-${it.href}`}><Trash2 size={16} /></button>
                </div>
              ))}
              {live.length === 0 ? <p className="mm-empty">این گروه خالی است.</p> : null}
            </section>
          );
        })}
      </div>
      {removed.length ? (
        <div className="mm-card" data-testid="menu-admin-removed">
          <div className="mm-card-head"><b>حذف‌شده‌ها</b><small>با «بازگرداندن» دوباره به گروه خودش برمی‌گردد. صفحه حذف نمی‌شود.</small></div>
          {removed.map(({ it, gi, ii, group }) => (
            <div key={it.href} className="mm-row mm-irow">
              <span className="mm-rname">{it.label ?? HREF_LABELS[it.href] ?? it.href}</span><small className="mm-count">{group}</small>
              <button type="button" className="mm-btn mm-ghost" onClick={() => setI(gi, ii, (x) => ({ ...x, removed: false }))}><Undo2 size={16} aria-hidden="true" />بازگرداندن</button>
            </div>
          ))}
        </div>
      ) : null}
      <div className="mm-card" data-testid="menu-admin-mohammad">
        <div className="mm-card-head"><b>حذف‌شده به تصمیم محمد</b></div>
        <div className="mm-mgrid">
          {REMOVED_LABELS.map((r) => (
            <div key={r.href} className="mm-mrow"><b>{r.label}</b>{r.tab ? <span className="mm-chip mm-chip-blue">تبدیل به تب</span> : <span className="mm-chip">حذف از منو</span>}{r.tab ? <small>{r.tab}</small> : null}</div>
          ))}
        </div>
      </div>
      </MenuAdminTabs>
      {confirm ? (
        <Modal title={confirm.kind === 'reset' ? 'منو به پیش‌فرض برگردد؟' : confirm.kind === 'group' ? 'این گروه حذف شود؟' : 'این آیتم از منوی همه حذف شود؟'} onClose={() => setConfirm(null)} testId="menu-admin-confirm">
          <p className="mm-confirm-text">{confirm.kind === 'reset' ? 'همه‌ی تغییرات ذخیره‌شده پاک می‌شود و منوی پیش‌فرض برای همه نمایش داده می‌شود.' : confirm.kind === 'group' ? 'گروه خالی از منو برداشته می‌شود.' : 'آیتم به «حذف‌شده‌ها» می‌رود و از همان‌جا قابل بازگرداندن است. صفحه و دسترسی آن تغییری نمی‌کند.'}</p>
          <div className="form-footer">
            <button type="button" className="btn btn-primary" data-testid="menu-admin-confirm-yes" onClick={() => {
              const c = confirm; setConfirm(null);
              if (c.kind === 'reset') void doReset();
              else if (c.kind === 'group') setDraft({ ...draft, groups: draft.groups.filter((_, k) => k !== c.g) });
              else setI(c.g, c.i, (x) => ({ ...x, removed: true }));
            }}>{confirm.kind === 'reset' ? 'بازگشت به پیش‌فرض' : 'حذف'}</button>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirm(null)}>انصراف</button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
