/**
 * «گفتگوی بله داخل پنل کارشناس» routes (lib/bale-bot.ts), behind requireApiAuth under /api.
 * flag.bale_bot OFF → every route falls through with next("router") (404 exactly as before; no schema, no network).
 * Per user: flag.bale_bot.user.<id> must be ON too, else 403 not_enabled (and the menu stays hidden).
 * Scope: an expert sees only chats of their own bot; admin + sales manager see and can write in every chat.
 * Manual link search: only the bot owner's own customers. Admin bot setup: admin + sales manager (masked token, never returned).
 */
import express, { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { perfCacheGetOrSet, perfCacheInvalidate } from "../lib/perf-poll-cache";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { AuthUser } from "../lib/auth";
import { execute, executeChanges, queryRow, queryRows, runImmediateTransaction } from "../lib/crm-db";
import { insertCustomerRecord } from "../lib/customer-create";
import { baleBotAad, baleBotHasKey, sealBotToken } from "../lib/bale-bot-crypto";
import { setShSendKick } from "../lib/social-hub-send";
import {
  ASK_CONTACT_TEXT, sharedRouteAvailable, paidRouteAvailable, BaleBotWorker, BB_LIMITS, baleCall, BB_EXCLUDED_USER_IDS, bbCanManage, bbLog, bbMasterOn, bbNoSendSp, bbUser, bbUserOn, bbView, botById, botLive, botOfUser, botSends,
  bbNotice, chatName, messageView, resolveBaleMutationTarget, baleMutate, baleMutErrCode, isPaidOnlyMessage, redactPhonesInText, ensureBaleBotSchema, fileOwnerUsers, normPhone, filesDir, isBotExpert, BB_EXTRA_EXPERT_USER_IDS, BB_SHARED_BOT_USER_ID, isSharedCustomerBot, nameOf, redact, tokenShapeOk, type BbUser,
} from "../lib/bale-bot";
import {
  bcApproveTyped, bcCanAct, bcCanActOnChat, bcCommitManual, bcCustomerForViewer, bcFlagOn, bcInboxTitle, bcPreviewManual, bcRejectTyped,
  BC_GHASEMI_USER_ID, bcResendAsk, bcSourceLine, bcTypedMatch, ensureBaleContactSchema, runBaleContactBatch,
} from "../lib/bale-contact";
import { bvaCanAccessSalesperson, bvaCanSeeBotOwner, bvaOwnerUserIds } from "../lib/bale-view-as";
import { bdtTagForOther, bdtTagOwnerMismatch, bdtSearchTargets, bdtOtherInfoByChat, ensureBdtOtherSchema } from "../lib/bale-doc-for-other";
import { bdtCanTag, bdtChatTags as bdtChatTagsRaw, bdtOn, bdtSlots, bdtTag, bdtTaggable, bdtUntag, ensureBdtSchema } from "../lib/bale-doc-tagging";
import { dcGet, dcTypesForMedia, mediaClass, returnCustomerDoc } from "../lib/document-catalog";
import { t1170CustomerAccess, t1170CanReadCustomerChat } from "../lib/bale-chat-history";
import { ensureBbMarksSchema, bbAllKeyRows, bbBotLabel, bbGroupRows, bbMark, bbMarksOf, bbMergeKeys, bbSiblingCandidates, bbUnmark } from "../lib/bale-inbox-merge";
import { listOtherDocs, OTHER_DOC_KEY } from "../lib/other-docs";

export const baleBotWorker = new BaleBotWorker();
import { isPlatformOwner, platformOfOwner, sbBotLabel, sbOn, sbChatWritable, sbPlatformsView, sbAttemptPlatformSend, platformInfo, setSbFlowKick } from "../lib/social-bots";
import { setPlatformSendHook } from "../lib/bale-bot";
setPlatformSendHook(sbAttemptPlatformSend);
const ERR_FA: Record<string, string> = {
  not_enabled: "گفتگوی بله برای شما روشن نیست.", forbidden: "دسترسی ندارید.", not_found: "پیدا نشد.", bad_text: "متن پیام خالی است یا از ۴۰۹۶ نویسه بیشتر است.",
  bot_off: "ربات قطع است؛ تا وصل شدن دوباره پیامی فرستاده نمی‌شود.", no_send: "فعلاً از این ربات پیامی فرستاده نمی‌شود.", view_only: "فقط مشاهده است؛ پاسخ را کارشناس صاحب ربات می‌فرستد.",
  photo_too_big: "بله عکس را تا ۱۰ مگابایت می‌فرستد. فایل کوچک‌تری انتخاب کنید.", file_too_big: "بله فایل را تا ۵۰ مگابایت می‌فرستد. فایل کوچک‌تری انتخاب کنید.",
  bad_file: "فایل خالی است.", not_editable: "این پیام قابل ویرایش نیست.", delete_expired: "پیام‌ها فقط تا ۴۸ ساعت بعد از ارسال حذف می‌شوند.",
  bale_error: "بله درخواست را انجام نداد. دوباره تلاش کنید.",
  paid_not_deletable: "پیام‌های ارسال‌شده با سرویس سفیر بله قابل حذف یا ویرایش نیستند.", bale_message_not_found: "این پیام در بله پیدا نشد؛ شاید قبلاً حذف شده یا بله اجازهٔ حذف آن را نمی‌دهد.", bale_cant_change: "بله اجازهٔ حذف یا ویرایش این پیام را نمی‌دهد.", no_verified_phone: "اول مشتری باید شماره‌ی خودش را با دکمه‌ی اشتراک بفرستد.",
  phone_other: "این شماره قبلاً برای مشتری کارشناس دیگری ثبت شده است. سرنخ تازه ثبت نمی‌شود؛ با «درخواست شماره» از خود مشتری بخواهید شماره‌اش را بفرستد.",
  bad_phone: "شماره‌ی موبایل را درست بنویسید؛ مثل ۰۹۱۲۰۰۰۰۰۰۰.", no_phone: "شماره‌ی موبایل الزامی است.", already_linked: "این گفتگو به پرونده وصل است.", bad_name: "نام را بنویسید.",
  bad_token: "بله این توکن را نشناخت. توکن را دوباره از @botfather کپی کنید و همین‌جا بچسبانید.", network: "به بله وصل نشد. کمی بعد دوباره تست کنید.",
  key_missing: "کلید رمزنگاری توکن روی سرور نیست؛ توکن ذخیره نشد.", bot_in_use: "این ربات برای کارشناس دیگری وصل است.", not_expert: "این کاربر کارشناس فروش فعال نیست.",
  has_bot: "این کارشناس ربات وصل دارد؛ از فهرست «تعویض توکن» را بزنید.", unknown: "درخواست انجام نشد. دوباره تلاش کنید.",
  flag_off: "این قابلیت فعلاً خاموش است.", no_chat: "این مشتری گفتگوی بله ندارد.", no_pending: "شماره‌ی تایپی در انتظار تأیید نیست.",
  rate_limited: "لطفاً کمی صبر کنید و دوباره درخواست شماره را بفرستید.",
  batch_disabled: "ارسال یک‌باره به مشتریان فعلی خاموش است و بدون تأیید محمد اجرا نمی‌شود.",
  not_linked: "اول این گفتگو را به پرونده‌ی مشتری وصل کنید؛ بعد مدرک ثبت می‌شود.", bad_type: "نوع مدرک را انتخاب کنید.",
  not_taggable: "فقط عکس یا فایلی که مشتری فرستاده و در سامانه ذخیره شده، به‌عنوان مدرک ثبت می‌شود.", file_missing: "فایل این پیام در سامانه پیدا نشد.",
  unsupported_file: "فقط عکس JPG یا PNG یا فایل PDF به‌عنوان مدرک ثبت می‌شود.", too_big: "حجم مدرک بیشتر از ۱۰ مگابایت است.",
  approved_locked: "این مدرک قبلاً تأیید شده است و از گفتگو عوض نمی‌شود.", slot_taken: "برای این مدرک قبلاً فایلی ثبت شده است. برای جایگزینی تأیید کنید.",
  kind_mismatch: "این نوع مدرک چنین فایلی را نمی‌پذیرد.",
};
// t1171u «ثبت مدرک برای دیگران»
Object.assign(ERR_FA, {
  target_not_found: "این مشتری پیدا نشد یا به پرونده‌اش دسترسی ندارید.", same_customer: "این مشتری همان مشتریِ همین گفتگوست. «ثبت مدرک برای خود مشتری» را بزنید.",
  bad_target: "اول مشتری را انتخاب کنید.", tagged_for_other: "این فایل قبلاً برای مشتری دیگری ثبت شده است. اول برچسبش را بردارید.",
});
const fail = (res: Response, status: number, error: string, extra: Record<string, unknown> = {}) => { if (!res.headersSent) res.status(status).json({ error, message: ERR_FA[error] ?? ERR_FA.unknown, ...extra }); };
const me = (res: Response): BbUser | undefined => { const a = res.locals.authUser as AuthUser | undefined; return a ? bbUser(a.id) : undefined; };
const num = (v: unknown) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : 0; };
const t = () => new Date().toISOString();

type ChatRow = { id: number; bot_id: number; chat_id: string; bale_user_id: string | null; first_name: string | null; last_name: string | null; username: string | null; bio: string | null;
  customer_id: number | null; link_method: string | null; linked_at: string | null; linked_by: number | null; verified_phone: string | null; lead_phone_verified: number | null; contact_asked_at: string | null; match_note: string | null;
  pending_typed_phone: string | null; pending_typed_at: string | null; link_source: string | null; first_ask_at: string | null; reminder_sent_at: string | null; welcome_sent_at: string | null; lead_from_bale: number | null;
  unread: number; last_at: string | null; last_preview: string | null; last_out: number; created_at: string };
/** The chat, if this user may see it: "all" → any; "own" → only chats of the user's own bot. */
function sharedBotAssignedTo(u: BbUser, c: { owner_id: number; customer_id?: number | null }): boolean {
  if ((Number(c.owner_id) !== BB_SHARED_BOT_USER_ID && !isPlatformOwner(c.owner_id)) || !c.customer_id || u.salesperson_id == null) return false; // t1154: platform bots are shared like «نفیس وام»
  const cust = queryRow<{ salesperson_id: number | null }>("SELECT salesperson_id FROM customers WHERE id=?", [c.customer_id]);
  return !!cust && Number(cust.salesperson_id) === Number(u.salesperson_id);
}
function chatFor(u: BbUser, id: number): (ChatRow & { owner_id: number }) | undefined {
  const c = queryRow<ChatRow & { owner_id: number }>("SELECT c.*, b.user_id owner_id FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE c.id=?", [id]);
  if (!c) return undefined;
  return bbView(u) === "all" || c.owner_id === u.id || sharedBotAssignedTo(u, c) || bvaCanSeeBotOwner(u, c.owner_id) ? c : undefined;
}
/** t1170: may this viewer READ this chat? chatFor scope, or the chat is linked to a customer the viewer can access (read-only history). */
const t1170Access = (res: Response, u: BbUser) => t1170CustomerAccess(u, res.locals.authUser as AuthUser | undefined);
function chatRowById(id: number) { return queryRow<ChatRow & { owner_id: number }>("SELECT c.*, b.user_id owner_id FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE c.id=?", [id]); }
function chatForRead(res: Response, u: BbUser, id: number): { c: ChatRow & { owner_id: number }; history: boolean } | undefined {
  const own = chatFor(u, id); if (own) return { c: own, history: false };
  const c = chatRowById(id); if (!c) return undefined;
  return t1170CanReadCustomerChat(u, c, t1170Access(res, u)) ? { c, history: true } : undefined;
}
/** t1170: rows of the same person (merge key) whose messages join this thread as read-only history. */
function t1170HistoryParts(res: Response, u: BbUser, c: ChatRow & { owner_id: number }) {
  const custIds = new Set<number>();
  const cand = bbSiblingCandidates(c); const keys = bbMergeKeys(cand); const k = keys.get(c.id);
  const same = cand.filter(r => keys.get(r.id) === k);
  if (c.customer_id != null) custIds.add(Number(c.customer_id));
  for (const r of same) if (r.customer_id != null) custIds.add(Number(r.customer_id));
  const can = t1170Access(res, u);
  if (![...custIds].some(cid => can(cid))) return [] as Array<ChatRow & { owner_id: number }>;
  return same.filter(r => r.id !== c.id && !chatFor(u, r.id)).map(r => chatRowById(r.id))
    .filter((r): r is ChatRow & { owner_id: number } => !!r && !BB_EXCLUDED_USER_IDS.includes(Number(r.owner_id)) && (r.customer_id == null || custIds.has(Number(r.customer_id))));
}
/** Write (send / link / lead) on a chat: managers and the bot owner (or the assigned shared-bot expert). A view-as grant is read-only. */
function bbCanSendAs(u: BbUser, c: { owner_id: number; customer_id?: number | null }): boolean {
  return bbView(u) === "all" || c.owner_id === u.id || sharedBotAssignedTo(u, c);
}
/** t1068: the viewer's inbox entries (one per person across bots, newest first) in the viewer's scope; `ex` = optional expert filter.
 * The list counters AND the menu badge both come from here, so they can never disagree. */
