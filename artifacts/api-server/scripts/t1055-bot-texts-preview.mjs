// t1055u: compute the customer Bale bot's documents-step reply text for the synthetic preview customer on the scratch copy (no send).
// Usage: CRM_DATABASE_PATH=<scratch> node scripts/t1055-bot-texts-preview.mjs <customerId> <planId>
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.env.CRM_DATABASE_PATH);
const cid = Number(process.argv[2]), plan = Number(process.argv[3]);
const on = (k) => db.prepare("SELECT value FROM call_queue_settings WHERE key=?").get(k)?.value === "1";
const types = new Map(db.prepare("SELECT key,name_fa,kind FROM document_catalog").all().map((t) => [t.key, t]));
const reqs = db.prepare("SELECT doc_key FROM loan_plan_document_requirements WHERE plan_id=? AND party='borrower' AND required=1 ORDER BY sort_order,id").all(plan);
const returns = new Map(db.prepare("SELECT doc_key,reason FROM customer_document_returns WHERE customer_id=? AND party='borrower' AND resolved_at IS NULL").all(cid).map((r) => [r.doc_key, r.reason]));
const hasFile = (k) => {
  const q = (sql) => { try { return !!db.prepare(sql).get(cid, k); } catch { return false; } };
  return q("SELECT 1 FROM customer_identity_documents WHERE customer_id=? AND document_type=? AND is_latest=1") || q("SELECT 1 FROM customer_catalog_documents WHERE customer_id=? AND doc_key=? AND is_latest=1")
    || q("SELECT 1 FROM customer_profile_documents WHERE customer_id=? AND document_type=? AND is_latest=1 AND approved_at IS NOT NULL");
};
const list = reqs.map((r) => types.get(r.doc_key)).filter((t) => t && t.kind !== "typed").map((t) => ({ name: t.name_fa, onFile: hasFile(t.key) && !returns.has(t.key), ret: returns.has(t.key), reason: returns.get(t.key) ?? null }));
const fromFile = list.filter((d) => d.onFile).map((d) => d.name);
const missing = list.filter((d) => !d.onFile);
let text;
const STEPS_ = ["", "احراز هویت", "اعتبارسنجی", "انتخاب طرح", "مدارک", "بازبینی و تأیید", "ثبت پرونده", "قرارداد"];
const step = (n) => `مرحله ${"۰۱۲۳۴۵۶۷۸۹"[n]} از ۷ — ${STEPS_[n]}`;
if (!missing.length) text = `${step(5)}\n` + (fromFile.length ? `همه‌ی مدارک لازم (${fromFile.join("، ")}) از قبل در پرونده‌ی شما ثبت شده است؛ لازم نیست دوباره بفرستید.\n` : "") + "لطفاً موارد زیر را بررسی و تأیید کنید.";
else {
  const ret = missing.find((d) => d.ret);
  const ask = ret ? `کارشناس «${ret.name}» را برای اصلاح برگرداند${ret.reason ? ` (دلیل: ${ret.reason})` : ""}. لطفاً نسخه‌ی درست را همین‌جا بفرستید.` : `مدارک را یکی‌یکی و به همین ترتیب بفرستید. الان نوبت «${missing[0].name}» است.`;
  text = `${step(4)}\n` + ask + (fromFile.length ? `\n${fromFile.join("، ")} از قبل در پرونده‌ی شما ثبت شده است؛ لازم نیست دوباره بفرستید.` : "");
}
console.log(JSON.stringify({ flagOn: on("flag.bale_doc_tagging_v1"), list, text }, null, 1));
