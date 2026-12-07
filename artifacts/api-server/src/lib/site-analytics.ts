/**
 * t1042 «آمار بازدید سایت» — first-party analytics for nafisvam.com (no third-party script).
 *
 * flag.site_analytics_v1 (default OFF): while OFF the public beacon routes fall through (API answers as before) and the
 * report routes 404. Nothing is recorded until the flag is ON *and* the public site loads the beacon.
 *
 * Privacy: an anonymous visitor id (random, first-party cookie on nafisvam.com) and a per-tab session id. No IP, no
 * user-agent string, no form values and no query string other than utm_* are stored. Backfilled nginx rows use a
 * daily-rotating HMAC of ip+ua as the visitor id (cannot be linked across days). Bots, prefetch and staff (a valid CRM
 * session cookie or an excluded IP) are dropped.
 * Times are bucketed on Tehran days (UTC+3:30, no DST since 1401).
 */
import { createHmac, createHash } from "node:crypto";
import { execute, queryRow, queryRows, runImmediateTransaction, type SqlValue } from "./crm-db";
import { effectiveRole } from "./sales-manager";
import type { AuthUser } from "./auth";

export const SA_FLAG = "flag.site_analytics_v1";
export const SA_EXCLUDE_IPS = "site_analytics.exclude_ips";
export const LIVE_WINDOW_MS = 2 * 60 * 1000;
export const SESSION_IDLE_MS = 30 * 60 * 1000;
const TEHRAN_OFFSET_MS = 210 * 60 * 1000;
const MAX_RANGE_DAYS = 400;

export function saFlagOn(): boolean {
  try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key = ?", [SA_FLAG])?.value === "1"; }
  catch { return false; }
}

export function excludedIps(): Set<string> {
  try {
    const v = queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key = ?", [SA_EXCLUDE_IPS])?.value ?? "";
    return new Set(v.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean));
  } catch { return new Set(); }
}

/** admin + «مدیر فروش» (sales_manager acts as admin); nobody else. */
export function canViewSiteAnalytics(u: Pick<AuthUser, "role"> | null | undefined): boolean {
  return !!u && effectiveRole(u.role) === "admin";
}

/* ---------------- time ---------------- */
export type TehranParts = { day: string; hour: number; dow: number };
/** dow: 0 = شنبه … 6 = جمعه */
export function tehranParts(ts: number): TehranParts {
  const d = new Date(ts + TEHRAN_OFFSET_MS);
  const day = d.toISOString().slice(0, 10);
  const hour = d.getUTCHours();
  const dow = (d.getUTCDay() + 1) % 7;
  return { day, hour, dow };
}
export function tehranDayStartMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) - TEHRAN_OFFSET_MS;
}
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
}