function bbEntries(u: BbUser, ex: number, auth?: AuthUser) {
  const v = bbView(u)!; const extra = bvaOwnerUserIds(u);
  const w: string[] = []; const p: any[] = [];
  if (v === "own") {
    const allowed = [u.id, ...extra];
    if (ex && allowed.includes(ex)) { w.push("b.user_id=?"); p.push(ex); }
    else if (u.salesperson_id != null) {
      w.push(`(b.user_id IN (${allowed.map(() => "?").join(",")}) OR (${sbOn() ? "(b.user_id=? OR b.user_id<0)" : "b.user_id=?"} AND c.customer_id IS NOT NULL AND EXISTS (SELECT 1 FROM customers cu WHERE cu.id=c.customer_id AND cu.salesperson_id=?)))`);
      p.push(...allowed, BB_SHARED_BOT_USER_ID, u.salesperson_id);
    } else { w.push(`b.user_id IN (${allowed.map(() => "?").join(",")})`); p.push(...allowed); }
  } else if (ex) { w.push("b.user_id=?"); p.push(ex); }
  const base = w.length ? `WHERE ${w.join(" AND ")}` : "";
  const rowsAll = queryRows<ChatRow & { owner_id: number }>(`SELECT c.*, b.user_id owner_id FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id ${base} ORDER BY COALESCE(c.last_at,c.created_at) DESC LIMIT 500`, p);
  // t1170: an expert who can access a customer also gets that customer's chats on OTHER experts' bots in the list, but only when
  // none of the person's chats is already in their own scope (otherwise the existing entry carries the merged thread).
  if (v === "own" && auth) {
    const can = t1170CustomerAccess(u, auth);
    const seen = new Set(rowsAll.map(r => r.id));
    const keysAll = bbMergeKeys(bbAllKeyRows());
    const ownKeys = new Set(rowsAll.map(r => keysAll.get(r.id)));
    const linked = queryRows<ChatRow & { owner_id: number }>("SELECT c.*, b.user_id owner_id FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE c.customer_id IS NOT NULL ORDER BY COALESCE(c.last_at,c.created_at) DESC");
    const add: typeof rowsAll = [];
    for (const r of linked) {
      if (seen.has(r.id) || BB_EXCLUDED_USER_IDS.includes(Number(r.owner_id))) continue;
      if (ex && Number(r.owner_id) !== ex) continue;
      if (!can(r.customer_id)) continue;
      add.push(r);
    }
    for (const r of add) { const k = keysAll.get(r.id) ?? `r:${r.id}`; if (!ownKeys.has(k)) rowsAll.push(r); }
    rowsAll.sort((a, b) => String(b.last_at ?? b.created_at).localeCompare(String(a.last_at ?? a.created_at)));
  }
  // t1068: one entry per person across bots (lib/bale-inbox-merge.ts); only rows already in this viewer's scope are joined.
  const marks = bbMarksOf(rowsAll.map(c => c.id));
  const groups = bbGroupRows(rowsAll, bbMergeKeys(bbAllKeyRows())).map(g => {
    const newest = g.rows[0];
    const head = newest.customer_id != null ? newest : (g.rows.find(r => r.customer_id != null) ?? newest);
    const unread = g.rows.reduce((a, r) => a + (Number(r.unread) || 0), 0);
    const mk = g.rows.map(r => marks.get(r.id)).filter((m): m is NonNullable<typeof m> => !!m).sort((x, y) => (x.at < y.at ? 1 : -1))[0];
    const marked = !!mk;
    return { rows: g.rows, newest, head, unread, marked, mark: mk, linked: g.rows.some(r => r.customer_id != null) };
  });
  return { v, extra, rowsAll, groups };
}
/** Number of entries that are unread for this viewer (shared unread or the viewer's own mark). */
function bbUnreadEntries(u: BbUser, auth?: AuthUser): number { return bbEntries(u, 0, auth).groups.filter(g => g.unread > 0 || g.marked).length; }
function customerBrief(cid: number | null) {
  if (!cid) return null;
  const c = queryRow<any>("SELECT c.id,c.name,c.phone,c.status,c.salesperson_id,s.name spn FROM customers c LEFT JOIN salespersons s ON s.id=c.salesperson_id WHERE c.id=?", [cid]);
  if (!c) return null;
  const owner = queryRow<any>("SELECT id,full_name,username FROM users WHERE salesperson_id=? AND role='salesperson' ORDER BY active DESC, id LIMIT 1", [c.salesperson_id ?? -1]);
  return { id: c.id, name: c.name, phone: c.phone, status: c.status, salespersonId: c.salesperson_id, expert: owner ? nameOf(owner) : c.spn ?? null };
}
/** Linked-customer card in the bale chat header (not the case page).
 * Flag OFF: Q8 default — other experts see only name, #id and owner.
 * Flag ON (t924s3807): other experts also get the full phone and canOpen for «مشاهده‌ی پرونده»;
 * message bodies still redact phones (`restricted`); expert_lockdown on the case page is unchanged. */
function customerFor(u: BbUser, cid: number | null) {
  const full = customerBrief(cid); if (!full) return null;
  return bcCustomerForViewer(u, full, bcFlagOn());
}
const noticesFor = (u: BbUser, chatRow: number) => queryRows<any>("SELECT id,kind,actor_user_id,customer_id,at FROM bale_bot_notices WHERE user_id=? AND chat_row=? AND seen_at IS NULL ORDER BY id", [u.id, chatRow])
  .map(n => ({ id: n.id, kind: n.kind, at: n.at, actor: n.actor_user_id ? nameOf(bbUser(n.actor_user_id)) : null }));
type ConsultTagMap = ReturnType<typeof tagsForCustomers>;
type NoticeView = { id: number; kind: string; at: string; actor: string | null };
/** perf t1021: one round of IN() queries for the inbox list, instead of several queries per row. */
type ChatListPrefetch = {
  briefs: Map<number, NonNullable<ReturnType<typeof customerBrief>>>;
  lastOutAuthor: Map<number, number | null>;
  notices: Map<number, NoticeView[]>;
  stars: Map<number, number>;
  userOf: (id: number) => ReturnType<typeof bbUser>;
  bcOn: boolean;
  bws: boolean;
  cbOn: boolean;
  cbFlags: ReturnType<typeof customerBotFlagsPayload> | null;
  lockDown: boolean;
  filings: Map<number, ReturnType<typeof cbFilingView>>;
  handoffs: Map<number, any>;
  tasks: Map<number, any[]>;
};
const inList = (ids: number[]) => ids.map(() => "?").join(",");
function memoUser(): (id: number) => ReturnType<typeof bbUser> {
  const m = new Map<number, ReturnType<typeof bbUser>>();
  return (id: number) => { if (!m.has(id)) m.set(id, bbUser(id)); return m.get(id); };
}
function prefetchChatList(u: BbUser, chats: Array<ChatRow & { owner_id: number }>): ChatListPrefetch {
  const chatIds = chats.map((c) => c.id);
  const custIds = [...new Set(chats.map((c) => Number(c.customer_id)).filter((n) => n > 0))];
  const userOf = memoUser();
  const briefs = new Map<number, NonNullable<ReturnType<typeof customerBrief>>>();
  if (custIds.length) {
    const rows = queryRows<any>(
      `SELECT c.id,c.name,c.phone,c.status,c.salesperson_id,s.name spn FROM customers c LEFT JOIN salespersons s ON s.id=c.salesperson_id WHERE c.id IN (${inList(custIds)})`,
      custIds,
    );
    const sps = [...new Set(rows.map((r) => r.salesperson_id).filter((x: unknown) => x != null).map((x: number) => Number(x)))];
    const experts = sps.length
      ? queryRows<any>(`SELECT id,full_name,username,salesperson_id FROM users WHERE role='salesperson' AND salesperson_id IN (${inList(sps)}) ORDER BY active DESC, id`, sps)
      : [];
    const expertBySp = new Map<number, any>();
    for (const e of experts) if (!expertBySp.has(Number(e.salesperson_id))) expertBySp.set(Number(e.salesperson_id), e);
    for (const r of rows) {
      const owner = r.salesperson_id != null ? expertBySp.get(Number(r.salesperson_id)) : undefined;
      briefs.set(Number(r.id), { id: r.id, name: r.name, phone: r.phone, status: r.status, salespersonId: r.salesperson_id, expert: owner ? nameOf(owner) : r.spn ?? null });
    }
  }
  const lastOutAuthor = new Map<number, number | null>();
  const withOut = chats.filter((c) => c.last_out).map((c) => c.id);
  if (withOut.length) {
    const rows = queryRows<{ chat_row: number; a: number | null }>(
      `SELECT m.chat_row, m.author_user_id a FROM bale_bot_messages m
        JOIN (SELECT chat_row, MAX(id) id FROM bale_bot_messages WHERE dir='out' AND chat_row IN (${inList(withOut)}) GROUP BY chat_row) t ON t.id=m.id`,
      withOut,
    );
    for (const r of rows) lastOutAuthor.set(Number(r.chat_row), r.a == null ? null : Number(r.a));
  }
  const notices = new Map<number, NoticeView[]>();
  if (chatIds.length) {
    const rows = queryRows<any>(
      `SELECT id,kind,actor_user_id,customer_id,at,chat_row FROM bale_bot_notices WHERE user_id=? AND seen_at IS NULL AND chat_row IN (${inList(chatIds)}) ORDER BY id`,
      [u.id, ...chatIds],
    );
    for (const n of rows) {
      const row: NoticeView = { id: n.id, kind: n.kind, at: n.at, actor: n.actor_user_id ? nameOf(userOf(Number(n.actor_user_id))) : null };
      const list = notices.get(Number(n.chat_row)) ?? [];
      list.push(row);
      notices.set(Number(n.chat_row), list);
    }
  }
  const stars = new Map<number, number>();
  const bws = bwsOn();
  if (bws && custIds.length) {
    try {
      for (const r of queryRows<{ customer_id: number; s: number }>(`SELECT customer_id, stars s FROM bws_stars WHERE customer_id IN (${inList(custIds)})`, custIds)) {
        stars.set(Number(r.customer_id), Number(r.s) || 0);
      }
    } catch { /* table absent */ }
  }
  const cbOn = cbAnyFlagOn();
  const cbFlags = cbOn ? customerBotFlagsPayload() : null;
  const lockDown = cbOn ? lockDownOn() : false;
  const handoffs = new Map<number, any>();
  const tasks = new Map<number, any[]>();
  const filings = new Map<number, ReturnType<typeof cbFilingView>>();
  if (cbOn && chatIds.length) {
    try { ensureCustomerBaleSchema(); } catch { /* ignore */ }
    try {
      for (const h of queryRows<any>(`SELECT * FROM customer_bale_handoffs WHERE claimed_at IS NULL AND chat_row IN (${inList(chatIds)}) ORDER BY id DESC`, chatIds)) {
        if (!handoffs.has(Number(h.chat_row))) handoffs.set(Number(h.chat_row), h);
      }
    } catch { /* table absent */ }
    try {
      for (const t of queryRows<any>(`SELECT id,kind,status,detail,created_at,application_id,chat_row FROM customer_bale_tasks WHERE chat_row IN (${inList(chatIds)}) AND status='open' ORDER BY id DESC`, chatIds)) {
        const list = tasks.get(Number(t.chat_row)) ?? [];
        list.push({ id: t.id, kind: t.kind, status: t.status, detail: t.detail, created_at: t.created_at, application_id: t.application_id });
        tasks.set(Number(t.chat_row), list);
      }
    } catch { /* table absent */ }
    try {
      const filingIds = queryRows<{ chat_row: number }>(`SELECT DISTINCT chat_row FROM customer_bale_filings WHERE cancelled=0 AND chat_row IN (${inList(chatIds)})`, chatIds).map((r) => Number(r.chat_row));
      for (const id of filingIds) filings.set(id, cbFilingView(id));
    } catch { /* table absent */ }
  }
  return { briefs, lastOutAuthor, notices, stars, userOf, bcOn: bcFlagOn(), bws, cbOn, cbFlags, lockDown, filings, handoffs, tasks };
}
function attachCustomerBotPrefetched(c: ChatRow & { owner_id: number }, u: BbUser, pf: ChatListPrefetch) {
  if (!pf.cbOn) return null;
  const assigned = cbHandoffOwnerId(c.customer_id ?? null, c.owner_id);
  const locked = pf.lockDown && u.id !== c.owner_id && u.id !== assigned && u.role !== "admin" && u.role !== "sales_manager";
  if (locked) return { restricted: true, flags: pf.cbFlags };
  const h = pf.handoffs.get(c.id);
  return {
    restricted: false,
    flags: pf.cbFlags,
    filing: pf.filings.get(c.id) ?? null,
    handoff: h ? { id: h.id, question: h.question, answer: h.answer, reason: h.reason, claimedBy: h.claimed_by, at: h.created_at } : null,
    tasks: pf.tasks.get(c.id) ?? [],
  };
}

