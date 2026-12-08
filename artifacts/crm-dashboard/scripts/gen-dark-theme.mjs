#!/usr/bin/env node
/* t1069 «تم تیره»: generates src/theme/dark-generated.css from the light stylesheets.
 *
 * Every colour in the light CSS is mapped (role-aware: background / text / border) into the dark palette and emitted as an
 * override scoped to html[data-theme="dark"]. Nothing is emitted for the light theme, so the output is inert unless that
 * attribute is set (it is set only by the flag-gated DarkThemeBoot). Run:  node scripts/gen-dark-theme.mjs
 * The result is committed; the build does not run this script. Re-run it after changing light CSS colours.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(here, '../src');
const OUT = path.join(SRC, 'theme/dark-generated.css');

function loadPostcss() {
  const req = createRequire(import.meta.url);
  try { return req('postcss'); } catch { /* pnpm layout */ }
  let dir = here;
  for (let i = 0; i < 8; i++) {
    const pn = path.join(dir, 'node_modules/.pnpm');
    if (fs.existsSync(pn)) {
      const hit = fs.readdirSync(pn).find((d) => d.startsWith('postcss@'));
      if (hit) return createRequire(path.join(pn, hit, 'node_modules/')).call ? req(path.join(pn, hit, 'node_modules/postcss')) : null;
    }
    dir = path.dirname(dir);
  }
  throw new Error('postcss not found');
}
const postcss = loadPostcss();

