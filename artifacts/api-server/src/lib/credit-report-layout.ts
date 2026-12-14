/**
 * credit-report layout (t1145): the report model → PDF. Pure (no DB, no flag, no I/O) so the fixture can render it without a database.
 */
import { CREDIT_RANK_RANGES } from "./credit-rank";
import { PAGE_H, PAGE_W, PdfDoc, PdfPage, rgb, wrap, type Rgb, type Weight } from "./credit-report-pdf";

/* ---------- Persian display helpers (rial ÷ 10 = toman, Persian digits, Jalali in Asia/Tehran) — same rules as the credit card in the UI ---------- */
const FA = "۰۱۲۳۴۵۶۷۸۹";
export const fa = (v: string | number): string => String(v).replace(/[0-9]/g, (d) => FA[Number(d)]);
const toLatin = (s: string) => s.replace(/[۰-۹]/g, (d) => String(FA.indexOf(d))).replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
export function tomanText(rial: unknown): string {
  const n = Number(toLatin(String(rial ?? "")).replace(/[^\d.-]/g, ""));
  const t = Number.isFinite(n) ? Math.round(n / 10) : 0;
  return `${fa(String(Math.abs(t)).replace(/\B(?=(\d{3})+(?!\d))/g, "٬"))} تومان`;
}
const JMONTHS = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];
export function compactJalali(v: unknown): string {
  const s = toLatin(String(v ?? "")).replace(/\D/g, "");
  if (s.length !== 8) return s ? fa(s) : "—";
  const m = Number(s.slice(4, 6)), d = Number(s.slice(6, 8));
  if (m < 1 || m > 12 || d < 1) return fa(s);
  return `${fa(d)} ${JMONTHS[m - 1]} ${fa(s.slice(0, 4))}`;
}
const jParts = (d: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("fa-IR-u-ca-persian-nu-latn", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { y: p.year, m: p.month, d: p.day, hh: p.hour, mm: p.minute };
};
export function jalaliDateTimeText(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  const p = jParts(d);
  return `${fa(Number(p.d))} ${JMONTHS[Number(p.m) - 1]} ${fa(p.y)}، ساعت ${fa(`${p.hh}:${p.mm}`)}`;
}
/** Safe file name: Persian words + customer id + Jalali date (no customer name, no national code). Returns the UTF-8 name and an ASCII fallback. */
export function reportFileName(customerId: number, checkId: number | null, iso: string | null): { utf8: string; ascii: string } {
  const d = new Date(iso ?? Date.now());
  const p = jParts(Number.isFinite(d.getTime()) ? d : new Date());
  const stamp = `${p.y}${p.m}${p.d}`;
  return { utf8: `گزارش-اعتبارسنجی-${customerId}-${stamp}.pdf`, ascii: `credit-report-${customerId}${checkId ? `-${checkId}` : ""}-${stamp}.pdf` };
}
export function contentDisposition(name: { utf8: string; ascii: string }): string {
  return `attachment; filename="${name.ascii}"; filename*=UTF-8''${encodeURIComponent(name.utf8)}`;
}
export const maskNationalCode = (raw: unknown): string => {
  const d = toLatin(String(raw ?? "")).replace(/\D/g, "");
  return d.length === 10 ? `${fa(d.slice(0, 3))}••••${fa(d.slice(-3))}` : "—";
};

export type DebtBundle = {
  at: string; colour: string | null; chequeCount: number | null; cheques: Record<string, unknown>[]; loanCount: number | null; loans: { label: string; rial: unknown }[];
};
export type ReportModel = {
  customerId: number; checkId: number | null; customerName: string; nationalCodeMasked: string; checkedAt: string | null;
  score: number | null; rank: string | null; summary: string | null; debt: DebtBundle | null; generatedAt: string;
};
/* ---------- layout ---------- */
const NAVY = rgb("#243454"), GOLD = rgb("#e9b84d"), INK = rgb("#1e293b"), MUTED = rgb("#64748b"), LINE = rgb("#dbe1ec"), SOFT = rgb("#f5f7fb"), WHITE: Rgb = [1, 1, 1];
const GRADE_COLOR: Record<string, Rgb> = { A: rgb("#15803d"), B: rgb("#0e7490"), C: rgb("#b45309"), D: rgb("#c2410c"), E: rgb("#b91c1c") };
const MX = 36, RIGHT = PAGE_W - MX, LEFT = MX, CW = PAGE_W - 2 * MX, FOOT = 52;
const NOTE = "این فایل از نتیجه‌ی ذخیره‌شده‌ی اعتبارسنجی در CRM نفیس وام ساخته شده و نسخه‌ی اصلی گزارش ارائه‌دهنده نیست. اطلاعات محرمانه است و فقط برای استفاده‌ی داخلی کارشناسان.";

class Layout {
  doc = new PdfDoc(); page!: PdfPage; y = 0; n = 0;
  constructor(private model: ReportModel) { this.doc.info = { title: "گزارش اعتبارسنجی", author: "نفیس وام", creationDate: new Date(model.generatedAt) }; this.next(); }
  next(): void {
    this.page = this.doc.addPage(); this.n++;
    if (this.n === 1) { this.header(); this.y = 118; } else { this.miniHeader(); this.y = 64; }
  }
  private brand(page: PdfPage, x: number, top: number, size: number): void {
    page.rect(x - size, top, size, size, GOLD, { radius: size * 0.3 });
    page.text("م", x - size / 2, top + size * 0.72, { size: size * 0.62, weight: "bold", color: NAVY, align: "center" });
  }
  private header(): void {
    const p = this.page;
    p.rect(0, 0, PAGE_W, 92, NAVY);
    p.rect(0, 92, PAGE_W, 3, GOLD);
    this.brand(p, RIGHT, 22, 46);
    p.text("نفیس وام", RIGHT - 58, 42, { size: 17, weight: "bold", color: WHITE });
    p.text("گزارش اعتبارسنجی اعتباری", RIGHT - 58, 64, { size: 11, color: rgb("#d6dcea") });
    p.text(`تاریخ تهیه: ${jalaliDateTimeText(this.model.generatedAt)}`, LEFT, 44, { size: 8.5, color: rgb("#d6dcea"), align: "left" });
    if (this.model.checkId) p.text(`شماره‌ی استعلام: ${fa(this.model.checkId)}`, LEFT, 60, { size: 8.5, color: rgb("#d6dcea"), align: "left" });
  }
  private miniHeader(): void {
    const p = this.page;
    p.rect(0, 0, PAGE_W, 34, NAVY); p.rect(0, 34, PAGE_W, 2, GOLD);
    this.brand(p, RIGHT, 7, 20);
    p.text("گزارش اعتبارسنجی اعتباری", RIGHT - 28, 22, { size: 10, weight: "bold", color: WHITE });
    p.text(`مشتری: ${this.model.customerName}`, LEFT, 22, { size: 8.5, color: rgb("#d6dcea"), align: "left" });
  }
  ensure(h: number): void { if (this.y + h > PAGE_H - FOOT) this.next(); }
  section(title: string, sub?: string): void {
    this.y += 6;
    this.ensure(40);
    this.page.rect(RIGHT - 4, this.y, 4, 18, GOLD, { radius: 1.5 });
    this.page.text(title, RIGHT - 12, this.y + 13.5, { size: 12, weight: "bold", color: NAVY });
    if (sub) this.page.text(sub, LEFT, this.y + 13, { size: 8.5, color: MUTED, align: "left" });
    this.y += 28;
  }
  /** Label/value pairs in `cols` columns inside a soft card. */
  kv(items: [string, string][], cols = 2): void {
    const rowH = 36, rows = Math.ceil(items.length / cols), h = rows * rowH + 10;
    this.ensure(h + 8);
    this.page.rect(LEFT, this.y, CW, h, SOFT, { stroke: LINE, radius: 8 });
    const colW = CW / cols;
    items.forEach(([k, v], i) => {
      const r = Math.floor(i / cols), c = i % cols, right = RIGHT - 14 - c * colW, top = this.y + 6 + r * rowH;
      this.page.text(k, right, top + 15, { size: 8.5, color: MUTED });
      const lines = wrap(v, 11, colW - 28, "bold");
      this.page.text(lines[0] + (lines.length > 1 ? "…" : ""), right, top + 31, { size: 11, weight: "bold", color: INK });
    });
    this.y += h + 10;
  }
  para(text: string, size = 10, color: Rgb = INK, weight: Weight = "regular"): void {
    for (const line of wrap(text, size, CW, weight)) { this.ensure(size * 1.7); this.page.text(line, RIGHT, this.y + size, { size, color, weight }); this.y += size * 1.7; }
    this.y += 4;
  }
  score(): void {
    const m = this.model, h = 100;
    this.ensure(h + 14);
    const p = this.page, top = this.y;
    p.rect(LEFT, top, CW, h, WHITE, { stroke: LINE, radius: 10 });
    const rank = m.rank, col = rank ? GRADE_COLOR[rank[0]] ?? NAVY : MUTED;
    // big rank tile (right)
    p.rect(RIGHT - 96, top + 12, 84, 80, col, { radius: 12 });
    p.text("رتبه‌ی اعتباری", RIGHT - 54, top + 30, { size: 8.5, color: WHITE, align: "center" });
    p.text(rank ?? "—", RIGHT - 54, top + 72, { size: 34, weight: "bold", color: WHITE, align: "center" });
    // score + range
    const tx = RIGHT - 112;
    p.text("امتیاز اعتباری", tx, top + 26, { size: 9, color: MUTED });
    const sw = p.text(m.score != null ? fa(Math.round(m.score)) : "—", tx, top + 56, { size: 28, weight: "bold", color: NAVY });
    p.text("از ۹۰۰", tx - sw - 6, top + 56, { size: 10, color: MUTED });
    const range = CREDIT_RANK_RANGES.find(([r]) => r === rank);
    if (range) p.text(`بازه‌ی رتبه‌ی ${rank}: ${fa(range[1])} تا ${fa(range[2])}`, tx, top + 76, { size: 9, color: INK });
    p.text(`تاریخ استعلام: ${jalaliDateTimeText(m.checkedAt)}`, tx, top + 92, { size: 9, color: MUTED });
    // A–E scale (left)
    const letters = ["A", "B", "C", "D", "E"];
    letters.forEach((l, i) => {
      const x = LEFT + 14 + (4 - i) * 30, on = rank?.[0] === l;
      p.rect(x, top + 34, 24, 24, on ? GRADE_COLOR[l] : SOFT, { stroke: on ? undefined : LINE, radius: 6 });
      p.text(l, x + 12, top + 51, { size: 11, weight: "bold", color: on ? WHITE : MUTED, align: "center" });
    });
    p.text("مقیاس رتبه‌بندی", LEFT + 14 + 2 * 30 + 12, top + 76, { size: 8, color: MUTED, align: "center" });
    this.y += h + 16;
  }
  /** Table: columns are listed right → left. widths sum to CW. */
  table(head: string[], widths: number[], rows: string[][]): void {
    const size = 8.5, pad = 5;
    const drawHead = () => {
      this.ensure(28);
      this.page.rect(LEFT, this.y, CW, 22, NAVY, { radius: 5 });
      let x = RIGHT;
      head.forEach((h, i) => { this.page.text(h, x - pad, this.y + 14.5, { size, weight: "bold", color: WHITE }); x -= widths[i]; });
      this.y += 24;
    };
    drawHead();
    rows.forEach((cells, ri) => {
      const wrapped = cells.map((c, i) => wrap(c, size, widths[i] - 2 * pad).slice(0, 3));
      const lines = Math.max(...wrapped.map((w) => w.length)), h = lines * 13 + 8;
      if (this.y + h > PAGE_H - FOOT) { this.next(); drawHead(); }
      if (ri % 2 === 0) this.page.rect(LEFT, this.y, CW, h, SOFT, { radius: 3 });
      let x = RIGHT;
      wrapped.forEach((ls, i) => { ls.forEach((l, li) => this.page.text(l, x - pad, this.y + 13 + li * 13, { size, color: INK })); x -= widths[i]; });
      this.y += h;
    });
    this.y += 12;
  }
  footers(): void {
    const total = this.doc.pages.length;
    this.doc.pages.forEach((p, i) => {
      p.line(LEFT, PAGE_H - 44, RIGHT, PAGE_H - 44, LINE);
      const lines = wrap(NOTE, 7.5, CW - 70);
      lines.forEach((l, k) => p.text(l, RIGHT, PAGE_H - 32 + k * 10.5, { size: 7.5, color: MUTED }));
      p.text(`صفحه ${fa(i + 1)} از ${fa(total)}`, LEFT, PAGE_H - 32, { size: 8, color: MUTED, align: "left" });
    });
  }
}

export function buildReportPdf(model: ReportModel): Buffer {
  const L = new Layout(model);
  L.section("مشخصات مشتری");
  L.kv([["نام مشتری", model.customerName], ["کد ملی", model.nationalCodeMasked]]);
  L.section("نتیجه‌ی اعتبارسنجی", model.score != null ? undefined : "این مشتری نتیجه‌ی استعلام رتبه ندارد");
  if (model.score != null) L.score();
  if (model.summary) { L.section("خلاصه‌ی گزارش"); L.para(model.summary); }
  const d = model.debt;
  if (d) {
    L.section("چک و تسهیلات", `زمان استعلام: ${jalaliDateTimeText(d.at)}`);
    const kv: [string, string][] = [];
    if (d.colour) kv.push(["رنگ چک", d.colour]);
    if (d.chequeCount != null) kv.push(["چک برگشتی", d.chequeCount ? `${fa(d.chequeCount)} چک` : "ندارد"]);
    if (d.loanCount != null) kv.push(["وام فعال", d.loanCount ? `${fa(d.loanCount)} وام` : "ندارد"]);
    if (kv.length) L.kv(kv, 3);
    if (d.cheques.length) {
      L.para("چک‌های برگشتی", 10, NAVY, "bold");
      const mask = (v: unknown) => { const s = toLatin(String(v ?? "")).replace(/\s/g, ""); return s.length > 4 ? `••••${fa(s.slice(-4))}` : s ? fa(s) : "—"; };
      L.table(["شماره‌ی چک", "مبلغ برگشتی", "تاریخ چک", "تاریخ برگشت", "بانک و شعبه", "دلیل برگشت", "حساب"],
        [66, 80, 66, 66, 100, 80, CW - 458],
        d.cheques.map((c) => [fa(String(c.chequeNumber ?? "—")), tomanText(c.bouncedAmount ?? c.amount), compactJalali(c.chequeDate), compactJalali(c.backDate),
          String(c.branchDescription || c.dishonoringBranchName || "—"), String(c.dishonorReason || "—"), mask(c.accountNumber)]));
    }
    if (d.loans.length) {
      L.para("تسهیلات فعال", 10, NAVY, "bold");
      L.table(["عنوان", "مبلغ"], [CW / 2, CW / 2], d.loans.map((r) => [r.label, tomanText(r.rial)]));
    }
  }
  L.footers();
  return L.doc.build();
}