function chatView(c: ChatRow & { owner_id: number }, u: BbUser, tagMap?: ConsultTagMap | null, pf?: ChatListPrefetch) {
  const owner = c.owner_id ? (pf ? pf.userOf(c.owner_id) : bbUser(c.owner_id)) : undefined; const bot = botById(c.bot_id)!;
  const full = c.customer_id ? (pf?.briefs.get(Number(c.customer_id)) ?? customerBrief(c.customer_id)) : null;
  const cust = full ? bcCustomerForViewer(u, full, pf ? pf.bcOn : bcFlagOn()) : null;
  const lastOutAuthor = c.last_out ? (pf ? (pf.lastOutAuthor.get(c.id) ?? null) : queryRow<{ a: number | null }>("SELECT author_user_id a FROM bale_bot_messages WHERE chat_row=? AND dir='out' ORDER BY id DESC LIMIT 1", [c.id])?.a ?? null) : null;
  const feature = pf ? pf.bcOn : bcFlagOn();
  const platform = platformOfOwner(c.owner_id); const onPlatform = platform !== "bale"; // t1154
  const shared = isSharedCustomerBot({ user_id: c.owner_id }) || onPlatform;
  const canAct = feature && (bcCanAct(u, c.owner_id) || sharedBotAssignedTo(u, c) || bcCanActOnChat(u, c, c.owner_id));
  const assignedName = shared ? (full?.expert ?? null) : null;
  const waitingAssignment = !!(shared && c.customer_id && !assignedName);
  const listTag = shared
    ? (waitingAssignment ? "در انتظار تعیین کارشناس" : onPlatform ? null : (c.lead_from_bale && assignedName ? `${assignedName} تعیین شد` : "ربات نفیس وام"))
    : null;
  const typedPhone = feature && c.pending_typed_phone && canAct ? c.pending_typed_phone : null;
  const typedMatch = typedPhone ? bcTypedMatch(typedPhone, owner?.salesperson_id ?? null) : null;
  const title = feature ? bcInboxTitle(c, cust && !c.pending_typed_phone ? cust.name : null) : chatName(c);
  const rawPreview = (cust && cust.restricted && !cust.phone) ? redactPhonesInText(c.last_preview) : c.last_preview;
  const lastPreview = rawPreview?.trim() === "/start" ? "شروع گفتگو" : rawPreview;
  return { id: c.id, name: title, firstName: c.first_name, lastName: c.last_name, username: c.username, bio: c.bio, unread: c.unread, lastAt: c.last_at, lastPreview, lastOut: !!c.last_out,
    customer: cust, linkMethod: c.link_method, otherExpert: !!full && owner?.salesperson_id !== full.salespersonId, notices: pf ? (pf.notices.get(c.id) ?? []) : noticesFor(u, c.id),
    lastByManager: !!lastOutAuthor && lastOutAuthor !== c.owner_id, verifiedPhone: (cust && cust.restricted && !cust.phone) ? null : c.verified_phone, phoneVerified: c.customer_id == null ? null : c.link_method === 'contact' || c.link_method === 'contact_other' ? true : c.lead_phone_verified == null ? null : !!c.lead_phone_verified, contactAskedAt: c.contact_asked_at, matchNote: c.match_note,
    expert: { id: shared ? 0 : c.owner_id, name: shared ? assignedName : nameOf(owner) }, bot: { username: bot.bot_username, status: bot.status, shared, displayName: onPlatform ? sbBotLabel(c.owner_id) : shared ? (bot.bot_name || "ربات نفیس وام") : bot.bot_name },
    ...(sbOn() ? { platform, source: onPlatform ? sbBotLabel(c.owner_id) : "ربات بله" } : {}),
    canWrite: onPlatform ? bbCanSendAs(u, c) && sbChatWritable(c.bot_id) : bbCanSendAs(u, c) && botLive(bot) && botSends(bot), sendBlocked: !bbCanSendAs(u, c) ? "view_only" : onPlatform ? (sbChatWritable(c.bot_id) ? null : "bot_off") : !botSends(bot) ? "no_send" : !botLive(bot) ? "bot_off" : null,
    mine: c.owner_id === u.id || sharedBotAssignedTo(u, c),
    sharedCustomerBot: shared,
    sourceChip: shared && !(sbOn() && onPlatform) ? "ربات نفیس وام" : null, // t1154: platform chats carry their own source chip
    waitingAssignment,
    assignedExpertName: assignedName,
    routedExisting: !!(shared && c.customer_id && !c.lead_from_bale),
    listTag,
    contactFeature: feature,
    pendingTypedPhone: typedPhone,
    pendingTypedAt: typedPhone ? c.pending_typed_at : null,
    linkSource: feature ? (c.link_source ?? null) : null,
    sourceLine: feature && c.customer_id ? bcSourceLine(c) : null,
    linkActor: feature && c.customer_id && c.linked_by ? nameOf(pf ? pf.userOf(c.linked_by) : bbUser(c.linked_by)) : null,
    leadFromBale: feature && !!c.lead_from_bale,
    canApproveTyped: !!(feature && canAct && c.pending_typed_phone && !c.customer_id),
    canRejectTyped: !!(feature && canAct && c.pending_typed_phone && !c.customer_id),
    canManualEnter: !!(feature && canAct && !c.customer_id && !c.pending_typed_phone),
    canResendAsk: !!(feature && canAct && !c.customer_id && botLive(bot) && botSends(bot)),
    typedMatch: typedMatch && typedMatch.state === "known" ? typedMatch.customer : null,
    waitingNumber: feature && !c.customer_id && !c.pending_typed_phone,
    customerBot: pf ? attachCustomerBotPrefetched(c, u, pf) : attachCustomerBotToChat(c.id, c.owner_id, u),
    ...((pf ? pf.bws : bwsOn()) ? { stars: (pf ? (pf.stars.get(Number(c.customer_id)) ?? 0) : starsOf(c.customer_id)) } : {}),
    // t1006 / t1008 «برچسب‌های مشاوره»: active tags on every conversation (flag OFF → keys absent). canEditTags = the viewer can see this chat and it is linked (inbox tagging; not FSD-36).
    ...(tagMap !== null && (tagMap || consultTagsOn()) ? { tags: (tagMap ?? (ensureConsultTagsSchema(), tagsForCustomers([c.customer_id]))).get(Number(c.customer_id)) ?? [], canEditTags: !!c.customer_id } : {}),
  };
}
function botView(b: ReturnType<typeof botOfUser>) {
  return b ? { id: b.id, username: b.bot_username, name: b.bot_name, status: b.status, connectedAt: b.connected_at, lastOkAt: b.last_ok_at, lastError: b.last_error, hasToken: !!b.token_ct } : null;
}