/* ---------- colour maths (OKLab) ---------- */
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const delin = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function toLab([r, g, b]) {
  const R = lin(r), G = lin(g), B = lin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function fromLab([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [delin(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), delin(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), delin(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)];
}
const toLch = (rgb) => { const [L, a, b] = toLab(rgb); return [L, Math.hypot(a, b), (Math.atan2(b, a) * 180 / Math.PI + 360) % 360]; };
const inGamut = (rgb) => rgb.every((v) => v >= -0.0005 && v <= 1.0005);
function fromLch([L, C, h]) {
  let c = C;
  for (let i = 0; i < 40; i++) {
    const rgb = fromLab([L, c * Math.cos(h * Math.PI / 180), c * Math.sin(h * Math.PI / 180)]);
    if (inGamut(rgb)) return rgb.map((v) => Math.min(1, Math.max(0, v)));
    c *= 0.93;
  }
  return fromLab([L, 0, 0]).map((v) => Math.min(1, Math.max(0, v)));
}
const relLum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (a, b) => { const x = relLum(a), y = relLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const hex2 = (v) => Math.round(v * 255).toString(16).padStart(2, '0');
const toHex = (rgb) => `#${rgb.map(hex2).join('')}`;
const fromHexStr = (s) => {
  let h = s.slice(1);
  if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
  const n = (i) => parseInt(h.slice(i, i + 2), 16) / 255;
  return { rgb: [n(0), n(2), n(4)], a: h.length === 8 ? n(6) : 1 };
};

/* ---------- colour literal parsing ---------- */
const COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\([^()]*\)|\b(?:white|black)\b/g;
const NAMED = { white: '#ffffff', black: '#000000' };
function parseColor(tok) {
  const t = tok.trim().toLowerCase();
  if (NAMED[t]) return fromHexStr(NAMED[t]);
  if (t[0] === '#') return /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(t) ? fromHexStr(t) : null;
  const m = t.match(/^(rgba?|hsla?)\((.*)\)$/);
  if (!m) return null;
  const parts = m[2].replace(/\s*\/\s*/g, ' ').split(/[\s,]+/).filter(Boolean);
  if (parts.length < 3 || parts.some((p) => p.includes('var('))) return null;
  const num = (p, scale = 1) => (p.endsWith('%') ? parseFloat(p) / 100 * scale : parseFloat(p));
  let a = parts[3] !== undefined ? (parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])) : 1;
  if (Number.isNaN(a)) a = 1;
  if (m[1].startsWith('rgb')) {
    const rgb = parts.slice(0, 3).map((p) => (p.endsWith('%') ? parseFloat(p) / 100 : parseFloat(p) / 255));
    return rgb.some(Number.isNaN) ? null : { rgb, a };
  }
  const h = parseFloat(parts[0]) / 360, s = num(parts[1]), l = num(parts[2]);
  if ([h, s, l].some(Number.isNaN)) return null;
  const f = (n) => { const k = (n + h * 12) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return { rgb: [f(0), f(8), f(4)], a };
}
const fmt = (rgb, a) => (a >= 0.999 ? toHex(rgb) : `rgba(${rgb.map((v) => Math.round(v * 255)).join(',')},${Math.round(a * 1000) / 1000})`);

/* ---------- dark palette & role mapping ---------- */
export const PAL = {
  card: toLch(toHexRgb('#182040'))[0],        // OKLab L of the card surface #182040 (Armita r1: one step above #151B33)
  liftedSurface: toHexRgb('#263052'), // worst-case raised layer (#1E2647 / #263052): text must still pass AA on it
  minText: 4.6,
};
function toHexRgb(h) { return fromHexStr(h).rgb; }
const LIFT = PAL.liftedSurface;
const BASE_HUE = 268;

/* returns {rgb,a,keep} ; keep=true when the fill keeps (roughly) its light-theme lightness so text on it must not flip */
function mapBg(c) {
  const [L, C, h] = toLch(c.rgb);
  if (c.a < 0.05) return { ...c, keep: true };
  // translucent overlays (opaque-ish ones, alpha ≥ .9, go through the normal surface mapping below, alpha kept)
  if (c.a < 0.9) {
    if (L < 0.45 && c.a <= 0.14) return { rgb: [1, 1, 1], a: Math.min(0.2, c.a * 1.6), keep: true }; // dark hover tint → light veil
    if (L > 0.9) return { rgb: fromLch([PAL.card, 0.03, BASE_HUE]), a: c.a, keep: false };            // white veil → surface veil
    return { ...c, keep: true };
  }
  if (L < 0.3) return { ...c, keep: true };                       // navy / ink fills (sidebar, hero, tooltips)
  if (C >= 0.09 && L < 0.9) {                                       // saturated fills: brand blue, gold, green, red
    let L2 = L < 0.47 ? 0.47 + (0.47 - L) * 0.35 : L;
    if (L2 > 0.565 && !(h >= 35 && h <= 115)) L2 = 0.565;   // white text on red / green / teal / blue fills must stay AA (warm golds carry dark text)   // darker brand shades (hover / pressed) get lighter, as dark UIs do
    return { rgb: fromLch([L2, C, h]), a: 1, keep: true };
  }
  // light surfaces / tints / neutral greys
  const L2 = L >= 0.5 ? PAL.card + (1 - L) * 0.5 : L;
  const C2 = C < 0.012 ? 0.032 : Math.min(Math.max(C * 1.7, 0.03), 0.07);   // tints need more chroma at low lightness to stay visible
  const h2 = C < 0.008 ? BASE_HUE : h;
  return { rgb: fromLch([L2, C2, h2]), a: c.a, keep: false };
}
function mapFg(c, ctx) {
  if (c.a < 0.05) return c;
  const [L, C, h] = toLch(c.rgb);
  if (L >= 0.8) return c;                                           // white / near-white text sits on dark fills
  let L2 = 0.97 - L * 0.62;
  let C2 = Math.min(C * 0.92, 0.14);
  let rgb = fromLch([L2, C2, h]);
  for (let i = 0; i < 30 && contrast(rgb, LIFT) < PAL.minText; i++) { L2 += 0.012; rgb = fromLch([L2, C2 * 0.97, h]); }
  return { rgb, a: c.a };
}
function mapBorder(c) {
  if (c.a < 0.05) return c;
  const [L, C, h] = toLch(c.rgb);
  if (c.a < 1 && L < 0.4) return { rgb: [1, 1, 1], a: Math.min(0.28, Math.max(c.a, 0.1) * 1.2) };
  if (L >= 0.5) {
    const L2 = Math.min(0.55, 0.21 + (1 - L) * 0.95 + 0.04);
    return { rgb: fromLch([L2, Math.min(C * 0.8, 0.07), C < 0.012 ? BASE_HUE : h]), a: c.a };
  }
  if (L < 0.3 && C < 0.04) return { rgb: fromLch([0.4, 0.03, BASE_HUE]), a: c.a };
  return { rgb: fromLch([Math.max(L, C >= 0.09 ? 0.56 : 0.45), Math.min(C, 0.15), h]), a: c.a };
}
function mapShadow(c) {
  const [L, C, h] = toLch(c.rgb);
  if (C >= 0.08 && L < 0.6) return { rgb: fromLch([0.7, Math.min(C, 0.14), h]), a: Math.min(1, c.a * 1.0) };   // brand focus rings
  return c;
}
const MAPPERS = { bg: mapBg, fg: mapFg, border: mapBorder, shadow: mapShadow };

/* ---------- handwritten token overrides (role → colour) ---------- */
const TOKEN_OVERRIDE = {
  'nf-surface': { bg: '#0D1224' },
  'nf-surface-2': { bg: '#1E2647' },
  'nf-brand-50': { bg: '#222C58' },
  'paper': { bg: '#0D1224' },
  'nf-ink': { fg: '#E8ECF8', bg: '#2A3560' },
  'nf-ink-soft': { fg: '#BCC5DC', bg: '#34406E' },
  'nf-ink-muted': { fg: '#9DA9C6' },
  'nf-ink-faint': { fg: '#8591B0' },
  'nf-line': { border: '#2C3659', bg: '#2C3659' },
  'nf-line-soft': { border: '#232C4B', bg: '#232C4B' },
  'nf-line-strong': { border: '#3F4B77', bg: '#3F4B77' },
  'ink-deep': { fg: '#E8ECF8' },
  'ink-soft': { fg: '#BCC5DC' },
};

/* ---------- gather light tokens ---------- */
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (e.name.endsWith('.css')) files.push(p);
  }
})(SRC);
const EXCLUDE = [/theme\/dark-/, /customer-portal\//, /fonts\.css$/];
const sources = files.filter((f) => !EXCLUDE.some((re) => re.test(f))).sort();

const TOKEN_RE = /^--(nf-[a-z0-9-]+|paper|ink-deep|ink-soft|cr-[a-z0-9-]+)$/;
const lightTokens = new Map(); // name -> raw value (first :root definition wins, root-level theme file first)
const parsedAll = new Map();
const pinned = [path.join(SRC, 'theme/nafis-theme.css'), path.join(SRC, 'theme/tokens.css')];
for (const f of [...pinned, ...sources.filter((s) => !pinned.includes(s))]) {
  let root;
  try { root = postcss.parse(fs.readFileSync(f, 'utf8'), { from: f }); }
  catch { // a few legacy files contain literal "\\n" sequences between rules; parse them with real newlines
    try { root = postcss.parse(fs.readFileSync(f, 'utf8').replace(/\\n/g, '\n'), { from: f }); console.warn('lenient parse:', path.relative(SRC, f)); }
    catch (e) { console.warn('SKIPPED (unparsable):', path.relative(SRC, f), e.reason); continue; }
  }
  parsedAll.set(f, root);
  root.walkRules((rule) => {
    if (rule.selector.trim() !== ':root' && !pinned.includes(f)) return;
    if (rule.selector.trim() !== ':root') return;
    rule.walkDecls(/^--/, (d) => { const n = d.prop.slice(2); if (TOKEN_RE.test(d.prop) && !lightTokens.has(n)) lightTokens.set(n, d.value.trim()); });
  });
}
// second pass: tokens only defined locally (e.g. --nf-brand-400, --nf-white): first definition anywhere
for (const [f, root] of parsedAll) root.walkDecls(/^--nf-/, (d) => { const n = d.prop.slice(2); if (TOKEN_RE.test(d.prop) && !lightTokens.has(n)) lightTokens.set(n, d.value.trim()); });

function resolveToken(name, depth = 0) {
  const v = lightTokens.get(name); if (v === undefined || depth > 5) return null;
  const m = v.match(/^var\(--([a-z0-9-]+)\s*(?:,\s*(.*))?\)$/);
  if (m) return resolveToken(m[1], depth + 1) ?? m[2] ?? null;
  return v;
}
const ROLES = ['bg', 'fg', 'border'];
const darkTokenDefs = [];            // [`--nfd-x-bg`, value]
const tokenKind = new Map();         // name -> 'color' | 'shadow'
const tokenKeep = new Map();         // `${name}:${role}` -> keep flag
for (const name of lightTokens.keys()) {
  if (/^nf-(radius|dur|font|control|sidebar|bottom|call-focus)/.test(name)) continue;
  const raw = resolveToken(name); if (!raw) continue;
  const col = parseColor(raw);
  if (col) {
    tokenKind.set(name, 'color');
    for (const role of ROLES) {
      const ov = TOKEN_OVERRIDE[name]?.[role];
      let out;
      if (ov) { const p = fromHexStr(ov); out = { ...p, keep: false }; }
      else out = MAPPERS[role](col);
      tokenKeep.set(`${name}:${role}`, Boolean(out.keep));
      darkTokenDefs.push([`--nfd-${name}-${role}`, fmt(out.rgb, out.a)]);
    }
  } else if (/shadow|ring/.test(name)) {
    tokenKind.set(name, 'shadow');
    const v = mapColorsIn(raw, 'shadow');
    if (v !== raw) darkTokenDefs.push([`--nfd-${name}-shadow`, v]);
  }
}

/* local custom-property aliases (e.g. --sh-brand: var(--nf-brand-600)) with a single distinct definition are inlined at their use sites,
 * so the role (background / text / border) of the consumer decides the dark colour, not the name of the alias. */
const aliasVals = new Map(); // name -> Set(values)
for (const [file, root] of parsedAll) {
  if (EXCLUDE.some((re) => re.test(file))) continue;
  root.walkDecls(/^--/, (d) => {
    if (TOKEN_RE.test(d.prop)) return;
    const v = d.value.trim();
    if (!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|var\(--(nf-|paper|ink-)/.test(v)) return;
    if (!aliasVals.has(d.prop)) aliasVals.set(d.prop, new Set());
    aliasVals.get(d.prop).add(v);
  });
}
const ALIAS = new Map([...aliasVals].filter(([, set]) => set.size === 1).map(([k, set]) => [k.slice(2), [...set][0]]));
const aliasDepth = { n: 0 };

/* ---------- value rewriting ---------- */
function mapColorsIn(value, role, opts = {}) {
  // protect url(...) and quoted strings
  const keep = [];
  let v = value.replace(/url\([^)]*\)|"[^"]*"|'[^']*'/g, (m) => { keep.push(m); return `\u0000${keep.length - 1}\u0000`; });
  v = v.replace(COLOR_RE, (tok, off) => {
    if (/^(white|black)$/.test(tok) && /[\w-]$/.test(v.slice(Math.max(0, off - 1), off))) return tok;
    const c = parseColor(tok); if (!c) return tok;
    const out = MAPPERS[role](c, opts);
    return fmt(out.rgb, out.a);
  });
  return v.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]);
}
function substituteVars(value, role) {
  let changed = false, keepAll = true, hadVar = false;
  const out = value.replace(/var\(\s*--([a-z0-9-]+)\s*(,\s*([^()]*(?:\([^()]*\)[^()]*)*))?\)/g, (m, name, _c, fb) => {
    if (ALIAS.has(name) && aliasDepth.n < 4 && !tokenKind.has(name)) {
      aliasDepth.n++;
      try {
        const inner = substituteVars(ALIAS.get(name), role);
        const mapped = mapColorsIn(inner.out, role === 'shadow' ? 'border' : role);
        changed = true; hadVar = true; keepAll = keepAll && inner.keep;
        return mapped;
      } finally { aliasDepth.n--; }
    }
    const kind = tokenKind.get(name);
    if (!kind) return m;
    changed = true; hadVar = true;
    const r = kind === 'shadow' ? 'shadow' : role === 'shadow' ? 'border' : role;
    if (kind === 'color') { keepAll = keepAll && tokenKeep.get(`${name}:${r}`); }
    if (kind === 'shadow' && !darkTokenDefs.some(([k]) => k === `--nfd-${name}-shadow`)) return m;
    const fbMapped = fb !== undefined ? mapColorsIn(fb, r === 'shadow' ? 'shadow' : role) : undefined;
    return `var(--nfd-${name}-${r}${fbMapped !== undefined ? `, ${fbMapped}` : ''})`;
  });
  return { out, changed, keep: hadVar && keepAll };
}

