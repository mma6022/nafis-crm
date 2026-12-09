/**
 * t1122 «ارسال پیام انبوه از ربات اصلی بله» + «تیک وضعیت پیام» — HANDOFF §9 (Armita) with Mohammad's decisions (t540u):
 *   - no time-of-day window («همین الان» always enabled); default 3 messages / second; one running campaign per bot;
 *   - new permission bale.broadcast.send (+ bale.broadcast.view): only the main admin by default, the admin grants it to roles;
 *   - users without it never see the button / page (server checks every route too).
 *
 * Flags (call_queue_settings, absent / ≠'1' = OFF):
 *   flag.bale_broadcast_v1   OFF → /api/bale/broadcast/me answers enabled:false, every other route 404, the worker does ONE settings
 *                            SELECT per tick and nothing else, /stop is not intercepted, no table is created.
 *   flag.bale_seen_ticks_v1  OFF → the Bale inbox keeps today's «ارسال شد / ارسال نشد» text; ON → tick glyphs (mode basic only).
 *
 * Seen / delivered receipts (HANDOFF §9.11): the official Bot API (docs.bale.ai, «Update») lists only message, edited_message,
 * callback_query and pre_checkout_query; there is no delivery or read update for bots. The live poller confirms it: every stored
 * update id is an inbound message. So ticks stay «basic» (queued / sent / failed); a second tick is never shown and never guessed.
 * No personal-account session is used for this, ever.
 *
 * Sends: only the normal bot sendMessage / sendPhoto / sendDocument of the shared «نفیس وام» bot (bale_bots.user_id = 0), only to
 * chats that started that bot. No SMS anywhere. Every message ends with «لغو دریافت: /stop»; opt-outs are re-checked per message.
 * Live chat replies always win: before each campaign send the worker yields while the live outbox has a due row.
 * Additive schema only (CREATE TABLE IF NOT EXISTS), created lazily while the flag is ON. bale_bot_messages is not altered.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { crmDb, execute, executeChanges, queryRow, queryRows, runTransaction } from "./crm-db";
import { baleCall, botToken, botLive, bbLog, filesDir, normPhone, setBroadcastHooks, BB_SHARED_BOT_USER_ID, type ApiResult } from "./bale-bot";
import { loadProfiles, filterProfiles, actorScope, loadOwners, loadTagCatalog, LABELS, type SegmentQuery, type Condition } from "./customer-segments";
import { loadAllTeams, mtFlagOn } from "./multi-team";
import type { AuthUser } from "./auth";

export const BBC_FLAG = "flag.bale_broadcast_v1";
export const BBC_TICKS_FLAG = "flag.bale_seen_ticks_v1";
export const BBC_PERM_SEND = "bale.broadcast.send";
export const BBC_PERM_VIEW = "bale.broadcast.view";
export const BBC_PERMS = [BBC_PERM_SEND, BBC_PERM_VIEW] as const;
export const BBC_RATE_KEY = "bale_broadcast.rate_per_sec";
export const BBC_RATE_DEFAULT = 3;
export const BBC_OPTOUT_LINE = "لغو دریافت: /stop";
export const BBC_STOP_REPLY = "دیگر پیام تبلیغاتی دریافت نمی‌کنید. برای فعال‌سازی دوباره /start را بفرستید.";
export const BBC_NAME_FALLBACK = "مشتری گرامی";
/** Capability of the Bale Bot API for receipts (t1122 finding). Only "basic" is ever produced. */
export const BBC_TICKS_MODE = "basic" as const;
export const BBC_LIMITS = {
  textMax: 4096, captionMax: 1024, excelBytes: 5 * 1024 * 1024, excelRows: 5000, imageBytes: 10 * 1024 * 1024, fileBytes: 50 * 1024 * 1024,
  buttons: 3, buttonLabel: 40, rateMin: 1, rateMax: 5, tempRetries: 3, rateLimitedPause: 3,
} as const;
/** Never-users (same rule as page access / bale inbox): never get broadcast access whatever their role. */
export const BBC_NEVER_USER_IDS: readonly number[] = [29];

export type BcUser = { id: number; role: string; baseRole?: string; salesManager?: boolean; fullName?: string | null; username?: string; mobile?: string | null; salespersonId?: number | null; permissions?: string[] };

const nowIso = () => new Date().toISOString();
const setting = (k: string): string | undefined => { try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [k])?.value; } catch { return undefined; } };
export const bcOn = () => setting(BBC_FLAG) === "1";
export const bcTicksOn = () => setting(BBC_TICKS_FLAG) === "1";
export function bcRate(): number {
  const n = Number(setting(BBC_RATE_KEY)); return Number.isInteger(n) && n >= BBC_LIMITS.rateMin && n <= BBC_LIMITS.rateMax ? n : BBC_RATE_DEFAULT;
}
export const FA = (s: string | number) => String(s).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);

/* ---------------- schema (additive, lazy, only while the flag is ON) ---------------- */
let schemaReady = false;
export function ensureBroadcastSchema(): void {
  if (schemaReady) return;
  crmDb.exec(`
    CREATE TABLE IF NOT EXISTS bale_campaigns(
      id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL CHECK(source_type IN ('excel','filter','report')), source_ref TEXT NOT NULL DEFAULT '{}',
      message_text TEXT NOT NULL DEFAULT '', attachment TEXT, buttons TEXT,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','scheduled','sending','paused','completed','cancelled','failed')),
      send_mode TEXT NOT NULL DEFAULT 'now' CHECK(send_mode IN ('now','scheduled')),
      scheduled_at TEXT, started_at TEXT, finished_at TEXT, send_rate_per_sec INTEGER NOT NULL DEFAULT 3, audience TEXT,
      confirmed_by INTEGER, confirmed_at TEXT, paused_reason TEXT, created_by INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1);
    CREATE INDEX IF NOT EXISTS ix_bcamp_status ON bale_campaigns(bot_id, status, scheduled_at, id);
    CREATE TABLE IF NOT EXISTS bale_campaign_recipients(
      id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER NOT NULL REFERENCES bale_campaigns(id) ON DELETE CASCADE,
      customer_id INTEGER, phone TEXT NOT NULL, chat_row INTEGER, bale_chat_id TEXT, bale_user_id TEXT, first_name TEXT, last_name TEXT, customer_code TEXT,
      status TEXT NOT NULL CHECK(status IN ('queued','sending','sent','delivered','seen','failed','cancelled','skipped_invalid','skipped_duplicate','skipped_opted_out','skipped_no_bale')),
      bale_message_id INTEGER, chat_message_id INTEGER, error_code TEXT, error_kind TEXT, attempts INTEGER NOT NULL DEFAULT 0, next_at TEXT,
      sent_at TEXT, delivered_at TEXT, seen_at TEXT, clicked_at TEXT, UNIQUE(campaign_id, phone));
    CREATE INDEX IF NOT EXISTS ix_bcr_queue ON bale_campaign_recipients(campaign_id, status, id);
    CREATE INDEX IF NOT EXISTS ix_bcr_chatmsg ON bale_campaign_recipients(chat_message_id);
    CREATE INDEX IF NOT EXISTS ix_bcr_chat ON bale_campaign_recipients(chat_row, status);
    CREATE TABLE IF NOT EXISTS bale_opt_outs(
      id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT, bale_user_id TEXT, chat_row INTEGER, customer_id INTEGER,
      source TEXT NOT NULL CHECK(source IN ('stop_command','button','staff')), opted_out_at TEXT NOT NULL, revoked_at TEXT, by_user INTEGER, revoked_by INTEGER);
    CREATE INDEX IF NOT EXISTS ix_bopt_phone ON bale_opt_outs(phone) WHERE revoked_at IS NULL;
    CREATE INDEX IF NOT EXISTS ix_bopt_user ON bale_opt_outs(bale_user_id) WHERE revoked_at IS NULL;
    CREATE TABLE IF NOT EXISTS bale_broadcast_grants(
      role_slug TEXT NOT NULL, permission TEXT NOT NULL CHECK(permission IN ('bale.broadcast.send','bale.broadcast.view')),
      granted_by INTEGER NOT NULL, granted_at TEXT NOT NULL, PRIMARY KEY(role_slug, permission));
    CREATE TABLE IF NOT EXISTS bale_broadcast_grant_overrides(
      role_slug TEXT NOT NULL, permission TEXT NOT NULL CHECK(permission IN ('bale.broadcast.send','bale.broadcast.view')),
      allowed INTEGER NOT NULL CHECK(allowed IN (0,1)), set_by INTEGER NOT NULL, set_at TEXT NOT NULL, PRIMARY KEY(role_slug, permission));
    CREATE TABLE IF NOT EXISTS bale_broadcast_audit(
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor_user_id INTEGER, action TEXT NOT NULL, campaign_id INTEGER,
      recipients INTEGER, source_type TEXT, text_hash TEXT, detail TEXT);
    CREATE INDEX IF NOT EXISTS ix_bba_campaign ON bale_broadcast_audit(campaign_id, id);
    CREATE TABLE IF NOT EXISTS bale_campaign_links(
      token TEXT PRIMARY KEY, campaign_id INTEGER NOT NULL REFERENCES bale_campaigns(id) ON DELETE CASCADE, recipient_id INTEGER,
      kind TEXT NOT NULL CHECK(kind IN ('button','text')), idx INTEGER NOT NULL DEFAULT 0, target_url TEXT NOT NULL,
      clicks INTEGER NOT NULL DEFAULT 0, first_clicked_at TEXT, last_clicked_at TEXT, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS ix_bcl_recipient ON bale_campaign_links(recipient_id);
    CREATE TABLE IF NOT EXISTS bale_customer_reports(
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, query TEXT NOT NULL, created_by INTEGER NOT NULL, created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, deleted_at TEXT);
  `);
  schemaReady = true;
}
export const _resetBroadcastSchemaForTests = () => { schemaReady = false; };