import { sabOn, sabQuickMessages } from "../lib/sales-admin-bale";
import { baleShItemById, baleShOn, baleShReady, baleShSetType, QrError, qrOn, QR_HOLD_MS } from "../lib/bale-sh-messages";
import { baleChatEmojiOn } from "../lib/bale-chat-emoji"; // t1138
import { shRender } from "../lib/social-hub";
import { attachCustomerBotToChat, customerBotFlagsPayload, registerCustomerBaleRoutes } from "./customer-bale";
import { lockDownOn, cbFilingView, cbHandoffOwnerId } from "../lib/customer-bale";
import { registerSignReminderRoutes } from "./bale-sign-reminder";
import { srChatView, srFlagOn } from "../lib/bale-sign-reminder";
import { ensureCustomerBaleSchema, cbAnyFlagOn } from "../lib/customer-bale";
import { bwsOn, ensureBwsSchema, starsOf } from "../lib/bale-workspace";
import { bbPhoneMatches, bbPhoneQuery, bbSearchNorm } from "../lib/bale-inbox-search";
import { ConsultTagError, canWriteCustomerTags, chatMatchesTagFilter, consultTagsOn, customerSendChannel, ensureConsultTagsSchema, parseTagFilter, recordConsultSend, tagCounts, tagsForCustomers } from "../lib/consult-tags";
import { shFailReasonFa, shRetryable, shSendGate } from "../lib/social-hub-send";
export function createBaleBotRouter(): IRouter {
  const r: IRouter = Router();
  r.use("/bale-bot", (_req: Request, res: Response, next: NextFunction) => {
    if (!bbMasterOn()) return next("router");
    ensureBaleBotSchema();
    if (bcFlagOn()) ensureBaleContactSchema();
    if (cbAnyFlagOn()) ensureCustomerBaleSchema();
    if (bwsOn()) ensureBwsSchema(); // «فضای کار بله» v1.0: stars on the list (OFF → nothing read, nothing created)
    const u = me(res); if (!u || !bbView(u)) return fail(res, 403, "not_enabled");
    res.locals.bbUser = u; next();
  });
  const U = (res: Response) => res.locals.bbUser as BbUser;
  const kick = () => { setImmediate(() => { void baleBotWorker.flushOutbox(); }); };
  setShSendKick(kick);
  setSbFlowKick(kick); // t1247: a Telegram update in the shared customer flow is answered on the next event-loop turn

  r.get("/bale-bot/me", (_req, res) => {
    const u = U(res);
    res.json(perfCacheGetOrSet(`bale-bot-me:${u.id}`, 3_000, () => {
      const v = bbView(u)!;
      const extra = bvaOwnerUserIds(u);
      const unread = bbUnreadEntries(u, res.locals.authUser as AuthUser | undefined); // t1068: same source as the list counter (entries, marks included)
      return { enabled: true, view: v, canManage: bbCanManage(u), name: nameOf(u), bot: botView(botOfUser(u.id)), unread, limits: BB_LIMITS, contactFeature: bcFlagOn(), customerBot: customerBotFlagsPayload(), signReminder: srFlagOn(), ...(bwsOn() ? { workspace: true } : {}), ...(bdtOn() ? { docTagging: true } : {}), ...(qrOn() ? { quickReplies: true } : {}), ...(baleChatEmojiOn() ? { chatEmoji: true } : {}), ...(extra.length ? { viewAs: extra } : {}), ...(sbOn() ? { social: { title: "ربات شبکه‌های اجتماعی", platforms: sbPlatformsView(u as any).filter(p => p.inbox).map(p => ({ key: p.key, label: p.label, botLabel: p.botLabel, connected: p.connected })) } } : {}) };
    }));
  });

  r.get("/bale-bot/chats", (req, res) => {
    const u = U(res); const v = bbView(u)!; const f = String(req.query.filter ?? "all"); const q = String(req.query.q ?? "").trim().slice(0, 60); const ex = num(req.query.expert);
    const { extra, rowsAll, groups } = bbEntries(u, ex, res.locals.authUser as AuthUser | undefined);
    type G = (typeof groups)[number];
    // `all` keeps its old meaning for counters/tags: one row per entry, carrying the entry's unread (marks count as unread for this viewer).
    const all = groups.map(g => ({ ...g.head, unread: g.unread > 0 || g.marked ? Math.max(1, g.unread) : 0 }));
    const gOf = new Map<number, G>(groups.map(g => [g.head.id, g]));
    const pending = all.filter(c => !gOf.get(c.id)!.linked);
    // t1006: tags per conversation + tag filter (combines with all / unread / unlinked and the search box). OFF → tag_ids ignored, nothing read.
    const ctOn = consultTagsOn();
    let tagMap: ConsultTagMap | null = null; let tagFilter: ReturnType<typeof parseTagFilter> = null;
    if (ctOn) {
      try { tagFilter = parseTagFilter(req.query.tag_ids, req.query.tag_mode); } catch (e) { if (e instanceof ConsultTagError) return fail(res, e.status, e.code); throw e; }
      ensureConsultTagsSchema(); tagMap = tagsForCustomers(all.map(c => c.customer_id));
    }
    const counts = { all: all.length, unread: all.filter(c => c.unread > 0).length, unlinked: pending.length, pending: pending.length, typedPending: all.filter(c => !gOf.get(c.id)!.linked && gOf.get(c.id)!.rows.some(r => r.pending_typed_phone)).length };
    let list = f === "unread" ? all.filter(c => c.unread > 0) : (f === "unlinked" || f === "pending") ? pending : all;
    // t1154 (flag.social_bots_v1): ?platform=bale|telegram|rubika narrows the list; counts.platforms feeds the chips. OFF → ignored.
    const sbList = sbOn();
    const platformCounts = sbList ? all.reduce<Record<string, number>>((a, c) => { const k = platformOfOwner(c.owner_id); a[k] = (a[k] ?? 0) + 1; return a; }, {}) : null;
    const pfQ = String(req.query.platform ?? "");
    if (sbList && platformInfo(pfQ)) list = list.filter(c => platformOfOwner(c.owner_id) === pfQ);
    if (tagMap && tagFilter) { const tf = tagFilter; list = list.filter(c => chatMatchesTagFilter(c.customer_id != null ? tagMap!.get(Number(c.customer_id)) : undefined, tf)); }
    // t1105: the search is normalised (ي/ی, ك/ک, digits, ZWNJ) and evaluated ONCE over every entry; the status / tag filters then intersect with it.
    // `counts.search` tells the list how many entries the same search finds under each status filter, so an empty list can say
    // «در «همه» N مورد پیدا شد» instead of looking broken next to the unfiltered counters.
    let searchCounts: { all: number; unread: number; pending: number } | null = null;
    if (q) {
      const nq = bbSearchNorm(q); const nqd = bbSearchNorm(q.replace(/^[#@]/, ""));
      const has = (field: string | null | undefined) => { const n = bbSearchNorm(field); return n.includes(nq) || (nqd !== nq && n.includes(nqd)); };
      const flagOn = bcFlagOn();
      // t1105 r2 (Mohammad): also the linked customer's mobile and the number typed on an awaiting-number chat. Digits / +98 / 0 / spaces / dashes are normalised
      // and a partial number matches. Only numbers this viewer is shown: the customer phone as `customerFor` gives it to the viewer, and the typed number only
      // when the row shows it (contact feature on and the viewer may act on that bot). The list itself is still the viewer's own scope (bbEntries).
      const pq = bbPhoneQuery(q);
      const hit = (c: ChatRow & { owner_id: number }) => {
        const cust = c.customer_id ? customerBrief(c.customer_id) : null;
        const title = flagOn ? bcInboxTitle(c, cust?.name ?? null) : chatName(c);
        if (has(title) || has(chatName(c)) || has(c.username) || has(cust?.name) || (c.customer_id != null && nqd !== "" && String(c.customer_id) === nqd)) return true;
        if (!pq) return false;
        if (cust && bbPhoneMatches(bcCustomerForViewer(u, cust, flagOn).phone, pq)) return true;
        const typedShown = flagOn && !!c.pending_typed_phone && ((bcCanAct(u, c.owner_id) || sharedBotAssignedTo(u, c) || bcCanActOnChat(u, c, c.owner_id)));
        return typedShown && bbPhoneMatches(c.pending_typed_phone, pq);
      };
      const found = new Set<number>(all.filter(c => gOf.get(c.id)!.rows.some(hit)).map(c => c.id));
      searchCounts = { all: found.size, unread: all.filter(c => found.has(c.id) && c.unread > 0).length, pending: pending.filter(c => found.has(c.id)).length };
      list = list.filter(c => found.has(c.id));
    }
    const countsOut = () => ({ ...counts, ...(searchCounts ? { search: searchCounts } : {}), ...(platformCounts ? { platforms: platformCounts } : {}) });
    const labelMemo = new Map<number, string>();
    const labelOf = (r: ChatRow & { owner_id: number }) => {
      let l = labelMemo.get(r.bot_id);
      if (l == null && isPlatformOwner(r.owner_id)) { l = sbBotLabel(r.owner_id); labelMemo.set(r.bot_id, l); }
      if (l == null) { const shared = isSharedCustomerBot({ user_id: r.owner_id }); l = bbBotLabel(shared, shared ? null : nameOf(bbUser(r.owner_id)), botById(r.bot_id)?.bot_name); labelMemo.set(r.bot_id, l); }
      return l;
    };
    const viewOf = (c: ChatRow & { owner_id: number }, pf: ChatListPrefetch) => {
      const g = gOf.get(c.id)!; const v = chatView(g.head, u, tagMap, pf);
      const n = g.newest;
      return { ...v, unread: g.unread, ...(g.marked ? { markedUnread: true, markedBy: g.mark?.by != null ? nameOf(bbUser(g.mark.by)) : null, markedAt: g.mark?.at } : {}),
        ...(n.id !== g.head.id ? (() => { const raw = v.customer?.restricted && !v.customer?.phone ? redactPhonesInText(n.last_preview) : n.last_preview; return { lastAt: n.last_at, lastPreview: raw?.trim() === "/start" ? "شروع گفتگو" : raw, lastOut: !!n.last_out }; })() : {}),
        bots: g.rows.length > 1 ? g.rows.map(r => ({ id: r.id, label: labelOf(r), unread: Number(r.unread) || 0, lastAt: r.last_at })) : undefined };
    };
    const expertIds = v === "all" ? null : extra.length ? [u.id, ...extra] : [];
    const experts = v === "all" ? queryRows<any>("SELECT b.user_id id, u.full_name, u.username FROM bale_bots b JOIN users u ON u.id=b.user_id ORDER BY b.user_id").map(e => ({ id: e.id, name: nameOf(e) }))
      : expertIds.length ? queryRows<any>(`SELECT b.user_id id, u.full_name, u.username FROM bale_bots b JOIN users u ON u.id=b.user_id WHERE b.user_id IN (${expertIds.map(() => "?").join(",")}) ORDER BY b.user_id`, expertIds).map(e => ({ id: e.id, name: nameOf(e) })) : [];
    const lastOf = (c: ChatRow) => { const n = gOf.get(c.id)!.newest; return String(n.last_at ?? n.created_at); };
    if (bwsOn()) {
      // «فضای کار بله» ج: three stars above two above one above none, newest inside a level; filter all / 3 / 2 / 1 / 0 (= no star).
      const st = String(req.query.star ?? "all"); const sv = /^[0-3]$/.test(st) ? Number(st) : null;
      const withStars = list.map(c => ({ c, s: starsOf(c.customer_id) }));
      const starCounts = { 3: 0, 2: 0, 1: 0, 0: 0 } as Record<number, number>; for (const x of withStars) starCounts[x.s]++;
      const kept = (sv == null ? withStars : withStars.filter(x => x.s === sv))
        .sort((a, b) => (b.s - a.s) || lastOf(b.c).localeCompare(lastOf(a.c)));
      const pf = prefetchChatList(u, kept.map(x => gOf.get(x.c.id)!.head));
      return res.json({ counts: { ...countsOut(), stars: starCounts, ...(tagMap ? { tags: tagCounts(all, tagMap) } : {}) }, chats: kept.map(x => viewOf(x.c, pf)), experts });
    }
    const pf = prefetchChatList(u, list.map(c => gOf.get(c.id)!.head));
    res.json({ counts: { ...countsOut(), ...(tagMap ? { tags: tagCounts(all, tagMap) } : {}) }, chats: list.map(c => viewOf(c, pf)), experts });
  });

  r.get("/bale-bot/chats/:id", async (req, res) => {
    const u = U(res); const rd = chatForRead(res, u, num(req.params.id)); if (!rd) return fail(res, 404, "not_found");
    const c = rd.c; const historyOnly = rd.history; // t1170: opened read-only through the linked customer
    const after = num(req.query.after);
    const before = num(req.query.before);
    const limit = Math.min(300, Math.max(1, num(req.query.limit) || 80)); // perf t1021: 80 latest; older via before=, new via after=
    // t1068 merged=1: the same person's conversations in the other bots this viewer may see, as one thread (each part labelled by its bot).
    let parts: Array<ChatRow & { owner_id: number }> = [c];
    if (String(req.query.merged ?? "") === "1") {
      const cand = bbSiblingCandidates(c); const keys = bbMergeKeys(cand); const k = keys.get(c.id);
      // t1170: sibling rows on other experts' bots join the thread (read-only) when the viewer can access the linked customer.
      const hist = new Map(t1170HistoryParts(res, u, c).map(r => [r.id, r]));
      parts = cand.filter(r => keys.get(r.id) === k).map(r => (r.id === c.id ? c : chatFor(u, r.id) ?? hist.get(r.id))).filter((r): r is ChatRow & { owner_id: number } => !!r)
        .sort((a, b) => String(b.last_at ?? b.created_at).localeCompare(String(a.last_at ?? a.created_at)));
      if (!parts.some(r => r.id === c.id)) parts = [c, ...parts];
    }
    const ids = parts.map(r => r.id); const inIds = ids.map(() => "?").join(",");
    let msgs: any[];
    const pollNow = t(); // t1167: server clock for the next poll's `since` (taken before reading, so nothing slips between)
    if (after) msgs = queryRows<any>(`SELECT * FROM bale_bot_messages WHERE chat_row IN (${inIds}) AND id>? ORDER BY id ASC LIMIT ?`, [...ids, after, limit]);
    else if (before) msgs = queryRows<any>(`SELECT * FROM bale_bot_messages WHERE chat_row IN (${inIds}) AND id<? ORDER BY id DESC LIMIT ?`, [...ids, before, limit]).reverse();
    else msgs = queryRows<any>(`SELECT * FROM bale_bot_messages WHERE chat_row IN (${inIds}) ORDER BY id DESC LIMIT ?`, [...ids, limit]).reverse();
    const hasMore = !after && (before
      ? msgs.length === limit
      : queryRow<{ n: number }>(`SELECT COUNT(*) n FROM bale_bot_messages WHERE chat_row IN (${inIds})`, ids)!.n > msgs.length);
    // t1029: anyone who can open the chat (chatFor already scoped the viewer) marks it read for everyone.
    // Shared unread on the chat row, not per-user. A later inbound increments unread again.
    // t1170: history-only parts (other experts' bots) keep their unread state; only rows in the viewer's own scope are marked read.
    const unreadIds = parts.filter(r => r.unread && !historyOnly && !!chatFor(u, r.id)).map(r => r.id);
    if (unreadIds.length) executeChanges(`UPDATE bale_bot_chats SET unread=0 WHERE id IN (${unreadIds.map(() => "?").join(",")})`, unreadIds);
    if (unreadIds.length) perfCacheInvalidate("bale-bot-me:");
    // t1068: opening the conversation again (a full load, not the after=/before= polls) clears this viewer's own «خوانده‌نشده» mark.
    if (!after && !before && !historyOnly) bbUnmark(personRows(c));
    const view0 = chatView({ ...c, unread: historyOnly ? c.unread : 0 }, u);
    const view = historyOnly ? { ...view0, canWrite: false, sendBlocked: "view_only" as const, historyOnly: true } : view0;
    const t1170Hist = historyOnly || parts.some(r => r.id !== c.id && !chatFor(u, r.id));
    const signReminder = srFlagOn() ? await srChatView(c.id, u) : null;
    const multi = parts.length > 1;
    const label = new Map<number, string>(); const owner = new Map<number, number>();
    for (const r of parts) { owner.set(r.id, r.owner_id); if (multi) { const shared = isSharedCustomerBot({ user_id: r.owner_id }); label.set(r.id, isPlatformOwner(r.owner_id) ? sbBotLabel(r.owner_id) : bbBotLabel(shared, shared ? null : nameOf(bbUser(r.owner_id)), botById(r.bot_id)?.bot_name)); } } // t1170: platform bots keep their t1154 label
    // t1170: an outgoing message written in another expert's own bot (author_user_id NULL = the bot owner) is labelled with that expert.
    const t1170Sender = (m: any, mv: ReturnType<typeof messageView>) => {
      const ow = owner.get(Number(m.chat_row)) ?? c.owner_id;
      if (!t1170Hist || m.dir !== "out" || mv.author || (m.author_user_id && Number(m.author_user_id) !== Number(ow)) || Number(ow) === Number(u.id)) return mv;
      if (!ow || isSharedCustomerBot({ user_id: ow }) || Number(ow) < 0) return mv;
      const nm = nameOf(bbUser(ow)); return nm ? { ...mv, author: nm, historyBot: true } : mv;
    };
    const hidePhone = !!view.customer?.restricted && !view.customer?.phone;
    // t1167: an edit / delete of an OLDER message (expert edit, customer edit in Bale) does not get a new id, so the after= poll
    // never saw it and other viewers kept the old text until a page reload. With since=<now of the previous answer> the poll also
    // returns the already-loaded rows (id<=after) edited or deleted since then, as `changed`; merged by id on the client.
    const since = after ? String(req.query.since ?? "") : "";
    const changed = since && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(since)
      ? queryRows<any>(`SELECT * FROM bale_bot_messages WHERE chat_row IN (${inIds}) AND id<=? AND (edited_at>=? OR deleted_at>=?) ORDER BY id ASC LIMIT 300`, [...ids, after, since, since])
          .map(m => ({ ...t1170Sender(m, messageView(m, owner.get(Number(m.chat_row)) ?? c.owner_id, { hidePhone })), ...(multi ? { chatRow: Number(m.chat_row), src: label.get(Number(m.chat_row)) } : {}) }))
      : null;
    res.json({ now: pollNow, ...(changed ? { changed } : {}), chat: { ...view, signReminder, ...(multi ? { bots: parts.map(r => ({ id: r.id, label: label.get(r.id)!, unread: 0, lastAt: r.last_at })) } : {}) },
      messages: msgs.map(m => ({ ...t1170Sender(m, messageView(m, owner.get(Number(m.chat_row)) ?? c.owner_id, { hidePhone })), ...(multi ? { chatRow: Number(m.chat_row), src: label.get(Number(m.chat_row)) } : {}) })), hasMore,
      ...(historyOnly ? { historyOnly: true } : {}) });
  });

  /* t1068 «علامت خوانده‌نشده»: a SHARED mark on the conversation (all viewers see it, with who set it). Opening it (by anyone) or «علامت خوانده‌شده» clears it on every bot row of that person. */
  // The mark belongs to the person's conversation: every bot row of the same person carries it, whoever can see which one.
  const personRows = (c: { id: number; chat_id: string; customer_id: number | null }) => {
    const cand = bbSiblingCandidates(c); const keys = bbMergeKeys(cand); const k = keys.get(c.id);
    return [...new Set([c.id, ...cand.filter(r => keys.get(r.id) === k).map(r => r.id)])];
  };
  const markRows = (u: BbUser, c: ChatRow & { owner_id: number }) => {
    const cand = bbSiblingCandidates(c); const keys = bbMergeKeys(cand); const k = keys.get(c.id);
    return [...new Set([c.id, ...cand.filter(r => keys.get(r.id) === k && !!chatFor(u, r.id)).map(r => r.id)])];
  };
  r.post("/bale-bot/chats/:id/mark-unread", (req, res) => {
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    bbMark(u.id, personRows(c)); // shared: everyone who can see this conversation sees the mark; remembers who set it
    perfCacheInvalidate("bale-bot-me:"); // the menu badge must follow the list at once
    bbLog({ userId: u.id, botId: c.bot_id, chatRow: c.id, customerId: c.customer_id, action: "chat.mark_unread", outcome: "ok", detail: {} });
    res.json({ ok: true });
  });
  r.post("/bale-bot/chats/:id/mark-read", (req, res) => {
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    const ids = markRows(u, c); const n = bbUnmark(personRows(c));
    // «علامت خوانده‌شده» on an unread row = the same as opening it (reading is shared, t1029): every visible part of the person's conversation is read.
    const unreadIds = ids.filter(id => (chatFor(u, id)?.unread ?? 0) > 0);
    if (unreadIds.length) executeChanges(`UPDATE bale_bot_chats SET unread=0 WHERE id IN (${unreadIds.map(() => "?").join(",")})`, unreadIds);
    perfCacheInvalidate("bale-bot-me:");
    res.json({ ok: true, cleared: n, read: unreadIds.length });
  });

  const writable = (u: BbUser, id: number, res: Response) => {
    const c = chatFor(u, id); if (!c) { fail(res, 404, "not_found"); return null; }
    if (!bbCanSendAs(u, c)) { fail(res, 403, "view_only"); return null; }
    const bot = botById(c.bot_id)!;
    if (isPlatformOwner(c.owner_id)) { if (!sbChatWritable(c.bot_id)) { fail(res, 409, "bot_off"); return null; } return c; } // t1154: reply leaves on the same platform
    if (sharedRouteAvailable()) return c; // t1004: expert-initiated sends leave from the shared bot, so the expert's own bot state does not block them
    if (!botSends(bot)) { fail(res, 409, "no_send"); return null; }
    if (!botLive(bot)) { fail(res, 409, "bot_off"); return null; }
    return c;
  };
  /* t1169 «ارسال دوباره»: idempotency for expert sends. The client puts a random key on every text / file send (header x-client-key).
     The key is stored with the queued row in the same transaction; a repeat of the same key by the same user (a resend of a request
     that did reach the server, or a double click) returns the row already queued and queues nothing new. No key → exactly as before. */
  let ckReady = false;
  const ensureCk = () => {
    if (ckReady) return;
    execute("CREATE TABLE IF NOT EXISTS bale_bot_client_keys(user_id INTEGER NOT NULL, client_key TEXT NOT NULL, chat_row INTEGER NOT NULL, message_id INTEGER NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(user_id, client_key))");
    ckReady = true;
  };
  const clientKeyOf = (req: Request) => { const k = String(req.headers["x-client-key"] ?? "").trim(); return /^[A-Za-z0-9_-]{8,80}$/.test(k) ? k : null; };
  const ckFind = (u: BbUser, key: string) => { ensureCk(); return queryRow<{ message_id: number; chat_row: number }>("SELECT message_id, chat_row FROM bale_bot_client_keys WHERE user_id=? AND client_key=?", [u.id, key]); };
  const queueOnce = (c: ChatRow, u: BbUser, key: string | null, o: Parameters<typeof queueOut>[2]) => {
    if (!key) return { message: queueOut(c, u, o), duplicate: false };
    ensureCk();
    return runImmediateTransaction(() => {
      const prev = ckFind(u, key);
      if (prev) { const m = queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=?", [prev.message_id]); if (m) return { message: messageView(m, (c as any).owner_id), duplicate: true, chatRow: prev.chat_row }; }
      const message = queueOut(c, u, o);
      execute("INSERT OR REPLACE INTO bale_bot_client_keys(user_id, client_key, chat_row, message_id, created_at) VALUES(?,?,?,?,?)", [u.id, key, c.id, message.id, t()]);
      return { message, duplicate: false };
    });
  };
  const queueOut = (c: ChatRow, u: BbUser, o: { kind: string; text: string | null; replyTo?: number | null; keyboard?: string | null; holdUntil?: string | null; file?: { name: string; mime: string; size: number; rel: string; sendAs: string } }) => {
    const id = execute(`INSERT INTO bale_bot_messages(chat_row,dir,kind,text,reply_to,keyboard,file_name,mime,size,file_path,file_state,send_as,status,author_user_id,created_at,retry_at)
      VALUES(?,'out',?,?,?,?,?,?,?,?,?,?,'sending',?,?,?)`, [c.id, o.kind, o.text, o.replyTo ?? null, o.keyboard ?? null, o.file?.name ?? null, o.file?.mime ?? null, o.file?.size ?? null,
      o.file?.rel ?? null, o.file ? "stored" : null, o.file?.sendAs ?? null, u.id, t(), o.holdUntil ?? null]);
    executeChanges("UPDATE bale_bot_chats SET last_at=?, last_preview=?, last_out=1, unread=0 WHERE id=?", [t(), o.text ? o.text.replace(/\s+/g, " ").slice(0, 80) : o.kind === "photo" ? "عکس" : "فایل", c.id]); // t1029: a reply also marks the thread read for everyone
    const ownerId = (c as any).owner_id as number;
    bbLog({ userId: u.id, botId: c.bot_id, chatRow: c.id, customerId: c.customer_id, action: "send.queue", outcome: "ok", detail: { kind: o.kind, byOwner: ownerId === u.id } });
    if (ownerId !== u.id) bbNotice(ownerId, "mgr_wrote", { chatRow: c.id, actor: u.id }); // chat_mgr: the expert is told in-app
    kick();
    return messageView(queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=?", [id]));
  };

  r.post("/bale-bot/chats/:id/messages", express.json({ limit: "64kb" }), (req, res) => {
    const u = U(res); const c = writable(u, num(req.params.id), res); if (!c) return;
    const text = String(req.body?.text ?? ""); if (!text.trim() || [...text].length > BB_LIMITS.textMax) return fail(res, 400, "bad_text");
    const replyTo = num(req.body?.replyTo) && queryRow("SELECT 1 FROM bale_bot_messages WHERE id=? AND chat_row=?", [num(req.body.replyTo), c.id]) ? num(req.body.replyTo) : null;
    const q = queueOnce(c, u, clientKeyOf(req), { kind: "text", text, replyTo }); // t1169
    res.json({ message: q.message, ...(q.duplicate ? { duplicate: true } : {}) });
  });

  /* t1006 «ارسال پیام بعد از مشاوره»: resolve the customer's Bale conversation and queue the text through the SAME path as a typed message
   * (writable → queueOut → bale_bot_messages → attemptSend; t1004 shared-bot routing applies). Needs flag.consult_tags_v1 and the FSD-36 write scope on the customer.
   * Conversation: one the caller may write in; the shared «نفیس وام» bot first, else the most recent. No such conversation → 404 no_chat. No new send logic. */
  r.post("/bale-bot/customers/:cid/consult-message", express.json({ limit: "64kb" }), async (req, res) => {
    if (!consultTagsOn()) return fail(res, 404, "flag_off");
    const u = U(res); const cid = num(req.params.cid);
    const auth = res.locals.authUser as AuthUser | undefined;
    if (!cid || !auth || !queryRow("SELECT 1 x FROM customers WHERE id=? AND merged_into_customer_id IS NULL", [cid])) return fail(res, 404, "not_found");
    if (!canWriteCustomerTags(auth, cid)) return fail(res, 403, "forbidden");
    const text = String(req.body?.text ?? ""); if (!text.trim() || [...text].length > BB_LIMITS.textMax) return fail(res, 400, "bad_text");
    const rows = queryRows<ChatRow & { owner_id: number; chat_id: string }>("SELECT c.*, b.user_id owner_id FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE c.customer_id=? ORDER BY COALESCE(c.last_at,c.created_at) DESC", [cid])
      .filter(c => !String(c.chat_id || "").startsWith("tel:") && !!chatFor(u, c.id) && bbCanSendAs(u, c));
    let c0: (ChatRow & { owner_id: number }) | undefined = rows.find(c => Number(c.owner_id) === BB_SHARED_BOT_USER_ID) ?? rows[0];
    const channel = customerSendChannel(cid);
    if (!c0) {
      // t1006 / t1007: no real Bale chat → Safir paid send to the mobile (no IPPanel / SMS provider). Flag or key off → same 404 no_chat as before.
      if (!paidRouteAvailable()) return fail(res, 404, "no_chat");
      const gate = shSendGate(auth, cid, { materialize: true });
      if (!gate.ok) {
        recordConsultSend(cid, { channel: "sms", status: "failed", error: gate.message });
        return fail(res, 409, gate.error, { message: gate.message, channel: "sms", retryable: true });
      }
      c0 = chatFor(u, gate.chat.chatRow);
      if (!c0) { recordConsultSend(cid, { channel: "sms", status: "failed", error: ERR_FA.no_chat }); return fail(res, 404, "no_chat"); }
    }
    const c = writable(u, c0.id, res); if (!c) return;
    const queued = queueOut(c, u, { kind: "text", text, replyTo: null });
    let row = queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=?", [queued.id]);
    for (let i = 0; i < 100 && row?.status === "sending"; i++) {
      await new Promise((r) => setTimeout(r, 30));
      row = queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=?", [queued.id]);
    }
    const view = messageView(row);
    const failed = view.status === "failed";
    const reason = failed ? (view.failReason || shFailReasonFa(view.errorCode) || ERR_FA.unknown) : null;
    recordConsultSend(cid, { channel, status: failed ? "failed" : String(view.status ?? "sent"), error: reason, messageId: queued.id });
    if (failed) return res.status(409).json({ error: view.errorCode || "send_failed", message: reason, chatId: c.id, channel, retryable: !!(view.retryable || shRetryable(view.errorCode)), out: view });
    res.json({ chatId: c.id, channel, message: view });
  });

  /* «مدیریت فروش» v1.3 canned messages: one tap sends at once (t358s1326) through the same queue as a typed message. OFF → 404. */
  /* t978: when flag.bale_sh_messages_v1 is ON, also return social-hub ready messages in `ready` (sab `items` unchanged). */
  r.get("/bale-bot/quick", (_req, res) => {
    if (!sabOn() && !baleShOn()) return fail(res, 404, "flag_off");
    const body: { items: { id: string; title: string }[]; ready?: ReturnType<typeof baleShReady> } = {
      items: sabOn() ? sabQuickMessages().map((q) => ({ id: q.id, title: q.title })) : [],
    };
    if (baleShOn()) body.ready = baleShReady(null);
    res.json(body);
  });
  r.post("/bale-bot/chats/:id/quick/:qid", (req, res) => {
    if (!sabOn()) return fail(res, 404, "flag_off");
    const u = U(res); const c = writable(u, num(req.params.id), res); if (!c) return;
    const q = sabQuickMessages().find((x) => x.id === String(req.params.qid)); if (!q) return fail(res, 404, "not_found");
    res.json({ message: queueOut(c, u, { kind: "text", text: q.body.slice(0, BB_LIMITS.textMax), replyTo: null }) });
  });
  /* t978: send one social-hub ready message through the same outbox as a typed message. Flag OFF or unknown id → 404.
     t979 v1.1 (flag.quick_replies_v11): «ارسال» sends directly, but the message is held QR_HOLD_MS (retry_at) so «برگرداندن» can still
     take it back; the worker sends it right after the hold. With only the older flag the send is immediate, as in t978. */
  r.post("/bale-bot/chats/:id/ready/:mid", (req, res) => {
    if (!baleShOn()) return fail(res, 404, "flag_off");
    const u = U(res); const c = writable(u, num(req.params.id), res); if (!c) return;
    const item = baleShItemById(num(req.params.mid)); if (!item) return fail(res, 404, "not_found");
    const cust = c.customer_id ? queryRow<{ name: string }>("SELECT name FROM customers WHERE id=?", [c.customer_id]) : null;
    const text = shRender(item.body, { customer: cust?.name ?? "", expert: nameOf(u), plan: item.kind === "plan" ? (item.planTitle ?? "") : "" }).slice(0, BB_LIMITS.textMax);
    if (!text.trim()) return fail(res, 400, "bad_text");
    if (!qrOn()) return res.json({ message: queueOut(c, u, { kind: "text", text, replyTo: null }) });
    const message = queueOut(c, u, { kind: "text", text, replyTo: null, holdUntil: new Date(Date.now() + QR_HOLD_MS).toISOString() });
    setTimeout(() => kick(), QR_HOLD_MS + 400).unref?.();
    res.json({ message, undoMs: QR_HOLD_MS });
  });
  /* t979 v1.1 (design §4): an expert changes a ready message's type from the preview: {tab:"plans"|"general"|"educational", planId?}. One tab only. */
  r.post("/bale-bot/ready/:mid/type", express.json({ limit: "2kb" }), (req, res) => {
    if (!qrOn()) return fail(res, 404, "flag_off");
    const u = U(res);
    try { res.json({ item: baleShSetType(u, num(req.params.mid), String(req.body?.tab ?? ""), req.body?.planId == null ? null : Number(req.body.planId)) }); }
    catch (e) { if (e instanceof QrError) return fail(res, e.status, e.code); throw e; }
  });
  /* t979 v1.1: «برگرداندن» — only while the held message has not been picked up by the worker (retry_at still in the future, never tried).
     The row was never sent, so it is removed and the chat preview is restored. Anything already sent → 409 already_sent (no Bale delete here). */
  r.post("/bale-bot/messages/:id/undo", (req, res) => {
    if (!qrOn()) return fail(res, 404, "flag_off");
    const u = U(res); const x = ownOut(u, num(req.params.id)); if (!x) return fail(res, 404, "not_found");
    if (!writable(u, x.c.id, res)) return;
    if (Number(x.m.author_user_id) !== Number(u.id)) return fail(res, 403, "forbidden");
    const n = executeChanges("DELETE FROM bale_bot_messages WHERE id=? AND dir='out' AND status='sending' AND error_code IS NULL AND COALESCE(tries,0)=0 AND retry_at IS NOT NULL AND retry_at>?", [x.m.id, t()]);
    if (!n) return fail(res, 409, "already_sent");
    const last = queryRow<any>("SELECT text, kind, dir, created_at FROM bale_bot_messages WHERE chat_row=? ORDER BY id DESC LIMIT 1", [x.c.id]);
    executeChanges("UPDATE bale_bot_chats SET last_preview=?, last_out=? WHERE id=?", [last ? (last.text ? String(last.text).replace(/\s+/g, " ").slice(0, 80) : last.kind === "photo" ? "عکس" : "فایل") : null, last && last.dir === "out" ? 1 : 0, x.c.id]);
    bbLog({ userId: u.id, botId: x.c.bot_id, chatRow: x.c.id, action: "send.undo", outcome: "ok" });
    res.json({ ok: true, id: x.m.id });
  });
  r.post("/bale-bot/chats/:id/request-contact", (req, res) => {
    const u = U(res); const c = writable(u, num(req.params.id), res); if (!c) return;
    if (bcFlagOn()) {
      const bot = botById(c.bot_id)!;
      const r2 = bcResendAsk(c, bot, u);
      if (!r2.ok) return fail(res, r2.error === "rate_limited" ? 429 : r2.error === "forbidden" ? 403 : 409, r2.error);
      kick();
      return res.json({ message: messageView(queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=?", [r2.messageId]), c.owner_id) });
    }
    executeChanges("UPDATE bale_bot_chats SET contact_asked_at=? WHERE id=?", [t(), c.id]);
    res.json({ message: queueOut(c, u, { kind: "text", text: ASK_CONTACT_TEXT, keyboard: "contact" }) });
  });

  r.post("/bale-bot/chats/:id/files", express.raw({ type: () => true, limit: BB_LIMITS.fileBytes + 1024 }), (req, res) => {
    const u = U(res); const c = writable(u, num(req.params.id), res); if (!c) return;
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0); if (!buf.length) return fail(res, 400, "bad_file");
    let name = "file"; try { name = decodeURIComponent(String(req.headers["x-file-name"] ?? "file")).slice(0, 120) || "file"; } catch { /* default */ }
    const mime = String(req.headers["content-type"] ?? "application/octet-stream").slice(0, 100);
    const want = String(req.headers["x-kind"] ?? "document"); const caption = (() => { try { return decodeURIComponent(String(req.headers["x-caption"] ?? "")).slice(0, 1024) || null; } catch { return null; } })();
    let kind = want === "photo" ? "photo" : want === "voice" ? "voice" : want === "video" ? "video" : "document"; let sendAs = kind;
    if (kind === "photo" && buf.length > BB_LIMITS.photoBytes) return fail(res, 413, "photo_too_big");
    if (buf.length > BB_LIMITS.fileBytes) return fail(res, 413, "file_too_big");
    if (kind === "voice" && (buf.length > BB_LIMITS.voiceBytes || !/ogg|opus/i.test(mime + name))) sendAs = "document"; // «بیشتر از آن به‌صورت فایل»
    const rel = path.join(String(c.bot_id), `out-${Date.now()}-${crypto.randomBytes(6).toString("hex")}-${name.replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(-80)}`);
    fs.mkdirSync(path.dirname(path.join(filesDir(), rel)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(filesDir(), rel), buf, { mode: 0o600 });
    const key = clientKeyOf(req); // t1169: a resend with the same key returns the stored row; the extra upload is removed
    if (key) { const prev = ckFind(u, key); const m = prev ? queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=?", [prev.message_id]) : null;
      if (m) { try { fs.unlinkSync(path.join(filesDir(), rel)); } catch { /* ignore */ } return res.json({ message: messageView(m, (c as any).owner_id), duplicate: true }); } }
    const q = queueOnce(c, u, key, { kind, text: caption, file: { name, mime, size: buf.length, rel, sendAs } });
    if (q.duplicate) { try { fs.unlinkSync(path.join(filesDir(), rel)); } catch { /* ignore */ } }
    res.json({ message: q.message, ...(q.duplicate ? { duplicate: true } : {}) });
  });

  /* t1167: recompute the chat-list preview from the latest message after an edit (deleted latest → «این پیام حذف شد»). */
  const bbRefreshPreview = (chatRow: number) => {
    const last = queryRow<any>("SELECT text, kind, dir, deleted_at FROM bale_bot_messages WHERE chat_row=? ORDER BY id DESC LIMIT 1", [chatRow]);
    if (!last) return;
    const pv = last.deleted_at ? "این پیام حذف شد" : last.text ? String(last.text).replace(/\s+/g, " ").slice(0, 80) : ({ photo: "عکس", video: "ویدیو", voice: "پیام صوتی", document: "فایل" } as Record<string, string>)[last.kind] ?? "پیام";
    executeChanges("UPDATE bale_bot_chats SET last_preview=?, last_out=? WHERE id=?", [pv, last.dir === "out" ? 1 : 0, chatRow]);
  };
  const ownOut = (u: BbUser, id: number) => {
    const m = queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=? AND dir='out'", [id]); if (!m) return null;
    const c = chatFor(u, m.chat_row); return c ? { m, c } : null;
  };
  r.post("/bale-bot/messages/:id/retry", (req, res) => {
    const u = U(res); const x = ownOut(u, num(req.params.id)); if (!x) return fail(res, 404, "not_found");
    if (!writable(u, x.c.id, res)) return;
    // t1169: a second press while the first retry is already queued / sent is not an error and never queues again.
    if (x.m.status !== "failed") return res.json({ message: messageView(queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=?", [x.m.id])), duplicate: true });
    const n = executeChanges("UPDATE bale_bot_messages SET status='sending', error_code=NULL, retry_at=NULL WHERE id=? AND status='failed'", [x.m.id]);
    if (!n) return res.json({ message: messageView(queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=?", [x.m.id])), duplicate: true });
    bbLog({ userId: u.id, botId: x.c.bot_id, chatRow: x.c.id, action: "send.retry", outcome: "ok" }); kick();
    res.json({ message: messageView(queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=?", [x.m.id])) });
  });
  /* t1169 «حذف» on a stored failed outgoing message: it never reached the customer, so the row is removed from the thread (no Bale call).
     Only a failed row, only by someone who may write in that conversation. */
  r.post("/bale-bot/messages/:id/discard-failed", (req, res) => {
    const u = U(res); const x = ownOut(u, num(req.params.id)); if (!x) return fail(res, 404, "not_found");
    if (!writable(u, x.c.id, res)) return;
    if (x.m.status !== "failed") return fail(res, 409, "not_failed");
    const n = executeChanges("DELETE FROM bale_bot_messages WHERE id=? AND status='failed' AND dir='out'", [x.m.id]);
    if (!n) return fail(res, 409, "not_failed");
    try { if (x.m.file_path) fs.unlinkSync(path.join(filesDir(), x.m.file_path)); } catch { /* ignore */ }
    try { ensureCk(); executeChanges("DELETE FROM bale_bot_client_keys WHERE message_id=?", [x.m.id]); } catch { /* ignore */ }
    const last = queryRow<any>("SELECT text, kind, dir, deleted_at FROM bale_bot_messages WHERE chat_row=? ORDER BY id DESC LIMIT 1", [x.c.id]);
    executeChanges("UPDATE bale_bot_chats SET last_preview=?, last_out=? WHERE id=?", [last ? (last.deleted_at ? "این پیام حذف شد" : last.text ? String(last.text).replace(/\s+/g, " ").slice(0, 80) : ({ photo: "عکس", video: "ویدیو", voice: "پیام صوتی", document: "فایل" } as Record<string, string>)[last.kind] ?? "پیام") : null, last && last.dir === "out" ? 1 : 0, x.c.id]);
    bbLog({ userId: u.id, botId: x.c.bot_id, chatRow: x.c.id, action: "send.discard_failed", outcome: "ok", detail: { kind: x.m.kind } });
    res.json({ ok: true, id: x.m.id });
  });
  /* t1169: after a reload, a local «ارسال نشد» item asks whether its key was in fact stored (answer lost on the way back).
     Read-only. Answer: { message } or { message: null }. */
  r.get("/bale-bot/chats/:id/client-key/:key", (req, res) => {
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    const key = String(req.params.key ?? ""); if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) return fail(res, 400, "bad_key");
    const prev = ckFind(u, key); const m = prev ? queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=?", [prev.message_id]) : null;
    res.json({ message: m ? messageView(m, (c as any).owner_id) : null });
  });
  r.post("/bale-bot/messages/:id/edit", express.json({ limit: "64kb" }), async (req, res) => {
    const u = U(res); const x = ownOut(u, num(req.params.id)); if (!x) return fail(res, 404, "not_found");
    if (isPaidOnlyMessage(x.m) && !x.m.deleted_at) return fail(res, 409, "paid_not_deletable"); // t1361
    if (!messageView(x.m).canEdit) return fail(res, 409, "not_editable");
    const text = String(req.body?.text ?? ""); if (!text.trim() || [...text].length > BB_LIMITS.textMax) return fail(res, 400, "bad_text");
    if (!writable(u, x.c.id, res)) return;
    // t1361: Safir (paid) messages cannot be edited; tel: chats resolve the real chat; use the token of the bot that sent the message.
    const tg = resolveBaleMutationTarget(x.m, x.c); if (!tg.ok) return fail(res, 409, tg.error);
    const { r: rr, bot, retried } = await baleMutate(tg, "editMessageText", { message_id: x.m.bale_message_id, text });
    bbLog({ userId: u.id, botId: bot.id, chatRow: x.c.id, action: "edit", outcome: rr.ok ? "ok" : "failed", detail: { via: tg.via, retried, ...(rr.ok ? {} : { code: rr.code, description: String(rr.description ?? "").slice(0, 200) }) } });
    if (!rr.ok) return fail(res, 502, baleMutErrCode(rr));
    executeChanges("UPDATE bale_bot_messages SET text=?, edited_at=? WHERE id=?", [text, t(), x.m.id]);
    bbRefreshPreview(x.c.id); // t1167: the chat-list preview follows an edit of the latest message
    res.json({ message: messageView(queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=?", [x.m.id])) });
  });
  r.post("/bale-bot/messages/:id/delete", async (req, res) => {
    const u = U(res); const x = ownOut(u, num(req.params.id)); if (!x) return fail(res, 404, "not_found");
    if (isPaidOnlyMessage(x.m) && !x.m.deleted_at) return fail(res, 409, "paid_not_deletable"); // t1361
    const v = messageView(x.m); if (v.deleteExpired) return fail(res, 409, "delete_expired"); if (!v.canDelete) return fail(res, 409, "not_editable");
    if (!writable(u, x.c.id, res)) return;
    // t1361: Safir (paid) messages cannot be deleted; tel: chats resolve the real chat; use the token of the bot that sent the message.
    const tg = resolveBaleMutationTarget(x.m, x.c); if (!tg.ok) return fail(res, 409, tg.error);
    const { r: rr, bot, retried } = await baleMutate(tg, "deleteMessage", { message_id: x.m.bale_message_id });
    bbLog({ userId: u.id, botId: bot.id, chatRow: x.c.id, action: "delete", outcome: rr.ok ? "ok" : "failed", detail: { via: tg.via, retried, ...(rr.ok ? {} : { code: rr.code, description: String(rr.description ?? "").slice(0, 200) }) } });
    if (!rr.ok) return fail(res, 502, baleMutErrCode(rr));
    executeChanges("UPDATE bale_bot_messages SET deleted_at=? WHERE id=?", [t(), x.m.id]);
    res.json({ message: messageView(queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=?", [x.m.id])) });
  });

  r.get("/bale-bot/files/:id", (req, res) => {
    const u = U(res); const m = queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=? AND file_state='stored'", [num(req.params.id)]);
    if (!m || !chatForAny(u, m.chat_row, res)) return fail(res, 404, "not_found");
    const full = path.resolve(filesDir(), m.file_path); if (!full.startsWith(path.resolve(filesDir()) + path.sep) || !fs.existsSync(full)) return fail(res, 404, "not_found");
    res.setHeader("Content-Type", bbServeType(full, m.mime));
    res.setHeader("Content-Disposition", `${req.query.dl ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(m.file_name ?? "file")}`);
    res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Content-Security-Policy", "sandbox"); res.setHeader("Cache-Control", "private, max-age=3600");
    fs.createReadStream(full).pipe(res);
  });
  /** Chat visible through its chat scope or through the linked customer's file (own customer of the expert). */
  const chatForAny = (u: BbUser, chatRow: number, res: Response) => {
    const c = chatFor(u, chatRow); if (c) return c;
    const x = queryRow<any>("SELECT c.customer_id, cu.salesperson_id FROM bale_bot_chats c LEFT JOIN customers cu ON cu.id=c.customer_id WHERE c.id=?", [chatRow]);
    if (x?.customer_id && u.salesperson_id && x.salesperson_id === u.salesperson_id) return x;
    return x?.customer_id && t1170Access(res, u)(x.customer_id) ? x : null; // t1170
  };

  r.get("/bale-bot/notices", (_req, res) => {
    const u = U(res);
    const rows = queryRows<any>("SELECT * FROM bale_bot_notices WHERE user_id=? AND seen_at IS NULL ORDER BY id DESC LIMIT 50", [u.id]);
    res.json({ notices: rows.map(n => { const cb = n.customer_id ? customerFor(u, n.customer_id) : null;
      return { id: n.id, kind: n.kind, chatId: n.chat_row, at: n.at, actor: n.actor_user_id ? nameOf(bbUser(n.actor_user_id)) : null, customer: cb ? { id: cb.id, name: cb.name, expert: cb.expert } : null }; }) });
  });
  r.post("/bale-bot/notices/:id/seen", (req, res) => {
    const u = U(res); executeChanges("UPDATE bale_bot_notices SET seen_at=? WHERE id=? AND user_id=?", [t(), num(req.params.id), u.id]); res.json({ ok: true });
  });

  /* ---- linking ---- */
  r.get("/bale-bot/chats/:id/search", (req, res) => {
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    const owner = bbUser(c.owner_id); const q = String(req.query.q ?? "").trim().replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).slice(0, 60);
    if (!q || !owner?.salesperson_id) return res.json({ results: [] });
    const like = `%${q.replace(/[%_]/g, "")}%`;
    const rows = queryRows<any>(`SELECT id,name,phone,status FROM customers WHERE salesperson_id=? AND merged_into_customer_id IS NULL AND (name LIKE ? OR phone LIKE ? OR CAST(id AS TEXT)=?) ORDER BY id DESC LIMIT 20`,
      [owner.salesperson_id, like, like, q.replace(/^#/, "")]);
    res.json({ results: rows.map(x => ({ id: x.id, name: x.name, phone: x.phone, status: x.status })) });
  });
  r.post("/bale-bot/chats/:id/link", express.json(), (req, res) => {
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    if (!bbCanSendAs(u, c)) return fail(res, 403, "view_only");
    if (c.customer_id) return fail(res, 409, "already_linked");
    const owner = bbUser(c.owner_id); const cid = num(req.body?.customerId);
    // Own refusal (independent of expert_lockdown): only the bot owner's own customers can be linked by hand.
    // Same 404 for "another expert's file" and "no such file", so nothing about other files leaks (link_search_none).
    if (!queryRow("SELECT 1 FROM customers WHERE id=? AND salesperson_id=? AND merged_into_customer_id IS NULL", [cid, owner?.salesperson_id ?? -1])) {
      bbLog({ userId: u.id, botId: c.bot_id, chatRow: c.id, action: "link.manual", outcome: "refused_not_own" });
      return fail(res, 404, "not_found");
    }
    executeChanges("UPDATE bale_bot_chats SET customer_id=?, link_method='manual', linked_at=?, linked_by=? WHERE id=? AND customer_id IS NULL", [cid, t(), u.id, c.id]);
    bbLog({ userId: u.id, botId: c.bot_id, chatRow: c.id, customerId: cid, action: "link.manual", outcome: "ok" });
    res.json({ chat: chatView(chatFor(u, c.id)!, u) });
  });
  /** Lead wizard step 1 check (lead_1_err / lead_1_dup): never returns the other file's name, id, owner or status. */
  const phoneCheck = (phone: string, ownerSp: number | null) => {
    const ex = queryRows<{ id: number; salesperson_id: number | null }>("SELECT id,salesperson_id FROM customers WHERE phone=? AND merged_into_customer_id IS NULL ORDER BY id", [phone]);
    const own = ex.find(x => ownerSp != null && x.salesperson_id === ownerSp);
    return own ? { state: "own" as const, id: own.id } : ex.length ? { state: "other" as const } : { state: "free" as const };
  };
  r.post("/bale-bot/chats/:id/lead/check", express.json(), (req, res) => {
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    const raw = String(req.body?.phone ?? "").trim(); if (!raw) return fail(res, 400, "no_phone");
    const phone = normPhone(raw); if (!phone) return fail(res, 400, "bad_phone");
    const k = phoneCheck(phone, bbUser(c.owner_id)?.salesperson_id ?? null);
    if (k.state === "other") return fail(res, 409, "phone_other");
    res.json({ phone, state: k.state, verified: phone === c.verified_phone, ...(k.state === "own" ? { customer: customerFor(u, k.id) } : {}) });
  });
  r.post("/bale-bot/chats/:id/lead", express.json(), (req, res) => {
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    if (!bbCanSendAs(u, c)) return fail(res, 403, "view_only");
    if (c.customer_id) return fail(res, 409, "already_linked");
    const raw = String(req.body?.phone ?? c.verified_phone ?? "").trim(); if (!raw) return fail(res, 400, "no_phone");
    const phone = normPhone(raw); if (!phone) return fail(res, 400, "bad_phone");
    const first = String(req.body?.firstName ?? "").trim().slice(0, 60), last = String(req.body?.lastName ?? "").trim().slice(0, 60), note = String(req.body?.note ?? "").trim().slice(0, 500);
    const name = [first, last].filter(Boolean).join(" "); if (!name) return fail(res, 400, "bad_name");
    const owner = bbUser(c.owner_id); const bot = botById(c.bot_id)!;
    // Typed mobile is allowed (design v1.1); stored verified=false and labelled «تأییدنشده» internally. request_contact stays the preferred path.
    const verified = !!c.verified_phone && normPhone(c.verified_phone) === phone;
    const out = runImmediateTransaction(() => {
      const k = phoneCheck(phone, owner?.salesperson_id ?? null);
      if (k.state === "other") return { other: true as const };
      if (k.state === "own") {
        executeChanges("UPDATE bale_bot_chats SET customer_id=?, link_method='manual', linked_at=?, linked_by=?, lead_phone_verified=? WHERE id=?", [k.id, t(), u.id, verified ? 1 : 0, c.id]);
        return { existing: k.id };
      }
      const id = insertCustomerRecord({ name, phone, description: [`منبع: بله${bot.bot_username ? ` (ربات @${bot.bot_username})` : ""}`, note].filter(Boolean).join("\n"),
        salespersonId: owner?.salesperson_id ?? null, assignedSalespersonId: owner?.salesperson_id ?? null, registeredByUserId: u.id, registrationSource: "staff_form", skipDefaultOwnerRule: owner?.salesperson_id != null, // no own salesperson (registrar bot) -> normal default-owner rule
        intake: { leadSource: "other", leadSourceOther: "بله", registrarNote: note || null } });
      executeChanges("UPDATE bale_bot_chats SET customer_id=?, link_method='lead', linked_at=?, linked_by=?, lead_phone_verified=? WHERE id=?", [id, t(), u.id, verified ? 1 : 0, c.id]);
      return { created: id };
    });
    if ("other" in out) { bbLog({ userId: u.id, botId: c.bot_id, chatRow: c.id, action: "lead", outcome: "dup_other" }); return fail(res, 409, "phone_other"); }
    bbLog({ userId: u.id, botId: c.bot_id, chatRow: c.id, customerId: out.created ?? out.existing, action: "lead", outcome: out.created ? "created" : "existing", detail: { verified } });
    res.json({ ...out, chat: chatView(chatFor(u, c.id)!, u) });
  });

  /* ---- customer file «بله» tab ---- */
  r.get("/bale-bot/customers/:cid", (req, res) => {
    const u = U(res); const cid = num(req.params.cid); const v = bbView(u);
    const cust = queryRow<any>("SELECT id,salesperson_id FROM customers WHERE id=?", [cid]); if (!cust) return fail(res, 404, "not_found");
    const chats = queryRows<ChatRow & { owner_id: number }>("SELECT c.*, b.user_id owner_id FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE c.customer_id=? ORDER BY c.last_at DESC", [cid])
      .filter(c => v === "all" || c.owner_id === u.id || (u.salesperson_id != null && cust.salesperson_id === u.salesperson_id) || bvaCanSeeBotOwner(u, c.owner_id) || bvaCanAccessSalesperson(u, cust.salesperson_id) || t1170Access(res, u)(cid)); // t1170: team-view grant
    const ctMap = consultTagsOn() ? (ensureConsultTagsSchema(), tagsForCustomers([cid])) : null;
    res.json({ chats: chats.map(c => {
      const view = chatView(c, u, ctMap);
      return { ...view, canOpen: v === "all" || c.owner_id === u.id || bvaCanSeeBotOwner(u, c.owner_id) || bvaCanAccessSalesperson(u, cust.salesperson_id) || t1170Access(res, u)(cid), // t1170: opens read-only (chatForRead)
        timeline: queryRows<any>("SELECT * FROM bale_bot_messages WHERE chat_row=? ORDER BY id DESC LIMIT 30", [c.id]).map(m => messageView(m, c.owner_id, { hidePhone: !!view.customer?.restricted && !view.customer?.phone })) };
    }) });
  });

  /* ---- bale-contact v1.1 (flag off → 409 flag_off) ---- */
  r.post("/bale-bot/chats/:id/typed/approve", (req, res) => {
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    const bot = botById(c.bot_id)!;
    const r2 = bcApproveTyped(c, bot, u);
    if (!r2.ok) return fail(res, r2.error === "forbidden" ? 403 : r2.error === "flag_off" ? 409 : 400, r2.error);
    kick();
    res.json({ result: r2.result, chat: chatView(chatFor(u, c.id)!, u) });
  });
  r.post("/bale-bot/chats/:id/typed/reject", (req, res) => {
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    const bot = botById(c.bot_id)!;
    const r2 = bcRejectTyped(c, bot, u);
    if (!r2.ok) return fail(res, r2.error === "forbidden" ? 403 : r2.error === "flag_off" ? 409 : 400, r2.error);
    kick();
    res.json({ ok: true, chat: chatView(chatFor(u, c.id)!, u) });
  });
  r.post("/bale-bot/chats/:id/manual/preview", express.json(), (req, res) => {
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    if (!bcFlagOn()) return fail(res, 409, "flag_off");
    if (!bcCanActOnChat(u, c, c.owner_id)) return fail(res, 403, "forbidden");
    const owner = bbUser(c.owner_id);
    const r2 = bcPreviewManual(String(req.body?.phone ?? ""), owner?.salesperson_id ?? null);
    if (!r2.ok) return fail(res, 400, r2.error);
    // Lockdown / other-expert: preview shows name, #id and owner; phone of the matched file is not added here (the typed value is the expert's own input).
    const match = r2.match.state === "known" && r2.match.customer
      ? (r2.match.own || bbCanManage(u)
        ? { state: "known", phone: r2.phone, customer: r2.match.customer }
        : { state: "known", phone: r2.phone, customer: { id: r2.match.customer.id, name: r2.match.customer.name, expert: r2.match.customer.expert, status: null, own: false } })
      : { state: r2.match.state, phone: r2.phone, customer: null };
    res.json(match);
  });
  r.post("/bale-bot/chats/:id/manual", express.json(), (req, res) => {
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    const bot = botById(c.bot_id)!;
    const r2 = bcCommitManual(c, bot, u, String(req.body?.phone ?? ""));
    if (!r2.ok) return fail(res, r2.error === "forbidden" ? 403 : r2.error === "flag_off" ? 409 : 400, r2.error);
    res.json({ result: r2.result, phone: r2.phone, chat: chatView(chatFor(u, c.id)!, u) });
  });
  r.post("/bale-bot/admin/contact-batch", (_req, res) => {
    const u = adm(res); if (!u) return;
    const r2 = runBaleContactBatch();
    if (!r2.ok) return fail(res, 409, r2.error ?? "batch_disabled");
    kick();
    res.json({ ok: true, sent: r2.sent, skipped: r2.skipped });
  });

  /* ---- admin: bots ---- */
  const adm = (res: Response) => { const u = U(res); if (!bbCanManage(u)) { fail(res, 403, "forbidden"); return null; } return u; };
  r.get("/bale-bot/admin/bots", (_req, res) => {
    if (!adm(res)) return;
    const experts = queryRows<BbUser>(`SELECT id,role,role AS base_role,salesperson_id,active,full_name,username FROM users WHERE (role='salesperson' OR id IN (${BB_EXTRA_EXPERT_USER_IDS.map(Number).join(",") || "-1"})) AND active=1 ORDER BY id`).filter((e) => isBotExpert(e) && e.id !== BC_GHASEMI_USER_ID);
    res.json({ hasKey: baleBotHasKey(process.env), noSend: bbNoSendSp(), experts: experts.map(e => ({ id: e.id, name: nameOf(e), salespersonId: e.salesperson_id, flagOn: bbUserOn(e.id), bot: botView(botOfUser(e.id)), noSend: bbNoSendSp().includes(Number(e.salesperson_id)) })) });
  });
  /** getMe with a token typed in the wizard (not stored). The token is only in the body; the answer never echoes it. */
  const getMe = async (token: string) => {
    const r = await baleCall<{ id: number; first_name?: string; username?: string; is_bot?: boolean }>(token, "getMe", {}, 15_000);
    if (r.ok) return { ok: true as const, bot: { id: String(r.result.id), name: r.result.first_name ?? null, username: r.result.username ?? null } };
    return { ok: false as const, error: r.network ? "network" : r.code === 401 || r.code === 404 ? "bad_token" : "bale_error" };
  };
  r.post("/bale-bot/admin/test", express.json({ limit: "4kb" }), async (req, res) => {
    const u = adm(res); if (!u) return;
    const token = String(req.body?.token ?? "").trim();
    if (!tokenShapeOk(token)) { bbLog({ userId: u.id, action: "admin.test", outcome: "bad_shape" }); return fail(res, 400, "bad_token"); }
    const g = await getMe(token); bbLog({ userId: u.id, action: "admin.test", outcome: g.ok ? "ok" : g.error });
    if (!g.ok) return fail(res, g.error === "network" ? 502 : 400, g.error);
    res.json({ ok: true, bot: { name: g.bot.name, username: g.bot.username } });
  });
  r.post("/bale-bot/admin/bots", express.json({ limit: "4kb" }), async (req, res) => {
    const u = adm(res); if (!u) return;
    const userId = num(req.body?.userId); const token = String(req.body?.token ?? "").trim(); const replace = req.body?.replace === true;
    const ex = bbUser(userId); if (!isBotExpert(ex)) return fail(res, 400, "not_expert");
    if (!tokenShapeOk(token)) return fail(res, 400, "bad_token");
    if (!baleBotHasKey(process.env)) return fail(res, 503, "key_missing");
    const cur = botOfUser(userId); if (cur && cur.token_ct && !replace) return fail(res, 409, "has_bot");
    const g = await getMe(token); if (!g.ok) { bbLog({ userId: u.id, action: "admin.save", outcome: g.error }); return fail(res, g.error === "network" ? 502 : 400, g.error); }
    if (queryRow("SELECT 1 FROM bale_bots WHERE bot_user_id=? AND user_id<>? AND token_ct IS NOT NULL", [g.bot.id, userId])) return fail(res, 409, "bot_in_use");
    const at = t();
    runImmediateTransaction(() => {
      let id = cur?.id;
      if (!id) id = execute("INSERT INTO bale_bots(user_id,status,created_by,created_at,updated_at) VALUES(?, 'off', ?, ?, ?)", [userId, u.id, at, at]);
      const sealed = sealBotToken(process.env, token, baleBotAad(id, userId));
      const sameBot = cur?.bot_user_id === g.bot.id;
      executeChanges(`UPDATE bale_bots SET token_ct=?, token_key_id=?, bot_user_id=?, bot_username=?, bot_name=?, status='on', last_error=NULL, updated_at=?,
        connected_at=CASE WHEN ? THEN COALESCE(connected_at,?) ELSE ? END, next_offset=CASE WHEN ? THEN next_offset ELSE 0 END, backlog_skipped=CASE WHEN ? THEN backlog_skipped ELSE 0 END WHERE id=?`,
        [sealed.value, sealed.keyId, g.bot.id, g.bot.username, g.bot.name, at, sameBot ? 1 : 0, at, at, sameBot ? 1 : 0, sameBot ? 1 : 0, id]);
    });
    bbLog({ userId: u.id, botId: botOfUser(userId)!.id, action: cur?.token_ct ? "admin.replace" : "admin.connect", outcome: "ok" });
    setImmediate(() => { void baleBotWorker.tick(); });
    res.json({ bot: botView(botOfUser(userId)) });
  });
  r.post("/bale-bot/admin/bots/:id/test", async (req, res) => {
    const u = adm(res); if (!u) return;
    const b = botById(num(req.params.id)); if (!b || !b.token_ct) return fail(res, 404, "not_found");
    const { botToken } = await import("../lib/bale-bot"); const tok = botToken(b); if (!tok) return fail(res, 503, "key_missing");
    const g = await getMe(tok); bbLog({ userId: u.id, botId: b.id, action: "admin.test_saved", outcome: g.ok ? "ok" : g.error });
    if (!g.ok) { if (g.error === "bad_token") executeChanges("UPDATE bale_bots SET status='err', last_error='token_rejected' WHERE id=?", [b.id]); return fail(res, g.error === "network" ? 502 : 400, g.error); }
    if (b.status === "err") executeChanges("UPDATE bale_bots SET status='on', last_error=NULL WHERE id=?", [b.id]);
    res.json({ ok: true, bot: { name: g.bot.name, username: g.bot.username } });
  });
  r.post("/bale-bot/admin/bots/:id/disconnect", (req, res) => {
    const u = adm(res); if (!u) return;
    const b = botById(num(req.params.id)); if (!b) return fail(res, 404, "not_found");
    executeChanges("UPDATE bale_bots SET status='off', token_ct=NULL, token_key_id=NULL, updated_at=? WHERE id=?", [t(), b.id]);
    bbLog({ userId: u.id, botId: b.id, action: "admin.disconnect", outcome: "ok" });
    setImmediate(() => { void baleBotWorker.tick(); });
    res.json({ ok: true });
  });
  // t1049 «ثبت به‌عنوان مدرک» (flag.bale_doc_tagging_v1; OFF → 404, nothing created).
  // t1171u: the viewer of the request being handled (handlers are synchronous, so this is safe) – used only to decide whether a «برای مشتری دیگر» chip may show the other customer's name.
  let bdtViewer: AuthUser | undefined;
  const bdtGate = (res: Response) => { if (!bdtOn()) { fail(res, 404, "not_found"); return false; } ensureBdtSchema(); ensureBdtOtherSchema(); bdtViewer = res.locals.authUser as AuthUser | undefined; return true; };
  /** Tags of a chat's messages; a tag filed for ANOTHER customer carries forCustomer { id, name | null }. */
  const bdtChatTags = (chatRow: number) => {
    const base = bdtChatTagsRaw(chatRow); const other = bdtOtherInfoByChat(chatRow);
    if (!other.size) return base;
    const out: Record<number, (typeof base)[number] & { forCustomer?: { id: number; name: string | null } }> = { ...base };
    for (const [mid, o] of other) {
      if (!out[mid]) continue;
      const nm = bdtCanTag(bdtViewer, o.targetCustomerId) ? (queryRow<{ name: string }>("SELECT name FROM customers WHERE id=?", [o.targetCustomerId])?.name ?? null) : null;
      out[mid] = { ...out[mid], forCustomer: { id: o.targetCustomerId, name: nm } };
    }
    return out;
  };
  const bdtActor = (res: Response) => res.locals.authUser as AuthUser | undefined;
  const bdtState = (u: BbUser, c: ChatRow & { owner_id: number }, res: Response) => {
    const cid = c.customer_id ? Number(c.customer_id) : null;
    const merged = cid ? queryRow<{ m: number | null }>("SELECT merged_into_customer_id m FROM customers WHERE id=?", [cid]) : null;
    const linked = !!cid && !!merged && merged.m == null;
    const canTag = linked && bdtCanTag(bdtActor(res), cid);
    const cust = linked ? customerFor(u, cid) : null;
    const canView = canTag || (!!cust && !cust.restricted);
    return { cid: linked ? cid : null, canTag, canView };
  };
  /** t1052: which catalog types each taggable message may become (images → image / image+file; files → file / image+file within the extension list). */
  const bdtAccepts = (chatRow: number) => {
    const out: Record<number, string[]> = {};
    for (const m of queryRows<any>("SELECT id,dir,kind,file_state,deleted_at,file_path,file_name,mime FROM bale_bot_messages WHERE chat_row=? AND dir='in' AND kind IN ('photo','document') AND file_state='stored' AND deleted_at IS NULL ORDER BY id DESC LIMIT 400", [chatRow])) {
      if (!bdtTaggable(m)) continue;
      const cls = mediaClass(m.kind, m.mime, m.file_name);
      const ext = (String(m.file_name || m.file_path || "").match(/\.([a-z0-9]{1,8})$/i)?.[1] ?? (m.mime === "application/pdf" ? "pdf" : "")).toLowerCase() || null;
      out[m.id] = dcTypesForMedia(cls, ext).map((t) => t.key);
    }
    return out;
  };
  r.get("/bale-bot/chats/:id/doc-tags", (req, res) => {
    if (!bdtGate(res)) return;
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    const st = bdtState(u, c, res);
    res.json({ enabled: true, linked: !!st.cid, customerId: st.cid, canTag: st.canTag, canView: st.canView,
      slots: st.cid && st.canView ? bdtSlots(st.cid) : [], tags: bdtChatTags(c.id), accepts: st.canTag ? bdtAccepts(c.id) : {}, otherDocs: st.cid && st.canView ? listOtherDocs(st.cid) : [], otherKey: OTHER_DOC_KEY });
  });
  r.post("/bale-bot/messages/:id/doc-tag", express.json({ limit: "2kb" }), (req, res) => {
    if (!bdtGate(res)) return;
    const u = U(res); const m = queryRow<any>("SELECT * FROM bale_bot_messages WHERE id=?", [num(req.params.id)]);
    const c = m ? chatFor(u, m.chat_row) : undefined; if (!m || !c) return fail(res, 404, "not_found");
    const st = bdtState(u, c, res);
    if (!st.cid) return fail(res, 409, "not_linked");
    if (!st.canTag) return fail(res, 403, "forbidden");
    { // t1171u «ثبت مدرک برای دیگران»: the file is stored on ANOTHER existing customer (checked server-side); ownership and approvals untouched
      const rawFor = req.body?.forCustomerId;
      if (rawFor != null && rawFor !== "") {
        const forCid = Number(rawFor);
        const o2 = bdtTagForOther({ actor: bdtActor(res) as AuthUser, sourceCustomerId: st.cid, targetCustomerId: forCid, actorId: u.id, chatRow: c.id, message: m, type: String(req.body?.type ?? ""), replace: req.body?.replace === true, filesRoot: filesDir(), ...({ title: req.body?.title }) }); // title: the «سایر» custom title of fix/t1166 (ignored until that is merged)
        if (!o2.ok) { bbLog({ userId: u.id, botId: c.bot_id, chatRow: c.id, customerId: st.cid, action: "doc.tag_other", outcome: o2.error }); return fail(res, o2.status, o2.error, o2.extra ?? {}); }
        bbLog({ userId: u.id, botId: c.bot_id, chatRow: c.id, customerId: st.cid, action: "doc.tag_other", outcome: "ok", detail: { type: String(req.body?.type), forCustomerId: forCid, replaced: o2.value.replaced } });
        return res.json({ ok: true, ...o2.value, slots: bdtSlots(st.cid), tags: bdtChatTags(c.id), accepts: bdtAccepts(c.id), forCustomer: { id: forCid, slots: bdtSlots(forCid) } });
      }
      if (bdtTagOwnerMismatch(m.id, st.cid)) return fail(res, 409, "tagged_for_other");
    }
    const out = bdtTag({ actorId: u.id, chatRow: c.id, customerId: st.cid, message: m, type: String(req.body?.type ?? ""), replace: req.body?.replace === true, filesRoot: filesDir() , title: req.body?.title });
    if (!out.ok) return fail(res, out.status, out.error, out.extra ?? {});
    bbLog({ userId: u.id, botId: c.bot_id, chatRow: c.id, customerId: st.cid, action: "doc.tag", outcome: "ok", detail: { type: String(req.body?.type), replaced: out.value.replaced } });
    res.json({ ok: true, ...out.value, slots: bdtSlots(st.cid), tags: bdtChatTags(c.id), accepts: bdtAccepts(c.id), otherDocs: st.cid && st.canView ? listOtherDocs(st.cid) : [] });
  });
  // t1171u: customers this expert may file documents for (name / mobile / national-code tail / id), never the chat's own customer
  r.get("/bale-bot/chats/:id/doc-tags/targets", (req, res) => {
    if (!bdtGate(res)) return;
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    const st = bdtState(u, c, res);
    if (!st.cid) return fail(res, 409, "not_linked");
    if (!st.canTag) return fail(res, 403, "forbidden");
    res.json({ results: bdtSearchTargets(bdtActor(res) as AuthUser, { q: String(req.query.q ?? ""), excludeCustomerId: st.cid }) });
  });
  // t1171u: the document slots (state per type) of one chosen target customer, so the sheet shows what is already on THEIR file
  r.get("/bale-bot/chats/:id/doc-tags/for/:cid", (req, res) => {
    if (!bdtGate(res)) return;
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    const st = bdtState(u, c, res);
    if (!st.cid) return fail(res, 409, "not_linked");
    if (!st.canTag) return fail(res, 403, "forbidden");
    const cid = num(req.params.cid);
    if (!cid || cid === st.cid || !bdtCanTag(bdtActor(res), cid)) return fail(res, 404, "target_not_found");
    const cu = queryRow<{ name: string }>("SELECT name FROM customers WHERE id=?", [cid]);
    res.json({ customer: { id: cid, name: cu?.name ?? "" }, slots: bdtSlots(cid) });
  });
  // t1055u «عودت برای اصلاح» from the «مدارک مشتری» panel: marks a customer document for replacement (optional reason). Sends nothing.
  r.post("/bale-bot/chats/:id/customer-docs/:key/return", express.json({ limit: "2kb" }), (req, res) => {
    if (!bdtGate(res)) return;
    const u = U(res); const c = chatFor(u, num(req.params.id)); if (!c) return fail(res, 404, "not_found");
    const st = bdtState(u, c, res);
    if (!st.cid) return fail(res, 409, "not_linked");
    if (!st.canTag) return fail(res, 403, "forbidden");
    const key = String(req.params.key);
    if (!dcGet(key)) return fail(res, 404, "not_found");
    const reason = String(req.body?.reason ?? "").trim().slice(0, 300) || null;
    if (!reason) return fail(res, 400, "return_reason_required"); // Armita r2: reason is required
    returnCustomerDoc(st.cid, key, reason, u.id, null);
    bbLog({ userId: u.id, botId: c.bot_id, chatRow: c.id, customerId: st.cid, action: "doc.return", outcome: "ok", detail: { type: key } });
    res.json({ ok: true, slots: bdtSlots(st.cid), tags: bdtChatTags(c.id), accepts: bdtAccepts(c.id), otherDocs: st.cid && st.canView ? listOtherDocs(st.cid) : [] });
  });
  r.post("/bale-bot/doc-tags/:id/untag", (req, res) => {
    if (!bdtGate(res)) return;
    const u = U(res); const t0 = queryRow<{ chat_row: number }>("SELECT chat_row FROM bale_doc_tags WHERE id=?", [num(req.params.id)]);
    const c = t0 ? chatFor(u, t0.chat_row) : undefined; if (!t0 || !c) return fail(res, 404, "not_found");
    const st = bdtState(u, c, res);
    if (!st.cid) return fail(res, 403, "forbidden");
    { // t1171u: judged on the customer the tag belongs to (a tag filed for another customer needs access to THAT customer)
      const tc = queryRow<{ customer_id: number }>("SELECT customer_id FROM bale_doc_tags WHERE id=?", [num(req.params.id)]);
      if (!tc || !bdtCanTag(bdtActor(res), Number(tc.customer_id))) return fail(res, 403, "forbidden");
    }
    const out = bdtUntag({ actorId: u.id, tagId: num(req.params.id) });
    if (!out.ok) return fail(res, out.status, out.error);
    bbLog({ userId: u.id, botId: c.bot_id, chatRow: c.id, customerId: st.cid, action: "doc.untag", outcome: "ok" });
    res.json({ ok: true, slots: bdtSlots(st.cid), tags: bdtChatTags(c.id), accepts: bdtAccepts(c.id), otherDocs: st.cid && st.canView ? listOtherDocs(st.cid) : [] });
  });
  // Last line of defence: no error from this router may carry a token.
  r.use("/bale-bot", (err: any, _req: Request, res: Response, _next: NextFunction) => { bbLog({ action: "route.error", outcome: redact(err?.type ?? err?.message ?? "error").slice(0, 60) }); fail(res, err?.status === 413 ? 413 : 500, err?.status === 413 ? "file_too_big" : "unknown"); });
  registerCustomerBaleRoutes(r, { kick });
  registerSignReminderRoutes(r, { kick });
  return r;
}
export default createBaleBotRouter();
// Supervisor: one settings SELECT per tick while flag.bale_bot is OFF. BALE_BOT_WORKER=0 disables it (tests / maintenance).
if (process.env.BALE_BOT_WORKER !== "0" && process.env.NODE_ENV !== "test") baleBotWorker.start();

/** Content-Type for a stored file: the declared mime only when the file's magic bytes agree (else octet-stream, so a mislabelled file is never rendered inline). */
export function bbServeType(full: string, mime: string | null): string {
  const mt = String(mime ?? "").toLowerCase(); let h = Buffer.alloc(0);
  try { const fd = fs.openSync(full, "r"); const b = Buffer.alloc(16); const n = fs.readSync(fd, b, 0, 16, 0); fs.closeSync(fd); h = b.subarray(0, n); } catch { return "application/octet-stream"; }
  const at = (o: number, hex: string) => h.subarray(o, o + hex.length / 2).toString("hex") === hex;
  const ok: Record<string, boolean> = {
    "image/jpeg": at(0, "ffd8ff"), "image/png": at(0, "89504e470d0a1a0a"), "image/gif": at(0, "47494638"), "image/webp": at(0, "52494646") && at(8, "57454250"),
    "application/pdf": at(0, "255044462d"), "audio/ogg": at(0, "4f676753"), "audio/mpeg": at(0, "494433") || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0),
    "video/mp4": at(4, "66747970"), "audio/mp4": at(4, "66747970"), "audio/x-m4a": at(4, "66747970"),
  };
  return ok[mt] ? mt : "application/octet-stream";
}
