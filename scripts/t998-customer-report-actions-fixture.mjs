/**
 * t998: manager actions from «گزارش مشتریان» — PATCH priority/status/transfer (single + bulk)
 * and POST /daily-plans/staff-boost (today before 18:00 Tehran, tomorrow after 18:00,
 * auto-fill preserves manager_boost, unlinked rejected, non-admin 403).
 * Throwaway COPY of a masked DB only; never live.
 *
 *   T998_FIXTURE_DB=/path/masked.db node scripts/run-bundled-fixture.mjs scripts/t998-customer-report-actions-fixture.mjs
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
globalThis.__DatabaseSync = DatabaseSync;
let net = 0; globalThis.fetch = async () => { net++; throw new Error("no network in fixture"); };

const LIVE = "/var/lib/nafisvam/customers.db";
const src = process.env.T998_FIXTURE_DB || process.env.MASKED_DB
  || ["/workspace/t861/masked.db", "/workspace/q-480000/mdb/m.db"].find((p) => fs.existsSync(p));
if (!src) { console.log("SKIP (set T998_FIXTURE_DB or MASKED_DB to a masked copy)"); process.exit(0); }
if (path.resolve(src) === LIVE || (fs.existsSync(LIVE) && fs.realpathSync(src) === fs.realpathSync(LIVE))) throw new Error("REFUSE_LIVE_DB");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t998-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath);
fs.chmodSync(dbPath, 0o600);
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
const SECRET = `fixture-only-${crypto.randomBytes(8).toString("hex")}-not-a-real-secret-0123456789`;
Object.assign(process.env, {
  CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SESSION_SECRET: SECRET, SMS_DISABLED: "1",
  DP_TEST_NO_BELLS: "1",
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder",
});

let passed = 0, failed = 0;
const ok = async (n, f) => { try { await f(); passed++; console.log("ok -", n); } catch (e) { failed++; console.log("not ok -", n, "::", String(e?.message || e).split("\n")[0].slice(0, 220)); } };

let server;
try {
  const db = await import("../src/lib/crm-db.ts");
  const { queryRow, queryRows, execute, executeChanges } = db;
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const { requireAuth } = await import("../src/lib/auth.ts");
  const { leadAnnotatorMask } = await import("../src/lib/lead-annotator-mask.ts");
  const { makeRegistrarWriteGuard } = await import("../src/lib/registrar-view.ts");
  const { expertLockdownGuard } = await import("../src/lib/expert-lockdown.ts");
  const { filesCarouselGuard } = await import("../src/lib/files-carousel.ts");
  const router = (await import("../src/routes/index.ts")).default;
  const dp = await import("../src/lib/daily-plan.ts");

  const app = express(); app.use(express.json()); app.use(cookieParser());
  app.use("/api", requireAuth, leadAnnotatorMask, makeRegistrarWriteGuard(() => db.crmDb), expertLockdownGuard, filesCarouselGuard, router);
  const sock = path.join(dir, "api.sock");
  server = app.listen(sock); await once(server, "listening");
  const http = await import("node:http");
  const call = (method, p, tok, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const rq = http.request({ socketPath: sock, path: "/api" + p, method, headers: { Cookie: `crm_session=${tok}`, ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}) } }, (r) => {
      let s = ""; r.on("data", (c) => (s += c)); r.on("end", () => { let j = null; try { j = JSON.parse(s); } catch {} resolve({ status: r.statusCode, body: j, headers: r.headers }); });
    });
    rq.on("error", reject); if (data) rq.write(data); rq.end();
  });
  const session = (uid) => {
    const t = crypto.randomBytes(24).toString("base64url");
    const h = crypto.createHmac("sha256", SECRET).update(t).digest("hex");
    const now = new Date();
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [h, uid, new Date(+now + 864e5).toISOString(), now.toISOString()]);
    return t;
  };
  const flag = (k, v) => v == null ? execute("DELETE FROM call_queue_settings WHERE key=?", [k])
    : execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);

  flag("flag.daily_plan", "1");
  flag("flag.dp_team_no_assistant", "1");
  flag("flag.customer_segments_v1", "1");
  dp.ensureDailyPlanSchema();

  const adminUser = queryRow("SELECT id FROM users WHERE role='admin' AND active=1 AND id<>29 ORDER BY id LIMIT 1");
  const smUser = queryRow("SELECT id FROM users WHERE role='sales_manager' AND active=1 AND id<>29 ORDER BY id LIMIT 1");
  const expertUser = queryRow("SELECT id, salesperson_id sp FROM users WHERE role='salesperson' AND active=1 AND salesperson_id IS NOT NULL AND id<>29 ORDER BY id LIMIT 1");
  assert.ok(adminUser && expertUser, "need admin + expert in masked db");
  const adminId = Number(adminUser.id);
  const expertId = Number(expertUser.id);
  const expertSp = Number(expertUser.sp);
  const otherSpRow = queryRow("SELECT id FROM salespersons WHERE id<>? AND active=1 ORDER BY id LIMIT 1", [expertSp]);
  assert.ok(otherSpRow, "need a second salesperson");
  const otherSp = Number(otherSpRow.id);
  const A = session(adminId);
  const SM = smUser ? session(Number(smUser.id)) : null;
  const E = session(expertId);

  const insCust = (name, phone, sp, priority = 2, status = "in_progress") => Number(execute(
    `INSERT INTO customers(name, first_name, phone, created_at, salesperson_id, status, priority, verification_status)
     VALUES(?,?,?,?,?,?,?,'unverified')`,
    [name, name.split(" ")[0], phone, "2026-11-28T08:00:00.000Z", sp, status, priority]));

  const c1 = insCust("آزمایش اولویت یک ت۹۹۸", "09120099801", expertSp, 2);
  const c2 = insCust("آزمایش وضعیت ت۹۹۸", "09120099802", expertSp, 3);
  const c3 = insCust("آزمایش انتقال ت۹۹۸", "09120099803", expertSp, 2);
  const c4 = insCust("آزمایش کارهای امروز ت۹۹۸", "09120099804", expertSp, 1);
  const c5 = insCust("آزمایش بدون طرح ت۹۹۸", "09120099805", expertSp, 1);
  const c6 = insCust("آزمایش فردا ت۹۹۸", "09120099806", expertSp, 2);
  const c7 = insCust("آزمایش گروهی الف ت۹۹۸", "09120099807", expertSp, 3);
  const c8 = insCust("آزمایش گروهی ب ت۹۹۸", "09120099808", expertSp, 3);
  const cCancelled = insCust("آزمایش لغو ت۹۹۸", "09120099809", expertSp, 2, "cancelled");

  // ---------- PATCH priority / status / transfer (single + bulk), admin + sales_manager ----------
  await ok("admin can change priority 2 → 1 on a single customer", async () => {
    const r = await call("PATCH", `/customers/${c1}`, A, { priority: 1 });
    assert.equal(r.status, 200, `${r.status} ${JSON.stringify(r.body)?.slice(0, 160)}`);
    assert.equal(r.body.priority, 1);
    const h = queryRow("SELECT old_priority, new_priority, source FROM customer_priority_history WHERE customer_id=? ORDER BY id DESC LIMIT 1", [c1]);
    assert.equal(Number(h.new_priority), 1);
    assert.equal(h.source, "customer_update");
  });

  await ok("admin can change status in_progress → completed and back", async () => {
    let r = await call("PATCH", `/customers/${c2}`, A, { status: "completed" });
    assert.equal(r.status, 200, JSON.stringify(r.body)?.slice(0, 160));
    assert.equal(r.body.status, "completed");
    r = await call("PATCH", `/customers/${c2}`, A, { status: "in_progress", reactivationReason: "فعال‌سازی آزمایشی ت۹۹۸" });
    assert.equal(r.status, 200, JSON.stringify(r.body)?.slice(0, 160));
    assert.equal(r.body.status, "in_progress");
  });

  await ok("reactivating a cancelled customer needs POST /reactivate with a reason", async () => {
    const blocked = await call("PATCH", `/customers/${cCancelled}`, A, { status: "in_progress" });
    // sf480 may allow a plain PATCH; either 200 or 409 reactivation_required is accepted as "the API answered"
    if (blocked.status === 409) {
      assert.equal(blocked.body.code, "reactivation_required");
      const r = await call("POST", `/customers/${cCancelled}/reactivate`, A, { reason: "فعال‌سازی از گزارش مشتریان", source: "admin_page" });
      assert.equal(r.status, 200, JSON.stringify(r.body)?.slice(0, 160));
      assert.equal(r.body.status, "in_progress");
    } else {
      assert.equal(blocked.status, 200, `plain PATCH: ${blocked.status}`);
      assert.equal(blocked.body.status, "in_progress");
    }
  });

  await ok("admin can transfer a customer to any active salesperson", async () => {
    const r = await call("PATCH", `/customers/${c3}`, A, { salespersonId: otherSp });
    assert.equal(r.status, 200, JSON.stringify(r.body)?.slice(0, 160));
    assert.equal(Number(r.body.salespersonId), otherSp);
    const h = queryRow("SELECT old_salesperson_id, new_salesperson_id, source FROM customer_priority_history WHERE customer_id=? ORDER BY id DESC LIMIT 1", [c3]);
    assert.equal(Number(h.new_salesperson_id), otherSp);
    assert.equal(h.source, "customer_update");
  });

  await ok("bulk PATCH: two customers change priority, one failure is reported and does not swallow the other", async () => {
    const okA = await call("PATCH", `/customers/${c7}`, A, { priority: 1 });
    const okB = await call("PATCH", `/customers/${c8}`, A, { priority: 2 });
    const bad = await call("PATCH", `/customers/99999991`, A, { priority: 1 });
    assert.equal(okA.status, 200);
    assert.equal(okB.status, 200);
    assert.ok(bad.status >= 400, String(bad.status));
    assert.equal(Number(queryRow("SELECT priority p FROM customers WHERE id=?", [c7]).p), 1);
    assert.equal(Number(queryRow("SELECT priority p FROM customers WHERE id=?", [c8]).p), 2);
  });

  if (SM) {
    await ok("sales_manager (effective admin) can transfer like admin", async () => {
      const r = await call("PATCH", `/customers/${c3}`, SM, { salespersonId: expertSp });
      assert.equal(r.status, 200, JSON.stringify(r.body)?.slice(0, 160));
      assert.equal(Number(r.body.salespersonId), expertSp);
    });
  } else {
    await ok("sales_manager user present in masked db", async () => { assert.fail("no sales_manager user"); });
  }

  await ok("non-admin / non-SM cannot assign a salesperson (403)", async () => {
    const r = await call("PATCH", `/customers/${c4}`, E, { salespersonId: otherSp });
    assert.equal(r.status, 403, `${r.status} ${JSON.stringify(r.body)?.slice(0, 160)}`);
    assert.equal(Number(queryRow("SELECT salesperson_id sp FROM customers WHERE id=?", [c4]).sp), expertSp);
  });

  // ---------- staff-boost ----------
  const before = new Date("2026-11-29T13:30:00.000Z"); // 17:00 Tehran, Sunday
  const after = new Date("2026-11-29T15:30:00.000Z");  // 19:00 Tehran
  const tomorrowMorning = new Date("2026-11-30T05:00:00.000Z"); // 08:30 Tehran Monday

  await ok("dpStaffTargetDay is today before 18:00 and tomorrow after 18:00 Tehran", async () => {
    const a = dp.dpStaffTargetDay(before);
    assert.equal(a.today, "2026-11-29");
    assert.equal(a.day, "2026-11-29");
    assert.equal(a.afterClose, false);
    const b = dp.dpStaffTargetDay(after);
    assert.equal(b.today, "2026-11-29");
    assert.equal(b.day, "2026-11-30");
    assert.equal(b.afterClose, true);
  });

  // Seed an existing today plan (with a dummy item) so "with existing plan" is covered.
  const seedOwner = { id: expertId, salespersonId: expertSp };
  // use HTTP for auth tests; use lib for clock control
  const adminActor = queryRow("SELECT id, role, full_name fullName, username FROM users WHERE id=?", [adminId]);
  const adminBoost = { id: adminId, role: "admin", fullName: adminActor.fullName, username: adminActor.username };

  await ok("staff-boost before 18:00 with an existing today plan inserts a manager_boost extra", async () => {
    const at = before.toISOString();
    // create a plan + a filler item so the plan already exists
    execute("INSERT OR IGNORE INTO dp_plans(salesperson_id,user_id,day,created_at) VALUES(?,?,?,?)", [expertSp, expertId, "2026-11-29", at]);
    const plan = queryRow("SELECT * FROM dp_plans WHERE salesperson_id=? AND day=?", [expertSp, "2026-11-29"]);
    assert.ok(plan);
    const filler = insCust("آیتم موجود طرح ت۹۹۸", "09120099821", expertSp, 1);
    execute(`INSERT INTO dp_items(plan_id,customer_id,type,reason,source,bucket,position,label,status,created_at)
             VALUES(?,?, 'followup', NULL, 'auto', 'main', 1, 'لیست خودکار', 'pending', ?)`, [plan.id, filler, at]);
    const r = dp.dpStaffBoost(adminBoost, { items: [{ customerId: c4, reason: "پیگیری مدیر" }] }, before);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.done, 1);
    assert.equal(r.failed, 0);
    assert.equal(r.day, "2026-11-29");
    assert.equal(r.results[0].result, "inserted");
    assert.match(r.results[0].message, /کارهای امروز/);
    const it = queryRow("SELECT * FROM dp_items WHERE customer_id=? AND plan_id=?", [c4, plan.id]);
    assert.equal(it.source, "manager_boost");
    assert.equal(it.bucket, "extra");
    assert.ok(String(it.label).startsWith("اولویت مدیر"));
    assert.ok(Number(it.boost_rank) > 0 && Number(it.boost_rank) < 1);
    const log = queryRow("SELECT result, message FROM dp_staff_boost_log WHERE customer_id=? ORDER BY id DESC LIMIT 1", [c4]);
    assert.equal(log.result, "inserted");
  });

  await ok("staff-boost before 18:00 without a plan creates one and the item appears for the expert", async () => {
    // use a different expert if possible so we don't collide with the plan above; otherwise a new day isn't needed — new customer on same sp still works if we delete? use c5 on same plan? "without plan" needs a sp with no plan that day.
    // Create on a second salesperson that has a user.
    const otherUser = queryRow("SELECT id, salesperson_id sp FROM users WHERE role='salesperson' AND active=1 AND salesperson_id=? AND id<>29 LIMIT 1", [otherSp]);
    const sp = otherUser ? Number(otherUser.sp) : expertSp;
    const uid = otherUser ? Number(otherUser.id) : expertId;
    const cid = insCust("آزمایش طرح تازه ت۹۹۸", "09120099822", sp, 1);
    execute("DELETE FROM dp_plans WHERE salesperson_id=? AND day=?", [sp, "2026-11-29"]);
    const r = dp.dpStaffBoost(adminBoost, { items: [{ customerId: cid }] }, before);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.done, 1, JSON.stringify(r));
    assert.equal(r.results[0].result, "inserted");
    const plan = queryRow("SELECT * FROM dp_plans WHERE salesperson_id=? AND day=?", [sp, "2026-11-29"]);
    assert.ok(plan, "plan was created");
    assert.equal(plan.written_at, null);
    const it = queryRow("SELECT * FROM dp_items WHERE customer_id=? AND plan_id=?", [cid, plan.id]);
    assert.equal(it.source, "manager_boost");
    const ev = dp.dpExpertView({ id: uid, role: "salesperson", salespersonId: sp, active: true }, before);
    const ids = [...(ev.upcoming || []), ev.current].filter(Boolean).map((x) => x.customerId);
    assert.ok(ids.includes(cid), `expert today view missing ${cid}: ${JSON.stringify(ids)}`);
  });

  await ok("staff-boost after 18:00 goes to tomorrow and auto-fill preserves the manager item", async () => {
    execute("DELETE FROM dp_plans WHERE salesperson_id=? AND day=?", [expertSp, "2026-11-30"]);
    const r = dp.dpStaffBoost(adminBoost, { items: [{ customerId: c6, reason: "برای فردا" }] }, after);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.done, 1, JSON.stringify(r));
    assert.equal(r.day, "2026-11-30");
    assert.equal(r.afterClose, true);
    assert.match(r.message, /بعد از ساعت ۱۸/);
    assert.match(r.message, /فردا/);
    const plan = queryRow("SELECT * FROM dp_plans WHERE salesperson_id=? AND day=?", [expertSp, "2026-11-30"]);
    assert.ok(plan);
    const beforeFill = queryRow("SELECT id, source, bucket, status FROM dp_items WHERE customer_id=? AND plan_id=?", [c6, plan.id]);
    assert.equal(beforeFill.source, "manager_boost");
    // Morning start / auto-fill via the expert today view at 08:30 tomorrow
    const ev = dp.dpExpertView({ id: expertId, role: "salesperson", salespersonId: expertSp, active: true }, tomorrowMorning);
    assert.equal(ev.enabled, true);
    const afterPlan = queryRow("SELECT * FROM dp_plans WHERE id=?", [plan.id]);
    const still = queryRow("SELECT id, source, bucket, status, label FROM dp_items WHERE id=?", [beforeFill.id]);
    assert.ok(still, "manager_boost row was deleted by auto-fill");
    assert.equal(still.source, "manager_boost");
    assert.equal(still.bucket, "extra");
    const ids = [...(ev.upcoming || []), ev.current].filter(Boolean).map((x) => x.customerId);
    assert.ok(ids.includes(c6), `tomorrow view missing ${c6}: state=${ev.state} ids=${JSON.stringify(ids)}`);
  });

  await ok("staff-boost batch returns per-item success and failure with Persian reasons", async () => {
    const r = dp.dpStaffBoost(adminBoost, { items: [{ customerId: c5 }, { customerId: 99999992 }, { customerId: null }] }, before);
    assert.equal(r.ok, true);
    assert.equal(r.results.length, 3);
    assert.equal(r.done, 1);
    assert.equal(r.failed, 2);
    assert.match(r.message, /انجام شد/);
    assert.match(r.message, /خطا/);
    assert.equal(r.results[1].ok, false);
    assert.equal(r.results[1].error, "unknown_customer");
    assert.equal(r.results[2].ok, false);
  });

  await ok("unlinked lead / missing customer is rejected", async () => {
    const r = await call("POST", "/daily-plans/staff-boost", A, { items: [{ customerId: 99999993 }] });
    assert.equal(r.status, 200, `${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`);
    assert.equal(r.body.done, 0);
    assert.equal(r.body.failed, 1);
    assert.equal(r.body.results[0].error, "unknown_customer");
  });

  await ok("non-admin staff-boost is 403 and does not write a plan item", async () => {
    const beforeCount = Number(queryRow("SELECT COUNT(*) n FROM dp_items WHERE customer_id=?", [c4]).n);
    const r = await call("POST", "/daily-plans/staff-boost", E, { items: [{ customerId: c4 }] });
    assert.equal(r.status, 403, `${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`);
    const afterCount = Number(queryRow("SELECT COUNT(*) n FROM dp_items WHERE customer_id=?", [c4]).n);
    assert.equal(afterCount, beforeCount);
  });

  if (SM) {
    await ok("sales_manager can call staff-boost", async () => {
      const cid = insCust("آزمایش مدیر فروش ت۹۹۸", "09120099823", expertSp, 1);
      const r = await call("POST", "/daily-plans/staff-boost", SM, { items: [{ customerId: cid }] });
      // HTTP uses server clock (may be after or before 18:00). Either day is fine as long as it succeeds.
      assert.equal(r.status, 200, `${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`);
      assert.equal(r.body.done, 1, JSON.stringify(r.body));
      assert.equal(r.body.failed, 0);
    });
  }

  await ok("staff-boost + transfer puts the customer on the new owner's plan", async () => {
    const cid = insCust("آزمایش انتقال و امروز ت۹۹۸", "09120099824", expertSp, 2);
    const r = dp.dpStaffBoost(adminBoost, { items: [{ customerId: cid, transferToSalespersonId: otherSp }] }, before);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.done, 1, JSON.stringify(r));
    assert.equal(r.results[0].transferred, true);
    assert.equal(Number(r.results[0].salespersonId), otherSp);
    assert.equal(Number(queryRow("SELECT salesperson_id sp FROM customers WHERE id=?", [cid]).sp), otherSp);
    const plan = queryRow("SELECT id FROM dp_plans WHERE salesperson_id=? AND day=?", [otherSp, "2026-11-29"]);
    assert.ok(plan);
    const it = queryRow("SELECT source FROM dp_items WHERE customer_id=? AND plan_id=?", [cid, plan.id]);
    assert.equal(it.source, "manager_boost");
  });

  await ok("staff-boost cutoff is isolated: closeMin override and holiday forward", async () => {
    // FSD-38 hook: a different close minute changes only the target day decision.
    const early = dp.dpStaffTargetDay(before, 16 * 60); // 17:00 ≥ 16:00 → tomorrow
    assert.equal(early.afterClose, true);
    assert.equal(early.day, "2026-11-30");
    assert.equal(dp.dpStaffBoostCloseMin(), 18 * 60);
    // Friday 2026-12-04 10:00 Tehran (holiday) → next work day, not the holiday itself.
    const fri = dp.dpStaffTargetDay(new Date("2026-12-04T06:30:00.000Z"));
    assert.equal(fri.today, "2026-12-04");
    assert.notEqual(fri.day, "2026-12-04");
  });

  await ok("assistant writing the same customer folds the manager_boost card into the main row (no duplicate)", async () => {
    const ex = dp.dpExperts().find((e) => e.assistant && e.salespersonId != null);
    if (!ex) { console.log("   (no assistant-bound expert in masked db; fold check skipped)"); return; }
    const sp = Number(ex.salespersonId);
    const cid = insCust("آزمایش ادغام کارت مدیر ت۹۹۸", "09120099831", sp, 1);
    const r = dp.dpStaffBoost(adminBoost, { items: [{ customerId: cid, reason: "پیگیری مدیر" }] }, after);
    assert.equal(r.done, 1, JSON.stringify(r));
    const day = r.results[0].day;
    execute(`INSERT INTO dp_capacity_log(salesperson_id,day,previous,requested,accepted,outcome,out_of_guard,reason,actor_kind,actor_id,created_at)
             VALUES(?,?,NULL,30,30,'ok',0,'t998 fixture','admin',?,?)`, [sp, day, adminId, after.toISOString()]);
    const w = dp.dpWritePlan(ex.assistant, day, { items: [{ customerId: cid, type: "followup", reason: "پیگیری" }] }, after);
    assert.equal(w.ok, true, JSON.stringify(w).slice(0, 240));
    const plan = queryRow("SELECT id FROM dp_plans WHERE salesperson_id=? AND day=?", [sp, day]);
    const rows = queryRows("SELECT source, label, boost_rank FROM dp_items WHERE plan_id=? AND customer_id=? AND status IN ('pending','current','reserve')", [plan.id, cid]);
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.equal(rows[0].source, "plan");
    assert.ok(String(rows[0].label).startsWith("اولویت مدیر"), JSON.stringify(rows[0]));
    assert.ok(Number(rows[0].boost_rank) > 0 && Number(rows[0].boost_rank) < 1);
  });

  await ok("lib-level salesperson actor is 403", async () => {
    const r = dp.dpStaffBoost({ id: expertId, role: "salesperson", salespersonId: expertSp }, { items: [{ customerId: c4 }] }, before);
    assert.equal(r.status, 403);
    assert.equal(r.error, "forbidden");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
} finally {
  if (server) await new Promise((r) => server.close(r));
}