/* ---------------- permission ---------------- */
const baseRoleOf = (u: BcUser) => (u.baseRole ?? u.role);
/** «مدیر اصلی» = base role admin (not a sales manager, who otherwise acts as admin everywhere). */
export const bcIsMainAdmin = (u: BcUser | null | undefined): boolean => !!u && !BBC_NEVER_USER_IDS.includes(Number(u.id)) && baseRoleOf(u) === "admin" && !u.salesManager;
/** r3 (Mohammad): default roles with bale.broadcast.send besides the main admin. Code default only — never seeded into the DB. */
export const BBC_DEFAULT_SEND_ROLES: readonly string[] = ["sales_manager"];
export function bcRoleGrants(role: string): string[] {
  ensureBroadcastSchema();
  return queryRows<{ permission: string }>("SELECT permission FROM bale_broadcast_grants WHERE role_slug=?", [role]).map((r) => r.permission);
}
export function bcCan(u: BcUser | null | undefined, perm: typeof BBC_PERM_SEND | typeof BBC_PERM_VIEW): boolean {
  if (!u || !bcOn() || BBC_NEVER_USER_IDS.includes(Number(u.id))) return false;
  if (bcIsMainAdmin(u)) return true;
  // r4: role default (sales_manager → send) unless the main admin stored an explicit override (deny / allow) for that role + permission.
  const role = baseRoleOf(u);
  const send = roleAllows(role, BBC_PERM_SEND);
  return perm === BBC_PERM_VIEW ? send || roleAllows(role, BBC_PERM_VIEW) : send;
}
const overrideOf = (role: string, perm: string): boolean | null => {
  const r = queryRow<{ allowed: number }>("SELECT allowed FROM bale_broadcast_grant_overrides WHERE role_slug=? AND permission=?", [role, perm]);
  return r ? Number(r.allowed) === 1 : null;
};
/** Effective allow for a non-admin role: explicit override wins, else explicit grant row, else the code default. */
function roleAllows(role: string, perm: string): boolean {
  ensureBroadcastSchema();
  const o = overrideOf(role, perm); if (o !== null) return o;
  if (bcRoleGrants(role).includes(perm)) return true;
  return perm === BBC_PERM_SEND && BBC_DEFAULT_SEND_ROLES.includes(role);
}
export function bcSetRoleGrant(actor: BcUser, role: string, perm: string, on: boolean): void {
  if (!bcIsMainAdmin(actor)) throw new BcError(403, "forbidden", "فقط مدیر اصلی دسترسی می‌دهد.");
  if (!(BBC_PERMS as readonly string[]).includes(perm)) throw new BcError(400, "bad_permission", "دسترسی نامعتبر است.");
  if (role === "admin") throw new BcError(400, "admin_fixed", "مدیر اصلی همیشه این دسترسی را دارد.");
  if (!queryRow("SELECT 1 hit FROM app_roles WHERE slug=?", [role])) throw new BcError(404, "role_not_found", "نقش پیدا نشد.");
  ensureBroadcastSchema();
  // r4: a default role gets an explicit override record (allowed 0 = revoked, 1 = re-granted); other roles keep the plain grant rows.
  if (BBC_DEFAULT_SEND_ROLES.includes(role) && perm === BBC_PERM_SEND) {
    execute("INSERT INTO bale_broadcast_grant_overrides(role_slug,permission,allowed,set_by,set_at) VALUES(?,?,?,?,?) ON CONFLICT(role_slug,permission) DO UPDATE SET allowed=excluded.allowed, set_by=excluded.set_by, set_at=excluded.set_at", [role, perm, on ? 1 : 0, actor.id, nowIso()]);
  } else if (on) execute("INSERT OR IGNORE INTO bale_broadcast_grants(role_slug,permission,granted_by,granted_at) VALUES(?,?,?,?)", [role, perm, actor.id, nowIso()]);
  else executeChanges("DELETE FROM bale_broadcast_grants WHERE role_slug=? AND permission=?", [role, perm]);
  bcAudit(actor.id, on ? "bale_campaign.grant" : "bale_campaign.revoke_grant", null, { detail: { role, perm } });
}
export function bcGrantTable(): Array<{ slug: string; name: string; send: boolean; view: boolean; fixed: boolean }> {
  ensureBroadcastSchema();
  const g = queryRows<{ role_slug: string; permission: string }>("SELECT role_slug, permission FROM bale_broadcast_grants");
  return queryRows<{ slug: string; name: string }>("SELECT slug, name FROM app_roles ORDER BY is_system DESC, name").map((r) => ({
    slug: r.slug, name: r.name, fixed: r.slug === "admin",
    send: r.slug === "admin" || roleAllows(r.slug, BBC_PERM_SEND),
    view: r.slug === "admin" || roleAllows(r.slug, BBC_PERM_SEND) || g.some((x) => x.role_slug === r.slug && (x.permission === BBC_PERM_VIEW || x.permission === BBC_PERM_SEND)),
  }));
}

export class BcError extends Error { constructor(public status: number, public code: string, public fa: string) { super(code); } }

/* ---------------- audit (no phone numbers, ever) ---------------- */
export const textHash = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);
export function bcAudit(actor: number | null, action: string, campaignId: number | null, o: { recipients?: number; source?: string; text?: string; detail?: Record<string, unknown> } = {}) {
  ensureBroadcastSchema();
  execute("INSERT INTO bale_broadcast_audit(at,actor_user_id,action,campaign_id,recipients,source_type,text_hash,detail) VALUES(?,?,?,?,?,?,?,?)",
    [nowIso(), actor, action, campaignId, o.recipients ?? null, o.source ?? null, o.text != null ? textHash(o.text) : null, o.detail ? JSON.stringify(o.detail) : null]);
}

/* ---------------- shared bot ---------------- */
export type BotRowLite = { id: number; user_id: number; status: string; token_ct: string | null; bot_username: string | null; bot_name: string | null; last_error: string | null };
export const sharedBot = () => queryRow<BotRowLite>("SELECT * FROM bale_bots WHERE user_id=?", [BB_SHARED_BOT_USER_ID]);
export function sharedBotState(): { ok: boolean; reason: string | null; bot: { id: number; username: string | null; name: string; status: "on" | "off" | "err" } | null } {
  const b = sharedBot();
  if (!b) return { ok: false, reason: "ربات اصلی هنوز وصل نشده است.", bot: null };
  const status = !b.token_ct ? "off" : b.status === "err" ? "err" : b.status === "on" ? "on" : "off";
  const bot = { id: b.id, username: b.bot_username, name: b.bot_name || "نفیس وام", status } as const;
  if (status === "err") return { ok: false, reason: "توکن ربات اصلی خطا دارد.", bot };
  if (status !== "on") return { ok: false, reason: "ربات اصلی وصل نیست.", bot };
  return { ok: true, reason: null, bot };
}

/* ---------------- opt-out ---------------- */
export function isOptedOut(phone: string | null | undefined, baleUserId: string | null | undefined): boolean {
  ensureBroadcastSchema();
  if (phone && queryRow("SELECT 1 hit FROM bale_opt_outs WHERE phone=? AND revoked_at IS NULL", [phone])) return true;
  if (baleUserId && queryRow("SELECT 1 hit FROM bale_opt_outs WHERE bale_user_id=? AND revoked_at IS NULL", [String(baleUserId)])) return true;
  return false;
}
function chatPhone(chat: { verified_phone?: string | null; customer_id?: number | null }): string | null {
  const v = normPhone(chat.verified_phone); if (v) return v;
  if (chat.customer_id) return normPhone(queryRow<{ phone: string | null }>("SELECT phone FROM customers WHERE id=?", [chat.customer_id])?.phone);
  return null;
}
/** Records a /stop (or staff) opt-out. Idempotent: an active row for the same phone / bale user is reused. */
export function optOut(o: { phone?: string | null; baleUserId?: string | null; chatRow?: number | null; customerId?: number | null; source: "stop_command" | "button" | "staff"; byUser?: number | null }): boolean {
  ensureBroadcastSchema();
  if (isOptedOut(o.phone ?? null, o.baleUserId ?? null)) return false;
  execute("INSERT INTO bale_opt_outs(phone,bale_user_id,chat_row,customer_id,source,opted_out_at,by_user) VALUES(?,?,?,?,?,?,?)",
    [o.phone ?? null, o.baleUserId ?? null, o.chatRow ?? null, o.customerId ?? null, o.source, nowIso(), o.byUser ?? null]);
  return true;
}
export function revokeOptOut(phone: string | null, baleUserId: string | null, byUser: number | null = null): number {
  ensureBroadcastSchema();
  let n = 0; const t = nowIso();
  if (phone) n += executeChanges("UPDATE bale_opt_outs SET revoked_at=?, revoked_by=? WHERE phone=? AND revoked_at IS NULL", [t, byUser, phone]);
  if (baleUserId) n += executeChanges("UPDATE bale_opt_outs SET revoked_at=?, revoked_by=? WHERE bale_user_id=? AND revoked_at IS NULL", [t, byUser, String(baleUserId)]);
  return n;
}
const STOP_RE = /^\/stop(?:@\w+)?$/i;
const START_RE = /^\/start(?:@\w+)?$/i; // plain /start only: a start-link («/start <param>») never revokes an opt-out
/** Hook from storeUpdate (bale-bot.ts) after an inbound text on any bot. Flag OFF → returns right after one settings read. Never throws. */
export function bcOnInbound(bot: { id: number; user_id: number }, chatRow: number, text: string | null | undefined): "stop" | null {
  try {
    if (!text || Number(bot.user_id) !== BB_SHARED_BOT_USER_ID || !bcOn()) return null;
    const t = text.trim();
    const isStop = STOP_RE.test(t), isStart = START_RE.test(t);
    if (!isStop && !isStart) return null;
    ensureBroadcastSchema();
    const chat = queryRow<{ id: number; bale_user_id: string | null; verified_phone: string | null; customer_id: number | null }>("SELECT id, bale_user_id, verified_phone, customer_id FROM bale_bot_chats WHERE id=?", [chatRow]);
    if (!chat) return null;
    const phone = chatPhone(chat);
    if (isStop) {
      const added = optOut({ phone, baleUserId: chat.bale_user_id, chatRow: chat.id, customerId: chat.customer_id, source: "stop_command" });
      if (added) {
        const at = nowIso();
        execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,status,created_at) VALUES(?,'out','text',?,'sending',?)", [chat.id, BBC_STOP_REPLY, at]);
        executeChanges("UPDATE bale_bot_chats SET last_at=?, last_preview=?, last_out=1 WHERE id=?", [at, BBC_STOP_REPLY.slice(0, 80), chat.id]);
      }
      bcAudit(null, "bale_campaign.opt_out", null, { detail: { source: "stop_command", chatRow: chat.id, added } });
      bbLog({ botId: bot.id, chatRow: chat.id, customerId: chat.customer_id, action: "broadcast.stop", outcome: added ? "opted_out" : "already" });
      return "stop";
    } else if (isStart) {
      const n = revokeOptOut(phone, chat.bale_user_id);
      if (n) { bcAudit(null, "bale_campaign.opt_in", null, { detail: { source: "start_command", chatRow: chat.id } }); bbLog({ botId: bot.id, chatRow: chat.id, action: "broadcast.start", outcome: "revoked" }); }
    }
  } catch { /* never breaks the poller */ }
  return null;
}

