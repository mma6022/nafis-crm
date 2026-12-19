/**
 * Visual Instagram Channel Publishing (Graph API v21.0) & Scheduled Publishing helpers
 * for «ارسال پیام در کانال‌ها» (flag.social_channels_schedule_v1, default OFF).
 *
 * - Jalali date + Tehran (Asia/Tehran, UTC+03:30) time ↔ UTC ISO conversion
 * - Safe uploaded media storage (images & videos) for public HTTPS resolution by Meta Graph API
 * - 2-step Instagram Content Publishing pipeline (container → status poll → media_publish, + carousel children)
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { databasePath, execute, queryRow } from "./crm-db";
import { resolveCrmDataDir } from "./crm-data-dir";
import { metaKycPublicBaseUrl } from "./meta-kyc";
import { IG_GRAPH_BASE } from "./instagram-bot";

export type IgPostFormat = "photo" | "reel" | "carousel";

export type SbMediaItem = {
  token: string;
  kind: "image" | "video";
  mimeType: string;
  filename: string;
  size: number;
  url: string;
};

export const SB_MEDIA_MAX_BYTES = 25 * 1024 * 1024; // 25 MB
export const SB_IG_CAPTION_MAX = 2200;

const ALLOWED_MEDIA_MIMES: Record<string, { kind: "image" | "video"; ext: string }> = {
  "image/jpeg": { kind: "image", ext: ".jpg" },
  "image/jpg": { kind: "image", ext: ".jpg" },
  "image/png": { kind: "image", ext: ".png" },
  "image/webp": { kind: "image", ext: ".webp" },
  "video/mp4": { kind: "video", ext: ".mp4" },
  "video/quicktime": { kind: "video", ext: ".mov" },
};

let publicBaseUrlImpl: () => string = () => metaKycPublicBaseUrl();
export const setSbPublicBaseUrl = (f: (() => string) | null) => {
  publicBaseUrlImpl = f ?? (() => metaKycPublicBaseUrl());
};
export const sbPublicBaseUrl = () => publicBaseUrlImpl().replace(/\/+$/, "");

let igPollDelayMs = 2000;
export const setSbIgPollDelayMs = (ms: number | null) => {
  igPollDelayMs = ms == null ? 2000 : Math.max(0, ms);
};

/* ---------------- Jalali / Tehran timezone helpers ---------------- */

const TEHRAN_OFFSET_MS = (3 * 60 + 30) * 60 * 1000; // Iran abolished DST in 2022; Asia/Tehran is permanently UTC+03:30

const persianUtcFmt = new Intl.DateTimeFormat("en-US-u-ca-persian-nu-latn", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  timeZone: "UTC",
});

export function toAsciiDigits(s: string): string {
  return String(s ?? "")
    .replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660));
}

function persianPartsUtc(date: Date): { year: number; month: number; day: number } {
  const map: Record<string, number> = {};
  for (const part of persianUtcFmt.formatToParts(date)) {
    if (part.type !== "literal") map[part.type] = Number(part.value);
  }
  return { year: map.year, month: map.month, day: map.day };
}

function findGregorianUtcMidnight(year: number, month: number, day: number): Date | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1390 ||
    year > 1500 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const searchStart = Date.UTC(year + 621, 1, 15);
  for (let offset = 0; offset < 410; offset += 1) {
    const candidate = new Date(searchStart + offset * 86_400_000);
    const parts = persianPartsUtc(candidate);
    if (parts.year === year && parts.month === month && parts.day === day) return candidate;
  }
  return null;
}

/**
 * Converts a Jalali date ("1405/09/29" or "۱۴۰۵/۰۹/۲۹") and Tehran time ("14:30" or "۱۴:۳۰")
 * into a UTC ISO-8601 timestamp string. Returns null if invalid.
 */
