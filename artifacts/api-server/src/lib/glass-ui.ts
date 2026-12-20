/**
 * t1082 «ظاهر شیشه‌ای» (flag.crm_glass_ui_v1) — absent or ≠ '1' = OFF (default). Nothing is created, read or written while OFF.
 *
 * «مدیریت منوها» stores ONE global, DISPLAY-ONLY menu layout (menu_config, single row id=1) plus an append-only audit (menu_config_audit).
 * The layout can only re-order / re-group / re-label / hide items for a role. It never grants anything: the client applies it AFTER
 * the existing permission filter, and every route keeps its own server-side permission checks. Hiding an item never blocks its route.
 * Tables are created lazily on the first save (additive, CREATE TABLE IF NOT EXISTS, no DROP, no change to existing tables).
 */
import { execute, queryRow, runImmediateTransaction } from "./crm-db";
import type { AuthUser } from "./auth";

export const GLASS_UI_FLAG = "flag.crm_glass_ui_v1";
export const MENU_ADMIN_HREF = "/settings/menus";

export function glassUiOn(): boolean {
  try {
    return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [GLASS_UI_FLAG])?.value === "1";
  } catch {
    return false;
  }
}

/**
 * t1105 «منوی پایین کارشناس فروش» (HANDOFF §8): sub-flag, absent or ≠ '1' = OFF (default). Only means anything while GLASS_UI_FLAG is ON.
 * Display only: it swaps the glass sidebar for the bottom dock for users.role === 'salesperson' (expert / trainee). Nothing is written.
 */
export const EXPERT_DOCK_FLAG = "flag.crm_glass_expert_dock_v1";
export function expertDockFlagOn(): boolean {
  try {
    return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [EXPERT_DOCK_FLAG])?.value === "1";
  } catch {
    return false;
  }
}
/** Role rule (§8.2): salesperson only. admin / sales_manager (served as admin) / registrar / others keep the grouped sidebar. */
export const expertDockRole = (user: Pick<AuthUser, "role">): boolean => user.role === "salesperson";
/** Both flags ON + salesperson. */
export function expertDockFor(user: Pick<AuthUser, "role"> | undefined | null): boolean {
  return Boolean(user) && expertDockRole(user!) && glassUiOn() && expertDockFlagOn();
}

/** Display roles of the menu manager: کارشناس / مدیر فروش / مدیر. users.role='sales_manager' is served as role 'admin' with salesManager=true. */
export const MENU_ROLES = ["expert", "sales_manager", "admin"] as const;
export type MenuRole = (typeof MENU_ROLES)[number];
export function menuRoleOf(user: Pick<AuthUser, "role" | "salesManager">): MenuRole {
  if (user.role === "admin") return user.salesManager ? "sales_manager" : "admin";
  return "expert"; // salesperson, trainee, registrar (registrar behaves like an expert until Mohammad decides — HANDOFF §5.3)
}
/** «مدیریت منوها» is for the plain admin only (not «مدیر فروش»). */
export const isMenuAdmin = (user: Pick<AuthUser, "role" | "salesManager">) => user.role === "admin" && !user.salesManager;