/* ---------------- audience (server rule, HANDOFF §9.4) ---------------- */
export type Cand = { rowNo: number; raw: string; first?: string | null; last?: string | null; code?: string | null; customerId?: number | null; name?: string | null };
export type AudStatus = "ok" | "nobale" | "opt" | "dup" | "bad";
export type AudRow = Cand & { phone: string | null; status: AudStatus; dupOf?: number; chatRow?: number | null; chatId?: string | null; baleUserId?: string | null };
export type AudCounts = { total: number; ok: number; nobale: number; opt: number; dup: number; bad: number };
type BaleHit = { chatRow: number; chatId: string; baleUserId: string | null };

/** phone → shared-bot chat (only chats that started the bot; «tel:» placeholders never count). Chats whose last campaign send failed
 * permanently (blocked / bad chat) count as «بدون بله» until they send something again. */
export function baleReachMap(botId: number): Map<string, BaleHit> {
  ensureBroadcastSchema();
  const blocked = new Set(queryRows<{ chat_row: number }>(`SELECT chat_row FROM (SELECT chat_row, MAX(CASE WHEN error_kind='perm' THEN id END) pf, MAX(CASE WHEN status='sent' THEN id END) ok
     FROM bale_campaign_recipients WHERE chat_row IS NOT NULL GROUP BY chat_row) WHERE pf IS NOT NULL AND pf > COALESCE(ok,0)`).map((r) => Number(r.chat_row)));
  const rows = queryRows<{ id: number; chat_id: string; bale_user_id: string | null; verified_phone: string | null; cphone: string | null; last_in: number | null }>(
    `SELECT c.id, c.chat_id, c.bale_user_id, c.verified_phone, cu.phone cphone,
       (SELECT MAX(m.id) FROM bale_bot_messages m WHERE m.chat_row=c.id AND m.dir='in') last_in
     FROM bale_bot_chats c LEFT JOIN customers cu ON cu.id=c.customer_id WHERE c.bot_id=? AND c.chat_id NOT LIKE 'tel:%'`, [botId]);
  const out = new Map<string, BaleHit>();
  for (const r of rows) {
    if (blocked.has(Number(r.id))) {
      const lastFailMsg = queryRow<{ m: number | null }>("SELECT MAX(chat_message_id) m FROM bale_campaign_recipients WHERE chat_row=? AND error_kind='perm'", [r.id])?.m ?? 0;
      if (!r.last_in || r.last_in < lastFailMsg) continue;
    }
    const hit = { chatRow: Number(r.id), chatId: String(r.chat_id), baleUserId: r.bale_user_id };
    for (const p of [normPhone(r.verified_phone), normPhone(r.cphone)]) if (p && !out.has(p)) out.set(p, hit);
  }
  return out;
}
function activeOptOuts(): { phones: Set<string>; users: Set<string> } {
  ensureBroadcastSchema();
  const rows = queryRows<{ phone: string | null; bale_user_id: string | null }>("SELECT phone, bale_user_id FROM bale_opt_outs WHERE revoked_at IS NULL");
  return { phones: new Set(rows.map((r) => r.phone).filter(Boolean) as string[]), users: new Set(rows.map((r) => r.bale_user_id).filter(Boolean) as string[]) };
}
export function customerByPhone(): Map<string, { id: number; name: string; first: string | null; last: string | null }> {
  const m = new Map<string, { id: number; name: string; first: string | null; last: string | null }>();
  for (const r of queryRows<{ id: number; name: string | null; first_name: string | null; last_name: string | null; phone: string | null }>(
    "SELECT id, name, first_name, last_name, phone FROM customers WHERE merged_into_customer_id IS NULL ORDER BY id")) {
    const p = normPhone(r.phone); if (p && !m.has(p)) m.set(p, { id: Number(r.id), name: (r.name || [r.first_name, r.last_name].filter(Boolean).join(" ")).trim(), first: r.first_name, last: r.last_name });
  }
  return m;
}
/** Exactly one status per row, first matching rule wins: invalid → duplicate → opted out → no Bale → ok. Sum always = total. */
export function classify(cands: Cand[], botId: number | null, opts: { withCustomers?: boolean } = {}): { counts: AudCounts; rows: AudRow[] } {
  const reach = botId ? baleReachMap(botId) : new Map<string, BaleHit>();
  const opt = activeOptOuts();
  const cust = opts.withCustomers ? customerByPhone() : null;
  const seen = new Map<string, number>();
  const counts: AudCounts = { total: cands.length, ok: 0, nobale: 0, opt: 0, dup: 0, bad: 0 };
  const rows: AudRow[] = cands.map((c) => {
    const phone = normPhone(c.raw);
    if (!phone) { counts.bad++; return { ...c, phone: null, status: "bad" }; }
    const first = seen.get(phone);
    if (first != null) { counts.dup++; return { ...c, phone, status: "dup", dupOf: first }; }
    seen.set(phone, c.rowNo);
    let row: AudRow = { ...c, phone, status: "ok" };
    if (cust && row.customerId == null) { const k = cust.get(phone); if (k) row = { ...row, customerId: k.id, name: row.name || k.name, first: row.first || k.first, last: row.last || k.last }; }
    const hit = reach.get(phone);
    if (opt.phones.has(phone) || (hit?.baleUserId && opt.users.has(String(hit.baleUserId)))) { counts.opt++; return { ...row, status: "opt", chatRow: hit?.chatRow ?? null }; }
    if (!hit) { counts.nobale++; return { ...row, status: "nobale" }; }
    counts.ok++;
    return { ...row, status: "ok", chatRow: hit.chatRow, chatId: hit.chatId, baleUserId: hit.baleUserId };
  });
  return { counts, rows };
}

