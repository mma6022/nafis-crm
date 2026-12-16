/**
 * t1227 «مانیتورینگ کاربران» — shared rrweb masking config + helpers.
 * Dependency-free on purpose so the api-server fixture can import and unit-test it in Node.
 * Rule: a password, OTP, API key or any field marked .mon-mask / [data-mon-mask] (e.g. the Emzami creds,
 * AI keys, and the other masked admin-secret fields) must NEVER appear in the relayed rrweb events.
 */
export const MONITOR_MASK_CLASS = "mon-mask";
export const MONITOR_MASK_ATTR = "data-mon-mask";
export const MONITOR_BLOCK_CLASS = "mon-block"; // never record this subtree at all
export const MONITOR_IGNORE_CLASS = "mon-ignore"; // record element but never its input value
export const MASK_CHAR = "\u2022";

/** Field name / id / autocomplete substrings that are always treated as secret, even without the class. */
export const SENSITIVE_NAME_RE = /(password|passwd|pwd|otp|one[-_]?time|verification|secret|api[-_]?key|apikey|token|cvv|cvc|pin|national[-_]?code|nationalcode|codemelli)/i;
const SENSITIVE_AUTOCOMPLETE_RE = /(one-time-code|current-password|new-password|cc-number|cc-csc)/i;

type Attrs = {
  type?: string; name?: string; id?: string; className?: string; autocomplete?: string;
  getAttribute?: (n: string) => string | null;
  hasAttribute?: (n: string) => boolean;
  classList?: { contains?: (c: string) => boolean };
};

function attr(el: Attrs, name: string): string {
  const direct = (el as Record<string, unknown>)[name === "class" ? "className" : name === "autocomplete" ? "autocomplete" : name];
  if (typeof direct === "string" && direct) return direct;
  try { return el.getAttribute?.(name) ?? ""; } catch { return ""; }
}

/** True for password inputs and anything explicitly marked sensitive. Tolerant of partial element shapes (for tests). */
export function isSensitiveInput(element: unknown): boolean {
  if (!element || typeof element !== "object") return false;
  const el = element as Attrs;
  const type = (attr(el, "type") || "").toLowerCase();
  if (type === "password") return true;
  const cls = attr(el, "class");
  if (cls && cls.split(/\s+/).includes(MONITOR_MASK_CLASS)) return true;
  try { if (el.classList?.contains?.(MONITOR_MASK_CLASS)) return true; } catch { /* ignore */ }
  try { if (el.hasAttribute?.(MONITOR_MASK_ATTR)) return true; } catch { /* ignore */ }
  if (attr(el, MONITOR_MASK_ATTR)) return true;
  if (SENSITIVE_NAME_RE.test(attr(el, "name")) || SENSITIVE_NAME_RE.test(attr(el, "id"))) return true;
  if (SENSITIVE_AUTOCOMPLETE_RE.test(attr(el, "autocomplete"))) return true;
  return false;
}

export function maskValue(text: string): string {
  const n = text ? text.length : 0;
  return MASK_CHAR.repeat(Math.min(Math.max(n, 0), 32));
}

/**
 * rrweb maskInputFn: replace the value of any sensitive field with dots; leave ordinary fields untouched.
 * rrweb 2.0.0-alpha.4 calls maskInputFn(value) WITHOUT the element, and only for input types listed in
 * maskInputOptions. The vendored bundle (vendor/rrweb.js) is patched so every input/textarea value goes
 * through maskInputFn(value, element). Fail closed: with no element, mask.
 */
export function monitorMaskInputFn(text: string, element?: unknown): string {
  if (!element || typeof element !== "object") return maskValue(text);
  return isSensitiveInput(element) ? maskValue(text) : text;
}

export type MonitorRecordMaskOptions = {
  maskAllInputs: boolean;
  maskInputOptions: { password: boolean };
  maskInputFn: (text: string, element: unknown) => string;
  maskTextClass: string;
  blockClass: string;
  ignoreClass: string;
};

/** The exact masking options passed to rrweb.record on every client. */
export function buildRecordMaskOptions(): MonitorRecordMaskOptions {
  return {
    maskAllInputs: false,
    maskInputOptions: { password: true },
    maskInputFn: monitorMaskInputFn,
    maskTextClass: MONITOR_MASK_CLASS,
    blockClass: MONITOR_BLOCK_CLASS,
    ignoreClass: MONITOR_IGNORE_CLASS,
  };
}
