/**
 * t1042 operator CLI: backfill site pageviews from nginx access logs (combined format, .gz ok).
 *   CRM_DATABASE_PATH=<db> node dist/site-analytics-backfill-cli.mjs [--apply] <access.log> [access.log.2.gz ...]
 * Default = dry run (parse + count only, nothing written). Only site page paths are counted (the shared log has no $host;
 * "/" counts only when the body is the site homepage size). Bots, non-200 and IPs that made authenticated CRM API calls in
 * the same files (staff) are dropped. Days that already have beacon data are skipped. Stores no IP and no user agent:
 * the visitor id is a daily-rotating HMAC of ip+ua. --apply on the live DB also needs SITE_ANALYTICS_BACKFILL_LIVE_OK=1.
 */
import { createReadStream, existsSync, realpathSync } from "node:fs";
import { createGunzip } from "node:zlib";
import { createInterface } from "node:readline";

const argv = process.argv.slice(2);
const apply = argv.includes("--apply");
const files = argv.filter((a) => !a.startsWith("--"));
const dbPath = process.env.CRM_DATABASE_PATH;
if (!dbPath || !files.length || files.some((f) => !existsSync(f))) {
  console.error("usage: CRM_DATABASE_PATH=<db> site-analytics-backfill-cli [--apply] <access.log> [...]"); process.exit(2);
}
const real = realpathSync(dbPath);
if (apply && (real.startsWith("/var/lib/nafisvam") || real.startsWith("/opt/nafisvam")) && process.env.SITE_ANALYTICS_BACKFILL_LIVE_OK !== "1") {
  console.error("site_analytics_backfill_live_refused: set SITE_ANALYTICS_BACKFILL_LIVE_OK=1 only with Mohammad's approval"); process.exit(3);
}
const { parseLogLine, staffIpOf, backfillHits } = await import("./lib/site-analytics");
type Hit = NonNullable<ReturnType<typeof parseLogLine>>;
const secret = process.env.SESSION_SECRET ?? "";
const hits: Hit[] = [];
const staff = new Set<string>();
let lines = 0;
for (const f of files) {
  const stream = f.endsWith(".gz") ? createReadStream(f).pipe(createGunzip()) : createReadStream(f);
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
    lines++;
    const s = staffIpOf(line); if (s) staff.add(s);
    const h = parseLogLine(line, secret); if (h) hits.push(h);
  }
}
const kept = hits.filter((h) => !staff.has(h.ip));
const days = [...new Set(kept.map((h) => new Date(h.ts + 210 * 60000).toISOString().slice(0, 10)))].sort();
console.log(JSON.stringify({ lines, siteHits: hits.length, staffIps: staff.size, kept: kept.length, from: days[0] ?? null, to: days.at(-1) ?? null, days: days.length, apply }));
if (apply) console.log(JSON.stringify(backfillHits(kept, files.map((f) => f.split("/").pop()).join(","), staff)));