/* ---------------- schema ---------------- */
let schemaReady = false;
export function ensureSiteAnalyticsSchema(): void {
  if (schemaReady) return;
  execute(`CREATE TABLE IF NOT EXISTS site_sessions (
    session TEXT PRIMARY KEY,
    visitor TEXT NOT NULL,
    started_ts INTEGER NOT NULL,
    last_ts INTEGER NOT NULL,
    day TEXT NOT NULL, hour INTEGER NOT NULL, dow INTEGER NOT NULL,
    entry_path TEXT NOT NULL, exit_path TEXT NOT NULL,
    pageviews INTEGER NOT NULL DEFAULT 0,
    clicks INTEGER NOT NULL DEFAULT 0,
    referrer_host TEXT, channel TEXT NOT NULL DEFAULT 'direct',
    utm_source TEXT, utm_medium TEXT, utm_campaign TEXT,
    device TEXT NOT NULL DEFAULT 'desktop', os TEXT, browser TEXT,
    source TEXT NOT NULL DEFAULT 'beacon' CHECK (source IN ('beacon','nginx'))
  )`);
  execute(`CREATE INDEX IF NOT EXISTS idx_site_sessions_day ON site_sessions(day)`);
  execute(`CREATE TABLE IF NOT EXISTS site_pageviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pv_id TEXT NOT NULL UNIQUE,
    session TEXT NOT NULL, visitor TEXT NOT NULL,
    ts INTEGER NOT NULL, day TEXT NOT NULL, hour INTEGER NOT NULL, dow INTEGER NOT NULL,
    path TEXT NOT NULL, title TEXT,
    duration_ms INTEGER, max_scroll INTEGER,
    is_entry INTEGER NOT NULL DEFAULT 0,
    device TEXT NOT NULL DEFAULT 'desktop',
    source TEXT NOT NULL DEFAULT 'beacon' CHECK (source IN ('beacon','nginx'))
  )`);
  execute(`CREATE INDEX IF NOT EXISTS idx_site_pageviews_day ON site_pageviews(day, path)`);
  execute(`CREATE INDEX IF NOT EXISTS idx_site_pageviews_session ON site_pageviews(session, ts)`);
  execute(`CREATE TABLE IF NOT EXISTS site_clicks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pv_id TEXT, session TEXT NOT NULL, visitor TEXT NOT NULL,
    ts INTEGER NOT NULL, day TEXT NOT NULL, hour INTEGER NOT NULL,
    path TEXT NOT NULL,
    section_key TEXT, section_label TEXT,
    label TEXT NOT NULL, target TEXT, kind TEXT NOT NULL DEFAULT 'link',
    device TEXT NOT NULL DEFAULT 'desktop'
  )`);
  execute(`CREATE INDEX IF NOT EXISTS idx_site_clicks_day ON site_clicks(day, path)`);
  execute(`CREATE TABLE IF NOT EXISTS site_backfill_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, file TEXT NOT NULL, from_day TEXT, to_day TEXT,
    pageviews INTEGER NOT NULL, sessions INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  schemaReady = true;
}

/* ---------------- classification (coarse; the UA string is never stored) ---------------- */
export const BOT_RE = /bot|crawl|spider|slurp|facebookexternalhit|meta-externalagent|meta-webindexer|bingpreview|headless|lighthouse|pagespeed|gtmetrix|curl|wget|python|httpclient|okhttp|java\/|go-http|axios|node-fetch|scrapy|semrush|ahrefs|mj12|dataprovider|uptime|monitor|preview|phantom|selenium|puppeteer|playwright/i;
export function isBotUa(ua: string): boolean { return !ua || ua.length < 20 || BOT_RE.test(ua); }

export function deviceOf(ua: string): { device: "mobile" | "tablet" | "desktop"; os: string; browser: string } {
  const device = /iPad|Tablet|Android(?!.*Mobile)/i.test(ua) ? "tablet" : /Mobi|iPhone|iPod|Android.*Mobile|Windows Phone/i.test(ua) ? "mobile" : "desktop";
  const os = /Android/i.test(ua) ? "Android" : /iPhone|iPad|iPod/i.test(ua) ? "iOS" : /Windows/i.test(ua) ? "Windows" : /Mac OS X|Macintosh/i.test(ua) ? "macOS" : /Linux|X11/i.test(ua) ? "Linux" : "سایر";
  const browser = /SamsungBrowser/i.test(ua) ? "Samsung" : /Edg\//i.test(ua) ? "Edge" : /OPR\/|Opera/i.test(ua) ? "Opera" : /Firefox|FxiOS/i.test(ua) ? "Firefox" : /Chrome|CriOS/i.test(ua) ? "Chrome" : /Safari/i.test(ua) ? "Safari" : "سایر";
  return { device, os, browser };
}

const SEARCH = /(^|\.)(google\.|bing\.com|yandex\.|duckduckgo\.com|yahoo\.|ecosia\.|zarebin\.ir|parsijoo\.ir)/i;
const SOCIAL = /(^|\.)(instagram\.com|l\.instagram\.com|t\.me|telegram\.|web\.telegram\.org|ble\.ir|web\.bale\.ai|bale\.ai|whatsapp\.com|wa\.me|facebook\.com|fb\.com|x\.com|twitter\.com|t\.co|linkedin\.com|aparat\.com|eitaa\.com|rubika\.ir|virasty\.com)$/i;
export const OWN_HOSTS = new Set(["nafisvam.com", "www.nafisvam.com"]);
export function channelOf(refHost: string | null, utmMedium: string | null, utmSource: string | null): string {
  const m = (utmMedium || "").toLowerCase();
  if (/cpc|ppc|paid|ads?$|banner|display/.test(m)) return "paid";
  if (m === "sms") return "sms";
  if (m === "email") return "email";
  if (utmSource && !refHost) return /insta|telegram|bale|whatsapp|social/i.test(utmSource) ? "social" : "campaign";
  if (!refHost) return "direct";
  if (refHost === "crm.nafisvam.com") return "crm";
  if (SEARCH.test(refHost)) return "search";
  if (SOCIAL.test(refHost)) return "social";
  return "referral";
}

export function normPath(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//")) return null;
  let p = raw.split(/[?#]/)[0] ?? "";
  try { p = decodeURI(p); } catch { /* keep encoded */ }
  p = p.toLowerCase().replace(/\/{2,}/g, "/").replace(/\/index\.html$/, "/");
  if (p.length > 1) p = p.replace(/\/+$/, "");
  if (!p || p.length > 160 || /[\s<>"'`\\]/.test(p)) return null;
  return p;
}