/** Every href the menu may contain (= the code's nav items, after Mohammad's removals of 17 Azar 1405). Anything else is rejected. */
export const DEFAULT_GROUPS: Array<{ id: string; label: string; icon: string; hrefs: string[] }> = [
  { id: "daily", label: "کار روزانه", icon: "check", hrefs: ["/", "/today", "/my-queue", "/reminders", "/daily-plans"] },
  { id: "sales", label: "فروش", icon: "funnel", hrefs: ["/calls", "/consultations", "/callback-requests", "/loan-plans", "/goods-purchases", "/payment-orders"] },
  { id: "cust", label: "مشتریان و پرونده‌ها", icon: "users", hrefs: ["/customers", "/loan-applications", "/smart-filing", "/document-catalog", "/contracts"] },
  { id: "comms", label: "ارتباطات و بله", icon: "chat", hrefs: ["/bale-bot", "/bale-bot/admin", "/bale-broadcast", "/internal-chat", "/chat", "/bale/autoreply", "/settings/bale", "/phone", "/social-hub", "/social-channels", "/announcements"] },
  { id: "finance", label: "مالی", icon: "money", hrefs: ["/sales-commissions", "/my-performance", "/my-wallet", "/wallet-management", "/bank-accounts", "/accounting"] },
  { id: "reports", label: "گزارش‌ها", icon: "chart", hrefs: ["/sales-reports", "/customer-segments", "/sales-kpi", "/sales-performance", "/my-work", "/site-analytics", "/call-center", "/call-queue-events", "/call-queue-discipline", "/social-monitor-reports", "/voice-notes-usage"] },
  { id: "manage", label: "مدیریت", icon: "gear", hrefs: ["/users", "/user-monitoring", "/sales-admin", "/sales-teams", "/sales-team-admin", "/settings/assistants", "/settings/default-owner", "/settings/call-queue", "/manual-verifications", "/credit-rank-overrides", "/settings/links", "/settings/notifications", "/settings/releases", MENU_ADMIN_HREF] },
];
/** Removed from every menu by Mohammad (17 Azar 1405); never accepted back into the layout. */
export const REMOVED_HREFS = ["/instagram-inbox", "/lead-annotator", "/messengers", "/mobile-calls"];
export const ALLOWED_HREFS = new Set(DEFAULT_GROUPS.flatMap((g) => g.hrefs));
const ICONS = new Set(["check", "funnel", "users", "chat", "money", "chart", "gear", "folder", "star", "list"]);

export type MenuItemCfg = { href: string; label: string | null; order: number; hidden: boolean; roles: MenuRole[]; removed: boolean };
export type MenuGroupCfg = { id: string; label: string; icon: string; order: number; hidden: boolean; roles: MenuRole[]; items: MenuItemCfg[] };
export type MenuConfig = { version: 1; groups: MenuGroupCfg[] };

export class MenuConfigError extends Error { constructor(public code: string, message: string) { super(message); } }

const LATIN = /[A-Za-z]/;
const cleanLabel = (v: unknown, max: number): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string") throw new MenuConfigError("bad_label", "نام وارد شده درست نیست.");
  const s = v.replace(/\s+/g, " ").trim();
  if (!s) return null;
  if (s.length > max) throw new MenuConfigError("bad_label", "نام خیلی بلند است.");
  if (/[<>]/.test(s)) throw new MenuConfigError("bad_label", "نام نباید نشانه‌ی < یا > داشته باشد.");
  if (LATIN.test(s) && s !== "کاربران CRM") throw new MenuConfigError("bad_label", "نام منو باید فارسی باشد.");
  return s;
};
const cleanRoles = (v: unknown): MenuRole[] => {
  if (v === undefined) return [...MENU_ROLES];
  if (!Array.isArray(v)) throw new MenuConfigError("bad_roles", "نقش‌ها درست نیستند.");
  const out = MENU_ROLES.filter((r) => v.includes(r));
  if (v.some((r) => !(MENU_ROLES as readonly string[]).includes(r as string))) throw new MenuConfigError("bad_roles", "نقش ناشناخته است.");
  return out;
};

