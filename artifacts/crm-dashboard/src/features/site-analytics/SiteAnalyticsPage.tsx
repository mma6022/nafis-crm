/** t1042 «آمار بازدید سایت» — nafisvam.com visits for admin + «مدیر فروش». flag.site_analytics_v1 off → «فعال نیست». */
import { useEffect, useMemo, useState } from "react";
import { PersianDatePicker } from "@/components/PersianDatePicker";
import { formatJalaliValue, gregorianToJalaliValue, jalaliValueToGregorian, tehranPersianParts } from "@/lib/jalali";
import { useSiteAnalyticsLive, useSiteAnalyticsMe, useSiteAnalyticsReport, type SaKpis, type SaReport } from "./api";
import "./site-analytics.css";

const FA = "۰۱۲۳۴۵۶۷۸۹";
const fd = (s: string | number) => String(s).replace(/\d/g, (d) => FA[Number(d)]);
/** CRM faNum: Persian digits + «٬» (U+066C) thousands separator. */
const faNum = (n: number | null | undefined, frac = 0) => {
  if (n == null || Number.isNaN(n)) return "—";
  const [i, f] = Math.abs(n).toFixed(frac).split(".");
  return (n < 0 ? "\u2212" : "") + fd(i.replace(/\B(?=(\d{3})+(?!\d))/g, "٬") + (f && Number(f) ? "٫" + f : ""));
};
const pct = (n: number | null | undefined) => (n == null ? "—" : `${faNum(n, 1)}٪`);
function dur(sec: number | null | undefined, long = false): string {
  if (sec == null) return "—";
  const m = Math.floor(sec / 60), s = Math.round(sec % 60);
  if (!long) return fd(`${m}:${String(s).padStart(2, "0")}`);
  if (!m) return `${faNum(s)} ثانیه`;
  return s ? `${faNum(m)} دقیقه و ${faNum(s)} ثانیه` : `${faNum(m)} دقیقه`;
}
const MONTHS = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];
const WEEKDAYS = ["شنبه", "یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه"];
function jDay(g: string, withYear = false): string {
  const j = gregorianToJalaliValue(g); if (!j) return g;
  const [y, m, d] = j.split("/").map(Number);
  return `${fd(d)} ${MONTHS[m - 1]}${withYear ? ` ${fd(y)}` : ""}`;
}
function tehranToday(): string {
  const p = tehranPersianParts(new Date());
  return jalaliValueToGregorian(formatJalaliValue(p.year, p.month, p.day)) ?? new Date().toISOString().slice(0, 10);
}
const addDays = (g: string, n: number) => new Date(Date.parse(`${g}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
function tehranTime(ts: number): string {
  const d = new Date(ts + 210 * 60000);
  return fd(`${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`);
}

const PAGE_NAMES: Record<string, string> = {
  "/": "صفحه اصلی", "/request": "ثبت درخواست وام", "/plans": "طرح‌های وام", "/calculator": "محاسبه‌گر قسط", "/blog": "وبلاگ",
  "/faq": "پرسش‌های متداول", "/contact": "تماس با ما", "/about": "درباره ما", "/about-us": "درباره ما", "/links": "لینک‌ها",
  "/how-it-works": "مراحل دریافت وام", "/services": "خدمات", "/kharid-aghsati": "خرید اقساطی", "/privacy": "حریم خصوصی", "/terms": "قوانین",
};
function pageName(path: string, title: string | null): string {
  if (PAGE_NAMES[path]) return PAGE_NAMES[path];
  const t = (title || "").split(/\s[|–-]\s/)[0]?.trim();
  return t || path;
}
const CHANNELS: Record<string, string> = {
  direct: "مستقیم (تایپ آدرس یا نشانک)", search: "جستجو (گوگل و …)", social: "شبکه‌های اجتماعی و پیام‌رسان‌ها", referral: "سایت‌های دیگر",
  paid: "تبلیغات", sms: "پیامک", email: "ایمیل", campaign: "کمپین", crm: "از CRM و پورتال",
};
const KINDS: Record<string, string> = {
  cta: "دکمه‌ی درخواست", link: "لینک", button: "دکمه", tel: "تماس تلفنی", bale: "بله", whatsapp: "واتساپ", telegram: "تلگرام",
  instagram: "اینستاگرام", outbound: "لینک بیرونی", form: "ارسال فرم",
};
const DEVICES: Record<string, string> = { mobile: "موبایل", desktop: "دسکتاپ", tablet: "تبلت" };

type Preset = "today" | "yesterday" | "7d" | "30d" | "month" | "custom";
const PRESETS: { id: Preset; label: string }[] = [
  { id: "today", label: "امروز" }, { id: "yesterday", label: "دیروز" }, { id: "7d", label: "۷ روز اخیر" },
  { id: "30d", label: "۳۰ روز اخیر" }, { id: "month", label: "این ماه" }, { id: "custom", label: "بازه‌ی دلخواه" },
];
function rangeOf(p: Preset, custom: { from: string; to: string }): { from: string; to: string } {
  const t = tehranToday();
  if (p === "today") return { from: t, to: t };
  if (p === "yesterday") { const y = addDays(t, -1); return { from: y, to: y }; }
  if (p === "7d") return { from: addDays(t, -6), to: t };
  if (p === "30d") return { from: addDays(t, -29), to: t };
  if (p === "month") {
    const parts = tehranPersianParts(new Date());
    return { from: jalaliValueToGregorian(formatJalaliValue(parts.year, parts.month, 1)) ?? t, to: t };
  }
  return custom;
}

function Delta({ cur, prev, lowerBetter = false, kind = "pct" }: { cur: number | null; prev: number | null; lowerBetter?: boolean; kind?: "pct" | "pp" }) {
  if (cur == null || prev == null) return <span className="nvsa-delta flat">بدون مقایسه</span>;
  let v: number;
  if (kind === "pp") v = cur - prev;
  else { if (!prev) return cur ? <span className="nvsa-delta up">جدید</span> : <span className="nvsa-delta flat">بدون تغییر</span>; v = ((cur - prev) / prev) * 100; }
  if (Math.abs(v) < 0.05) return <span className="nvsa-delta flat">بدون تغییر</span>;
  const good = lowerBetter ? v < 0 : v > 0;
  return <span className={`nvsa-delta ${good ? "up" : "down"}`} title="نسبت به دوره‌ی قبل">{v > 0 ? "▲" : "▼"} {faNum(Math.abs(v), 1)}{kind === "pp" ? " واحد" : "٪"}</span>;
}

function Kpi({ label, value, sub, delta, testId, unit }: { label: string; value: string; sub?: string; delta: React.ReactNode; testId: string; unit?: string }) {
  return (
    <article className="nvsa-kpi" data-testid={testId}>
      <h3>{label}</h3>
      <div className="v">{value}{unit && value !== "—" ? <small> {unit}</small> : null}</div>
      <div className="f">{delta}{sub ? <span className="sub">{sub}</span> : null}</div>
    </article>
  );
}

function KpiRow({ r }: { r: SaReport }) {
  const k: SaKpis = r.kpis, p: SaKpis = r.previousKpis;
  return (
    <section className="nvsa-kpis" aria-label="شاخص‌های اصلی">
      <Kpi testId="sa-k-visits" label="بازدید (جلسه)" value={faNum(k.visits)} delta={<Delta cur={k.visits} prev={p.visits} />} sub={`قبل: ${faNum(p.visits)}`} />
      <Kpi testId="sa-k-visitors" label="بازدیدکننده‌ی یکتا" value={faNum(k.visitors)} delta={<Delta cur={k.visitors} prev={p.visitors} />} sub={`قبل: ${faNum(p.visitors)}`} />
      <Kpi testId="sa-k-pageviews" label="بازدید صفحه" value={faNum(k.pageviews)} delta={<Delta cur={k.pageviews} prev={p.pageviews} />} sub={k.pagesPerVisit != null ? `${faNum(k.pagesPerVisit, 1)} صفحه در هر بازدید` : undefined} />
      <Kpi testId="sa-k-time" label="میانگین مدت بازدید" value={dur(k.avgVisitSeconds)} unit="دقیقه" delta={<Delta cur={k.avgVisitSeconds} prev={p.avgVisitSeconds} />} sub={k.avgPageSeconds != null ? `هر صفحه ${dur(k.avgPageSeconds)} دقیقه` : undefined} />
      <Kpi testId="sa-k-bounce" label="نرخ پرش" value={pct(k.bounceRate)} delta={<Delta cur={k.bounceRate} prev={p.bounceRate} lowerBetter kind="pp" />} sub="یک صفحه و بدون کلیک" />
      <Kpi testId="sa-k-peak" label="بیشترین هم‌زمان" value={faNum(r.peak.value)} delta={<span className="nvsa-delta flat">{r.peak.atTs ? `${jDay(new Date(r.peak.atTs + 210 * 60000).toISOString().slice(0, 10))}، ساعت ${tehranTime(r.peak.atTs)}` : "—"}</span>} />
    </section>
  );
}

function LivePanel({ live }: { live: SaReport["live"] }) {
  const total = Object.values(live.devices).reduce((a, b) => a + b, 0);
  return (
    <section className="nvsa-card nvsa-live" data-testid="sa-live" aria-label="بازدیدکننده‌های هم‌اکنون">
      <header><span className="dot" aria-hidden="true" /><h2>هم‌اکنون در سایت</h2></header>
      <div className="big">{faNum(live.visitors)} <small>نفر</small></div>
      <p className="mut">در {faNum(live.windowSeconds / 60)} دقیقه‌ی اخیر · به‌روزرسانی هر ۱۵ ثانیه</p>
      {total ? <p className="mut">{faNum(live.devices.mobile ?? 0)} موبایل · {faNum(live.devices.desktop ?? 0)} دسکتاپ{live.devices.tablet ? ` · ${faNum(live.devices.tablet)} تبلت` : ""}</p> : null}
      <ul className="nvsa-livelist">
        {live.pages.length ? live.pages.map((x) => (
          <li key={x.path}><span className="nm">{pageName(x.path, x.title)}</span><span className="pth" dir="ltr">{x.path}</span><b>{faNum(x.visitors)}</b></li>
        )) : <li className="empty">الان کسی در سایت نیست.</li>}
      </ul>
    </section>
  );
}

/** Round an axis maximum up to 1/2/5 × 10^k so the top guide line is a readable number. */
export function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** Bar chart whose heights are proportional to the value against a nice axis maximum (top guide line). */
function Bars({ data, labels, highlight, testId, unit }: { data: number[]; labels: string[]; highlight?: number; testId: string; unit: string }) {
  const top = niceMax(Math.max(0, ...data));
  return (
    <div className="nvsa-chart" data-testid={testId}>
      <div className="nvsa-bars" role="img" aria-label={`${unit}؛ بیشترین محور ${faNum(top)}`}>
        <div className="nvsa-grid" aria-hidden="true">
          {[1, 0.5, 0].map((f) => (
            <div key={f} className={`gl${f === 0 ? " base" : ""}`} style={{ bottom: `${f * 100}%` }}><span>{faNum(Math.round(top * f))}</span></div>
          ))}
        </div>
        {data.map((v, i) => (
          <div key={i} className={`b${i === highlight ? " hi" : ""}`} title={`${labels[i]}: ${faNum(v)} ${unit}`} data-value={v}>
            <div className="plot"><i style={{ height: `${(v / top) * 100}%` }} data-testid="sa-bar" /></div>
            <span className="lb">{labels[i]}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Heatmap({ heat }: { heat: number[][] }) {
  const max = Math.max(1, ...heat.flat());
  return (
    <div className="nvsa-heat-wrap"><table className="nvsa-heat" data-testid="sa-heatmap">
      <thead><tr><th />{Array.from({ length: 24 }, (_, h) => <th key={h}>{h % 3 === 0 ? fd(h) : ""}</th>)}</tr></thead>
      <tbody>{heat.map((row, d) => (
        <tr key={d}><th>{WEEKDAYS[d]}</th>{row.map((v, h) => {
          const a = v / max;
          return <td key={h} title={`${WEEKDAYS[d]} ساعت ${fd(h)}: ${faNum(v)} بازدید صفحه`} style={{ background: v ? `rgba(41,54,155,${0.08 + a * 0.85})` : undefined, color: a > 0.55 ? "#fff" : undefined }}>{v ? faNum(v) : ""}</td>;
        })}</tr>
      ))}</tbody>
    </table></div>
  );
}

function ShareList({ items, total, label, cols = false }: { items: { key: string; label: string; n: number }[]; total: number; label: string; cols?: boolean }) {
  return (
    <ul className={`nvsa-share${cols ? " cols" : ""}`} aria-label={label}>
      {items.length ? items.map((x) => {
        const s = total ? (x.n / total) * 100 : 0;
        return (<li key={x.key}><div className="row"><span>{x.label}</span><b>{faNum(x.n)} <small>({faNum(s, 0)}٪)</small></b></div><div className="nvsa-track"><i style={{ width: `${s}%` }} /></div></li>);
      }) : <li className="empty">داده‌ای نیست.</li>}
    </ul>
  );
}

export default function SiteAnalyticsPage() {
  const me = useSiteAnalyticsMe(true).data;
  useEffect(() => {
    document.documentElement.classList.add("nvsa-page");
    return () => { document.documentElement.classList.remove("nvsa-page"); };
  }, []);
  if (!me) return <div className="nvsa nvsa-off" dir="rtl" data-testid="sa-loading"><p>در حال بارگذاری…</p></div>;
  if (!me.enabled) return <div className="nvsa nvsa-off" dir="rtl" data-testid="sa-flag-off"><div className="nvsa-card"><h2>آمار بازدید سایت فعال نیست</h2><p className="mut">این گزارش هنوز فعال نشده است.</p></div></div>;
  if (!me.canView) return <div className="nvsa nvsa-off" dir="rtl" data-testid="sa-no-access"><h1>دسترسی ندارید</h1><p className="mut">این گزارش فقط برای مدیر و مدیر فروش است.</p></div>;
  return <Board />;
}

function Board() {
  const [preset, setPreset] = useState<Preset>("7d");
  const [custom, setCustom] = useState(() => ({ from: addDays(tehranToday(), -13), to: tehranToday() }));
  const [page, setPage] = useState<string | null>(null);
  const range = rangeOf(preset, custom);
  const q = useSiteAnalyticsReport(range.from, range.to, page, true);
  const live = useSiteAnalyticsLive(true).data;
  const r = q.data;
  const peakHour = useMemo(() => {
    if (!r) return -1;
    let best = -1, bv = 0; r.hourly.forEach((h) => { if (h.pageviews > bv) { bv = h.pageviews; best = h.hour; } });
    return best;
  }, [r]);
  const busiestDay = useMemo(() => {
    if (!r) return null;
    const sums = r.heatmap.map((row) => row.reduce((a, b) => a + b, 0));
    const m = Math.max(...sums); return m ? WEEKDAYS[sums.indexOf(m)] : null;
  }, [r]);

  return (
    <div className="nvsa" dir="rtl" data-testid="page-site-analytics">
      <section className="nvsa-filters" aria-label="بازه‌ی گزارش">
        <div className="nvsa-toprow" data-testid="sa-toprow">
          <span className="nvsa-siteline" data-testid="sa-siteline">nafisvam.com · همه‌ی صفحه‌ها، کلیک‌ها و منبع بازدید · ساعت‌ها به وقت تهران</span>
          <div className="nvsa-livepill" data-testid="sa-livepill"><span className="dot" aria-hidden="true" />{faNum((live ?? r?.live)?.visitors ?? 0)} نفر هم‌اکنون</div>
        </div>
        <div className="nvsa-chips" role="tablist">
          {PRESETS.map((p) => (
            <button key={p.id} type="button" role="tab" aria-selected={preset === p.id} className={preset === p.id ? "on" : ""} data-testid={`sa-range-${p.id}`} onClick={() => setPreset(p.id)}>{p.label}</button>
          ))}
        </div>
        {preset === "custom" ? (
          <div className="nvsa-custom">
            <label>از<PersianDatePicker value={gregorianToJalaliValue(custom.from)} onChange={(v) => { const g = jalaliValueToGregorian(v); if (g) setCustom((c) => ({ from: g, to: g > c.to ? g : c.to })); }} noFuture displayDigits testId="sa-from" ariaLabel="از تاریخ" /></label>
            <label>تا<PersianDatePicker value={gregorianToJalaliValue(custom.to)} onChange={(v) => { const g = jalaliValueToGregorian(v); if (g) setCustom((c) => ({ from: g < c.from ? g : c.from, to: g })); }} noFuture displayDigits testId="sa-to" ariaLabel="تا تاریخ" /></label>
          </div>
        ) : null}
        {r ? <p className="nvsa-rangecap" data-testid="sa-rangecap">{r.range.from === r.range.to ? jDay(r.range.from, true) : `${jDay(r.range.from)} تا ${jDay(r.range.to, true)}`} · مقایسه با {r.previous.from === r.previous.to ? jDay(r.previous.from, true) : `${jDay(r.previous.from)} تا ${jDay(r.previous.to, true)}`}</p> : null}
      </section>

      {q.error ? <div className="nvsa-card nvsa-err" role="alert">{(q.error as Error).message}</div> : null}
      {!r ? <div className="nvsa-card"><p className="mut">در حال بارگذاری…</p></div> : (
        <>
          <KpiRow r={r} />

          <div className="nvsa-grid2">
            <LivePanel live={live ?? r.live} />
            <section className="nvsa-card" aria-label="روند روزانه">
              <header><h2>روند روزانه</h2><span className="mut">بازدید (جلسه) در هر روز</span></header>
              <Bars testId="sa-daily" unit="بازدید" data={r.daily.map((d) => d.visits)} labels={r.daily.map((d) => (r.daily.length > 16 ? jDay(d.day).split(" ")[0] : jDay(d.day)))} />
            </section>
          </div>

          <div className="nvsa-stackcards">
            <section className="nvsa-card" aria-label="ساعت‌های بازدید">
              <header><h2>بازدید در ساعت‌های روز</h2><span className="mut">{peakHour >= 0 ? `شلوغ‌ترین ساعت: ${fd(peakHour)} تا ${fd((peakHour + 1) % 24)}` : "بدون داده"}</span></header>
              <Bars testId="sa-hourly" unit="بازدید صفحه" data={r.hourly.map((h) => h.pageviews)} labels={r.hourly.map((h) => fd(h.hour))} highlight={peakHour} />
            </section>
            <section className="nvsa-card" aria-label="روز و ساعت">
              <header><h2>روز هفته × ساعت</h2><span className="mut">{busiestDay ? `پربازدیدترین روز: ${busiestDay}` : "بدون داده"}</span></header>
              <Heatmap heat={r.heatmap} />
            </section>
          </div>

          <section className="nvsa-card" aria-label="صفحه‌ها" data-testid="sa-pages">
            <header><h2>بازدید هر صفحه</h2><span className="mut">روی هر صفحه بزنید تا کلیک‌هایش را ببینید</span></header>
            <div className="nvsa-tblwrap"><table className="nvsa-tbl">
              <thead><tr><th>صفحه</th><th>بازدید صفحه</th><th>تغییر</th><th>یکتا</th><th>ورود</th><th>میانگین زمان</th><th>اسکرول</th><th>خروج</th><th>کلیک</th></tr></thead>
              <tbody>{r.pages.length ? r.pages.map((x) => (
                <tr key={x.path} className={r.clickMap?.path === x.path ? "sel" : ""} onClick={() => setPage(x.path)} data-testid="sa-page-row" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") setPage(x.path); }}>
                  <td className="pg"><b>{pageName(x.path, x.title)}</b><span dir="ltr">{x.path}</span></td>
                  <td>{faNum(x.pageviews)}</td>
                  <td><Delta cur={x.pageviews} prev={x.previousPageviews} /></td>
                  <td>{faNum(x.visitors)}</td><td>{faNum(x.entries)}</td><td>{dur(x.avgSeconds)}</td>
                  <td>{x.avgScroll == null ? "—" : `${faNum(x.avgScroll)}٪`}</td><td>{pct(x.exitRate)}</td><td>{faNum(x.clicks)}</td>
                </tr>
              )) : <tr><td colSpan={9} className="empty">در این بازه بازدیدی ثبت نشده است.</td></tr>}</tbody>
            </table></div>
          </section>

          {r.clickMap ? (
            <section className="nvsa-card" aria-label="کلیک‌های صفحه" data-testid="sa-clickmap">
              <header>
                <h2>کلیک‌های «{pageName(r.clickMap.path, r.pages.find((p) => p.path === r.clickMap!.path)?.title ?? null)}»</h2>
                <select className="nvsa-sel" value={r.clickMap.path} onChange={(e) => setPage(e.target.value)} aria-label="انتخاب صفحه" data-testid="sa-page-select">
                  {r.pages.map((p) => <option key={p.path} value={p.path}>{pageName(p.path, p.title)} ({p.path})</option>)}
                </select>
              </header>
              <div className="nvsa-cm">
                <div>
                  <h3 className="nvsa-h3">بخش‌های صفحه</h3>
                  <ShareList cols label="کلیک به تفکیک بخش" total={r.clickMap.sections.reduce((a, b) => a + b.clicks, 0)} items={r.clickMap.sections.map((s) => ({ key: s.key ?? s.label, label: s.label, n: s.clicks }))} />
                </div>
                <div>
                  <h3 className="nvsa-h3">دکمه‌ها و لینک‌های پرکلیک</h3>
                  <div className="nvsa-tblwrap"><table className="nvsa-tbl cm">
                    <thead><tr><th>#</th><th>دکمه / لینک</th><th>بخش</th><th>نوع</th><th>کلیک</th><th>نرخ کلیک</th><th>موبایل</th></tr></thead>
                    <tbody>{r.clickMap.elements.length ? r.clickMap.elements.map((e, i) => (
                      <tr key={`${e.label}|${e.target}|${e.kind}`}>
                        <td>{faNum(i + 1)}</td>
                        <td className="pg"><b>{e.label}</b>{e.target ? <span className="tgt"><span className="arw" aria-hidden="true">←</span> <bdi dir="ltr">{e.target === "tel" ? "تماس" : e.target}</bdi></span> : null}</td>
                        <td>{e.section ?? "—"}</td><td><span className={`nvsa-kind k-${e.kind}`}>{KINDS[e.kind] ?? e.kind}</span></td>
                        <td>{faNum(e.clicks)}</td><td>{pct(e.ctr)}</td><td>{e.clicks ? `${faNum((e.mobile / e.clicks) * 100)}٪` : "—"}</td>
                      </tr>
                    )) : <tr><td colSpan={7} className="empty">برای این صفحه هنوز کلیکی ثبت نشده است.</td></tr>}</tbody>
                  </table></div>
                </div>
              </div>
            </section>
          ) : null}

          <div className="nvsa-grid3">
            <section className="nvsa-card" aria-label="منبع بازدید" data-testid="sa-sources">
              <header><h2>از کجا آمده‌اند</h2></header>
              <ShareList label="کانال" total={r.kpis.visits} items={r.channels.map((c) => ({ key: c.key, label: CHANNELS[c.key] ?? c.key, n: c.visits }))} />
              {r.referrers.length ? <><h3 className="nvsa-h3">سایت‌های ارجاع‌دهنده</h3>
                <ul className="nvsa-mini">{r.referrers.slice(0, 8).map((x) => <li key={x.host}><span dir="ltr">{x.host}</span><b>{faNum(x.visits)}</b></li>)}</ul></> : null}
            </section>
            <section className="nvsa-card" aria-label="کمپین‌ها" data-testid="sa-utm">
              <header><h2>کمپین‌ها (UTM)</h2></header>
              {r.utm.length ? <ul className="nvsa-mini">{r.utm.map((x, i) => (
                <li key={i}><span><b dir="ltr">{x.campaign ?? "—"}</b><small dir="ltr">{[x.source, x.medium].filter(Boolean).join(" / ")}</small></span><b>{faNum(x.visits)}</b></li>
              ))}</ul> : <p className="mut">در این بازه بازدیدی با لینک کمپین (utm_) نبود.</p>}
              <h3 className="nvsa-h3">صفحه‌های ورود</h3>
              <ul className="nvsa-mini">{r.entryPages.slice(0, 6).map((x) => <li key={x.path}><span>{pageName(x.path, r.pages.find((p) => p.path === x.path)?.title ?? null)}</span><b>{faNum(x.visits)}</b></li>)}</ul>
            </section>
            <section className="nvsa-card" aria-label="دستگاه" data-testid="sa-devices">
              <header><h2>موبایل و دسکتاپ</h2></header>
              <div className="nvsa-stack" role="img" aria-label="سهم دستگاه‌ها">
                {r.devices.map((d) => <i key={d.key} className={`d-${d.key}`} style={{ width: `${r.kpis.visits ? (d.visits / r.kpis.visits) * 100 : 0}%` }} title={`${DEVICES[d.key] ?? d.key}: ${faNum(d.visits)}`} />)}
              </div>
              <ul className="nvsa-legend">{r.devices.map((d) => <li key={d.key}><i className={`d-${d.key}`} />{DEVICES[d.key] ?? d.key} <b>{r.kpis.visits ? `${faNum((d.visits / r.kpis.visits) * 100)}٪` : "—"}</b></li>)}</ul>
              <h3 className="nvsa-h3">سیستم‌عامل</h3>
              <ShareList label="سیستم‌عامل" total={r.kpis.visits} items={r.os.map((x) => ({ key: x.key, label: x.key, n: x.visits }))} />
              <h3 className="nvsa-h3">مرورگر</h3>
              <ul className="nvsa-mini">{r.browsers.map((x) => <li key={x.key}><span dir="ltr">{x.key}</span><b>{faNum(x.visits)}</b></li>)}</ul>
            </section>
          </div>

          <p className="nvsa-note" data-testid="sa-note">
            {r.dataSources.nginxVisits ? `${faNum(r.dataSources.nginxVisits)} بازدید این بازه از لاگ سرور بازسازی شده (فقط بازدید صفحه؛ بدون کلیک و زمان). ` : ""}
            کلیک‌ها، زمان ماندن، اسکرول و بازدید هم‌زمان از کد اندازه‌گیری خود سایت می‌آید{r.dataSources.firstBeaconDay ? ` (از ${jDay(r.dataSources.firstBeaconDay, true)})` : ""}. بازدید کارمندان و ربات‌ها حساب نمی‌شود. هیچ شماره، نام یا IP ذخیره نمی‌شود.
          </p>
        </>
      )}
    </div>
  );
}