/* ---------------- Excel / CSV (HANDOFF §9.5) ---------------- */
export type Sheet = { header: string[]; rows: string[][] };
function decodeXml(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, "&");
}
const colIndex = (ref: string) => { const L = (ref.match(/^[A-Z]+/i)?.[0] ?? "A").toUpperCase(); let n = 0; for (const ch of L) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
/** First sheet only; values only (formulas are never evaluated: a cell's cached value is read as text, a formula without one is empty). */
export async function parseXlsx(buf: Buffer): Promise<string[][]> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(buf);
  const wb = await zip.file("xl/workbook.xml")?.async("string");
  if (!wb) throw new BcError(400, "bad_file", "فایل اکسل خوانده نشد.");
  const rid = wb.match(/<sheet\b[^>]*\br:id="([^"]+)"/)?.[1];
  const rels = (await zip.file("xl/_rels/workbook.xml.rels")?.async("string")) ?? "";
  let target = rid ? rels.match(new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"`))?.[1] ?? rels.match(new RegExp(`<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${rid}"`))?.[1] : null;
  if (!target) target = "worksheets/sheet1.xml";
  const sheetPath = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
  const xml = await zip.file(sheetPath)?.async("string");
  if (!xml) throw new BcError(400, "bad_file", "برگه‌ی اول فایل خوانده نشد.");
  const ssXml = (await zip.file("xl/sharedStrings.xml")?.async("string")) ?? "";
  const shared = [...ssXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => decodeXml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));
  const out: string[][] = [];
  for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1]; const body = cm[2] ?? "";
      const ref = attrs.match(/\br="([A-Z]+\d+)"/i)?.[1]; const t = attrs.match(/\bt="([^"]+)"/)?.[1];
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let val = "";
      if (t === "s") val = shared[Number(v)] ?? "";
      else if (t === "inlineStr") val = decodeXml([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(""));
      else if (v != null) { val = decodeXml(v); if (t !== "str" && /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(val)) { const n = Number(val); if (Number.isFinite(n) && Number.isInteger(n)) val = BigInt(Math.round(n)).toString(); } }
      row[ref ? colIndex(ref) : row.length] = val;
    }
    out.push(Array.from(row, (x) => x ?? ""));
    if (out.length > BBC_LIMITS.excelRows + 1) break;
  }
  return out;
}
export function parseCsv(buf: Buffer): string[][] {
  let s = buf.toString("utf8"); if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const firstLine = s.split(/\r?\n/, 1)[0] ?? "";
  const delim = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = []; let row: string[] = []; let cur = ""; let q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; continue; }
    if (ch === '"') q = true; else if (ch === delim) { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && s[i + 1] === "\n") i++; row.push(cur); cur = ""; if (row.some((x) => x.trim())) rows.push(row); row = []; if (rows.length > BBC_LIMITS.excelRows + 1) break; }
    else cur += ch;
  }
  row.push(cur); if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}
export type ColRole = "phone" | "first" | "last" | "code" | "ignore";
export function guessColumns(header: string[]): ColRole[] {
  const used = new Set<ColRole>();
  return header.map((h) => {
    const t = String(h ?? "").replace(/\u200c/g, " ").trim().toLowerCase();
    let r: ColRole = "ignore";
    if (/موبایل|همراه|شماره|تلفن|mobile|phone|tel/.test(t)) r = "phone";
    else if (/نام\s*خانوادگی|فامیل|last/.test(t)) r = "last";
    else if (/^نام$|^اسم$|first|^name$/.test(t)) r = "first";
    else if (/کد|code|شناسه/.test(t)) r = "code";
    if (r !== "ignore" && used.has(r)) r = "ignore";
    used.add(r); return r;
  });
}
type Upload = { id: string; by: number; at: number; fileName: string; size: number; rows: string[][] };
const uploads = new Map<string, Upload>();
const UPLOAD_TTL = 60 * 60 * 1000;
export async function acceptUpload(by: number, fileName: string, buf: Buffer): Promise<{ uploadId: string; fileName: string; size: number; rowsTotal: number; columns: Array<{ index: number; title: string; sample: string; guess: ColRole }> }> {
  if (buf.length > BBC_LIMITS.excelBytes) throw new BcError(400, "too_big", "حجم فایل بیشتر از ۵ مگابایت است.");
  const ext = path.extname(fileName).toLowerCase();
  if (ext !== ".xlsx" && ext !== ".csv") throw new BcError(400, "bad_ext", "فقط فایل xlsx یا csv پذیرفته می‌شود.");
  const rows = ext === ".xlsx" ? await parseXlsx(buf) : parseCsv(buf);
  if (!rows.length) throw new BcError(400, "empty", "فایل خالی است.");
  if (rows.length - 1 > BBC_LIMITS.excelRows) throw new BcError(400, "too_many_rows", "فایل بیشتر از ۵٬۰۰۰ ردیف دارد. فایل را کوچک‌تر کنید.");
  for (const [k, u] of uploads) if (Date.now() - u.at > UPLOAD_TTL) uploads.delete(k);
  const id = crypto.randomBytes(12).toString("hex");
  uploads.set(id, { id, by, at: Date.now(), fileName: path.basename(fileName).slice(0, 120), size: buf.length, rows });
  const header = rows[0] ?? []; const width = Math.max(...rows.slice(0, 50).map((r) => r.length));
  const guess = guessColumns(Array.from({ length: width }, (_x, i) => header[i] ?? ""));
  return { uploadId: id, fileName: uploads.get(id)!.fileName, size: buf.length, rowsTotal: rows.length - 1,
    columns: Array.from({ length: width }, (_x, i) => ({ index: i, title: header[i] ?? "", sample: rows[1]?.[i] ?? "", guess: guess[i] })) };
}
export type ExcelMap = { phone: number; first?: number | null; last?: number | null; code?: number | null; headerRow?: boolean };
/** Only the mapped columns go on the draft (phone, first, last, code). The parsed upload stays in memory (1 h TTL) so the mapping can be changed. */
export function mapUpload(by: number, uploadId: string, m: ExcelMap): { fileName: string; size: number; rowsTotal: number; header: boolean; rows: string[][] } {
  const u = uploads.get(uploadId);
  if (!u || u.by !== by) throw new BcError(404, "upload_gone", "فایل پیدا نشد؛ دوباره بارگذاری کنید.");
  if (!Number.isInteger(m.phone) || m.phone < 0) throw new BcError(400, "phone_column", "ستون موبایل را انتخاب کنید.");
  const header = m.headerRow !== false;
  const body = header ? u.rows.slice(1) : u.rows;
  const pick = (r: string[], i?: number | null) => (i == null || i < 0 ? "" : String(r[i] ?? "").trim().slice(0, 80));
  const rows = body.map((r) => [pick(r, m.phone), pick(r, m.first), pick(r, m.last), pick(r, m.code)]);
  return { fileName: u.fileName, size: u.size, rowsTotal: rows.length, header, rows };
}
/** CSV formula-injection guard for anything we export. */
export const csvCell = (v: unknown) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

/* ---------------- sources: excel rows / customer filter / saved report ---------------- */

export type FilterSpec = { loanStatus?: string[]; owners?: string[]; team?: number | null; purpose?: string[]; tags?: string[]; from?: string | null; to?: string | null };
export type SourceRef = { fileName?: string; size?: number; rows?: string[][]; filter?: FilterSpec; reportId?: number };
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
export function filterToQuery(f: FilterSpec): SegmentQuery {
  const conds: Condition[] = [];
  const arr = (x: unknown) => (Array.isArray(x) ? x.map(String).filter(Boolean).slice(0, 50) : []);
  let owners = arr(f.owners);
  if (f.team != null && Number.isInteger(Number(f.team))) {
    let members: string[] = [];
    try { if (mtFlagOn()) members = loadAllTeams().find((t) => t.id === Number(f.team))?.members.map((m) => String(m.salespersonId)) ?? []; } catch { members = []; }
    owners = owners.length ? owners.filter((o) => members.includes(o)) : members;
    if (!owners.length) owners = ["__none__"];
  }
  if (arr(f.loanStatus).length) conds.push({ field: "loanStatus", op: "in", values: arr(f.loanStatus) });
  if (owners.length) conds.push({ field: "ownerId", op: "in", values: owners });
  if (arr(f.purpose).length) conds.push({ field: "loanPurpose", op: "in", values: arr(f.purpose) });
  if (arr(f.tags).length) conds.push({ field: "tags", op: "in", values: arr(f.tags) });
  const from = f.from && ISO_DAY.test(f.from) ? f.from : null; const to = f.to && ISO_DAY.test(f.to) ? f.to : null;
  if (from || to) conds.push({ field: "registeredAt", op: "date_range", min: from, max: to });
  return { source: "both", includeUnlinkedLeads: false, conditions: conds, match: "all" };
}
export function filterOptions() {
  let teams: Array<{ value: string; label: string }> = [];
  try { if (mtFlagOn()) teams = loadAllTeams().filter((t) => t.enabled).map((t) => ({ value: String(t.id), label: t.name })); } catch { teams = []; }
  const o = (r: Record<string, string>) => Object.entries(r).map(([value, label]) => ({ value, label }));
  return { loanStatus: o(LABELS.loanStatus), owners: loadOwners(), teams, purpose: o(LABELS.purpose), tags: loadTagCatalog().map((t) => ({ value: t.tag, label: t.label })) };
}
function profileCands(u: AuthUser, q: SegmentQuery): Cand[] {
  const scope = actorScope(u) ?? { kind: "all" as const };
  const list = filterProfiles(loadProfiles(), q, scope).filter((p) => p.kind === "customer" && p.customerId != null);
  const names = new Map(queryRows<{ id: number; first_name: string | null; last_name: string | null }>("SELECT id, first_name, last_name FROM customers").map((r) => [Number(r.id), r]));
  return list.map((p, i) => ({ rowNo: i + 1, raw: p.phone, customerId: p.customerId, name: p.name, first: names.get(Number(p.customerId))?.first_name ?? null, last: names.get(Number(p.customerId))?.last_name ?? null, code: p.customerId != null ? String(p.customerId) : null }));
}
export function reportsFor(u: AuthUser): Array<{ id: number; name: string; by: string; updatedAt: string; count: number }> {
  ensureBroadcastSchema();
  return queryRows<{ id: number; name: string; query: string; created_by: number; updated_at: string; full_name: string | null; username: string | null }>(
    "SELECT r.id, r.name, r.query, r.created_by, r.updated_at, u.full_name, u.username FROM bale_customer_reports r LEFT JOIN users u ON u.id=r.created_by WHERE r.deleted_at IS NULL ORDER BY r.updated_at DESC LIMIT 50")
    .map((r) => { let count = 0; try { count = profileCands(u, filterToQuery(JSON.parse(r.query))).length; } catch { count = 0; }
      return { id: Number(r.id), name: r.name, by: r.full_name || r.username || "", updatedAt: r.updated_at, count }; });
}
export function saveReport(u: AuthUser, name: string, f: FilterSpec): number {
  ensureBroadcastSchema();
  const nm = String(name ?? "").trim().slice(0, 80); if (!nm) throw new BcError(400, "name", "نام گزارش را بنویسید.");
  const t = nowIso();
  return execute("INSERT INTO bale_customer_reports(name,query,created_by,created_at,updated_at) VALUES(?,?,?,?,?)", [nm, JSON.stringify(f ?? {}), u.id, t, t]);
}
export function sourceCands(u: AuthUser, type: string, ref: SourceRef): Cand[] {
  if (type === "excel") return (ref.rows ?? []).slice(0, BBC_LIMITS.excelRows).map((r, i) => ({ rowNo: i + 1, raw: String(r[0] ?? ""), first: r[1] || null, last: r[2] || null, code: r[3] || null }));
  if (type === "filter") return profileCands(u, filterToQuery(ref.filter ?? {}));
  if (type === "report") {
    ensureBroadcastSchema();
    const r = queryRow<{ query: string }>("SELECT query FROM bale_customer_reports WHERE id=? AND deleted_at IS NULL", [Number(ref.reportId)]);
    if (!r) throw new BcError(404, "report_not_found", "گزارش پیدا نشد.");
    return profileCands(u, filterToQuery(JSON.parse(r.query)));
  }
  throw new BcError(400, "bad_source", "منبع مخاطبین نامعتبر است.");
}
export function audiencePreview(u: AuthUser, type: string, ref: SourceRef) {
  const sb = sharedBot();
  const { counts, rows } = classify(sourceCands(u, type, ref), sb?.id ?? null, { withCustomers: type === "excel" });
  const pub = (r: AudRow) => ({ rowNo: r.rowNo, phone: r.phone ?? r.raw, status: r.status, dupOf: r.dupOf ?? null, customerId: r.customerId ?? null, name: r.name || [r.first, r.last].filter(Boolean).join(" ") || null });
  return { counts, sample: rows.slice(0, type === "excel" ? 200 : 5).map(pub), problems: rows.filter((r) => r.status !== "ok").slice(0, 200).map(pub) };
}

/* ---------------- message rendering ---------------- */
export type Btn = { label: string; url: string };
export function renderText(tpl: string, v: { first?: string | null; last?: string | null; code?: string | null }): string {
  const name = (v.first ?? "").trim() || BBC_NAME_FALLBACK;
  const body = String(tpl ?? "").replace(/\{نام\}/g, name).replace(/\{نام خانوادگی\}/g, (v.last ?? "").trim()).replace(/\{کد مشتری\}/g, v.code ? FA(v.code) : "")
    .replace(/[ \t]{2,}/g, " ").trim();
  return `${body}\n\n${BBC_OPTOUT_LINE}`;
}
export function validateMessage(text: string, buttons: Btn[], hasAttachment: boolean): void {
  const t = String(text ?? "").trim();
  if (!t) throw new BcError(400, "text_empty", "متن پیام را بنویسید.");
  const max = hasAttachment ? BBC_LIMITS.captionMax : BBC_LIMITS.textMax;
  if (t.length + BBC_OPTOUT_LINE.length + 2 > max) throw new BcError(400, "text_long", `متن پیام با خط لغو دریافت بیشتر از ${FA(max.toLocaleString("en-US").replace(/,/g, "٬"))} نویسه است.`);
  if (buttons.length > BBC_LIMITS.buttons) throw new BcError(400, "buttons", "حداکثر ۳ دکمه.");
  for (const b of buttons) {
    if (!b.label?.trim() || b.label.trim().length > BBC_LIMITS.buttonLabel) throw new BcError(400, "button_label", "برچسب دکمه را بنویسید (حداکثر ۴۰ نویسه).");
    let ok = false; try { const u = new URL(b.url); ok = u.protocol === "https:" && !!u.hostname; } catch { ok = false; }
    if (!ok) throw new BcError(400, "button_url", "نشانی دکمه باید با https شروع شود.");
  }
}
const markup = (buttons: Btn[]) => (buttons.length ? { inline_keyboard: buttons.map((b) => [{ text: b.label.trim(), url: b.url.trim() }]) } : null);

/* ---------------- campaigns ---------------- */
export type CampaignRow = { id: number; bot_id: number; name: string; source_type: string; source_ref: string; message_text: string; attachment: string | null; buttons: string | null;
  status: string; send_mode: string; scheduled_at: string | null; started_at: string | null; finished_at: string | null; send_rate_per_sec: number; audience: string | null;
  confirmed_by: number | null; confirmed_at: string | null; paused_reason: string | null; created_by: number; created_at: string; updated_at: string; revision: number };
export type Attachment = { kind: "image" | "file"; path: string; name: string; size: number; mime: string; fileId?: string | null };
export const campaignById = (id: number) => { ensureBroadcastSchema(); return queryRow<CampaignRow>("SELECT * FROM bale_campaigns WHERE id=?", [id]); };
const parse = <T,>(s: string | null | undefined, d: T): T => { try { return s ? (JSON.parse(s) as T) : d; } catch { return d; } };
export function counters(id: number) {
  const r = queryRows<{ status: string; n: number }>("SELECT status, COUNT(*) n FROM bale_campaign_recipients WHERE campaign_id=? GROUP BY status", [id]);
  const g = (s: string) => Number(r.find((x) => x.status === s)?.n ?? 0);
  const queued = g("queued") + g("sending");
  const total = queued + g("sent") + g("failed") + g("cancelled") + g("delivered") + g("seen");
  const optedLate = g("skipped_opted_out");
  const clicked = Number(queryRow<{ n: number }>("SELECT COUNT(*) n FROM bale_campaign_recipients WHERE campaign_id=? AND clicked_at IS NOT NULL", [id])?.n ?? 0);
  return { clicked, recipients: total + optedLate, queued, sent: g("sent") + g("delivered") + g("seen"), failed: g("failed"), cancelled: g("cancelled"), optedOut: optedLate, skippedNoBale: g("skipped_no_bale") };
}
export function campaignView(c: CampaignRow) {
  const att = parse<Attachment | null>(c.attachment, null);
  const by = queryRow<{ full_name: string | null; username: string | null; role: string }>("SELECT full_name, username, role FROM users WHERE id=?", [c.created_by]);
  return { id: c.id, name: c.name, sourceType: c.source_type, source: (() => { const s = parse<SourceRef>(c.source_ref, {}); return { fileName: s.fileName ?? null, size: s.size ?? null, rowsTotal: s.rows?.length ?? null, filter: s.filter ?? null, reportId: s.reportId ?? null }; })(),
    text: c.message_text, buttons: parse<Btn[]>(c.buttons, []), attachment: att ? { kind: att.kind, name: att.name, size: att.size } : null,
    status: c.status, sendMode: c.send_mode, scheduledAt: c.scheduled_at, startedAt: c.started_at, finishedAt: c.finished_at, rate: c.send_rate_per_sec,
    audience: parse<AudCounts | null>(c.audience, null), pausedReason: c.paused_reason, confirmedAt: c.confirmed_at, createdAt: c.created_at, revision: c.revision,
    createdBy: { id: c.created_by, name: by?.full_name || by?.username || "", role: by?.role ?? null }, counts: c.status === "draft" ? null : counters(c.id) };
}
type DraftBody = { name?: string; source_type?: string; source_ref?: SourceRef; message_text?: string; buttons?: Btn[]; send_mode?: string; scheduled_at?: string | null; revision?: number };
export function saveDraft(u: BcUser, id: number | null, b: DraftBody): CampaignRow {
  ensureBroadcastSchema();
  const sb = sharedBot(); if (!sb) throw new BcError(409, "no_shared_bot", "ربات اصلی هنوز وصل نشده است.");
  const t = nowIso();
  const st = b.source_type && ["excel", "filter", "report"].includes(b.source_type) ? b.source_type : undefined;
  const btns = Array.isArray(b.buttons) ? b.buttons.slice(0, BBC_LIMITS.buttons).map((x) => ({ label: String(x?.label ?? "").slice(0, 60), url: String(x?.url ?? "").slice(0, 500) })) : undefined;
  const mode = b.send_mode === "scheduled" || b.send_mode === "now" ? b.send_mode : undefined;
  const sched = b.scheduled_at === null ? null : b.scheduled_at && !Number.isNaN(Date.parse(b.scheduled_at)) ? new Date(b.scheduled_at).toISOString() : undefined;
  if (id == null) {
    const nid = execute(`INSERT INTO bale_campaigns(bot_id,name,source_type,source_ref,message_text,buttons,send_mode,scheduled_at,send_rate_per_sec,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, [sb.id, String(b.name ?? "").slice(0, 120), st ?? "excel", JSON.stringify(b.source_ref ?? {}), String(b.message_text ?? "").slice(0, 5000),
      JSON.stringify(btns ?? []), mode ?? "now", sched ?? null, bcRate(), u.id, t, t]);
    bcAudit(u.id, "bale_campaign.create", nid, { source: st ?? "excel" });
    return campaignById(nid)!;
  }
  const c = campaignById(id); if (!c) throw new BcError(404, "not_found", "کمپین پیدا نشد.");
  if (c.status !== "draft") throw new BcError(409, "not_draft", "این کمپین دیگر پیش‌نویس نیست.");
  if (b.revision != null && Number(b.revision) !== c.revision) throw new BcError(409, "stale", "این پیش‌نویس جای دیگری تغییر کرده است. صفحه را تازه کنید.");
  executeChanges(`UPDATE bale_campaigns SET name=COALESCE(?,name), source_type=COALESCE(?,source_type), source_ref=COALESCE(?,source_ref), message_text=COALESCE(?,message_text),
      buttons=COALESCE(?,buttons), send_mode=COALESCE(?,send_mode), scheduled_at=CASE WHEN ? THEN ? ELSE scheduled_at END, updated_at=?, revision=revision+1 WHERE id=?`,
    [b.name != null ? String(b.name).slice(0, 120) : null, st ?? null, b.source_ref ? JSON.stringify(b.source_ref) : null, b.message_text != null ? String(b.message_text).slice(0, 5000) : null,
      btns ? JSON.stringify(btns) : null, mode ?? null, sched !== undefined ? 1 : 0, sched ?? null, t, id]);
  return campaignById(id)!;
}
export function setAttachment(u: BcUser, id: number, f: { kind: "image" | "file"; name: string; mime: string; buf: Buffer } | null): CampaignRow {
  const c = campaignById(id); if (!c) throw new BcError(404, "not_found", "کمپین پیدا نشد.");
  if (c.status !== "draft") throw new BcError(409, "not_draft", "این کمپین دیگر پیش‌نویس نیست.");
  const old = parse<Attachment | null>(c.attachment, null);
  if (old) { try { fs.unlinkSync(path.join(filesDir(), old.path)); } catch { /* gone */ } }
  let att: Attachment | null = null;
  if (f) {
    if (f.kind === "image" && (f.buf.length > BBC_LIMITS.imageBytes || !/^image\/(jpeg|png|webp)$/.test(f.mime))) throw new BcError(400, "bad_image", "تصویر باید jpg، png یا webp و حداکثر ۱۰ مگابایت باشد.");
    if (f.kind === "file" && f.buf.length > BBC_LIMITS.fileBytes) throw new BcError(400, "bad_file", "فایل حداکثر ۵۰ مگابایت.");
    const rel = path.join("broadcast", String(id), `${Date.now()}-${String(f.name).replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(-60) || "file"}`);
    fs.mkdirSync(path.dirname(path.join(filesDir(), rel)), { recursive: true });
    fs.writeFileSync(path.join(filesDir(), rel), f.buf, { mode: 0o600 });
    att = { kind: f.kind, path: rel, name: String(f.name).slice(0, 120), size: f.buf.length, mime: f.mime };
  }
  executeChanges("UPDATE bale_campaigns SET attachment=?, updated_at=?, revision=revision+1 WHERE id=?", [att ? JSON.stringify(att) : null, nowIso(), id]);
  return campaignById(id)!;
}
/** The user's own Bale account = their CRM mobile matched to a verified number on the shared bot. Never anyone else's chat. */
export function ownBaleChat(u: BcUser): { chatRow: number; chatId: string } | null {
  const sb = sharedBot(); const p = normPhone(u.mobile); if (!sb || !p) return null;
  const r = queryRow<{ id: number; chat_id: string }>("SELECT id, chat_id FROM bale_bot_chats WHERE bot_id=? AND chat_id NOT LIKE 'tel:%' AND verified_phone=? ORDER BY id DESC LIMIT 1", [sb.id, p]);
  return r ? { chatRow: Number(r.id), chatId: String(r.chat_id) } : null;
}

