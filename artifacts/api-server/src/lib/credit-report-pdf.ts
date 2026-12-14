/**
 * credit-report PDF writer (t1145, flag.credit_report_download_v1) — dependency-free.
 * A4 portrait, RTL Persian, Vazirmatn embedded (TrueType, CID Identity-H). Arabic letters are shaped to the font's presentation forms
 * (FB50–FDFF / FE70–FEFF) and laid out visually (simplified bidi: Latin / digits run LTR, everything else RTL).
 * No file or network access: the fonts come from credit-report-font.ts (base64), the output is a Buffer.
 */
import { deflateSync } from "node:zlib";
import { VAZIR_BOLD_B64, VAZIR_REGULAR_B64 } from "./credit-report-font";

export const PAGE_W = 595.28;
export const PAGE_H = 841.89;
export type Rgb = [number, number, number];
export const rgb = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255];

/* ------------------------------------------------------------------ TrueType ----------------------------------------------------------- */
type Face = {
  tag: string; data: Buffer; upm: number; ascent: number; descent: number; bbox: [number, number, number, number];
  cmap: Map<number, number>; adv: number[]; used: Map<number, number>; // glyph id → a unicode value to expose in ToUnicode
};
function parseFace(tag: string, b64: string): Face {
  const data = Buffer.from(b64, "base64");
  const n = data.readUInt16BE(4);
  const tables = new Map<string, { off: number; len: number }>();
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    tables.set(data.toString("latin1", o, o + 4), { off: data.readUInt32BE(o + 8), len: data.readUInt32BE(o + 12) });
  }
  const t = (name: string) => { const x = tables.get(name); if (!x) throw new Error(`font_table_missing:${name}`); return x; };
  const head = t("head").off, hhea = t("hhea").off;
  const upm = data.readUInt16BE(head + 18);
  const bbox: [number, number, number, number] = [data.readInt16BE(head + 36), data.readInt16BE(head + 38), data.readInt16BE(head + 40), data.readInt16BE(head + 42)];
  const ascent = data.readInt16BE(hhea + 4), descent = data.readInt16BE(hhea + 6), numH = data.readUInt16BE(hhea + 34);
  const numGlyphs = data.readUInt16BE(t("maxp").off + 4);
  const hmtx = t("hmtx").off;
  const adv: number[] = [];
  for (let g = 0; g < numGlyphs; g++) adv.push(data.readUInt16BE(hmtx + 4 * Math.min(g, numH - 1)));
  const cmap = new Map<number, number>();
  const c0 = t("cmap").off, sub = data.readUInt16BE(c0 + 2);
  let best = -1, bestRank = -1;
  for (let i = 0; i < sub; i++) {
    const o = c0 + 4 + i * 8, plat = data.readUInt16BE(o), enc = data.readUInt16BE(o + 2), off = c0 + data.readUInt32BE(o + 4);
    const fmt = data.readUInt16BE(off);
    const rank = plat === 3 && enc === 10 && fmt === 12 ? 3 : plat === 3 && enc === 1 && fmt === 4 ? 2 : plat === 0 && (fmt === 4 || fmt === 12) ? 1 : -1;
    if (rank > bestRank) { best = off; bestRank = rank; }
  }
  if (best < 0) throw new Error("font_cmap_missing");
  if (data.readUInt16BE(best) === 4) {
    const segX2 = data.readUInt16BE(best + 6), seg = segX2 / 2;
    const endO = best + 14, startO = endO + segX2 + 2, deltaO = startO + segX2, rangeO = deltaO + segX2;
    for (let s = 0; s < seg; s++) {
      const end = data.readUInt16BE(endO + 2 * s), start = data.readUInt16BE(startO + 2 * s), delta = data.readInt16BE(deltaO + 2 * s), ro = data.readUInt16BE(rangeO + 2 * s);
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let g: number;
        if (ro === 0) g = (c + delta) & 0xffff;
        else { const p = rangeO + 2 * s + ro + 2 * (c - start); if (p + 2 > data.length) continue; g = data.readUInt16BE(p); if (g) g = (g + delta) & 0xffff; }
        if (g) cmap.set(c, g);
      }
    }
  } else {
    const groups = data.readUInt32BE(best + 12);
    for (let i = 0; i < groups; i++) {
      const o = best + 16 + i * 12, s = data.readUInt32BE(o), e = data.readUInt32BE(o + 4), g0 = data.readUInt32BE(o + 8);
      for (let c = s; c <= e; c++) cmap.set(c, g0 + (c - s));
    }
  }
  return { tag, data, upm, ascent, descent, bbox, cmap, adv, used: new Map() };
}
let faces: { regular: Face; bold: Face } | null = null;
function getFaces() { return faces ??= { regular: parseFace("FR", VAZIR_REGULAR_B64), bold: parseFace("FB", VAZIR_BOLD_B64) }; }