export function jalaliTehranToUtcIso(jalaliDate: string, tehranTime: string): string | null {
  const dStr = toAsciiDigits(jalaliDate).trim();
  const tStr = toAsciiDigits(tehranTime).trim();
  const dm = /^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/.exec(dStr);
  const tm = /^(\d{1,2}):(\d{2})$/.exec(tStr);
  if (!dm || !tm) return null;
  const year = Number(dm[1]), month = Number(dm[2]), day = Number(dm[3]);
  const hour = Number(tm[1]), minute = Number(tm[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const gregMidnight = findGregorianUtcMidnight(year, month, day);
  if (!gregMidnight) return null;
  const tehranMs = gregMidnight.getTime() + (hour * 60 + minute) * 60_000;
  const utcMs = tehranMs - TEHRAN_OFFSET_MS;
  return new Date(utcMs).toISOString();
}

/** Formats a UTC ISO timestamp as Jalali date + Tehran HH:MM (Latin digits). */
export function utcIsoToJalaliTehran(utcIso: string): { jalaliDate: string; tehranTime: string } | null {
  const d = new Date(utcIso);
  if (Number.isNaN(d.getTime())) return null;
  const tehran = new Date(d.getTime() + TEHRAN_OFFSET_MS);
  const p = persianPartsUtc(tehran);
  const jalaliDate = `${p.year}/${String(p.month).padStart(2, "0")}/${String(p.day).padStart(2, "0")}`;
  const tehranTime = `${String(tehran.getUTCHours()).padStart(2, "0")}:${String(tehran.getUTCMinutes()).padStart(2, "0")}`;
  return { jalaliDate, tehranTime };
}

/**
 * Resolves scheduling input from either:
 *  - body.scheduledAt (ISO-8601 UTC or offset timestamp)
 *  - body.scheduleJalali + body.scheduleTime (Tehran local time)
 */
export function parseScheduleInput(body: any): { scheduled: boolean; utcIso: string | null; error?: string } {
  const hasIso = typeof body?.scheduledAt === "string" && body.scheduledAt.trim().length > 0;
  const hasJalali =
    (typeof body?.scheduleJalali === "string" && body.scheduleJalali.trim().length > 0) ||
    (typeof body?.scheduleTime === "string" && body.scheduleTime.trim().length > 0);
  if (!hasIso && !hasJalali) return { scheduled: false, utcIso: null };

  if (hasJalali) {
    const j = String(body?.scheduleJalali ?? "").trim();
    const t = String(body?.scheduleTime ?? "").trim();
    const iso = jalaliTehranToUtcIso(j, t);
    if (!iso) return { scheduled: true, utcIso: null, error: "تاریخ شمسی یا ساعت انتشار معتبر نیست." };
    return { scheduled: true, utcIso: iso };
  }

  const d = new Date(String(body.scheduledAt).trim());
  if (Number.isNaN(d.getTime())) return { scheduled: true, utcIso: null, error: "زمان انتشار نامعتبر است." };
  return { scheduled: true, utcIso: d.toISOString() };
}

/* ---------------- Media Upload & Storage ---------------- */

function socialMediaDir(): string {
  const root = path.join(resolveCrmDataDir(databasePath), "social-channel-media");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  return root;
}

export function sbStoreMedia(
  userId: number,
  file: { buffer: Buffer; mimetype: string; originalname: string; size: number },
  nowIso: string,
): SbMediaItem {
  const mime = String(file.mimetype || "").toLowerCase().split(";")[0].trim();
  const meta = ALLOWED_MEDIA_MIMES[mime];
  if (!meta) {
    throw Object.assign(new Error("فرمت فایل پشتیبانی نمی‌شود. فقط تصویر (JPG/PNG/WebP) یا ویدیو (MP4/MOV) مجاز است."), {
      status: 400,
      code: "bad_media_type",
    });
  }
  if (!file.buffer || file.size <= 0 || file.size > SB_MEDIA_MAX_BYTES) {
    throw Object.assign(new Error("حجم فایل باید بین ۱ بایت تا ۲۵ مگابایت باشد."), {
      status: 400,
      code: "bad_media_size",
    });
  }
  const token = crypto.randomBytes(18).toString("hex");
  const safeOrig = String(file.originalname || "media" + meta.ext).replace(/[^\w.\u0600-\u06FF-]/g, "_").slice(0, 120);
  const filePath = path.join(socialMediaDir(), token + meta.ext);
  fs.writeFileSync(filePath, file.buffer, { mode: 0o600 });
  execute(
    "INSERT INTO sb_media(token,kind,mime_type,filename,file_path,size_bytes,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)",
    [token, meta.kind, mime, safeOrig, filePath, file.size, userId, nowIso],
  );
  return {
    token,
    kind: meta.kind,
    mimeType: mime,
    filename: safeOrig,
    size: file.size,
    url: `${sbPublicBaseUrl()}/api/public/social-media/${token}`,
  };
}

export function sbGetMediaFile(token: string): { filePath: string; mimeType: string; filename: string; kind: "image" | "video" } | null {
  const clean = String(token ?? "").trim();
  if (!/^[a-f0-9]{24,64}$/.test(clean)) return null;
  const row = queryRow<any>("SELECT file_path, mime_type, filename, kind FROM sb_media WHERE token=?", [clean]);
  if (!row || !row.file_path) return null;
  const root = fs.realpathSync(socialMediaDir());
  let real: string;
  try {
    real = fs.realpathSync(row.file_path);
  } catch {
    return null;
  }
  if (!real.startsWith(root + path.sep)) return null;
  try {
    if (!fs.statSync(real).isFile()) return null;
  } catch {
    return null;
  }
  return { filePath: real, mimeType: row.mime_type, filename: row.filename, kind: row.kind };
}

export function sbResolveMediaTokens(tokens: unknown): { items: SbMediaItem[]; missing: string[] } {
  if (!Array.isArray(tokens) || !tokens.length) return { items: [], missing: [] };
  const items: SbMediaItem[] = [];
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const raw of tokens.slice(0, 12)) {
    const t = String(raw ?? "").trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    if (!/^[a-f0-9]{24,64}$/.test(t)) {
      missing.push(t);
      continue;
    }
    const row = queryRow<any>("SELECT token, kind, mime_type, filename, size_bytes FROM sb_media WHERE token=?", [t]);
    if (!row) {
      missing.push(t);
      continue;
    }
    items.push({
      token: row.token,
      kind: row.kind === "video" ? "video" : "image",
      mimeType: row.mime_type,
      filename: row.filename,
      size: Number(row.size_bytes) || 0,
      url: `${sbPublicBaseUrl()}/api/public/social-media/${row.token}`,
    });
  }
  return { items, missing };
}

export function sbParseMediaJson(raw: string | null | undefined): SbMediaItem[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((x) => x && typeof x.token === "string")
      .map((x) => ({
        token: String(x.token),
        kind: x.kind === "video" ? "video" : "image",
        mimeType: String(x.mimeType || "image/jpeg"),
        filename: String(x.filename || "media"),
        size: Number(x.size) || 0,
        url: `${sbPublicBaseUrl()}/api/public/social-media/${String(x.token)}`,
      }));
  } catch {
    return [];
  }
}