/* ---------------- sending (injectable; tests never reach Bale) ---------------- */
export type SendFn = (token: string, method: string, body: Record<string, unknown> | FormData) => Promise<ApiResult<any>>;
let sendImpl: SendFn = (t, m, b) => baleCall(t, m, b, m === "sendMessage" ? 20_000 : 180_000);
type TokenFn = (bot: any) => string | null;
const realToken: TokenFn = (b) => (b && b.status === "on" && b.token_ct && botLive(b) ? botToken(b) : null);
let tokenImpl: TokenFn = realToken;
/** Fixtures only: a fake token so no real bot token is ever opened in tests. */
export const setBroadcastToken = (f: TokenFn | null) => { tokenImpl = f ?? realToken; };
export const setBroadcastSender = (f: SendFn | null) => { sendImpl = f ?? ((t, m, b) => baleCall(t, m, b, m === "sendMessage" ? 20_000 : 180_000)); };
type Outcome = { ok: true; messageId: number | null; fileId?: string | null } | { ok: false; kind: "perm" | "temp" | "rate" | "token"; code: string; retryAfter?: number | null };
async function deliver(token: string, chatId: string, text: string, buttons: Btn[], att: Attachment | null): Promise<Outcome> {
  const mk = markup(buttons);
  let r: ApiResult<any>;
  if (!att) {
    const body: Record<string, unknown> = { chat_id: chatId, text }; if (mk) body.reply_markup = mk;
    r = await sendImpl(token, "sendMessage", body);
  } else {
    const method = att.kind === "image" ? "sendPhoto" : "sendDocument"; const field = att.kind === "image" ? "photo" : "document";
    if (att.fileId) { const body: Record<string, unknown> = { chat_id: chatId, caption: text, [field]: att.fileId }; if (mk) body.reply_markup = mk; r = await sendImpl(token, method, body); }
    else {
      let buf: Buffer; try { buf = fs.readFileSync(path.join(filesDir(), att.path)); } catch { return { ok: false, kind: "perm", code: "file_missing" }; }
      const fd = new FormData(); fd.set("chat_id", chatId); fd.set("caption", text); if (mk) fd.set("reply_markup", JSON.stringify(mk));
      fd.set(field, new Blob([new Uint8Array(buf)], { type: att.mime || "application/octet-stream" }), att.name || "file");
      r = await sendImpl(token, method, fd);
    }
  }
  if (r.ok) {
    const res = r.result ?? {};
    const fileId = att?.kind === "image" ? (Array.isArray(res.photo) ? res.photo[res.photo.length - 1]?.file_id : null) : att ? res.document?.file_id : null;
    return { ok: true, messageId: Number.isSafeInteger(res.message_id) ? res.message_id : null, fileId: fileId ?? null };
  }
  if (r.code === 429 || r.retryAfter) return { ok: false, kind: "rate", code: "rate_limited", retryAfter: r.retryAfter ?? 5 };
  if (r.code === 401) return { ok: false, kind: "token", code: "token_rejected" };
  if (r.network || r.code >= 500 || r.code === 0) return { ok: false, kind: "temp", code: r.network ? "network" : `http_${r.code}` };
  return { ok: false, kind: "perm", code: r.code === 403 ? "forbidden" : r.code === 400 ? "bad_request" : `http_${r.code}` };
}
export async function testSend(u: BcUser, id: number): Promise<{ ok: boolean; reason?: string }> {
  const c = campaignById(id); if (!c) throw new BcError(404, "not_found", "کمپین پیدا نشد.");
  const st = sharedBotState(); if (!st.ok) throw new BcError(409, "bot_off", st.reason!);
  const own = ownBaleChat(u); if (!own) throw new BcError(409, "no_own_chat", "حساب بله‌ی شما ربات اصلی را شروع نکرده است.");
  const buttons = parse<Btn[]>(c.buttons, []); const att = parse<Attachment | null>(c.attachment, null);
  validateMessage(c.message_text, buttons, !!att);
  const token = tokenImpl(queryRow<any>("SELECT * FROM bale_bots WHERE id=?", [sharedBot()!.id])); if (!token) throw new BcError(409, "bot_off", "توکن ربات اصلی خوانده نشد.");
  const nm = String(u.fullName ?? "").trim().split(/\s+/);
  const out = await deliver(token, own.chatId, renderText(c.message_text, { first: nm[0] || null, last: nm.slice(1).join(" ") || null, code: null }), buttons, att);
  bcAudit(u.id, "bale_campaign.test_send", id, { text: c.message_text, detail: { ok: out.ok } });
  return out.ok ? { ok: true } : { ok: false, reason: "ارسال آزمایشی انجام نشد." };
}