/* ------------------------------------------------------------------ Arabic shaping / simplified bidi ------------------------------------ */
// [isolated, final, initial, medial]; initial/medial absent = right-joining only.
const DUAL: Record<number, [number, number, number, number]> = {
  0x628: [0xfe8f, 0xfe90, 0xfe91, 0xfe92], 0x67e: [0xfb56, 0xfb57, 0xfb58, 0xfb59], 0x62a: [0xfe95, 0xfe96, 0xfe97, 0xfe98], 0x62b: [0xfe99, 0xfe9a, 0xfe9b, 0xfe9c],
  0x62c: [0xfe9d, 0xfe9e, 0xfe9f, 0xfea0], 0x686: [0xfb7a, 0xfb7b, 0xfb7c, 0xfb7d], 0x62d: [0xfea1, 0xfea2, 0xfea3, 0xfea4], 0x62e: [0xfea5, 0xfea6, 0xfea7, 0xfea8],
  0x633: [0xfeb1, 0xfeb2, 0xfeb3, 0xfeb4], 0x634: [0xfeb5, 0xfeb6, 0xfeb7, 0xfeb8], 0x635: [0xfeb9, 0xfeba, 0xfebb, 0xfebc], 0x636: [0xfebd, 0xfebe, 0xfebf, 0xfec0],
  0x637: [0xfec1, 0xfec2, 0xfec3, 0xfec4], 0x638: [0xfec5, 0xfec6, 0xfec7, 0xfec8], 0x639: [0xfec9, 0xfeca, 0xfecb, 0xfecc], 0x63a: [0xfecd, 0xfece, 0xfecf, 0xfed0],
  0x641: [0xfed1, 0xfed2, 0xfed3, 0xfed4], 0x642: [0xfed5, 0xfed6, 0xfed7, 0xfed8], 0x6a9: [0xfb8e, 0xfb8f, 0xfb90, 0xfb91], 0x643: [0xfed9, 0xfeda, 0xfedb, 0xfedc],
  0x6af: [0xfb92, 0xfb93, 0xfb94, 0xfb95], 0x644: [0xfedd, 0xfede, 0xfedf, 0xfee0], 0x645: [0xfee1, 0xfee2, 0xfee3, 0xfee4], 0x646: [0xfee5, 0xfee6, 0xfee7, 0xfee8],
  0x647: [0xfee9, 0xfeea, 0xfeeb, 0xfeec], 0x6cc: [0xfbfc, 0xfbfd, 0xfbfe, 0xfbff], 0x64a: [0xfef1, 0xfef2, 0xfef3, 0xfef4], 0x626: [0xfe89, 0xfe8a, 0xfe8b, 0xfe8c],
};
const RIGHT: Record<number, [number, number]> = {
  0x627: [0xfe8d, 0xfe8e], 0x622: [0xfe81, 0xfe82], 0x623: [0xfe83, 0xfe84], 0x625: [0xfe87, 0xfe88], 0x624: [0xfe85, 0xfe86], 0x62f: [0xfea9, 0xfeaa],
  0x630: [0xfeab, 0xfeac], 0x631: [0xfead, 0xfeae], 0x632: [0xfeaf, 0xfeb0], 0x698: [0xfb8a, 0xfb8b], 0x648: [0xfeed, 0xfeee], 0x629: [0xfe93, 0xfe94], 0x649: [0xfeef, 0xfef0],
};
const LAM = 0x644;
const LAM_ALEF: Record<number, [number, number]> = { 0x627: [0xfefb, 0xfefc], 0x622: [0xfef5, 0xfef6], 0x623: [0xfef7, 0xfef8], 0x625: [0xfef9, 0xfefa] };
const ISO_ONLY: Record<number, number> = { 0x621: 0xfe80 };
const NORMALIZE: Record<number, number> = { 0x64a: 0x6cc, 0x643: 0x6a9, 0x649: 0x6cc }; // Arabic yeh / kaf → Persian shapes
const MIRROR: Record<string, string> = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "«": "»", "»": "«", "<": ">", ">": "<" };
const isTashkeel = (c: number) => (c >= 0x64b && c <= 0x65f) || c === 0x670;
const joinsNext = (c: number) => c in DUAL;
const joinsPrev = (c: number) => c in DUAL || c in RIGHT;

