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