/* ---------------- lifecycle ---------------- */
export function confirmCampaign(u: AuthUser, id: number, body: { confirmed?: boolean; revision?: number }): CampaignRow {
  const c = campaignById(id); if (!c) throw new BcError(404, "not_found", "کمپین پیدا نشد.");
  if (c.status !== "draft") throw new BcError(409, "not_draft", "این کمپین قبلاً تأیید شده است.");
  if (body.confirmed !== true) throw new BcError(400, "not_confirmed", "تیک «مطمئنم» را بزنید.");
  if (body.revision != null && Number(body.revision) !== c.revision) throw new BcError(409, "stale", "این پیش‌نویس جای دیگری تغییر کرده است. صفحه را تازه کنید.");
  const st = sharedBotState(); if (!st.ok) throw new BcError(409, "bot_off", st.reason!);
  const buttons = parse<Btn[]>(c.buttons, []); const att = parse<Attachment | null>(c.attachment, null);
  validateMessage(c.message_text, buttons, !!att);
  if (!c.name.trim()) executeChanges("UPDATE bale_campaigns SET name=? WHERE id=?", [c.message_text.trim().split(/[.،!؟\n]/)[0].slice(0, 60), id]);
  const ref = parse<SourceRef>(c.source_ref, {});
  const { counts, rows } = classify(sourceCands(u, c.source_type, ref), c.bot_id, { withCustomers: c.source_type === "excel" });
  if (!counts.ok) throw new BcError(409, "no_recipients", "هیچ مخاطب قابل ارسالی نیست.");
  let when = nowIso();
  if (c.send_mode === "scheduled") {
    if (!c.scheduled_at || Number.isNaN(Date.parse(c.scheduled_at))) throw new BcError(400, "no_time", "زمان ارسال را انتخاب کنید.");
    if (Date.parse(c.scheduled_at) < Date.now() - 60_000) throw new BcError(400, "past_time", "زمان انتخاب‌شده گذشته است.");
    when = c.scheduled_at;
  }
  const t = nowIso();
  runTransaction(() => {
    executeChanges("DELETE FROM bale_campaign_recipients WHERE campaign_id=?", [id]);
    for (const r of rows) {
      if (r.status === "bad" || r.status === "dup" || !r.phone) continue; // counted in audience only (HANDOFF §9.4), not stored
      const status = r.status === "ok" ? "queued" : r.status === "opt" ? "skipped_opted_out" : "skipped_no_bale";
      execute(`INSERT OR IGNORE INTO bale_campaign_recipients(campaign_id,customer_id,phone,chat_row,bale_chat_id,bale_user_id,first_name,last_name,customer_code,status)
        VALUES(?,?,?,?,?,?,?,?,?,?)`, [id, r.customerId ?? null, r.phone, r.chatRow ?? null, r.chatId ?? null, r.baleUserId ?? null, r.first ?? null, r.last ?? null, r.code ?? null, status]);
    }
    // Excel rows are no longer needed once frozen (HANDOFF §9.5): only counts and the recipient table remain.
    const keepRef = c.source_type === "excel" ? JSON.stringify({ fileName: ref.fileName ?? null, size: ref.size ?? null, rowsTotal: ref.rows?.length ?? 0 }) : c.source_ref;
    executeChanges(`UPDATE bale_campaigns SET status='scheduled', scheduled_at=?, audience=?, source_ref=?, send_rate_per_sec=?, confirmed_by=?, confirmed_at=?, updated_at=?, revision=revision+1 WHERE id=?`,
      [when, JSON.stringify(counts), keepRef, bcRate(), u.id, t, t, id]);
  });
  bcAudit(u.id, "bale_campaign.confirm", id, { recipients: counts.ok, source: c.source_type, text: c.message_text, detail: { counts, sendMode: c.send_mode, scheduledAt: when } });
  return campaignById(id)!;
}
function requireStatus(c: CampaignRow | undefined, ok: string[]): CampaignRow {
  if (!c) throw new BcError(404, "not_found", "کمپین پیدا نشد.");
  if (!ok.includes(c.status)) throw new BcError(409, "bad_status", "این کار برای وضعیت فعلی کمپین ممکن نیست.");
  return c;
}
export function pauseCampaign(u: BcUser, id: number) {
  const c = requireStatus(campaignById(id), ["sending", "scheduled"]);
  executeChanges("UPDATE bale_campaigns SET status='paused', paused_reason='manual', updated_at=?, revision=revision+1 WHERE id=?", [nowIso(), id]);
  bcAudit(u.id, "bale_campaign.pause", id, { recipients: counters(id).queued, source: c.source_type }); return campaignById(id)!;
}
/** «ادامه»: back to the queue; the worker still runs only one campaign per bot, so it waits behind a running one. */
export function resumeCampaign(u: BcUser, id: number) {
  const c = requireStatus(campaignById(id), ["paused"]);
  executeChanges("UPDATE bale_campaigns SET status='scheduled', paused_reason=NULL, scheduled_at=CASE WHEN scheduled_at IS NULL OR scheduled_at>? THEN ? ELSE scheduled_at END, updated_at=?, revision=revision+1 WHERE id=?", [nowIso(), nowIso(), nowIso(), id]);
  bcAudit(u.id, "bale_campaign.resume", id, { recipients: counters(id).queued, source: c.source_type }); return campaignById(id)!;
}
export function cancelCampaign(u: BcUser, id: number) {
  const c = requireStatus(campaignById(id), ["draft", "scheduled", "sending", "paused"]);
  const t = nowIso();
  runTransaction(() => {
    executeChanges("UPDATE bale_campaign_recipients SET status='cancelled' WHERE campaign_id=? AND status IN ('queued','sending')", [id]);
    executeChanges("UPDATE bale_campaigns SET status='cancelled', finished_at=?, updated_at=?, revision=revision+1 WHERE id=?", [t, t, id]);
  });
  bcAudit(u.id, "bale_campaign.cancel", id, { source: c.source_type }); return campaignById(id)!;
}
export function rescheduleCampaign(u: BcUser, id: number, at: string) {
  const c = requireStatus(campaignById(id), ["scheduled"]);
  if (!at || Number.isNaN(Date.parse(at)) || Date.parse(at) < Date.now() - 60_000) throw new BcError(400, "past_time", "زمان انتخاب‌شده گذشته است.");
  executeChanges("UPDATE bale_campaigns SET scheduled_at=?, send_mode='scheduled', updated_at=?, revision=revision+1 WHERE id=?", [new Date(at).toISOString(), nowIso(), id]);
  bcAudit(u.id, "bale_campaign.reschedule", id, { source: c.source_type, detail: { at } }); return campaignById(id)!;
}
/** Only temporary failures are retried (HANDOFF §9.7); permanent ones (blocked, bad chat) stay failed. */
export function retryFailed(u: BcUser, id: number) {
  const c = requireStatus(campaignById(id), ["completed", "paused", "failed"]);
  const n = executeChanges("UPDATE bale_campaign_recipients SET status='queued', attempts=0, next_at=NULL, error_code=NULL WHERE campaign_id=? AND status='failed' AND error_kind='temp'", [id]);
  if (n) executeChanges("UPDATE bale_campaigns SET status='scheduled', scheduled_at=?, finished_at=NULL, paused_reason=NULL, updated_at=?, revision=revision+1 WHERE id=?", [nowIso(), nowIso(), id]);
  bcAudit(u.id, "bale_campaign.retry_failed", id, { recipients: n, source: c.source_type }); return { campaign: campaignById(id)!, retried: n };
}
export function listCampaigns(status: string | null) {
  ensureBroadcastSchema();
  const all = queryRows<CampaignRow>("SELECT * FROM bale_campaigns WHERE status<>'draft' OR updated_at>? ORDER BY COALESCE(started_at, scheduled_at, created_at) DESC, id DESC LIMIT 200", [new Date(Date.now() - 14 * 86400_000).toISOString()]);
  const grp = (s: string) => s === "sending" ? "sending" : s === "scheduled" ? "scheduled" : s === "completed" ? "sent" : s === "paused" ? "paused" : s === "draft" ? "draft" : "other";
  const tabs = { all: all.filter((c) => c.status !== "draft").length, sending: 0, scheduled: 0, sent: 0, paused: 0 } as Record<string, number>;
  for (const c of all) { const g = grp(c.status); if (g in tabs) tabs[g]++; }
  const list = all.filter((c) => (status && status !== "all" ? grp(c.status) === status : c.status !== "draft"));
  return { tabs, campaigns: list.map(campaignView) };
}
export function botOverview() {
  ensureBroadcastSchema();
  const st = sharedBotState(); const sb = sharedBot();
  const started = sb ? Number(queryRow<{ n: number }>("SELECT COUNT(*) n FROM bale_bot_chats WHERE bot_id=? AND chat_id NOT LIKE 'tel:%'", [sb.id])?.n ?? 0) : 0;
  const reach = sb ? baleReachMap(sb.id) : new Map();
  const opt = activeOptOuts();
  const reachableChats = new Set<number>(); for (const [p, h] of reach) if (!opt.phones.has(p) && !(h.baleUserId && opt.users.has(String(h.baleUserId)))) reachableChats.add(h.chatRow);
  const optCount = Number(queryRow<{ n: number }>("SELECT COUNT(*) n FROM bale_opt_outs WHERE revoked_at IS NULL")?.n ?? 0);
  const last = queryRow<{ started_at: string | null }>("SELECT MAX(started_at) started_at FROM bale_campaigns WHERE started_at IS NOT NULL")?.started_at ?? null;
  const recent = queryRows<CampaignRow>("SELECT * FROM bale_campaigns WHERE status<>'draft' ORDER BY COALESCE(started_at, scheduled_at, created_at) DESC, id DESC LIMIT 3").map(campaignView);
  return { bot: st.bot, ready: st.ok, reason: st.reason, stats: { started, reachable: reachableChats.size, optedOut: optCount, lastBroadcastAt: last }, recent, rate: bcRate(), ticks: BBC_TICKS_MODE };
}
export function recipientsCsv(u: BcUser, id: number): string {
  const c = campaignById(id); if (!c) throw new BcError(404, "not_found", "کمپین پیدا نشد.");
  const FA_ST: Record<string, string> = { queued: "در صف", sending: "در صف", sent: "ارسال شد", failed: "ارسال ناموفق", cancelled: "لغو شد", skipped_opted_out: "لغو دریافت", skipped_no_bale: "بدون بله" };
  const rows = queryRows<{ phone: string; first_name: string | null; last_name: string | null; customer_id: number | null; status: string; sent_at: string | null }>("SELECT phone, first_name, last_name, customer_id, status, sent_at FROM bale_campaign_recipients WHERE campaign_id=? ORDER BY id", [id]);
  bcAudit(u.id, "bale_campaign.download_recipients", id, { recipients: rows.length, source: c.source_type });
  return "\ufeff" + [["موبایل", "نام", "نام خانوادگی", "کد مشتری", "وضعیت", "زمان ارسال"].join(","), ...rows.map((r) => [r.phone, r.first_name, r.last_name, r.customer_id, FA_ST[r.status] ?? r.status, r.sent_at].map(csvCell).join(","))].join("\r\n");
}
export function rejectedCsv(rows: Array<{ rowNo: number; phone: string; status: AudStatus; dupOf: number | null; name: string | null }>): string {
  const R: Record<string, string> = { bad: "شماره ناقص", dup: "تکراری", opt: "لغو دریافت", nobale: "بدون بله" };
  return "\ufeff" + [["ردیف", "موبایل", "نام", "دلیل"].join(","), ...rows.filter((r) => r.status !== "ok").map((r) => [r.rowNo, r.phone, r.name, R[r.status] + (r.status === "dup" && r.dupOf ? ` (ردیف ${r.dupOf})` : "")].map(csvCell).join(","))].join("\r\n");
}

