// t1042 «آمار بازدید سایت»: beacon ingest, privacy, staff/bot filtering, Tehran buckets, report, roles, nginx backfill.
// Runs on a scratch copy of the masked fixture DB only (never live). No network beyond 127.0.0.1.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const live = "/var/lib/nafisvam/customers.db";
const src = process.env.T1042_FIXTURE_DB || "/workspace/t861/masked.db";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1042-sa-"));
const dbPath = path.join(dir, "crm.db");
if (fs.existsSync(src)) { assert.notEqual(fs.realpathSync(src), live); fs.copyFileSync(src, dbPath); }
process.env.CRM_DATABASE_PATH = dbPath;
process.env.NODE_ENV = "production";
process.env.LOG_LEVEL = "silent";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
assert.notEqual(path.resolve(dbPath), live);

const express = (await import("express")).default;
const cookieParser = (await import("cookie-parser")).default;
const { crmDb, queryRows } = await import("../src/lib/crm-db.ts");
const sa = await import("../src/lib/site-analytics.ts");
const routes = await import("../src/routes/site-analytics.ts");
const { BEACON_JS } = await import("../src/lib/site-analytics-beacon.ts");

const UA_M = "Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const UA_D = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const UA_BOT = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
const setFlag = (v) => crmDb.prepare("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now'))").run(sa.SA_FLAG, v);
let pass = 0; const ok = (name) => { pass++; console.log("ok", name); };

// ---- pure helpers
{
  // 20:30 UTC on a Friday = 00:00 Saturday in Tehran → dow 0 (شنبه), hour 0, next day
  const ts = Date.parse("2026-12-04T20:30:00Z");
  assert.deepEqual(sa.tehranParts(ts), { day: "2026-12-05", hour: 0, dow: 0 });
  assert.deepEqual(sa.tehranParts(Date.parse("2026-12-04T20:29:59Z")), { day: "2026-12-04", hour: 23, dow: 6 });
  assert.equal(sa.normPath("/Request/?utm_source=x#a"), "/request");
  assert.equal(sa.normPath("/"), "/");
  assert.equal(sa.normPath("//evil.com"), null);
  assert.equal(sa.normPath("https://x"), null);
  assert.equal(sa.refHostOf("https://nafisvam.com/plans"), null);
  assert.equal(sa.refHostOf("https://www.google.com/"), "www.google.com");
  assert.equal(sa.channelOf("www.google.com", null, null), "search");
  assert.equal(sa.channelOf("l.instagram.com", null, null), "social");
  assert.equal(sa.channelOf(null, "cpc", "google"), "paid");
  assert.equal(sa.channelOf(null, null, null), "direct");
  assert.equal(sa.deviceOf(UA_M).device, "mobile");
  assert.equal(sa.deviceOf(UA_D).device, "desktop");
  assert.equal(sa.isBotUa(UA_BOT), true);
  assert.equal(sa.canViewSiteAnalytics({ role: "admin" }), true);
  assert.equal(sa.canViewSiteAnalytics({ role: "sales_manager" }), true);
  assert.equal(sa.canViewSiteAnalytics({ role: "salesperson" }), false);
  assert.equal(sa.canViewSiteAnalytics({ role: "registrar" }), false);
  assert.equal(sa.canViewSiteAnalytics(null), false);
  ok("helpers: Tehran buckets, paths, channels, devices, roles");
}

// ---- beacon script: valid JS, first-party only, never reads inputs
{
  assert.doesNotThrow(() => new Function(BEACON_JS));
  assert.ok(!/google|yandex|clarity|hotjar|facebook\.net|yektanet|matomo/i.test(BEACON_JS), "no third-party hosts");
  assert.ok(!/\.value\b/.test(BEACON_JS), "never reads input values");
  assert.ok(BEACON_JS.length < 8000);
  ok("beacon.js parses, first-party, no input values");
}

// ---- HTTP: flag OFF falls through; ON ingests
const app = express();
routes.mountPublicSiteAnalytics(app);
app.use(express.json()); app.use(cookieParser());
app.use("/api", routes.default);
app.use((_req, res) => res.status(418).json({ error: "fell_through" }));
const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const post = (events, { origin = "https://nafisvam.com", ua = UA_M, cookie } = {}) =>
  fetch(`${base}/api/public/site-analytics/e`, { method: "POST", body: JSON.stringify(events), headers: { "content-type": "text/plain", ...(origin ? { origin } : {}), "user-agent": ua, ...(cookie ? { cookie } : {}) } });