export function refHostOf(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const h = new URL(raw).hostname.toLowerCase();
    if (!h || OWN_HOSTS.has(h)) return null;
    return h.slice(0, 80);
  } catch { return null; }
}

const clean = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  // never store long digit runs (a phone/national id that slipped into a label)
  const s = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/[0-9۰-۹٠-٩]{7,}/g, "•••").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};
const ID_RE = /^[A-Za-z0-9_-]{8,40}$/;

/* ---------------- ingest ---------------- */
export type BeaconCtx = { ua: string; now: number };
type Live = { visitor: string; path: string; last: number; device: string };
const live = new Map<string, Live>();
export function __resetLive(): void { live.clear(); }

function touchLive(session: string, visitor: string, path: string, device: string, now: number) {
  live.set(session, { visitor, path, last: now, device });
  if (live.size > 5000) for (const [k, v] of live) if (v.last < now - LIVE_WINDOW_MS) live.delete(k);
}

export function liveNow(now = Date.now()) {
  const pages = new Map<string, number>();
  const devices = { mobile: 0, tablet: 0, desktop: 0 } as Record<string, number>;
  const visitors = new Set<string>();
  for (const [k, v] of live) {
    if (v.last < now - LIVE_WINDOW_MS) { live.delete(k); continue; }
    visitors.add(v.visitor);
    pages.set(v.path, (pages.get(v.path) ?? 0) + 1);
    devices[v.device] = (devices[v.device] ?? 0) + 1;
  }
  return {
    visitors: visitors.size,
    windowSeconds: LIVE_WINDOW_MS / 1000,
    pages: [...pages].map(([path, n]) => ({ path, title: titleOf(path), visitors: n })).sort((a, b) => b.visitors - a.visitors).slice(0, 15),
    devices,
  };
}

const titleCache = new Map<string, string>();
function titleOf(path: string): string | null {
  if (titleCache.has(path)) return titleCache.get(path)!;
  const r = queryRow<{ title: string | null }>("SELECT title FROM site_pageviews WHERE path = ? AND title IS NOT NULL ORDER BY id DESC LIMIT 1", [path]);
  if (r?.title) { titleCache.set(path, r.title); if (titleCache.size > 2000) titleCache.clear(); }
  return r?.title ?? null;
}

export type IngestResult = { stored: number; dropped: number };

/** One beacon batch (≤ 20 events). Invalid events are skipped, never thrown. */
export function ingestBatch(events: unknown, ctx: BeaconCtx): IngestResult {
  const list = Array.isArray(events) ? events.slice(0, 20) : [events];
  if (isBotUa(ctx.ua)) return { stored: 0, dropped: list.length };
  ensureSiteAnalyticsSchema();
  const dev = deviceOf(ctx.ua);
  let stored = 0, dropped = 0;
  runImmediateTransaction(() => {
    for (const raw of list) {
      if (ingestOne(raw, ctx, dev)) stored++; else dropped++;
    }
  });
  return { stored, dropped };
}