/* ---------------- worker: token bucket, live-chat priority, one campaign per bot ---------------- */
export class TokenBucket {
  private tokens: number; private last: number;
  constructor(public rate: number, private now: () => number) { this.tokens = Math.min(1, rate); this.last = now(); }
  setRate(r: number) { this.refill(); this.rate = r; this.tokens = Math.min(this.tokens, r); }
  private refill() { const t = this.now(); this.tokens = Math.min(this.rate, this.tokens + ((t - this.last) / 1000) * this.rate); this.last = t; }
  take(): boolean { this.refill(); if (this.tokens >= 1) { this.tokens -= 1; return true; } return false; }
  /** ms until the next token. */
  waitMs(): number { this.refill(); return this.tokens >= 1 ? 0 : Math.ceil(((1 - this.tokens) / this.rate) * 1000); }
}
/** A live chat reply (or any non-campaign outbound row) is due → campaigns yield. */
export const livePending = (now = nowIso()) => !!queryRow("SELECT 1 hit FROM bale_bot_messages WHERE dir='out' AND status='sending' AND (retry_at IS NULL OR retry_at<=?) LIMIT 1", [now]);

type WorkerDeps = { now?: () => number; sleep?: (ms: number) => Promise<void> };
export class BroadcastWorker {
  private timer: NodeJS.Timeout | null = null; private busy = false;
  buckets = new Map<number, TokenBucket>(); rate429 = new Map<number, number>(); holdUntil = new Map<number, number>();
  constructor(private deps: WorkerDeps = {}, private opts: { tickMs?: number; budgetMs?: number } = {}) {}
  private now = () => (this.deps.now ? this.deps.now() : Date.now());
  private sleep = (ms: number) => (this.deps.sleep ? this.deps.sleep(ms) : new Promise<void>((r) => setTimeout(r, ms)));
  start() { if (this.timer) return; this.timer = setInterval(() => { void this.tick().catch(() => { /* next tick */ }); }, this.opts.tickMs ?? 1000); this.timer.unref?.(); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  /** OFF → one settings SELECT and nothing else. */
  async tick(): Promise<void> {
    if (!bcOn() || this.busy) return;
    this.busy = true;
    try {
      ensureBroadcastSchema();
      this.promote();
      const running = queryRows<CampaignRow>("SELECT * FROM bale_campaigns WHERE status='sending' ORDER BY id");
      const deadline = this.now() + (this.opts.budgetMs ?? 950);
      for (const c of running) await this.run(c, deadline);
    } finally { this.busy = false; }
  }
  /** At most one «sending» campaign per bot; due scheduled campaigns start in (scheduled_at, id) order. */
  promote(): void {
    const t = new Date(this.now()).toISOString();
    const due = queryRows<CampaignRow>("SELECT * FROM bale_campaigns WHERE status='scheduled' AND scheduled_at<=? ORDER BY scheduled_at, id", [t]);
    for (const c of due) {
      if (queryRow("SELECT 1 hit FROM bale_campaigns WHERE bot_id=? AND status='sending'", [c.bot_id])) continue;
      const n = executeChanges("UPDATE bale_campaigns SET status='sending', started_at=COALESCE(started_at,?), updated_at=? WHERE id=? AND status='scheduled' AND NOT EXISTS (SELECT 1 FROM bale_campaigns WHERE bot_id=? AND status='sending')", [t, t, c.id, c.bot_id]);
      if (n) bcAudit(null, "bale_campaign.start", c.id, { recipients: counters(c.id).queued, source: c.source_type });
    }
  }
  private bucket(c: CampaignRow) {
    let b = this.buckets.get(c.id);
    const rate = Math.max(BBC_LIMITS.rateMin, Math.min(BBC_LIMITS.rateMax, Number(c.send_rate_per_sec) || BBC_RATE_DEFAULT));
    if (!b) { b = new TokenBucket(rate, this.now); this.buckets.set(c.id, b); }
    return b;
  }
  private async run(c0: CampaignRow, deadline: number): Promise<void> {
    const bucket = this.bucket(c0);
    while (this.now() < deadline) {
      const c = campaignById(c0.id); if (!c || c.status !== "sending") return; // paused / cancelled mid-way: stop after the current message
      if ((this.holdUntil.get(c.id) ?? 0) > this.now()) return;
      const bot = queryRow<any>("SELECT * FROM bale_bots WHERE id=?", [c.bot_id]);
      const token = tokenImpl(bot);
      if (!token) { this.pause(c.id, "bot_off"); return; }
      const t = new Date(this.now()).toISOString();
      const r = queryRow<any>("SELECT * FROM bale_campaign_recipients WHERE campaign_id=? AND status='queued' AND (next_at IS NULL OR next_at<=?) ORDER BY id LIMIT 1", [c.id, t]);
      if (!r) {
        const left = queryRow("SELECT 1 hit FROM bale_campaign_recipients WHERE campaign_id=? AND status IN ('queued','sending') LIMIT 1", [c.id]);
        if (!left) { executeChanges("UPDATE bale_campaigns SET status='completed', finished_at=?, updated_at=? WHERE id=? AND status='sending'", [t, t, c.id]); bcAudit(null, "bale_campaign.complete", c.id, { recipients: counters(c.id).sent, source: c.source_type }); this.buckets.delete(c.id); }
        return;
      }
      if (livePending(t)) { await this.sleep(150); continue; } // live chat first: yield the slot
      const w = bucket.waitMs(); if (w > 0) { if (this.now() + w > deadline) return; await this.sleep(w); continue; }
      if (!bucket.take()) continue;
      await this.sendOne(c, r, token);
    }
  }
  pause(id: number, reason: string) {
    executeChanges("UPDATE bale_campaigns SET status='paused', paused_reason=?, updated_at=?, revision=revision+1 WHERE id=? AND status='sending'", [reason, nowIso(), id]);
    bcAudit(null, "bale_campaign.auto_pause", id, { detail: { reason } }); this.buckets.delete(id);
  }
  async sendOne(c: CampaignRow, r: any, token: string): Promise<void> {
    const t = new Date(this.now()).toISOString();
    if (isOptedOut(r.phone, r.bale_user_id)) { executeChanges("UPDATE bale_campaign_recipients SET status='skipped_opted_out' WHERE id=?", [r.id]); return; } // re-checked at send time
    if (!r.bale_chat_id) { executeChanges("UPDATE bale_campaign_recipients SET status='skipped_no_bale' WHERE id=?", [r.id]); return; }
    if (!executeChanges("UPDATE bale_campaign_recipients SET status='sending', attempts=attempts+1 WHERE id=? AND status='queued'", [r.id])) return;
    const buttons = parse<Btn[]>(c.buttons, []); const att = parse<Attachment | null>(c.attachment, null);
    const text = renderText(c.message_text, { first: r.first_name, last: r.last_name, code: r.customer_code ?? (r.customer_id ? String(r.customer_id) : null) });
    const tracked = trackedContent(c.id, Number(r.id), text, buttons);
    let out: Outcome;
    try { out = await deliver(token, String(r.bale_chat_id), tracked.text, tracked.buttons, att); } catch { out = { ok: false, kind: "temp", code: "exception" }; }
    const kind = att ? (att.kind === "image" ? "photo" : "document") : "text";
    if (out.ok) {
      this.rate429.delete(c.id);
      if (att && out.fileId && !att.fileId) executeChanges("UPDATE bale_campaigns SET attachment=? WHERE id=?", [JSON.stringify({ ...att, fileId: out.fileId }), c.id]);
      const mid = r.chat_row ? execute(`INSERT INTO bale_bot_messages(chat_row,dir,bale_message_id,kind,text,file_name,mime,size,file_path,file_state,status,author_user_id,sent_at,created_at)
         VALUES(?,'out',?,?,?,?,?,?,?,?,'sent',?,?,?)`, [r.chat_row, out.messageId, kind, text, att?.name ?? null, att?.mime ?? null, att?.size ?? null, att?.path ?? null, att ? "stored" : null, c.created_by, t, t]) : null;
      if (r.chat_row) executeChanges("UPDATE bale_bot_chats SET last_at=?, last_preview=?, last_out=1 WHERE id=?", [t, `پیام تبلیغاتی: ${c.message_text.replace(/\s+/g, " ").slice(0, 60)}`, r.chat_row]);
      executeChanges("UPDATE bale_campaign_recipients SET status='sent', bale_message_id=?, chat_message_id=?, sent_at=?, error_code=NULL, error_kind=NULL, next_at=NULL WHERE id=?", [out.messageId, mid, t, r.id]);
      bbLog({ botId: c.bot_id, chatRow: r.chat_row, customerId: r.customer_id, action: "send.broadcast", outcome: "sent", detail: { campaign: c.id } });
      return;
    }
    if (out.kind === "rate") {
      const n = (this.rate429.get(c.id) ?? 0) + 1; this.rate429.set(c.id, n);
      const wait = Math.min(Math.max(Number(out.retryAfter) || 5, 1), 3600);
      this.holdUntil.set(c.id, this.now() + wait * 1000);
      const b = this.buckets.get(c.id); if (b && b.rate > BBC_LIMITS.rateMin) b.setRate(b.rate - 1); // slow down
      executeChanges("UPDATE bale_campaign_recipients SET status='queued', attempts=MAX(attempts-1,0), next_at=? WHERE id=?", [new Date(this.now() + wait * 1000).toISOString(), r.id]); // nothing lost
      if (n >= BBC_LIMITS.rateLimitedPause) this.pause(c.id, "rate_limited");
      return;
    }
    if (out.kind === "token") {
      executeChanges("UPDATE bale_campaign_recipients SET status='queued', attempts=MAX(attempts-1,0) WHERE id=?", [r.id]);
      this.pause(c.id, "bot_off"); return;
    }
    if (out.kind === "temp" && Number(r.attempts) + 1 < BBC_LIMITS.tempRetries) {
      executeChanges("UPDATE bale_campaign_recipients SET status='queued', error_code=?, error_kind='temp', next_at=? WHERE id=?", [out.code, new Date(this.now() + 5000 * 2 ** Number(r.attempts)).toISOString(), r.id]);
      return;
    }
    const mid = r.chat_row ? execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,status,error_code,author_user_id,created_at) VALUES(?,'out','text',?,'failed',?,?,?)", [r.chat_row, text, `bcast_${out.code}`, c.created_by, t]) : null;
    executeChanges("UPDATE bale_campaign_recipients SET status='failed', error_code=?, error_kind=?, chat_message_id=?, next_at=NULL WHERE id=?", [out.code, out.kind === "temp" ? "temp" : "perm", mid, r.id]);
    bbLog({ botId: c.bot_id, chatRow: r.chat_row, customerId: r.customer_id, action: "send.broadcast", outcome: "failed", detail: { campaign: c.id, code: out.code } });
  }
}
export const broadcastWorker = new BroadcastWorker();

