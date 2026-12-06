#!/usr/bin/env node
// t1032: customer portal uses the self-hosted variable Vazirmatn from fonts.css, not Estedad or local static faces.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const portal = readFileSync(join(root, "src/customer-portal/portal.css"), "utf8");
const nfp = readFileSync(join(root, "src/customer-portal/nfp.css"), "utf8");
const fonts = readFileSync(join(root, "src/fonts.css"), "utf8");
const html = readFileSync(join(root, "index.html"), "utf8");

const fail = (m) => { console.error("FAIL", m); process.exit(1); };

if (/Estedad/.test(portal)) fail("portal.css still references Estedad");
const faces = [...portal.matchAll(/font-family:\s*([^;]+);/g)].map((m) => m[1]);
if (faces.length < 2) fail("expected .cp and .cp-sheet font-family in portal.css");
for (const f of faces) {
  if (!/Vazirmatn/.test(f)) fail(`portal font-family missing Vazirmatn: ${f}`);
}

if (/^@font-face/m.test(nfp)) fail("nfp.css still declares @font-face (use fonts.css)");
if (!nfp.includes("--nf-font-sans: 'Vazirmatn'")) fail("nfp --nf-font-sans is not Vazirmatn");

if (!/font-weight:\s*100\s+900/.test(fonts) || !/vazirmatn-arabic-84a382e4\.woff2/.test(fonts)) {
  fail("fonts.css is missing the self-hosted variable Vazirmatn arabic face");
}
if (!html.includes("vazirmatn-arabic-84a382e4.woff2") || !html.includes('rel="preload"')) {
  fail("index.html is missing Vazirmatn preload (portal shares this entry)");
}

console.log("t1032-portal-font-fixture ok");

// Amounts: Persian thousands separator U+066C via the CRM faNum helper.
import { readdirSync } from "node:fs";
const formatSrc = readFileSync(join(root, "src/features/my-performance-v12/format.ts"), "utf8");
if (!formatSrc.includes("export const FA_THOUSANDS = '\\u066C'") && !formatSrc.includes('export const FA_THOUSANDS = "\\u066C"')) {
  if (!formatSrc.includes("FA_THOUSANDS = '\\u066C'")) fail("CRM faNum is missing FA_THOUSANDS U+066C");
}
const ui = readFileSync(join(root, "src/customer-portal/PortalUi.tsx"), "utf8");
if (!ui.includes("from '@/features/my-performance-v12/format'")) fail("PortalUi does not import the CRM faNum helper");
if (!ui.includes("export const money = (value: number) => faNum(Math.round(value))")) fail("PortalUi.money is not wired to faNum");
if (ui.includes("toLocaleString('fa-IR')")) fail("PortalUi.money still uses toLocaleString('fa-IR')");

const portalDir = join(root, "src/customer-portal");
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => {
  const p = join(d, e.name);
  return e.isDirectory() ? walk(p) : [p];
});
for (const file of walk(portalDir)) {
  if (!/\.(ts|tsx)$/.test(file)) continue;
  const src = readFileSync(file, "utf8");
  if (src.includes("toLocaleString('fa-IR')")) fail(`${file.replace(root + "/", "")} still formats numbers with toLocaleString('fa-IR')`);
}

// faNum output for the amounts Armita quoted
const { faNum, FA_THOUSANDS } = await import("../src/features/my-performance-v12/format.ts");
if (FA_THOUSANDS !== "\u066C") fail(`FA_THOUSANDS is ${JSON.stringify(FA_THOUSANDS)}, expected U+066C`);
if (faNum(160_000_000) !== "۱۶۰٬۰۰۰٬۰۰۰") fail(`faNum(160000000)=${faNum(160_000_000)}`);
if (faNum(10_474_661) !== "۱۰٬۴۷۴٬۶۶۱") fail(`faNum(10474661)=${faNum(10_474_661)}`);
if (faNum(160_000_000).includes(",") || faNum(160_000_000).includes("\u060C")) fail("faNum still contains a Latin or Arabic comma");

console.log("t1032-portal-amounts ok");