function ingestOne(raw: unknown, ctx: BeaconCtx, dev: ReturnType<typeof deviceOf>): boolean {
  if (!raw || typeof raw !== "object") return false;
  const e = raw as Record<string, unknown>;
  const visitor = typeof e.v === "string" && ID_RE.test(e.v) ? e.v : null;
  const session = typeof e.s === "string" && ID_RE.test(e.s) ? e.s : null;
  const pv = typeof e.pv === "string" && ID_RE.test(e.pv) ? e.pv : null;
  const path = normPath(e.p);
  if (!visitor || !session || !path) return false;
  const now = ctx.now;
  const tp = tehranParts(now);
  if (e.t === "pv") {
    if (!pv) return false;
    const title = clean(e.ti, 120);
    const refHost = refHostOf(e.r);
    const u = (e.u && typeof e.u === "object" ? e.u : {}) as Record<string, unknown>;
    const utm = { s: clean(u.source, 60), m: clean(u.medium, 40), c: clean(u.campaign, 80) };
    const existing = queryRow<{ session: string; last_ts: number }>("SELECT session, last_ts FROM site_sessions WHERE session = ?", [session]);
    let isEntry = 0;
    if (!existing) {
      isEntry = 1;
      execute(`INSERT INTO site_sessions (session, visitor, started_ts, last_ts, day, hour, dow, entry_path, exit_path, pageviews, clicks,
        referrer_host, channel, utm_source, utm_medium, utm_campaign, device, os, browser, source)
        VALUES (?,?,?,?,?,?,?,?,?,0,0,?,?,?,?,?,?,?,?,'beacon')`,
        [session, visitor, now, now, tp.day, tp.hour, tp.dow, path, path, refHost, channelOf(refHost, utm.m, utm.s), utm.s, utm.m, utm.c, dev.device, dev.os, dev.browser]);
    }
    const ins = queryRow<{ id: number }>("SELECT id FROM site_pageviews WHERE pv_id = ?", [pv]);
    if (ins) return false; // duplicate delivery
    execute(`INSERT INTO site_pageviews (pv_id, session, visitor, ts, day, hour, dow, path, title, duration_ms, max_scroll, is_entry, device, source)
      VALUES (?,?,?,?,?,?,?,?,?,0,0,?,?,'beacon')`, [pv, session, visitor, now, tp.day, tp.hour, tp.dow, path, title, isEntry, dev.device]);
    execute("UPDATE site_sessions SET pageviews = pageviews + 1, last_ts = MAX(last_ts, ?), exit_path = ? WHERE session = ?", [now, path, session]);
    if (title) titleCache.set(path, title);
    touchLive(session, visitor, path, dev.device, now);
    return true;
  }
  if (e.t === "hb") {
    if (!pv) return false;
    const d = Math.max(0, Math.min(Number(e.d) || 0, 6 * 3600 * 1000));
    const sc = Math.max(0, Math.min(Math.round(Number(e.sc) || 0), 100));
    const n = queryRow<{ id: number }>("SELECT id FROM site_pageviews WHERE pv_id = ? AND session = ?", [pv, session]);
    if (!n) return false;
    execute("UPDATE site_pageviews SET duration_ms = MAX(COALESCE(duration_ms,0), ?), max_scroll = MAX(COALESCE(max_scroll,0), ?) WHERE id = ?", [d, sc, n.id]);
    execute("UPDATE site_sessions SET last_ts = MAX(last_ts, ?) WHERE session = ?", [now, session]);
    if (e.hidden !== true) touchLive(session, visitor, path, dev.device, now); else live.delete(session);
    return true;
  }
  if (e.t === "c") {
    const label = clean(e.l, 80);
    if (!label) return false;
    const kind = typeof e.k === "string" && /^(cta|link|button|tel|bale|whatsapp|telegram|instagram|outbound|form)$/.test(e.k) ? e.k : "link";
    let target: string | null = null;
    if (typeof e.h === "string" && e.h) {
      if (e.h.startsWith("tel:")) target = "tel";
      else if (e.h.startsWith("/")) target = normPath(e.h);
      else { try { const url = new URL(e.h); target = OWN_HOSTS.has(url.hostname) ? normPath(url.pathname) : url.hostname.slice(0, 80); } catch { target = null; } }
    }
    execute(`INSERT INTO site_clicks (pv_id, session, visitor, ts, day, hour, path, section_key, section_label, label, target, kind, device)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [pv, session, visitor, now, tp.day, tp.hour, path, clean(e.sk, 60), clean(e.sl, 80), label, target, kind, dev.device]);
    execute("UPDATE site_sessions SET clicks = clicks + 1, last_ts = MAX(last_ts, ?) WHERE session = ?", [now, session]);
    touchLive(session, visitor, path, dev.device, now);
    return true;
  }
  return false;
}

/* ---------------- report ---------------- */
export type Range = { from: string; to: string };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export function parseRange(from: unknown, to: unknown, now = Date.now()): Range & { prevFrom: string; prevTo: string; days: number } {
  const today = tehranParts(now).day;
  const f = typeof from === "string" && DAY_RE.test(from) ? from : today;
  const t = typeof to === "string" && DAY_RE.test(to) ? to : today;
  if (Number.isNaN(Date.parse(f)) || Number.isNaN(Date.parse(t))) throw Object.assign(new Error("تاریخ بازه معتبر نیست."), { status: 400 });
  if (f > t) throw Object.assign(new Error("ابتدای بازه بعد از انتهای آن است."), { status: 400 });
  const days = daysBetween(f, t);
  if (days > MAX_RANGE_DAYS) throw Object.assign(new Error("بازه حداکثر ۴۰۰ روز است."), { status: 400 });
  return { from: f, to: t, days, prevFrom: addDays(f, -days), prevTo: addDays(f, -1) };
}

type Kpis = {
  visits: number; visitors: number; pageviews: number; clicks: number;
  avgVisitSeconds: number | null; avgPageSeconds: number | null; bounceRate: number | null; pagesPerVisit: number | null;
  beaconVisits: number;
};
function kpis(r: Range): Kpis {
  const s = queryRow<{ visits: number; visitors: number; bv: number; bdur: number | null; bounces: number; clicks: number }>(
    `SELECT COUNT(*) AS visits, COUNT(DISTINCT visitor) AS visitors,
      SUM(source='beacon') AS bv,
      AVG(CASE WHEN source='beacon' THEN (last_ts - started_ts) END) AS bdur,
      SUM(CASE WHEN source='beacon' AND pageviews <= 1 AND clicks = 0 THEN 1 ELSE 0 END) AS bounces,
      SUM(clicks) AS clicks
     FROM site_sessions WHERE day BETWEEN ? AND ?`, [r.from, r.to]) ?? { visits: 0, visitors: 0, bv: 0, bdur: null, bounces: 0, clicks: 0 };
  const p = queryRow<{ pageviews: number; apd: number | null }>(
    `SELECT COUNT(*) AS pageviews, AVG(CASE WHEN source='beacon' AND duration_ms > 0 THEN duration_ms END) AS apd
     FROM site_pageviews WHERE day BETWEEN ? AND ?`, [r.from, r.to]) ?? { pageviews: 0, apd: null };
  const bv = Number(s.bv || 0);
  return {
    visits: Number(s.visits || 0), visitors: Number(s.visitors || 0), pageviews: Number(p.pageviews || 0), clicks: Number(s.clicks || 0),
    avgVisitSeconds: bv ? Math.round(Number(s.bdur || 0) / 1000) : null,
    avgPageSeconds: p.apd == null ? null : Math.round(Number(p.apd) / 1000),
    bounceRate: bv ? Math.round((Number(s.bounces || 0) / bv) * 1000) / 10 : null,
    pagesPerVisit: s.visits ? Math.round((Number(p.pageviews || 0) / Number(s.visits)) * 10) / 10 : null,
    beaconVisits: bv,
  };
}

/** Peak concurrent visitors (beacon sessions; each session counts from its first hit until its last ping + 30 s). */
function peakConcurrent(r: Range): { value: number; atTs: number | null } {
  const rows = queryRows<{ started_ts: number; last_ts: number }>(
    "SELECT started_ts, last_ts FROM site_sessions WHERE source='beacon' AND day BETWEEN ? AND ? LIMIT 200000", [r.from, r.to]);
  const ev: [number, number][] = [];
  for (const x of rows) { ev.push([x.started_ts, 1]); ev.push([x.last_ts + 30_000, -1]); }
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0, best = 0, at: number | null = null;
  for (const [t, d] of ev) { cur += d; if (cur > best) { best = cur; at = t; } }
  return { value: best, atTs: at };
}

export function siteAnalyticsReport(fromRaw: unknown, toRaw: unknown, pageRaw: unknown, now = Date.now()) {
  ensureSiteAnalyticsSchema();
  const r = parseRange(fromRaw, toRaw, now);
  const prev = { from: r.prevFrom, to: r.prevTo };
  const cur = kpis(r);
  const before = kpis(prev);
  const P = [r.from, r.to] as SqlValue[];

  const hourly = Array.from({ length: 24 }, (_, h) => ({ hour: h, pageviews: 0, visits: 0 }));
  for (const x of queryRows<{ hour: number; n: number }>("SELECT hour, COUNT(*) AS n FROM site_pageviews WHERE day BETWEEN ? AND ? GROUP BY hour", P)) hourly[x.hour].pageviews = x.n;
  for (const x of queryRows<{ hour: number; n: number }>("SELECT hour, COUNT(*) AS n FROM site_sessions WHERE day BETWEEN ? AND ? GROUP BY hour", P)) hourly[x.hour].visits = x.n;
  const heat = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  for (const x of queryRows<{ dow: number; hour: number; n: number }>("SELECT dow, hour, COUNT(*) AS n FROM site_pageviews WHERE day BETWEEN ? AND ? GROUP BY dow, hour", P)) heat[x.dow][x.hour] = x.n;

  const dailyMap = new Map<string, { day: string; visits: number; visitors: number; pageviews: number }>();
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) dailyMap.set(d, { day: d, visits: 0, visitors: 0, pageviews: 0 });
  for (const x of queryRows<{ day: string; v: number; u: number }>("SELECT day, COUNT(*) AS v, COUNT(DISTINCT visitor) AS u FROM site_sessions WHERE day BETWEEN ? AND ? GROUP BY day", P)) {
    const d = dailyMap.get(x.day); if (d) { d.visits = x.v; d.visitors = x.u; }
  }
  for (const x of queryRows<{ day: string; n: number }>("SELECT day, COUNT(*) AS n FROM site_pageviews WHERE day BETWEEN ? AND ? GROUP BY day", P)) {
    const d = dailyMap.get(x.day); if (d) d.pageviews = x.n;
  }

  const pageRows = queryRows<{ path: string; title: string | null; pageviews: number; visitors: number; entries: number; apd: number | null; scroll: number | null }>(
    `SELECT path, MAX(title) AS title, COUNT(*) AS pageviews, COUNT(DISTINCT visitor) AS visitors, SUM(is_entry) AS entries,
      AVG(CASE WHEN source='beacon' AND duration_ms > 0 THEN duration_ms END) AS apd,
      AVG(CASE WHEN source='beacon' THEN max_scroll END) AS scroll
     FROM site_pageviews WHERE day BETWEEN ? AND ? GROUP BY path ORDER BY pageviews DESC LIMIT 200`, P);
  const exits = new Map(queryRows<{ p: string; n: number }>("SELECT exit_path AS p, COUNT(*) AS n FROM site_sessions WHERE day BETWEEN ? AND ? GROUP BY exit_path", P).map((x) => [x.p, x.n]));
  const clickCounts = new Map(queryRows<{ p: string; n: number }>("SELECT path AS p, COUNT(*) AS n FROM site_clicks WHERE day BETWEEN ? AND ? GROUP BY path", P).map((x) => [x.p, x.n]));
  const prevPv = new Map(queryRows<{ p: string; n: number }>("SELECT path AS p, COUNT(*) AS n FROM site_pageviews WHERE day BETWEEN ? AND ? GROUP BY path", [prev.from, prev.to]).map((x) => [x.p, x.n]));
  const pages = pageRows.map((x) => ({
    path: x.path, title: x.title, pageviews: x.pageviews, previousPageviews: prevPv.get(x.path) ?? 0, visitors: x.visitors, entries: Number(x.entries || 0),
    exits: exits.get(x.path) ?? 0, exitRate: x.pageviews ? Math.round(((exits.get(x.path) ?? 0) / x.pageviews) * 1000) / 10 : null,
    avgSeconds: x.apd == null ? null : Math.round(x.apd / 1000), avgScroll: x.scroll == null ? null : Math.round(x.scroll),
    clicks: clickCounts.get(x.path) ?? 0,
  }));

  const page = typeof pageRaw === "string" && pageRaw ? normPath(pageRaw) : (pages.some((x) => x.path === "/") ? "/" : (pages[0]?.path ?? null));
  let clickMap: null | { path: string; pageviews: number; sections: { key: string | null; label: string; clicks: number; share: number }[]; elements: { label: string; section: string | null; target: string | null; kind: string; clicks: number; ctr: number | null; mobile: number }[] } = null;
  if (page) {
    const pv = pages.find((x) => x.path === page)?.pageviews ?? 0;
    const total = clickCounts.get(page) ?? 0;
    const sections = queryRows<{ k: string | null; l: string | null; n: number }>(
      `SELECT section_key AS k, MAX(section_label) AS l, COUNT(*) AS n FROM site_clicks WHERE day BETWEEN ? AND ? AND path = ? GROUP BY section_key ORDER BY n DESC LIMIT 30`, [...P, page])
      .map((x) => ({ key: x.k, label: x.l || x.k || "بدون بخش", clicks: x.n, share: total ? Math.round((x.n / total) * 1000) / 10 : 0 }));
    const elements = queryRows<{ label: string; s: string | null; target: string | null; kind: string; n: number; m: number }>(
      `SELECT label, MAX(section_label) AS s, target, kind, COUNT(*) AS n, SUM(device != 'desktop') AS m FROM site_clicks
       WHERE day BETWEEN ? AND ? AND path = ? GROUP BY label, target, kind ORDER BY n DESC LIMIT 40`, [...P, page])
      .map((x) => ({ label: x.label, section: x.s, target: x.target, kind: x.kind, clicks: x.n, ctr: pv ? Math.round((x.n / pv) * 1000) / 10 : null, mobile: Number(x.m || 0) }));
    clickMap = { path: page, pageviews: pv, sections, elements };
  }

  const channels = queryRows<{ k: string; n: number }>("SELECT channel AS k, COUNT(*) AS n FROM site_sessions WHERE day BETWEEN ? AND ? GROUP BY channel ORDER BY n DESC", P).map((x) => ({ key: x.k, visits: x.n }));
  const referrers = queryRows<{ k: string; n: number }>("SELECT referrer_host AS k, COUNT(*) AS n FROM site_sessions WHERE day BETWEEN ? AND ? AND referrer_host IS NOT NULL GROUP BY referrer_host ORDER BY n DESC LIMIT 20", P).map((x) => ({ host: x.k, visits: x.n }));
  const utm = queryRows<{ s: string | null; m: string | null; c: string | null; n: number; pv: number }>(
    `SELECT utm_source AS s, utm_medium AS m, utm_campaign AS c, COUNT(*) AS n, SUM(pageviews) AS pv FROM site_sessions
     WHERE day BETWEEN ? AND ? AND (utm_source IS NOT NULL OR utm_campaign IS NOT NULL) GROUP BY 1,2,3 ORDER BY n DESC LIMIT 20`, P)
    .map((x) => ({ source: x.s, medium: x.m, campaign: x.c, visits: x.n, pageviews: x.pv }));
  const dev = (col: "device" | "os" | "browser") => queryRows<{ k: string | null; n: number }>(`SELECT ${col} AS k, COUNT(*) AS n FROM site_sessions WHERE day BETWEEN ? AND ? GROUP BY ${col} ORDER BY n DESC LIMIT 8`, P).map((x) => ({ key: x.k || "نامشخص", visits: x.n }));
  const entryPages = queryRows<{ k: string; n: number }>("SELECT entry_path AS k, COUNT(*) AS n FROM site_sessions WHERE day BETWEEN ? AND ? GROUP BY entry_path ORDER BY n DESC LIMIT 10", P).map((x) => ({ path: x.k, visits: x.n }));
  const sources = queryRow<{ nginx: number; beacon: number; firstBeacon: string | null; firstNginx: string | null }>(
    `SELECT SUM(source='nginx') AS nginx, SUM(source='beacon') AS beacon,
      MIN(CASE WHEN source='beacon' THEN day END) AS firstBeacon, MIN(CASE WHEN source='nginx' THEN day END) AS firstNginx
     FROM site_sessions WHERE day BETWEEN ? AND ?`, P);

  return {
    range: { from: r.from, to: r.to, days: r.days }, previous: prev,
    generatedAt: new Date(now).toISOString(),
    live: liveNow(now),
    kpis: cur, previousKpis: before,
    peak: peakConcurrent(r),
    hourly, heatmap: heat, daily: [...dailyMap.values()],
    pages, clickMap, channels, referrers, utm, entryPages,
    devices: dev("device"), os: dev("os"), browsers: dev("browser"),
    dataSources: { beaconVisits: Number(sources?.beacon || 0), nginxVisits: Number(sources?.nginx || 0), firstBeaconDay: sources?.firstBeacon ?? null, firstNginxDay: sources?.firstNginx ?? null },
  };
}

/* ---------------- nginx backfill (pageviews only; no clicks / time) ---------------- */
/** Site page paths seen in the access log. The log is shared by every vhost and has no $host, so "/" is the site only
 * when the body is the site's homepage size (> 5 KB; the CRM's SPA shell is < 2 KB gzipped). */
export const SITE_PATH_RE = /^\/(?:$|vam-[a-z-]+|blog(?:\/[a-z0-9-]+)*|plans|loan-plans(?:\/[a-z0-9-]+)?|calculator|request|about|about-us|contact|faq|kharid-aghsati|how-it-works|services|links|privacy|terms|experts(?:\/[a-z0-9-]+)?)\/?$/;
const LOG_RE = /^(\S+) \S+ \S+ \[([^\]]+)\] "(GET|HEAD) ([^ "]+) HTTP\/[0-9.]+" (\d{3}) (\d+) "([^"]*)" "([^"]*)"/;
const MON: Record<string, string> = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };

export type LogHit = { ip: string; ts: number; ipUaDay: string; path: string; ref: string | null; utm: { s: string | null; m: string | null; c: string | null }; ua: string };
export function parseLogLine(line: string, secret: string): LogHit | null {
  const m = LOG_RE.exec(line);
  if (!m) return null;
  const [, ip, when, method, url, status, bytes, ref, ua] = m;
  if (method !== "GET" || status !== "200") return null;
  if (isBotUa(ua)) return null;
  const pathPart = url.split("?")[0];
  if (!SITE_PATH_RE.test(pathPart)) return null;
  if (pathPart === "/" && Number(bytes) < 5000) return null;
  if (/^\/(?:api|assets|_astro)\//.test(pathPart)) return null;
  const path = normPath(url);
  if (!path) return null;
  const tm = /^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{4})$/.exec(when);
  if (!tm || !MON[tm[2]]) return null;
  const ts = Date.parse(`${tm[3]}-${MON[tm[2]]}-${tm[1]}T${tm[4]}:${tm[5]}:${tm[6]}${tm[7].slice(0, 3)}:${tm[7].slice(3)}`);
  if (Number.isNaN(ts)) return null;
  const q = new URLSearchParams(url.includes("?") ? url.slice(url.indexOf("?") + 1) : "");
  const day = tehranParts(ts).day;
  const ipUaDay = "n" + createHmac("sha256", secret || "site-analytics").update(`sa-nginx:${day}:${ip}:${ua}`).digest("base64url").slice(0, 22);
  return { ip, ts, ipUaDay, path, ref: ref && ref !== "-" ? ref : null, utm: { s: clean(q.get("utm_source"), 60), m: clean(q.get("utm_medium"), 40), c: clean(q.get("utm_campaign"), 80) }, ua };
}

/** An IP that made an authenticated CRM API call (2xx on /api/ other than /api/public/) in the same log is staff. */
const STAFF_RE = /^(\S+) \S+ \S+ \[[^\]]+\] "(?:GET|POST|PATCH|PUT|DELETE) \/api\/(?!public\/|healthz|customer-portal)[^ "]* HTTP\/[0-9.]+" 2\d\d /;
export function staffIpOf(line: string): string | null { return STAFF_RE.exec(line)?.[1] ?? null; }

/** Group parsed hits into sessions (30 min idle) and insert them; skips days that already have beacon data. Idempotent per pv. */
export function backfillHits(hits: LogHit[], file: string, staffIps: Set<string> = new Set()): { pageviews: number; sessions: number; from: string | null; to: string | null } {
  ensureSiteAnalyticsSchema();
  hits = hits.filter((h) => !staffIps.has(h.ip));
  const beaconDays = new Set(queryRows<{ day: string }>("SELECT DISTINCT day FROM site_sessions WHERE source='beacon'").map((x) => x.day));
  hits.sort((a, b) => a.ts - b.ts);
  const open = new Map<string, { session: string; last: number }>();
  let pvs = 0, sess = 0; let from: string | null = null, to: string | null = null;
  runImmediateTransaction(() => {
    for (const h of hits) {
      const tp = tehranParts(h.ts);
      if (beaconDays.has(tp.day)) continue;
      const pvId = "n" + createHash("sha256").update(`${h.ipUaDay}|${h.ts}|${h.path}`).digest("base64url").slice(0, 24);
      if (queryRow("SELECT 1 AS x FROM site_pageviews WHERE pv_id = ?", [pvId])) continue;
      let o = open.get(h.ipUaDay);
      let isEntry = 0;
      if (!o || h.ts - o.last > SESSION_IDLE_MS) {
        const session = "n" + createHash("sha256").update(`${h.ipUaDay}|${h.ts}`).digest("base64url").slice(0, 24);
        const refHost = refHostOf(h.ref);
        const dv = deviceOf(h.ua);
        execute(`INSERT OR IGNORE INTO site_sessions (session, visitor, started_ts, last_ts, day, hour, dow, entry_path, exit_path, pageviews, clicks,
          referrer_host, channel, utm_source, utm_medium, utm_campaign, device, os, browser, source) VALUES (?,?,?,?,?,?,?,?,?,0,0,?,?,?,?,?,?,?,?,'nginx')`,
          [session, h.ipUaDay, h.ts, h.ts, tp.day, tp.hour, tp.dow, h.path, h.path, refHost, channelOf(refHost, h.utm.m, h.utm.s), h.utm.s, h.utm.m, h.utm.c, dv.device, dv.os, dv.browser]);
        o = { session, last: h.ts }; open.set(h.ipUaDay, o); isEntry = 1; sess++;
      }
      execute(`INSERT INTO site_pageviews (pv_id, session, visitor, ts, day, hour, dow, path, title, duration_ms, max_scroll, is_entry, device, source)
        VALUES (?,?,?,?,?,?,?,?,NULL,NULL,NULL,?,?,'nginx')`, [pvId, o.session, h.ipUaDay, h.ts, tp.day, tp.hour, tp.dow, h.path, isEntry, deviceOf(h.ua).device]);
      execute("UPDATE site_sessions SET pageviews = pageviews + 1, last_ts = ?, exit_path = ? WHERE session = ?", [h.ts, h.path, o.session]);
      o.last = h.ts; pvs++;
      if (!from || tp.day < from) from = tp.day; if (!to || tp.day > to) to = tp.day;
    }
    execute("INSERT INTO site_backfill_runs (file, from_day, to_day, pageviews, sessions) VALUES (?,?,?,?,?)", [file.slice(0, 200), from, to, pvs, sess]);
  });
  return { pageviews: pvs, sessions: sess, from, to };
}