/* ---------------- inbox hooks (ticks / campaign tag) ---------------- */
/** messageView enrichment: campaign rows get «پیام تبلیغاتی» and are never re-sent from the chat (opt-outs must be re-checked). */
export function bcMessageExtra(m: { id: number; dir: string; error_code?: string | null }): { campaign?: boolean; noRetry?: boolean } | null {
  try {
    if (m.dir !== "out" || !bcOn()) return null;
    ensureBroadcastSchema();
    const hit = queryRow("SELECT 1 hit FROM bale_campaign_recipients WHERE chat_message_id=? LIMIT 1", [m.id]);
    return hit ? { campaign: true, noRetry: true } : (String(m.error_code ?? "").startsWith("bcast_") ? { campaign: true, noRetry: true } : null);
  } catch { return null; }
}

/** Wire into lib/bale-bot (setter, so bale-bot never imports this module: no cycle). */
setBroadcastHooks({ onInbound: bcOnInbound, messageExtra: bcMessageExtra });

export function bcSetRate(actor: BcUser, n: number): number {
  if (!bcIsMainAdmin(actor)) throw new BcError(403, "forbidden", "فقط مدیر اصلی می‌تواند سرعت ارسال را تغییر دهد.");
  const v = Math.round(Number(n));
  if (!Number.isInteger(v) || v < BBC_LIMITS.rateMin || v > BBC_LIMITS.rateMax) throw new BcError(400, "bad_rate", "سرعت ارسال باید بین ۱ تا ۵ پیام در ثانیه باشد.");
  executeChanges("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at", [BBC_RATE_KEY, String(v), nowIso()]);
  bcAudit(actor.id, "bale_campaign.set_rate", null, { detail: { rate: v } });
  return v;
}
/** Ticks (basic): last outbound status per chat row: queued («در صف») / sent («ارسال شد») / failed («ناموفق»). Never delivered/seen. */
export function lastOutStatus(chatRows: number[]): Record<number, { status: "queued" | "sent" | "failed"; lastIsOut: boolean; campaign: boolean }> {
  const ids = chatRows.filter((x) => Number.isSafeInteger(x)).slice(0, 300); const out: Record<number, { status: "queued" | "sent" | "failed"; lastIsOut: boolean; campaign: boolean }> = {};
  if (!ids.length) return out;
  const rows = queryRows<{ chat_row: number; id: number; dir: string; status: string | null; error_code: string | null }>(
    `SELECT m.chat_row, m.id, m.dir, m.status, m.error_code FROM bale_bot_messages m JOIN (SELECT chat_row, MAX(id) mx FROM bale_bot_messages WHERE chat_row IN (${ids.map(() => "?").join(",")}) AND deleted_at IS NULL GROUP BY chat_row) x ON x.mx=m.id`, ids);
  let camp = new Set<number>();
  if (bcOn()) { ensureBroadcastSchema(); const outIds = rows.filter((r) => r.dir === "out").map((r) => r.id);
    if (outIds.length) camp = new Set(queryRows<{ c: number }>(`SELECT chat_message_id c FROM bale_campaign_recipients WHERE chat_message_id IN (${outIds.map(() => "?").join(",")})`, outIds).map((r) => Number(r.c))); }
  for (const r of rows) {
    if (r.dir !== "out") continue;
    out[Number(r.chat_row)] = { status: r.status === "failed" ? "failed" : r.status === "sent" ? "sent" : "queued", lastIsOut: true, campaign: camp.has(Number(r.id)) || String(r.error_code ?? "").startsWith("bcast_") };
  }
  return out;
}

/* ---------------- r3: click tracking (redirect route /api/r/<token>) ----------------
 * Every https link of a campaign — inline-keyboard URL buttons and plain https URLs in the text — is replaced, per recipient, by
 * <public base>/api/r/<opaque token>. The token is 128 random bits (base64url): no phone, chat id, customer id or campaign id in the URL.
 * The target is stored server-side and re-validated (https only) on redirect, and the request carries no target → no open redirect.
 * Test sends are not tracked. */
export const BBC_CLICK_PATH = "/api/r/";
export function bcPublicBase(): string {
  const raw = (process.env.CRM_PUBLIC_BASE_URL || "https://crm.nafisvam.com").trim().replace(/\/+$/, "");
  try { const u = new URL(raw); return u.protocol === "https:" ? u.origin : "https://crm.nafisvam.com"; } catch { return "https://crm.nafisvam.com"; }
}
const newClickToken = () => crypto.randomBytes(16).toString("base64url");
export function safeClickTarget(raw: string | null | undefined): string | null {
  try { const u = new URL(String(raw ?? "")); return u.protocol === "https:" && !!u.hostname && !u.username && !u.password ? u.toString() : null; } catch { return null; }
}
const isOwnTracker = (url: string) => { try { return new URL(url).pathname.startsWith(BBC_CLICK_PATH); } catch { return false; } };
const TEXT_URL_RE = /https:\/\/[^\s<>"'«»]+/g;
function mintLink(campaignId: number, recipientId: number, kind: "button" | "text", idx: number, target: string): string {
  const token = newClickToken();
  execute("INSERT INTO bale_campaign_links(token,campaign_id,recipient_id,kind,idx,target_url,created_at) VALUES(?,?,?,?,?,?,?)", [token, campaignId, recipientId, kind, idx, target, nowIso()]);
  return bcPublicBase() + BBC_CLICK_PATH + token;
}
/** Returns the text and buttons as the recipient will get them, with tracked links. */
export function trackedContent(campaignId: number, recipientId: number, text: string, buttons: Btn[]): { text: string; buttons: Btn[] } {
  ensureBroadcastSchema();
  let i = 0;
  const outText = text.replace(TEXT_URL_RE, (m) => {
    const trail = (m.match(/[.,،؛:!؟)\]]+$/) ?? [""])[0];
    const core = trail ? m.slice(0, -trail.length) : m;
    const t = safeClickTarget(core);
    if (!t || isOwnTracker(t)) return m;
    return mintLink(campaignId, recipientId, "text", i++, t) + trail;
  });
  const outButtons = buttons.map((b, k) => {
    const t = safeClickTarget(b.url);
    return t && !isOwnTracker(t) ? { ...b, url: mintLink(campaignId, recipientId, "button", k, t) } : b;
  });
  return { text: outText, buttons: outButtons };
}
/** Public redirect: records the click, returns the stored https target (null → 404). */
export function resolveClick(token: string): string | null {
  if (!bcOn() || !/^[A-Za-z0-9_-]{22}$/.test(token)) return null;
  ensureBroadcastSchema();
  const l = queryRow<{ campaign_id: number; recipient_id: number | null; target_url: string }>("SELECT campaign_id, recipient_id, target_url FROM bale_campaign_links WHERE token=?", [token]);
  if (!l) return null;
  const target = safeClickTarget(l.target_url); if (!target) return null;
  const t = nowIso();
  executeChanges("UPDATE bale_campaign_links SET clicks=clicks+1, first_clicked_at=COALESCE(first_clicked_at,?), last_clicked_at=? WHERE token=?", [t, t, token]);
  if (l.recipient_id != null) executeChanges("UPDATE bale_campaign_recipients SET clicked_at=COALESCE(clicked_at,?) WHERE id=?", [t, l.recipient_id]);
  return target;
}