/** Shape one RTL run (logical order, code points) → presentation-form code points in logical order. */
function shapeRun(cps: number[]): number[] {
  const src = cps.filter((c) => !isTashkeel(c)).map((c) => NORMALIZE[c] ?? c);
  const out: number[] = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const prev = i > 0 ? src[i - 1] : 0, next = i + 1 < src.length ? src[i + 1] : 0;
    const connPrev = joinsNext(prev) && joinsPrev(c);
    if (c === LAM && LAM_ALEF[next]) { out.push(LAM_ALEF[next][connPrev ? 1 : 0]); i++; continue; }
    if (c in DUAL) {
      const connNext = joinsPrev(next);
      const f = DUAL[c];
      out.push(connPrev && connNext ? f[3] : connPrev ? f[1] : connNext ? f[2] : f[0]);
    } else if (c in RIGHT) out.push(RIGHT[c][connPrev ? 1 : 0]);
    else if (c in ISO_ONLY) out.push(ISO_ONLY[c]);
    else out.push(c);
  }
  return out;
}
const isArabicLetter = (c: number) => (c >= 0x620 && c <= 0x6ff && !(c >= 0x660 && c <= 0x66d) && !(c >= 0x6f0 && c <= 0x6f9) && c !== 0x6d4) || (c >= 0xfb50 && c <= 0xfeff);
const isDigit = (c: number) => (c >= 0x30 && c <= 0x39) || (c >= 0x660 && c <= 0x669) || (c >= 0x6f0 && c <= 0x6f9);
const isLatinLetter = (c: number) => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
const CS = new Set([0x2f, 0x3a, 0x2e, 0x2c, 0x2d, 0x66c, 0x66b]); // / : . , - ٬ ٫  (joins digits on both sides)

type Run = { ltr: boolean; cps: number[] };
function toRuns(text: string): Run[] {
  const cps = Array.from(text.replace(/[\u200e\u200f\u202a-\u202e]/g, ""), (ch) => ch.codePointAt(0)!);
  const cls = cps.map((c) => (isLatinLetter(c) ? "L" : isDigit(c) ? "D" : isArabicLetter(c) ? "R" : "N"));
  // neutrals: CS between digits → digit; any non-space neutral between two LTR-class chars → LTR; a space between two Latin letters → LTR.
  for (let i = 0; i < cps.length; i++) {
    if (cls[i] !== "N") continue;
    let j = i; while (j < cps.length && cls[j] === "N") j++;
    const l = i > 0 ? cls[i - 1] : "R", r = j < cps.length ? cls[j] : "R";
    const seg = cps.slice(i, j);
    const ltrSide = (l === "L" || l === "D") && (r === "L" || r === "D");
    if (ltrSide && seg.length === 1 && CS.has(seg[0]) && l === "D" && r === "D") for (let k = i; k < j; k++) cls[k] = "D";
    else if (l === "L" && r === "L") for (let k = i; k < j; k++) cls[k] = "L";
    else if (ltrSide && seg.every((c) => c !== 0x20 && c !== 0xa0)) for (let k = i; k < j; k++) cls[k] = "L";
    i = j - 1;
  }
  const runs: Run[] = [];
  for (let i = 0; i < cps.length; i++) {
    const ltr = cls[i] === "L" || cls[i] === "D";
    const last = runs[runs.length - 1];
    if (last && last.ltr === ltr) last.cps.push(cps[i]); else runs.push({ ltr, cps: [cps[i]] });
  }
  return runs;
}
/** Visual-order code points (left → right) for a base-RTL line. ZWNJ breaks joining inside a run (split before shaping). */
export function visual(text: string): number[] {
  const runs = toRuns(text);
  const out: number[] = [];
  for (const run of runs.reverse()) {
    if (run.ltr) { out.push(...run.cps); continue; }
    const parts: number[][] = [[]];
    for (const c of run.cps) { if (c === 0x200c) parts.push([]); else if (c !== 0x200d) parts[parts.length - 1].push(MIRROR[String.fromCodePoint(c)]?.codePointAt(0) ?? c); }
    const shaped: number[] = [];
    for (const p of parts) shaped.push(...shapeRun(p));
    out.push(...shaped.reverse());
  }
  return out;
}