const BG_PROPS = /^(background|background-color|background-image|stop-color|accent-color)$/;
const FG_PROPS = /^(color|-webkit-text-fill-color|caret-color|text-decoration-color|fill|stroke|column-rule-color)$/;
const BORDER_PROPS = /^(border|border-(top|right|bottom|left|inline|block|inline-start|inline-end|block-start|block-end)(-color)?|border-color|outline|outline-color|column-rule)$/;
const SHADOW_PROPS = /^(box-shadow|filter|drop-shadow)$/;
const roleOf = (prop) => (BG_PROPS.test(prop) ? 'bg' : FG_PROPS.test(prop) ? 'fg' : BORDER_PROPS.test(prop) ? 'border' : SHADOW_PROPS.test(prop) ? 'shadow' : null);
/* a local custom property takes the role of the declarations that consume it (--b → background, --c → color); the name only decides when unused */
const USAGE = new Map();
for (const [file, root] of parsedAll) {
  if (EXCLUDE.some((re) => re.test(file))) continue;
  root.walkDecls((d) => {
    const r = roleOf(d.prop); if (!r || r === 'shadow') return;
    for (const m of d.value.matchAll(/var\(\s*(--[a-z0-9-]+)/g)) { if (!USAGE.has(m[1])) USAGE.set(m[1], new Set()); USAGE.get(m[1]).add(r); }
  });
}
function customPropRole(prop) {
  const u = USAGE.get(prop);
  if (u && u.size === 1) return [...u][0];
  if (u && u.has('fg')) return 'fg';
  if (u && u.size) return [...u][0];
  if (/(bg|background|surface|fill|tint|-50\b|-soft-bg)/.test(prop)) return 'bg';
  if (/(line|border|ring|stroke|outline)/.test(prop)) return 'border';
  return 'fg';
}

/* ---------- rule processing ---------- */
const stats = { rules: 0, decls: 0 };
/** colours in the author's value, ignoring var() fallbacks (those are only used when the token is missing) */
function stripVarFallbacks(v) { let o = v, prev; do { prev = o; o = o.replace(/var\(\s*--[a-z0-9-]+\s*,[^()]*(?:\([^()]*\)[^()]*)*\)/g, 'var(--x)'); } while (o !== prev); return o; }
function declOverride(d, ruleKeepBg) {
  let role = roleOf(d.prop);
  const isCustom = d.prop.startsWith('--');
  if (isCustom) { if (TOKEN_RE.test(d.prop) || ALIAS.has(d.prop.slice(2))) return null; role = customPropRole(d.prop); }
  if (!role) return null;
  // Cascade safety: an unchanged colour declaration is still emitted (e.g. «color:#fff» on .is-over must beat the dark colour that a
  // sibling rule such as «.is-close, .is-over» gets), so every colour-role declaration of a rule is carried over.
  const same = { prop: d.prop, value: d.value, important: d.important, keep: false };
  if (role === 'fg' && ruleKeepBg) return same;
  const sub = substituteVars(d.value, role);
  const mapped = mapColorsIn(sub.out, role);
  return { prop: d.prop, value: mapped, important: d.important, keep: sub.keep };
}
const SKIP_AT = /^(keyframes|-webkit-keyframes|font-face|property|counter-style|page)$/;
const outBlocks = []; // strings
function atChain(node) {
  const chain = [];
  for (let p = node.parent; p && p.type !== 'root'; p = p.parent) {
    if (p.type === 'atrule') {
      if (SKIP_AT.test(p.name)) return null;
      if (p.name === 'media' && /print/.test(p.params)) return null;
      chain.unshift(`@${p.name} ${p.params}`.trim());
    } else if (p.type === 'rule') return null; // nested rules: not generated
  }
  return chain;
}
function prefixSelector(sel) {
  const s = sel.trim();
  if (/\.dark\b|\[data-theme/.test(s)) return null;
  const P = 'html[data-theme="dark"]';
  if (/^:root\b/.test(s)) return s.replace(/^:root/, P);
  if (/^html\b/.test(s)) return s.replace(/^html/, P);
  return `${P} ${s}`;
}
for (const [file, root] of parsedAll) {
  if (EXCLUDE.some((re) => re.test(file))) continue;
  const rel = path.relative(SRC, file);
  root.walkRules((rule) => {
    const chain = atChain(rule); if (!chain) return;
    if (rule.selectors.some((s) => /^:root$/.test(s.trim()))) {
      // token definitions are handled through --nfd-*; still emit non-token custom colour props
    }
    // decide whether this rule's background keeps its light lightness (fills): then text colours stay as authored
    let keepBg = false, hasBg = false;
    rule.each((d) => {
      if (d.type !== 'decl' || roleOf(d.prop) !== 'bg') return;
      const sub = substituteVars(d.value, 'bg');
      const cols = (stripVarFallbacks(d.value).match(COLOR_RE) || []).map(parseColor).filter(Boolean).filter((c) => c.a > 0.5);
      const lit = cols.map((c) => mapBg(c));
      if (sub.keep || lit.some((x) => x.keep && x.a >= 1)) { keepBg = true; hasBg = true; }
      else if (cols.length || sub.changed) hasBg = true;
    });
    const decls = [];
    rule.each((d) => { if (d.type === 'decl') { const o = declOverride(d, keepBg); if (o) decls.push(o); } });
    if (!decls.length) return;
    const sels = rule.selectors.map(prefixSelector).filter(Boolean);
    if (!sels.length) return;
    stats.rules++; stats.decls += decls.length;
    const body = decls.map((x) => `${x.prop}:${x.value}${x.important ? ' !important' : ''}`).join(';');
    let block = `${sels.join(',')}{${body}}`;
    for (let i = chain.length - 1; i >= 0; i--) block = `${chain[i]}{${block}}`;
    outBlocks.push({ rel, block });
  });
}

/* ---------- inline styles / SVG attributes in TSX (React serialises style="color: rgb(r, g, b)") ---------- */
const inlineRules = new Map(); // selector -> declaration
const rgbStr = (c) => `rgb(${c.rgb.map((v) => Math.round(v * 255)).join(', ')})`;
const rgbaStr = (c) => (c.a >= 1 ? rgbStr(c) : `rgba(${c.rgb.map((v) => Math.round(v * 255)).join(', ')}, ${+c.a.toFixed(3)})`);
const INLINE_ROLE = { color: 'fg', background: 'bg', backgroundColor: 'bg', borderColor: 'border', border: 'border', borderTop: 'border', borderBottom: 'border', borderLeft: 'border', borderRight: 'border', outline: 'border', fill: 'fg', stroke: 'fg' };
(function scanTsx() {
  const tsx = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const q = path.join(d, e.name); if (e.isDirectory()) walk(q); else if (/\.tsx$/.test(e.name) && !/customer-portal\//.test(q)) tsx.push(q); } })(SRC);
  for (const f of tsx) {
    const src = fs.readFileSync(f, 'utf8');
    for (const objM of src.matchAll(/style=\{\{([^}]*)\}\}/g)) {
      const body = objM[1];
      const props = [...body.matchAll(/\b([a-zA-Z]+)\s*:\s*(['"`])([^'"`$]*?)\2/g)].map((m) => ({ prop: m[1], val: m[3] }));
      const bgs = props.filter((p) => INLINE_ROLE[p.prop] === 'bg');
      const keepBg = bgs.some((p) => (p.val.match(COLOR_RE) || []).map(parseColor).filter(Boolean).some((c) => c.a >= 1 && mapBg(c).keep));
      for (const { prop, val } of props) {
        const role = INLINE_ROLE[prop]; if (!role) continue;
        if (role === 'fg' && keepBg) continue;
        for (const vm of val.matchAll(/var\(--(nf-[a-z0-9-]+)\s*(?:,[^)]*)?\)/g)) {   // inline style="color: var(--nf-ink-muted)"
          if (tokenKind.get(vm[1]) !== 'color') continue;
          const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          const dv = `var(--nfd-${vm[1]}-${role})`;
          if (role === 'border') { for (const sel of [`[style*="${vm[0]}"]`]) inlineRules.set(sel, `border-color:${dv} !important`); }
          else { inlineRules.set(`[style^="${kebab}: ${vm[0]}"]`, `${kebab}:${dv} !important`); inlineRules.set(`[style*="; ${kebab}: ${vm[0]}"]`, `${kebab}:${dv} !important`); }
        }
        for (const tok of val.match(COLOR_RE) || []) {
          const c = parseColor(tok); if (!c || c.a < 0.05) continue;
          const out = MAPPERS[role](c);
          if (rgbaStr(out) === rgbaStr(c)) continue;
          const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          const key = rgbaStr(c);
          const put = (sel, decl) => inlineRules.set(sel, decl);
          if (role === 'border') { put(`[style*="solid ${key}"]`, `border-color:${fmt(out.rgb, out.a)} !important`); put(`[style*="dashed ${key}"]`, `border-color:${fmt(out.rgb, out.a)} !important`); put(`[style*="${kebab}-color: ${key}"]`, `border-color:${fmt(out.rgb, out.a)} !important`); }
          else { put(`[style^="${kebab}: ${key}"]`, `${kebab}:${fmt(out.rgb, out.a)} !important`); put(`[style*="; ${kebab}: ${key}"]`, `${kebab}:${fmt(out.rgb, out.a)} !important`); }
        }
      }
    }
    for (const m of src.matchAll(/\b(fill|stroke)=(["'])(#[0-9a-fA-F]{3,8})\2/g)) {
      const c = parseColor(m[3]); if (!c) continue;
      const out = mapFg(c); if (fmt(out.rgb, out.a) === fmt(c.rgb, c.a)) continue;
      inlineRules.set(`[${m[1]}="${m[3]}"]`, `${m[1]}:${fmt(out.rgb, out.a)}`);
    }
  }
})();

/* ---------- bundle order ----------
 * Equal-specificity rules in different files are resolved by the bundler's CSS order (static import graph from main.tsx, depth-first,
 * then lazy chunks in order of appearance). The dark overrides must keep that relative order, so blocks are emitted in the same order. */
const EXTS = ['', '.ts', '.tsx', '.mjs', '.js', '.css', '/index.ts', '/index.tsx'];
function resolveImport(from, spec) {
  let base;
  if (spec.startsWith('@/')) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
  else return null;
  for (const e of EXTS) { const q = base + e; if (fs.existsSync(q) && fs.statSync(q).isFile()) return q; }
  return null;
}
const cssOrder = []; const seenMod = new Set(); const lazyQueue = [];
function visit(file, lazy) {
  if (seenMod.has(file)) return; seenMod.add(file);
  if (file.endsWith('.css')) { cssOrder.push(path.relative(SRC, file)); return; }
  if (!/\.(tsx?|mjs|js)$/.test(file)) return;
  const src = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const stat = [], dyn = [];
  for (const m of src.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[^'"\n;]*?\sfrom\s+)?['"]([^'"]+)['"]/g)) stat.push(m[1]);
  for (const m of src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) dyn.push(m[1]);
  for (const spec of stat) { const r = resolveImport(file, spec); if (r) visit(r, lazy); }
  for (const spec of dyn) { const r = resolveImport(file, spec); if (r && !/theme\/dark/.test(r)) lazyQueue.push(r); }
}
visit(path.join(SRC, 'main.tsx'), false);
for (let i = 0; i < lazyQueue.length; i++) visit(lazyQueue[i], true);
const orderIdx = new Map(cssOrder.map((r, i) => [r, i]));
console.log(`bundle order: ${cssOrder.length} stylesheets reachable from main.tsx`);
outBlocks.sort((a, b) => (orderIdx.get(a.rel) ?? 1e6) - (orderIdx.get(b.rel) ?? 1e6) || 0);   // stable: keeps source order within a file

/* ---------- emit ---------- */
let css = `/* GENERATED by scripts/gen-dark-theme.mjs — do not edit by hand (t1069 «تم تیره»).\n * Every rule is scoped to html[data-theme="dark"]; with the flag OFF that attribute is never set, so this file has no effect. */\n`;
css += `html[data-theme="dark"]{\n${darkTokenDefs.map(([k, v]) => `  ${k}:${v};`).join('\n')}\n}\n`;
let last = '';
for (const { rel, block } of outBlocks) { if (rel !== last) { css += `/* ${rel} */\n`; last = rel; } css += `${block}\n`; }
css += `/* inline styles & SVG attributes found in TSX */\n`;
for (const [sel, decl] of [...inlineRules].sort()) css += `html[data-theme="dark"] ${sel}{${decl}}\n`;
fs.writeFileSync(OUT, css);
console.log(`dark-generated.css: ${inlineRules.size} inline rules, ${stats.rules} rules, ${stats.decls} declarations, ${darkTokenDefs.length} token vars, ${(css.length / 1024).toFixed(0)} KB`);
