/**
 * t1113 «خبر فوری طرح‌ها» + «اعلام عمومی» (flag.crm_plan_news_popup_v1 / flag.crm_announcements_v1, both OFF by default).
 *   GET  /news/pending            → the signed-in user's queue (plan events for experts + announcements addressed to them); [] while both flags are OFF
 *   POST /news/ack {type,id}      → «متوجه شدم» (once per user per change; idempotent)
 *   GET  /announcements/me        → { enabled, canPublish }
 *   GET  /announcements/audience, GET /announcements, GET /announcements/:id/recipients, POST /announcements, POST /announcements/:id/withdraw
 *        → announcements.publish only (admin / sales manager always); 404 while the flag is OFF
 */
import express, { Router } from "express";
import type { AuthUser } from "../lib/auth";
import { ackNews, anOn, announcementRecipients, audienceDirectory, createAnnouncement, ensureNewsSchema, listAnnouncements, pendingNews, pnOn, withdrawAnnouncement } from "../lib/plan-news";

const ERR: Record<string, string> = {
  not_found: "پیدا نشد.", forbidden: "دسترسی ندارید.", bad_title: "عنوان باید بین ۲ تا ۱۲۰ نویسه باشد.", bad_body: "متن اعلام را بنویسید (حداکثر ۴۰۰۰ نویسه).",
  bad_audience: "مخاطبان را انتخاب کنید.", no_recipients: "هیچ کاربر فعالی با این انتخاب پیدا نشد.", bad_expiry: "زمان انقضا معتبر نیست.", expiry_past: "زمان انقضا باید در آینده باشد.",
  bad_id: "شناسه معتبر نیست.", bad_type: "نوع خبر معتبر نیست.",
};
const fail = (res: any, status: number, error: string) => res.status(status).json({ error, message: ERR[error] ?? ERR.not_found });
const user = (res: any) => res.locals.authUser as AuthUser;
const canPublish = (u: AuthUser) => u.role === "admin" || (u.permissions ?? []).includes("announcements.publish");
const gate = (res: any): boolean => {
  if (!anOn()) { fail(res, 404, "not_found"); return false; }
  if (!canPublish(user(res))) { fail(res, 403, "forbidden"); return false; }
  ensureNewsSchema(); return true;
};

const r = Router();
r.get("/news/pending", (_req, res) => {
  if (!pnOn() && !anOn()) { res.json({ items: [] }); return; }
  res.json({ items: pendingNews(user(res).id) });
});
r.post("/news/ack", express.json({ limit: "2kb" }), (req, res) => {
  const out = ackNews(user(res).id, String(req.body?.type ?? ""), Number(req.body?.id));
  if (!out.ok) return fail(res, out.status, out.error);
  res.json({ ok: true });
});
r.get("/announcements/me", (_req, res) => {
  const on = anOn();
  res.json({ enabled: on, canPublish: on && canPublish(user(res)) });
});
r.get("/announcements/audience", (_req, res) => { if (!gate(res)) return; res.json(audienceDirectory()); });
r.get("/announcements", (_req, res) => { if (!gate(res)) return; res.json({ items: listAnnouncements() }); });
r.get("/announcements/:id/recipients", (req, res) => {
  if (!gate(res)) return;
  const rows = announcementRecipients(Number(req.params.id)); if (!rows) return fail(res, 404, "not_found");
  res.json({ recipients: rows });
});
r.post("/announcements", express.json({ limit: "64kb" }), (req, res) => {
  if (!gate(res)) return;
  const out = createAnnouncement(req.body ?? {}, user(res).id); if (!out.ok) return fail(res, out.status, out.error);
  res.status(201).json(out.value);
});
r.post("/announcements/:id/withdraw", (req, res) => {
  if (!gate(res)) return;
  if (!withdrawAnnouncement(Number(req.params.id), user(res).id)) return fail(res, 404, "not_found");
  res.json({ ok: true });
});
export default r;