/* ---------------- Instagram Graph API Content Publishing ---------------- */

export type IgFetchLike = (
  url: string,
  init?: any,
) => Promise<{ ok: boolean; status: number; json: () => Promise<any>; text?: () => Promise<string> }>;

export type IgPublishResult =
  | { ok: true; mediaId: string }
  | { ok: false; code: string; retryAfter: number | null; network?: boolean };

function mapIgError(status: number, json: any): { code: string; retryAfter: number | null } {
  const errCode = Number(json?.error?.code);
  if (status === 429 || errCode === 4 || errCode === 17 || errCode === 32 || errCode === 613) {
    return { code: "rate_limited", retryAfter: 60 };
  }
  if (status === 401 || errCode === 190) {
    return { code: "token_rejected", retryAfter: null };
  }
  if (status === 403 || errCode === 10 || errCode === 200) {
    return { code: "forbidden", retryAfter: null };
  }
  if (status === 400 || errCode === 100 || errCode === 9007) {
    return { code: "bad_request", retryAfter: null };
  }
  return { code: "http_" + status, retryAfter: null };
}

async function igGraphPost(
  fetchImpl: IgFetchLike,
  endpointPath: string,
  body: Record<string, unknown>,
  timeoutMs = 25_000,
): Promise<{ ok: true; data: any } | { ok: false; code: string; retryAfter: number | null; network?: boolean }> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(`${IG_GRAPH_BASE}${endpointPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    let j: any = null;
    try {
      j = await r.json();
    } catch {
      j = null;
    }
    if (r.ok && j && !j.error) return { ok: true, data: j };
    return { ok: false, ...mapIgError(r.status, j) };
  } catch {
    return { ok: false, code: "network", retryAfter: null, network: true };
  } finally {
    clearTimeout(t);
  }
}

async function igGraphGet(
  fetchImpl: IgFetchLike,
  endpointPath: string,
  timeoutMs = 20_000,
): Promise<{ ok: true; data: any } | { ok: false; code: string; retryAfter: number | null; network?: boolean }> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(`${IG_GRAPH_BASE}${endpointPath}`, {
      method: "GET",
      signal: ac.signal,
    });
    let j: any = null;
    try {
      j = await r.json();
    } catch {
      j = null;
    }
    if (r.ok && j && !j.error) return { ok: true, data: j };
    return { ok: false, ...mapIgError(r.status, j) };
  } catch {
    return { ok: false, code: "network", retryAfter: null, network: true };
  } finally {
    clearTimeout(t);
  }
}

/** Read-only check that the Instagram Business Account ID is reachable with this access token. */
export async function igCheckBusinessAccount(
  fetchImpl: IgFetchLike,
  igUserId: string,
  accessToken: string,
): Promise<{ ok: true; username: string | null } | { ok: false; code: string }> {
  const r = await igGraphGet(
    fetchImpl,
    `/${encodeURIComponent(igUserId)}?fields=id,username&access_token=${encodeURIComponent(accessToken)}`,
  );
  if (!r.ok) return { ok: false, code: r.code };
  return { ok: true, username: r.data?.username ? String(r.data.username) : null };
}

async function pollContainerReady(
  fetchImpl: IgFetchLike,
  creationId: string,
  accessToken: string,
  maxAttempts = 12,
): Promise<{ ok: true } | { ok: false; code: string; retryAfter: number | null; network?: boolean }> {
  for (let i = 0; i < maxAttempts; i++) {
    const st = await igGraphGet(
      fetchImpl,
      `/${encodeURIComponent(creationId)}?fields=status_code&access_token=${encodeURIComponent(accessToken)}`,
    );
    if (!st.ok) return st;
    const code = String(st.data?.status_code ?? "FINISHED").toUpperCase();
    if (code === "FINISHED" || code === "PUBLISHED") return { ok: true };
    if (code === "ERROR" || code === "EXPIRED") {
      return { ok: false, code: "ig_container_" + code.toLowerCase(), retryAfter: null };
    }
    if (igPollDelayMs > 0) {
      await new Promise((res) => setTimeout(res, igPollDelayMs));
    }
  }
  return { ok: false, code: "ig_container_timeout", retryAfter: 30 };
}

/**
 * Publishes a visual post to Instagram Business Account via Graph API Content Publishing:
 *  - photo:    POST /{igUserId}/media (image_url) → poll → POST /{igUserId}/media_publish
 *  - reel:     POST /{igUserId}/media (media_type=REELS, video_url) → poll → POST /{igUserId}/media_publish
 *  - carousel: POST child containers (is_carousel_item=true) → poll → POST parent (CAROUSEL) → poll → media_publish
 */
export async function igPublishChannelPost(
  fetchImpl: IgFetchLike,
  opts: {
    igUserId: string;
    accessToken: string;
    format: IgPostFormat;
    media: SbMediaItem[];
    caption: string;
  },
): Promise<IgPublishResult> {
  const { igUserId, accessToken, format, media, caption } = opts;
  if (!media.length) return { ok: false, code: "instagram_media_required", retryAfter: null };

  let creationId: string;

  if (format === "carousel") {
    if (media.length < 2 || media.length > 10) {
      return { ok: false, code: "bad_request", retryAfter: null };
    }
    const childIds: string[] = [];
    for (const item of media) {
      const childBody: Record<string, unknown> = {
        is_carousel_item: true,
        access_token: accessToken,
      };
      if (item.kind === "video") {
        childBody.media_type = "VIDEO";
        childBody.video_url = item.url;
      } else {
        childBody.image_url = item.url;
      }
      const childRes = await igGraphPost(fetchImpl, `/${encodeURIComponent(igUserId)}/media`, childBody);
      if (!childRes.ok) return childRes;
      const cid = String(childRes.data?.id ?? "");
      if (!cid) return { ok: false, code: "ig_no_container_id", retryAfter: null };
      const ready = await pollContainerReady(fetchImpl, cid, accessToken);
      if (!ready.ok) return ready;
      childIds.push(cid);
    }
    const parentRes = await igGraphPost(fetchImpl, `/${encodeURIComponent(igUserId)}/media`, {
      media_type: "CAROUSEL",
      children: childIds.join(","),
      caption,
      access_token: accessToken,
    });
    if (!parentRes.ok) return parentRes;
    creationId = String(parentRes.data?.id ?? "");
    if (!creationId) return { ok: false, code: "ig_no_container_id", retryAfter: null };
    const parentReady = await pollContainerReady(fetchImpl, creationId, accessToken);
    if (!parentReady.ok) return parentReady;
  } else if (format === "reel") {
    const item = media[0];
    if (item.kind !== "video") return { ok: false, code: "bad_request", retryAfter: null };
    const cRes = await igGraphPost(fetchImpl, `/${encodeURIComponent(igUserId)}/media`, {
      media_type: "REELS",
      video_url: item.url,
      caption,
      access_token: accessToken,
    });
    if (!cRes.ok) return cRes;
    creationId = String(cRes.data?.id ?? "");
    if (!creationId) return { ok: false, code: "ig_no_container_id", retryAfter: null };
    const ready = await pollContainerReady(fetchImpl, creationId, accessToken);
    if (!ready.ok) return ready;
  } else {
    const item = media[0];
    if (item.kind !== "image") return { ok: false, code: "bad_request", retryAfter: null };
    const cRes = await igGraphPost(fetchImpl, `/${encodeURIComponent(igUserId)}/media`, {
      image_url: item.url,
      caption,
      access_token: accessToken,
    });
    if (!cRes.ok) return cRes;
    creationId = String(cRes.data?.id ?? "");
    if (!creationId) return { ok: false, code: "ig_no_container_id", retryAfter: null };
    const ready = await pollContainerReady(fetchImpl, creationId, accessToken);
    if (!ready.ok) return ready;
  }

  const pubRes = await igGraphPost(fetchImpl, `/${encodeURIComponent(igUserId)}/media_publish`, {
    creation_id: creationId,
    access_token: accessToken,
  });
  if (!pubRes.ok) return pubRes;
  const mediaId = String(pubRes.data?.id ?? "");
  if (!mediaId) return { ok: false, code: "ig_publish_failed", retryAfter: null };
  return { ok: true, mediaId };
}