/** Strict validation; returns a normalised copy. hrefs only from the code's allow-list, each at most once, «مدیریت منوها» stays visible for the admin. */
export function validateMenuConfig(input: unknown): MenuConfig {
  const cfg = input as { version?: unknown; groups?: unknown } | null;
  if (!cfg || typeof cfg !== "object" || cfg.version !== 1 || !Array.isArray(cfg.groups)) throw new MenuConfigError("bad_config", "ساختار منو درست نیست.");
  if (cfg.groups.length > 20) throw new MenuConfigError("bad_config", "تعداد دسته‌ها زیاد است.");
  const seenGroup = new Set<string>(); const seenHref = new Set<string>();
  const groups: MenuGroupCfg[] = cfg.groups.map((g0, gi) => {
    const g = g0 as Record<string, unknown>;
    if (!g || typeof g !== "object" || typeof g.id !== "string" || !/^[a-z0-9-]{1,32}$/.test(g.id) || seenGroup.has(g.id)) throw new MenuConfigError("bad_group", "شناسه‌ی دسته درست نیست.");
    seenGroup.add(g.id);
    const label = cleanLabel(g.label, 40);
    if (!label) throw new MenuConfigError("bad_label", "نام دسته خالی است.");
    const icon = typeof g.icon === "string" && ICONS.has(g.icon) ? g.icon : "folder";
    if (!Array.isArray(g.items) || g.items.length > 80) throw new MenuConfigError("bad_group", "آیتم‌های دسته درست نیستند.");
    const items: MenuItemCfg[] = g.items.map((i0, ii) => {
      const i = i0 as Record<string, unknown>;
      if (!i || typeof i !== "object" || typeof i.href !== "string" || !ALLOWED_HREFS.has(i.href)) throw new MenuConfigError("bad_href", "آیتم منو در فهرست مجاز نیست.");
      if (seenHref.has(i.href)) throw new MenuConfigError("dup_href", "یک آیتم دو بار آمده است.");
      seenHref.add(i.href);
      return { href: i.href, label: cleanLabel(i.label, 60), order: ii + 1, hidden: i.hidden === true, roles: cleanRoles(i.roles), removed: i.removed === true };
    });
    return { id: g.id, label, icon, order: gi + 1, hidden: g.hidden === true, roles: cleanRoles(g.roles), items };
  });
  // «مدیریت منوها» can never be removed or hidden for the admin (otherwise the page could lock itself out of the menu).
  for (const g of groups) for (const i of g.items) if (i.href === MENU_ADMIN_HREF) {
    if (i.removed || i.hidden || !i.roles.includes("admin") || g.hidden || !g.roles.includes("admin")) throw new MenuConfigError("menu_admin_locked", "«مدیریت منوها» برای مدیر قابل حذف یا پنهان کردن نیست.");
  }
  return { version: 1, groups };
}

function ensureTables(): void {
  execute(`CREATE TABLE IF NOT EXISTS menu_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    config TEXT,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_by INTEGER,
    updated_at TEXT NOT NULL
  )`);
  execute(`CREATE TABLE IF NOT EXISTS menu_config_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    revision INTEGER NOT NULL,
    config TEXT,
    updated_by INTEGER,
    updated_at TEXT NOT NULL,
    note TEXT
  )`);
}

export type StoredMenuConfig = { config: MenuConfig | null; revision: number; updatedAt: string | null; updatedBy: number | null };
/** Reading never creates the tables. revision 0 = never saved (code default). config null = code default. */
export function readMenuConfig(): StoredMenuConfig {
  try {
    const r = queryRow<{ config: string | null; revision: number; updated_at: string; updated_by: number | null }>("SELECT config, revision, updated_at, updated_by FROM menu_config WHERE id=1");
    if (!r) return { config: null, revision: 0, updatedAt: null, updatedBy: null };
    let config: MenuConfig | null = null;
    try { config = r.config ? validateMenuConfig(JSON.parse(r.config)) : null; } catch { config = null; } // a stored layout that no longer validates falls back to the code default
    return { config, revision: Number(r.revision), updatedAt: r.updated_at, updatedBy: r.updated_by };
  } catch {
    return { config: null, revision: 0, updatedAt: null, updatedBy: null };
  }
}