/* ------------------------------------------------------------------ text measuring ----------------------------------------------------- */
export type Weight = "regular" | "bold";
const faceOf = (w: Weight) => (w === "bold" ? getFaces().bold : getFaces().regular);
function glyphsOf(face: Face, cps: number[]): number[] {
  return cps.map((c) => face.cmap.get(c) ?? face.cmap.get(c >= 0x600 ? 0x3f : 0x20) ?? 0);
}
export function measure(text: string, size: number, weight: Weight = "regular"): number {
  const face = faceOf(weight);
  return glyphsOf(face, visual(text)).reduce((s, g) => s + face.adv[g], 0) * size / face.upm;
}
/** Wrap logical text into lines no wider than maxWidth (greedy by spaces). */
export function wrap(text: string, size: number, maxWidth: number, weight: Weight = "regular"): string[] {
  const out: string[] = [];
  for (const para of String(text ?? "").split(/\r?\n/)) {
    const words = para.split(/[ \t]+/).filter(Boolean);
    let line = "";
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (line && measure(next, size, weight) > maxWidth) { out.push(line); line = w; } else line = next;
    }
    out.push(line);
  }
  return out.length ? out : [""];
}

/* ------------------------------------------------------------------ PDF objects --------------------------------------------------------- */
const f2 = (n: number) => (Math.round(n * 100) / 100).toString();
const colorOps = (c: Rgb, stroke = false) => `${c.map((v) => f2(v)).join(" ")} ${stroke ? "RG" : "rg"}`;
export class PdfPage {
  ops: string[] = [];
  /** y is measured from the TOP of the page. */
  rect(x: number, yTop: number, w: number, h: number, fill: Rgb | null, opts: { stroke?: Rgb; radius?: number; lineWidth?: number } = {}): void {
    const y = PAGE_H - yTop - h, r = Math.min(opts.radius ?? 0, w / 2, h / 2);
    const path = r > 0
      ? `${f2(x + r)} ${f2(y)} m ${f2(x + w - r)} ${f2(y)} l ${f2(x + w)} ${f2(y)} ${f2(x + w)} ${f2(y)} ${f2(x + w)} ${f2(y + r)} c ` +
        `${f2(x + w)} ${f2(y + h - r)} l ${f2(x + w)} ${f2(y + h)} ${f2(x + w)} ${f2(y + h)} ${f2(x + w - r)} ${f2(y + h)} c ` +
        `${f2(x + r)} ${f2(y + h)} l ${f2(x)} ${f2(y + h)} ${f2(x)} ${f2(y + h)} ${f2(x)} ${f2(y + h - r)} c ` +
        `${f2(x)} ${f2(y + r)} l ${f2(x)} ${f2(y)} ${f2(x)} ${f2(y)} ${f2(x + r)} ${f2(y)} c h`
      : `${f2(x)} ${f2(y)} ${f2(w)} ${f2(h)} re`;
    const paint = fill && opts.stroke ? "B" : fill ? "f" : "S";
    this.ops.push(`q ${fill ? colorOps(fill) : ""} ${opts.stroke ? `${colorOps(opts.stroke, true)} ${f2(opts.lineWidth ?? 0.8)} w` : ""} ${path} ${paint} Q`);
  }
  line(x1: number, yTop1: number, x2: number, yTop2: number, color: Rgb, width = 0.6): void {
    this.ops.push(`q ${colorOps(color, true)} ${f2(width)} w ${f2(x1)} ${f2(PAGE_H - yTop1)} m ${f2(x2)} ${f2(PAGE_H - yTop2)} l S Q`);
  }
  /** Draw one visual line. align: 'right' → x is the right edge; 'left' → left edge; 'center' → centre. yTop = baseline measured from the top. */
  text(str: string, x: number, yTop: number, o: { size?: number; weight?: Weight; color?: Rgb; align?: "right" | "left" | "center" } = {}): number {
    const size = o.size ?? 10, weight = o.weight ?? "regular", face = faceOf(weight);
    const gids = glyphsOf(face, visual(str));
    if (!gids.length) return 0;
    const cps = visual(str);
    const w = gids.reduce((s, g) => s + face.adv[g], 0) * size / face.upm;
    const x0 = o.align === "left" ? x : o.align === "center" ? x - w / 2 : x - w;
    gids.forEach((g, i) => { if (!face.used.has(g)) face.used.set(g, cps[i]); });
    const hex = gids.map((g) => g.toString(16).padStart(4, "0")).join("");
    // Glyphs are stored in visual order (like any browser-printed Persian PDF); ToUnicode lets viewers re-order for copy / search.
    this.ops.push(`BT ${colorOps(o.color ?? [0, 0, 0])} /${face.tag} ${f2(size)} Tf ${f2(x0)} ${f2(PAGE_H - yTop)} Td <${hex}> Tj ET`);
    return w;
  }
}

function unicodeOf(cp: number): string {
  // ToUnicode: map presentation forms back to the base letter so copy/search works.
  const base = String.fromCodePoint(cp).normalize("NFKC");
  return base;
}
function utf16hex(s: string): string {
  let out = "";
  for (const ch of s) { const c = ch.codePointAt(0)!; if (c > 0xffff) { const v = c - 0x10000; out += ((0xd800 + (v >> 10)).toString(16) + (0xdc00 + (v & 0x3ff)).toString(16)).toUpperCase(); } else out += c.toString(16).padStart(4, "0").toUpperCase(); }
  return out;
}