try {
  setFlag("0");
  let r = await fetch(`${base}/api/public/site-analytics/beacon.js`);
  assert.equal(r.status, 418, "flag OFF: beacon.js falls through");
  r = await post([{ t: "pv" }]);
  assert.equal(r.status, 418, "flag OFF: ingest falls through");
  ok("flag OFF → public routes fall through (API unchanged)");

  setFlag("1");
  r = await fetch(`${base}/api/public/site-analytics/beacon.js`);
  assert.equal(r.status, 200); assert.match(r.headers.get("content-type"), /javascript/);
  const V = "vAAAAAAAAAAAAAAAAAAAAAAA", S = "sAAAAAAAAAAAAAAAAAAAAAAA", PV = "pAAAAAAAAAAAAAAAAAAAAAAA";
  r = await post([{ t: "pv", v: V, s: S, pv: PV, p: "/?utm_source=insta", ti: "نفیس وام | وام فوری", r: "https://l.instagram.com/", u: { source: "instagram", medium: "social", campaign: "azar" } }]);
  assert.equal(r.status, 204); assert.equal(r.headers.get("access-control-allow-origin"), "https://nafisvam.com");
  await post([{ t: "pv", v: V, s: S, pv: PV, p: "/" }]); // duplicate delivery
  await post([{ t: "hb", v: V, s: S, pv: PV, p: "/", d: 42000, sc: 64 }]);
  await post([{ t: "c", v: V, s: S, pv: PV, p: "/", l: "ثبت درخواست ۰۹۱۲۳۴۵۶۷۸۹", h: "/request/", k: "cta", sk: "hero", sl: "معرفی نفیس وام" }]);
  await post([{ t: "c", v: V, s: S, pv: PV, p: "/", l: "تماس", h: "tel:02191303819", k: "tel", sk: "header", sl: "سربرگ" }]);
  const PV2 = "pBBBBBBBBBBBBBBBBBBBBBBB";
  await post([{ t: "pv", v: V, s: S, pv: PV2, p: "/request" }]);
  // dropped: bot, foreign origin, no origin, junk ids, staff session
  r = await post([{ t: "pv", v: "vBOTBOTBOTBOTBOTBOT", s: "sBOTBOTBOTBOTBOTBOT", pv: "pBOTBOTBOTBOTBOTBOT", p: "/" }], { ua: UA_BOT });
  assert.equal(r.status, 204);
  r = await post([{ t: "pv", v: "vEVILEVILEVILEVIL", s: "sEVILEVILEVILEVIL", pv: "pEVILEVILEVILEVIL", p: "/" }], { origin: "https://evil.example" });
  assert.equal(r.headers.get("x-nv-drop"), "origin"); assert.equal(r.headers.get("access-control-allow-origin"), null);
  r = await post([{ t: "pv", v: "vNOORIGNOORIGNOOR", s: "sNOORIGNOORIGNOOR", pv: "pNOORIGNOORIGNOOR", p: "/" }], { origin: null });
  assert.equal(r.headers.get("x-nv-drop"), "origin");
  await post([{ t: "pv", v: "x", s: "y", pv: "z", p: "/" }]);
  const token = crypto.randomBytes(24).toString("base64url");
  const th = crypto.createHmac("sha256", process.env.SESSION_SECRET).update(token).digest("hex");
  const exp = new Date(Date.now() + 3600e3).toISOString();
  const adminId = crmDb.prepare("SELECT id FROM users WHERE role='admin' AND active=1 AND id != 29 ORDER BY id LIMIT 1").get()?.id;
  const expertId = crmDb.prepare("SELECT id FROM users WHERE role='salesperson' AND active=1 AND id != 29 ORDER BY id LIMIT 1").get()?.id;
  assert.ok(adminId && expertId, "fixture users");
  crmDb.prepare("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)").run(th, adminId, exp, new Date().toISOString());
  r = await post([{ t: "pv", v: "vSTAFFSTAFFSTAFFST", s: "sSTAFFSTAFFSTAFFST", pv: "pSTAFFSTAFFSTAFFST", p: "/" }], { cookie: `crm_session=${token}` });
  assert.equal(r.headers.get("x-nv-drop"), "staff");

  const sessions = queryRows("SELECT * FROM site_sessions");
  assert.equal(sessions.length, 1, "only the real visitor's session");
  assert.equal(sessions[0].pageviews, 2); assert.equal(sessions[0].clicks, 2);
  assert.equal(sessions[0].channel, "social"); assert.equal(sessions[0].utm_campaign, "azar"); assert.equal(sessions[0].device, "mobile");
  assert.equal(sessions[0].entry_path, "/"); assert.equal(sessions[0].exit_path, "/request");
  const pvs = queryRows("SELECT * FROM site_pageviews ORDER BY id");
  assert.equal(pvs.length, 2); assert.equal(pvs[0].duration_ms, 42000); assert.equal(pvs[0].max_scroll, 64); assert.equal(pvs[0].is_entry, 1);
  const clicks = queryRows("SELECT * FROM site_clicks ORDER BY id");
  assert.equal(clicks.length, 2); assert.equal(clicks[0].label, "ثبت درخواست •••", "long digit runs masked"); assert.equal(clicks[0].target, "/request");
  assert.equal(clicks[1].target, "tel"); assert.equal(clicks[1].kind, "tel");
  // privacy: no ip / user agent columns anywhere
  for (const t of ["site_sessions", "site_pageviews", "site_clicks"]) {
    const cols = queryRows(`PRAGMA table_info(${t})`).map((c) => c.name);
    assert.ok(!cols.some((c) => /(^|_)(ip|ua|user_agent|phone|mobile|name)$/.test(c)), `${t} has no PII column: ${cols}`);
  }
  ok("ingest: pv/hb/click stored; dup, bot, foreign/no origin, junk ids and staff session dropped; no PII columns");

  // live
  const lv = sa.liveNow();
  assert.equal(lv.visitors, 1); assert.equal(lv.pages[0].path, "/request");
  await post([{ t: "hb", v: V, s: S, pv: PV2, p: "/request", d: 1000, hidden: true }]);
  assert.equal(sa.liveNow().visitors, 0, "hidden tab leaves live");
  assert.equal(sa.liveNow(Date.now() + 3 * 60e3).visitors, 0);
  ok("live visitors: 2-minute window, hidden tab leaves");

  // report API: roles and shape
  const etok = crypto.randomBytes(24).toString("base64url");
  crmDb.prepare("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)").run(crypto.createHmac("sha256", process.env.SESSION_SECRET).update(etok).digest("hex"), expertId, exp, new Date().toISOString());
  const get = (p, tok) => fetch(`${base}/api${p}`, { headers: { cookie: `crm_session=${tok}` } });
  r = await get("/site-analytics/report", etok); assert.equal(r.status, 403, "expert cannot open the report");
  r = await get("/site-analytics/me", etok); assert.deepEqual((await r.json()).canView, false);
  r = await get("/site-analytics/me", token); assert.equal((await r.json()).canView, true);
  const today = sa.tehranParts(Date.now()).day;
  r = await get(`/site-analytics/report?from=${today}&to=${today}`, token); assert.equal(r.status, 200);
  const rep = await r.json();
  assert.equal(rep.kpis.visits, 1); assert.equal(rep.kpis.visitors, 1); assert.equal(rep.kpis.pageviews, 2); assert.equal(rep.kpis.bounceRate, 0);
  assert.equal(rep.pages.length, 2); assert.equal(rep.clickMap.path, "/"); assert.equal(rep.clickMap.elements.length, 2);
  assert.equal(rep.clickMap.sections.find((s) => s.key === "hero").label, "معرفی نفیس وام");
  assert.equal(rep.heatmap.length, 7); assert.equal(rep.heatmap[0].length, 24); assert.equal(rep.hourly.length, 24);
  assert.equal(rep.previous.to, sa.addDays(today, -1));
  r = await get(`/site-analytics/report?from=2026-12-07&to=2026-12-01`, token); assert.equal(r.status, 400);
  r = await get(`/site-analytics/report?from=2024-01-01&to=2026-12-01`, token); assert.equal(r.status, 400);
  setFlag("0");
  r = await get(`/site-analytics/report`, token); assert.equal(r.status, 404, "flag OFF → report 404");
  r = await get("/site-analytics/me", token); assert.equal((await r.json()).enabled, false);
  setFlag("1");
  ok("report: admin/sales manager only, KPIs, click map, sections, range validation, flag OFF 404");

  // peak concurrent: three overlapping sessions on one day
  const d0 = Date.parse("2026-11-20T10:00:00Z");
  for (let i = 0; i < 3; i++) {
    crmDb.prepare(`INSERT INTO site_sessions (session, visitor, started_ts, last_ts, day, hour, dow, entry_path, exit_path, pageviews, clicks, channel, device, source)
      VALUES (?,?,?,?,?,?,?,?,?,1,0,'direct','desktop','beacon')`).run(`peak${i}xxxxxxxx`, `vis${i}xxxxxxxx`, d0 + i * 60e3, d0 + i * 60e3 + 5 * 60e3, "2026-11-20", 13, 5, "/", "/");
  }
  const rp = sa.siteAnalyticsReport("2026-11-20", "2026-11-20", null);
  assert.equal(rp.peak.value, 3);
  ok("peak concurrent visitors from session overlap");

  // nginx backfill
  const lines = [
    `5.6.7.8 - - [01/Dec/2026:18:00:00 +0000] "GET / HTTP/2.0" 200 17734 "https://www.google.com/" "${UA_M}"`,
    `5.6.7.8 - - [01/Dec/2026:18:02:00 +0000] "GET /plans/ HTTP/2.0" 200 9000 "https://nafisvam.com/" "${UA_M}"`,
    `5.6.7.8 - - [01/Dec/2026:19:30:00 +0000] "GET /request/?utm_source=sms&utm_medium=sms HTTP/2.0" 200 9000 "-" "${UA_M}"`,
    `9.9.9.9 - - [01/Dec/2026:18:00:00 +0000] "GET / HTTP/2.0" 200 615 "-" "${UA_D}"`, // CRM shell (small body)
    `9.9.9.9 - - [01/Dec/2026:18:00:01 +0000] "GET /api/customers HTTP/2.0" 200 615 "-" "${UA_D}"`, // staff marker
    `9.9.9.9 - - [01/Dec/2026:18:00:05 +0000] "GET /vam-fori/ HTTP/2.0" 200 9000 "-" "${UA_D}"`, // staff on the site
    `1.1.1.1 - - [01/Dec/2026:18:00:05 +0000] "GET /vam-fori/ HTTP/2.0" 200 9000 "-" "${UA_BOT}"`,
    `1.2.3.4 - - [01/Dec/2026:18:00:05 +0000] "GET /customers HTTP/2.0" 200 9000 "-" "${UA_D}"`,
    `1.2.3.4 - - [01/Dec/2026:18:00:05 +0000] "GET /_astro/x.css HTTP/2.0" 200 9000 "-" "${UA_D}"`,
  ];
  const staff = new Set(lines.map(sa.staffIpOf).filter(Boolean));
  assert.deepEqual([...staff], ["9.9.9.9"]);
  const hits = lines.map((l) => sa.parseLogLine(l, process.env.SESSION_SECRET)).filter(Boolean);
  assert.equal(hits.length, 4, "3 visitor hits + 1 staff site hit");
  const bf = sa.backfillHits(hits, "access.log.test", staff);
  assert.equal(bf.pageviews, 3); assert.equal(bf.sessions, 2, "30-minute idle splits the visit");
  const again = sa.backfillHits(lines.map((l) => sa.parseLogLine(l, process.env.SESSION_SECRET)).filter(Boolean), "again", staff);
  assert.equal(again.pageviews, 0, "idempotent");
  const ns = queryRows("SELECT * FROM site_sessions WHERE source='nginx' ORDER BY started_ts");
  assert.equal(ns[0].channel, "search"); assert.equal(ns[1].channel, "sms"); assert.equal(ns[0].day, "2026-12-01"); assert.equal(ns[0].hour, 21);
  assert.ok(ns.every((s) => !s.visitor.includes("5.6.7.8")));
  // a day with beacon data is never backfilled
  const todayHits = [sa.parseLogLine(`5.6.7.8 - - [${new Date().toUTCString().replace(/^\w+, (\d+) (\w+) (\d+) (\S+).*$/, "$1/$2/$3:$4")} +0000] "GET /faq HTTP/2.0" 200 9000 "-" "${UA_M}"`, "s")].filter(Boolean);
  if (todayHits.length && sa.tehranParts(todayHits[0].ts).day === today) assert.equal(sa.backfillHits(todayHits, "today").pageviews, 0);
  const rb = sa.siteAnalyticsReport("2026-12-01", "2026-12-01", null);
  assert.equal(rb.kpis.visits, 2); assert.equal(rb.kpis.bounceRate, null, "no bounce/time from log-only data"); assert.equal(rb.dataSources.nginxVisits, 2);
  ok("nginx backfill: site paths only, CRM shell/staff/bots/assets dropped, sessions, idempotent, no raw IP");
} finally {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`t1042 site analytics: ${pass} checks passed`);