/** Optimistic concurrency: `revision` must equal the stored one (0 before the first save), else 409. */
export function saveMenuConfig(input: unknown, revision: unknown, userId: number, note: "save" | "reset"): StoredMenuConfig {
  const config = note === "reset" ? null : validateMenuConfig(input);
  ensureTables();
  return runImmediateTransaction(() => {
    const cur = readMenuConfig().revision;
    if (note === "save" && Number(revision) !== cur) throw new MenuConfigError("stale_revision", "منو را کس دیگری هم‌زمان تغییر داده است. صفحه را دوباره باز کنید.");
    const next = cur + 1;
    const now = new Date().toISOString();
    const json = config ? JSON.stringify(config) : null;
    execute("INSERT INTO menu_config(id, config, revision, updated_by, updated_at) VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config, revision=excluded.revision, updated_by=excluded.updated_by, updated_at=excluded.updated_at", [json, next, userId, now]);
    execute("INSERT INTO menu_config_audit(revision, config, updated_by, updated_at, note) VALUES(?,?,?,?,?)", [next, json, userId, now, note]);
    return { config, revision: next, updatedAt: now, updatedBy: userId };
  });
}

/** What one user's menu may show (display only). `hide` lists every href that is removed or not shown for this role, so the client
 *  does not mistake it for a new page and append it back. Groups hidden / not enabled for the role hide all their items. */
export type UserMenuConfig = { version: 1; groups: Array<Omit<MenuGroupCfg, "items" | "roles" | "hidden"> & { items: Array<Pick<MenuItemCfg, "href" | "label">> }>; hide: string[] };
export function menuConfigFor(cfg: MenuConfig | null, role: MenuRole): UserMenuConfig | null {
  if (!cfg) return null;
  const hide: string[] = [];
  const groups: UserMenuConfig["groups"] = [];
  for (const g of cfg.groups) {
    const groupOn = !g.hidden && g.roles.includes(role);
    const items: Array<Pick<MenuItemCfg, "href" | "label">> = [];
    for (const i of g.items) {
      if (groupOn && !i.removed && !i.hidden && i.roles.includes(role)) items.push({ href: i.href, label: i.label });
      else hide.push(i.href);
    }
    if (groupOn) groups.push({ id: g.id, label: g.label, icon: g.icon, order: g.order, items });
  }
  return { version: 1, groups, hide };
}

/* ---------------- t1105 «منوی پایین کارشناسان فروش» in «مدیریت منوها» (Mohammad t534u) ----------------
 * ONE global, DISPLAY-ONLY dock layout (expert_dock_config, single row id=1): which pages sit on the salesperson dock and in what order,
 * desktop and phone separately. Everything else goes to «بیشتر». Never grants anything: the client applies it AFTER the permission
 * filter (an item the user cannot see is simply skipped) and every route keeps its own server checks.
 * Same model as menu_config: optimistic revision (409 on stale), every save/reset appended to menu_config_audit (note dock_save / dock_reset).
 * Only reachable while flag.crm_glass_ui_v1 AND flag.crm_glass_expert_dock_v1 are ON; the table is created lazily on the first save. */
export const DOCK_DEFAULTS = {
  desktop: ["/today", "/payment-orders", "/loan-applications", "/reminders", "/my-work", "/bale-bot"],
  mobile: ["/today", "/payment-orders", "/my-work", "/loan-applications"],
} as const;
/** Pages an admin may put on the dock (salesperson pages of the menu allow-list). */
export const DOCK_CANDIDATES = [
  "/today", "/payment-orders", "/loan-applications", "/reminders", "/my-work", "/bale-bot", "/customers", "/goods-purchases", "/my-queue",
  "/my-wallet", "/my-performance", "/calls", "/callback-requests", "/consultations", "/loan-plans", "/smart-filing", "/customer-segments",
  "/sales-kpi", "/sales-performance",
] as const; // t1105 r3 (Armita 8.12 rule 6): «گفتگو» (/internal-chat) lives in the top bar, never in the dock catalogue
export const DOCK_MAX = { desktop: 7, mobile: 4 } as const; // desktop 7 + «بیشتر» + collapse; phone: 4 + «بیشتر» + collapse (6 columns)
const DOCK_SET = new Set<string>(DOCK_CANDIDATES);
export type DockConfig = { version: 1; desktop: string[]; mobile: string[] };