export class PdfDoc {
  pages: PdfPage[] = [];
  info: { title: string; author: string; creationDate: Date } = { title: "", author: "", creationDate: new Date() };
  addPage(): PdfPage { const p = new PdfPage(); this.pages.push(p); return p; }

  build(): Buffer {
    const objs: Buffer[] = [];
    const add = (body: Buffer | string): number => { objs.push(Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1")); return objs.length; };
    const stream = (dict: string, data: Buffer): Buffer => Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream", "latin1")]);
    const reserve = (): number => add("");
    const set = (id: number, body: Buffer | string) => { objs[id - 1] = Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1"); };

    const catalog = reserve(), pagesId = reserve();
    const { regular, bold } = getFaces();
    const fontIds: Record<string, number> = {};
    for (const face of [regular, bold]) {
      const name = face.tag === "FR" ? "Vazirmatn-Regular" : "Vazirmatn-Bold";
      const file = add(stream(`/Filter /FlateDecode /Length1 ${face.data.length}`, deflateSync(face.data)));
      const desc = add(`<< /Type /FontDescriptor /FontName /${name} /Flags 4 /FontBBox [${face.bbox.map((v) => Math.round(v * 1000 / face.upm)).join(" ")}] /ItalicAngle 0 ` +
        `/Ascent ${Math.round(face.ascent * 1000 / face.upm)} /Descent ${Math.round(face.descent * 1000 / face.upm)} /CapHeight 700 /StemV ${face.tag === "FB" ? 140 : 80} /FontFile2 ${file} 0 R >>`);
      const gids = [...face.used.keys()].sort((a, b) => a - b);
      const w = gids.map((g) => `${g} [${Math.round(face.adv[g] * 1000 / face.upm)}]`).join(" ");
      const cid = add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${desc} 0 R ` +
        `/DW 600 /W [${w}] /CIDToGIDMap /Identity >>`);
      const chunks: string[] = [];
      for (let i = 0; i < gids.length; i += 90) {
        const part = gids.slice(i, i + 90);
        chunks.push(`${part.length} beginbfchar\n${part.map((g) => `<${g.toString(16).padStart(4, "0").toUpperCase()}> <${utf16hex(unicodeOf(face.used.get(g)!))}>`).join("\n")}\nendbfchar`);
      }
      const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def ` +
        `1 begincodespacerange <0000> <FFFF> endcodespacerange\n${chunks.join("\n")}\nendcmap CMapName currentdict /CMap defineresource pop end end`;
      const tu = add(stream("", Buffer.from(cmap, "latin1")));
      fontIds[face.tag] = add(`<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${tu} 0 R >>`);
    }
    const pageIds: number[] = [];
    for (const page of this.pages) {
      const content = add(stream("/Filter /FlateDecode", deflateSync(Buffer.from(page.ops.join("\n"), "latin1"))));
      pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${f2(PAGE_W)} ${f2(PAGE_H)}] /Resources << /Font << /FR ${fontIds.FR} 0 R /FB ${fontIds.FB} 0 R >> >> /Contents ${content} 0 R >>`));
    }
    set(pagesId, `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);
    set(catalog, `<< /Type /Catalog /Pages ${pagesId} 0 R /Lang (fa-IR) /ViewerPreferences << /Direction /R2L >> >>`);
    const d = this.info.creationDate, pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `D:${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
    const u16 = (s: string) => `<FEFF${utf16hex(s)}>`;
    const infoId = add(`<< /Title ${u16(this.info.title)} /Author ${u16(this.info.author)} /Producer (Nafis Vam CRM) /CreationDate (${stamp}) >>`);
    const chunks: Buffer[] = [Buffer.from("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n", "latin1")];
    const offsets: number[] = [];
    let pos = chunks[0].length;
    objs.forEach((o, i) => {
      offsets.push(pos);
      const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), o, Buffer.from("\nendobj\n", "latin1")]);
      chunks.push(b); pos += b.length;
    });
    const xref = [`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)].join("");
    chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${infoId} 0 R >>\nstartxref\n${pos}\n%%EOF\n`, "latin1"));
    return Buffer.concat(chunks);
  }
}

/** Test helper: does the embedded regular face have a glyph for this code point? */
export function hasGlyph(cp: number): boolean { return getFaces().regular.cmap.has(cp) && getFaces().bold.cmap.has(cp); }