export function validateDockConfig(input: unknown): DockConfig {
  const c = input as { version?: unknown; desktop?: unknown; mobile?: unknown } | null;
  if (!c || typeof c !== "object" || c.version !== 1) throw new MenuConfigError("bad_config", "ساختار منوی پایین درست نیست.");
  const list = (v: unknown, bp: "desktop" | "mobile"): string[] => {
    if (!Array.isArray(v)) throw new MenuConfigError("bad_config", "ساختار منوی پایین درست نیست.");
    if (v.length < 1) throw new MenuConfigError("dock_empty", "منوی پایین دست‌کم یک صفحه لازم دارد.");
    if (v.length > DOCK_MAX[bp]) throw new MenuConfigError("dock_too_many", `منوی پایین ${bp === "desktop" ? "دسکتاپ" : "موبایل"} حداکثر ${DOCK_MAX[bp]} صفحه دارد.`);
    const seen = new Set<string>();
    for (const h of v) {
      if (typeof h !== "string" || !DOCK_SET.has(h)) throw new MenuConfigError("bad_href", "این صفحه برای منوی پایین مجاز نیست.");
      if (seen.has(h)) throw new MenuConfigError("dup_href", "یک صفحه دو بار آمده است.");
      seen.add(h);
    }
    // t1105 r3 (Armita 8.12 rule 1): «امروز» always stays in the bottom menu, first, on both sizes.
    if (v[0] !== "/today") throw new MenuConfigError("dock_today_required", "«امروز» از منوی پایین برداشته نمی‌شود و همیشه اولین جایگاه است.");
    return [...v] as string[];
  };
  return { version: 1, desktop: list(c.desktop, "desktop"), mobile: list(c.mobile, "mobile") };
}

function ensureDockTable(): void {
  ensureTables(); // menu_config_audit
  execute(`CREATE TABLE IF NOT EXISTS expert_dock_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    config TEXT,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_by INTEGER,
    updated_at TEXT NOT NULL
  )`);
}

export type StoredDockConfig = { config: DockConfig | null; revision: number; updatedAt: string | null; updatedBy: number | null };
/** Reading never creates the table. revision 0 = never saved; config null = code default. */
export function readDockConfig(): StoredDockConfig {
  try {
    const r = queryRow<{ config: string | null; revision: number; updated_at: string; updated_by: number | null }>("SELECT config, revision, updated_at, updated_by FROM expert_dock_config WHERE id=1");
    if (!r) return { config: null, revision: 0, updatedAt: null, updatedBy: null };
    let config: DockConfig | null = null;
    try { config = r.config ? validateDockConfig(JSON.parse(r.config)) : null; } catch { config = null; }
    return { config, revision: Number(r.revision), updatedAt: r.updated_at, updatedBy: r.updated_by };
  } catch {
    return { config: null, revision: 0, updatedAt: null, updatedBy: null };
  }
}

export function saveDockConfig(input: unknown, revision: unknown, userId: number, note: "dock_save" | "dock_reset"): StoredDockConfig {
  const config = note === "dock_reset" ? null : validateDockConfig(input);
  ensureDockTable();
  return runImmediateTransaction(() => {
    const cur = readDockConfig().revision;
    if (note === "dock_save" && Number(revision) !== cur) throw new MenuConfigError("stale_revision", "منوی پایین را کس دیگری هم‌زمان تغییر داده است. صفحه را دوباره باز کنید.");
    const next = cur + 1;
    const now = new Date().toISOString();
    const json = config ? JSON.stringify(config) : null;
    execute("INSERT INTO expert_dock_config(id, config, revision, updated_by, updated_at) VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config, revision=excluded.revision, updated_by=excluded.updated_by, updated_at=excluded.updated_at", [json, next, userId, now]);
    execute("INSERT INTO menu_config_audit(revision, config, updated_by, updated_at, note) VALUES(?,?,?,?,?)", [next, json, userId, now, note]);
    return { config, revision: next, updatedAt: now, updatedBy: userId };
  });
}
