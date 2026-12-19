/**
 * Instagram Post Insights service (Instagram Graph API v21.0) — gated by flag.social_channels_insights_v1.
 * Uses each Instagram channel's sealed access token (via openInstagramChannelCreds) and never logs or returns tokens.
 * Supports injectable HTTP transport for 100% offline fixture testing.
 */
import { execute, queryRow, queryRows } from "./crm-db";
import {
  SbError,
  ensureSbSchema,
  getSbFetch,
  getSbNow,
  getSbNowDate,
  openInstagramChannelCreds,
  sbLog,
  sbRedact,
} from "./social-bots";

const GRAPH_API = "https://graph.facebook.com/v21.0";

export type IgInsightsFetch = (
  url: string,
  init?: any
) => Promise<{ ok: boolean; status: number; json: () => Promise<any>; text?: () => Promise<string> }>;

let customFetch: IgInsightsFetch | null = null;
export const setIgInsightsFetch = (f: IgInsightsFetch | null) => {
  customFetch = f;
};
const transport = (): IgInsightsFetch => customFetch ?? getSbFetch();

export type IgMediaType = "IMAGE" | "VIDEO" | "REELS" | "CAROUSEL_ALBUM";
export type IgInsightsDays = "7" | "30" | "90" | "all";
export type IgInsightsSort = "recent" | "views" | "reach" | "interactions";

export interface IgInsightPostRow {
  id: number;
  igMediaId: string;
  channelId: number;
  channelTitle: string;
  channelRef: string;
  postId: number | null;
  mediaType: IgMediaType;
  caption: string;
  permalink: string | null;
  thumbnailUrl: string | null;
  publishedAt: string | null;
  views: number;
  reach: number;
  likes: number;
  comments: number;
  saves: number;
  shares: number;
  totalInteractions: number;
  engagementRate: number;
  avgWatchTimeMs: number | null;
  totalWatchTimeMs: number | null;
  syncedAt: string;
  lastError: string | null;
}

export interface IgInsightsSummaryResponse {
  channels: Array<{
    id: number;
    title: string;
    chatRef: string;
    igUserId: string | null;
    hasCreds: boolean;
  }>;
  selectedChannelId: number | null;
  days: IgInsightsDays;
  sort: IgInsightsSort;
  lastSyncedAt: string | null;
  summary: {
    postCount: number;
    views: number;
    reach: number;
    likes: number;
    comments: number;
    saves: number;
    shares: number;
    totalInteractions: number;
    engagementRate: number;
  };
  topPosts: IgInsightPostRow[];
  posts: IgInsightPostRow[];
}

export interface IgTranslatedError {
  code: string;
  message: string;
  isPermissionError?: boolean;
  isUnsupportedMetric?: boolean;
}

export function translateIgGraphError(
  errObj: any,
  status: number,
  token?: string | null
): IgTranslatedError {
  const codeNum = Number(errObj?.code ?? 0);
  const subcode = Number(errObj?.error_subcode ?? 0);
  const rawMsg = String(errObj?.message ?? "");
  const msgLower = rawMsg.toLowerCase();

  if (
    codeNum === 10 ||
    codeNum === 200 ||
    msgLower.includes("instagram_manage_insights") ||
    (msgLower.includes("permission") && (status === 400 || status === 403))
  ) {
    return {
      code: "missing_permission",
      message:
        "مجوز دسترسی به آمار اینستاگرام (instagram_manage_insights) برای این حساب فعال نیست. لطفاً این مجوز را در پنل توسعه‌دهندگان متا بررسی و تأیید کنید.",
      isPermissionError: true,
    };
  }
  if (codeNum === 190 || status === 401 || msgLower.includes("access token")) {
    return {
      code: "token_rejected",
      message:
        "کلید دسترسی اینستاگرام منقضی یا نامعتبر است. لطفاً توکن کانال را در تب «کانال‌ها» به‌روزرسانی کنید.",
    };
  }
  if (status === 429 || codeNum === 4 || codeNum === 17 || codeNum === 32 || codeNum === 613) {
    return {
      code: "rate_limited",
      message: "محدودیت تعداد درخواست به API اینستاگرام؛ لطفاً چند دقیقه دیگر دوباره امتحان کنید.",
    };
  }
  if (
    (codeNum === 100 || status === 400) &&
    (msgLower.includes("metric") ||
      msgLower.includes("not supported") ||
      msgLower.includes("unsupported") ||
      msgLower.includes("incompatible") ||
      subcode === 2108006)
  ) {
    return {
      code: "unsupported_metric",
      message: sbRedact(rawMsg || "متریک برای این نوع پست پشتیبانی نمی‌شود.", token),
      isUnsupportedMetric: true,
    };
  }
  if (status === 404 || (codeNum === 100 && msgLower.includes("does not exist"))) {
    return {
      code: "media_not_found",
      message: "پست مورد نظر در اینستاگرام پیدا نشد یا حذف شده است.",
    };
  }
  return {
    code: codeNum ? "ig_err_" + codeNum : "http_" + status,
    message:
      "خطا در دریافت آمار از اینستاگرام (" +
      sbRedact(rawMsg || "HTTP " + status, token) +
      ")",
  };
}

async function graphGet(
  url: string,
  accessToken: string,
  timeoutMs = 20_000
): Promise<{ ok: true; json: any } | { ok: false; err: IgTranslatedError }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await transport()(url, { method: "GET", signal: ac.signal });
    let j: any = null;
    try {
      j = await r.json();
    } catch {
      j = null;
    }
    if (r.ok && j && !j.error) return { ok: true, json: j };
    return { ok: false, err: translateIgGraphError(j?.error, r.status, accessToken) };
  } catch (e) {
    return {
      ok: false,
      err: {
        code: "network",
        message: "خطا در برقراری ارتباط با سرورهای اینستاگرام؛ لطفاً دوباره امتحان کنید.",
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeMediaType(mediaType?: string | null, productType?: string | null): IgMediaType {
  const p = String(productType ?? "").toUpperCase();
  const m = String(mediaType ?? "").toUpperCase();
  if (p === "REELS" || m === "REELS") return "REELS";
  if (m === "CAROUSEL_ALBUM") return "CAROUSEL_ALBUM";
  if (m === "VIDEO") return "VIDEO";
  return "IMAGE";
}

function extractMetricValue(entry: any): number | null {
  if (!entry || typeof entry !== "object") return null;
  if (Array.isArray(entry.values) && entry.values.length > 0) {
    const v = Number(entry.values[0]?.value);
    if (Number.isFinite(v)) return Math.max(0, Math.round(v));
  }
  if (entry.total_value && entry.total_value.value !== undefined) {
    const v = Number(entry.total_value.value);
    if (Number.isFinite(v)) return Math.max(0, Math.round(v));
  }
  return null;
}

interface ParsedMetrics {
  views: number;
  reach: number;
  saves: number;
  shares: number;
  totalInteractions: number | null;
  avgWatchTimeMs: number | null;
  totalWatchTimeMs: number | null;
  partialError: string | null;
  fatalError: IgTranslatedError | null;
}

async function fetchMediaInsightsMetrics(
  igMediaId: string,
  accessToken: string,
  mediaType: IgMediaType
): Promise<ParsedMetrics> {
  const baseMetrics = ["views", "reach", "saved", "shares", "total_interactions"];
  const reelsMetrics =
    mediaType === "REELS"
      ? ["ig_reels_avg_watch_time", "ig_reels_video_view_total_time"]
      : [];
  const allMetrics = [...baseMetrics, ...reelsMetrics];

  const collected = new Map<string, number>();
  const applyData = (data: any[]) => {
    for (const item of data) {
      const name = String(item?.name ?? "");
      const val = extractMetricValue(item);
      if (name && val !== null) collected.set(name, val);
    }
  };

  const batchUrl =
    GRAPH_API +
    "/" +
    encodeURIComponent(igMediaId) +
    "/insights?metric=" +
    encodeURIComponent(allMetrics.join(",")) +
    "&access_token=" +
    encodeURIComponent(accessToken);

  const batchRes = await graphGet(batchUrl, accessToken);
  if (batchRes.ok && Array.isArray(batchRes.json?.data)) {
    applyData(batchRes.json.data);
  } else if (!batchRes.ok) {
    // Permission, token, or rate-limit errors apply to the whole account — stop immediately
    if (
      batchRes.err.isPermissionError ||
      batchRes.err.code === "token_rejected" ||
      batchRes.err.code === "rate_limited" ||
      batchRes.err.code === "network"
    ) {
      return {
        views: 0,
        reach: 0,
        saves: 0,
        shares: 0,
        totalInteractions: null,
        avgWatchTimeMs: null,
        totalWatchTimeMs: null,
        partialError: null,
        fatalError: batchRes.err,
      };
    }
    // Graceful fallback: query each metric individually so unsupported metrics on older posts don't drop supported ones
    const skipped: string[] = [];
    for (const metric of allMetrics) {
      const singleUrl =
        GRAPH_API +
        "/" +
        encodeURIComponent(igMediaId) +
        "/insights?metric=" +
        encodeURIComponent(metric) +
        "&access_token=" +
        encodeURIComponent(accessToken);
      const singleRes = await graphGet(singleUrl, accessToken);
      if (singleRes.ok && Array.isArray(singleRes.json?.data)) {
        applyData(singleRes.json.data);
      } else if (!singleRes.ok) {
        if (
          singleRes.err.isPermissionError ||
          singleRes.err.code === "token_rejected" ||
          singleRes.err.code === "rate_limited"
        ) {
          return {
            views: collected.get("views") ?? 0,
            reach: collected.get("reach") ?? 0,
            saves: collected.get("saved") ?? 0,
            shares: collected.get("shares") ?? 0,
            totalInteractions: collected.has("total_interactions")
              ? collected.get("total_interactions")!
              : null,
            avgWatchTimeMs: collected.has("ig_reels_avg_watch_time")
              ? collected.get("ig_reels_avg_watch_time")!
              : null,
            totalWatchTimeMs: collected.has("ig_reels_video_view_total_time")
              ? collected.get("ig_reels_video_view_total_time")!
              : null,
            partialError: null,
            fatalError: singleRes.err,
          };
        }
        skipped.push(metric);
      }
    }
    return {
      views: collected.get("views") ?? 0,
      reach: collected.get("reach") ?? 0,
      saves: collected.get("saved") ?? 0,
      shares: collected.get("shares") ?? 0,
      totalInteractions: collected.has("total_interactions")
        ? collected.get("total_interactions")!
        : null,
      avgWatchTimeMs: collected.has("ig_reels_avg_watch_time")
        ? collected.get("ig_reels_avg_watch_time")!
        : null,
      totalWatchTimeMs: collected.has("ig_reels_video_view_total_time")
        ? collected.get("ig_reels_video_view_total_time")!
        : null,
      partialError: skipped.length ? "برخی شاخص‌ها پشتیبانی نشد: " + skipped.join(", ") : null,
      fatalError: null,
    };
  }

  return {
    views: collected.get("views") ?? 0,
    reach: collected.get("reach") ?? 0,
    saves: collected.get("saved") ?? 0,
    shares: collected.get("shares") ?? 0,
    totalInteractions: collected.has("total_interactions")
      ? collected.get("total_interactions")!
      : null,
    avgWatchTimeMs: collected.has("ig_reels_avg_watch_time")
      ? collected.get("ig_reels_avg_watch_time")!
      : null,
    totalWatchTimeMs: collected.has("ig_reels_video_view_total_time")
      ? collected.get("ig_reels_video_view_total_time")!
      : null,
    partialError: null,
    fatalError: null,
  };
}

/**
 * Records a stub row in sb_instagram_insights right after sbFlushPosts publishes an Instagram post.
 * Safe no-op on error so it never blocks publishing.
 */
export function recordInstagramInsightStub(input: {
  channelId: number;
  igMediaId: string;
  postId?: number | null;
  igFormat?: string | null;
  caption?: string | null;
  publishedAt?: string | null;
}): void {
  try {
    ensureSbSchema();
    const mediaType: IgMediaType =
      input.igFormat === "reel"
        ? "REELS"
        : input.igFormat === "carousel"
          ? "CAROUSEL_ALBUM"
          : "IMAGE";
    const ts = input.publishedAt || getSbNow();
    execute(
      `INSERT INTO sb_instagram_insights(
        ig_media_id, channel_id, post_id, media_type, caption, published_at, synced_at
      ) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(channel_id, ig_media_id) DO UPDATE SET
        post_id = COALESCE(excluded.post_id, sb_instagram_insights.post_id),
        media_type = COALESCE(sb_instagram_insights.media_type, excluded.media_type),
        caption = COALESCE(sb_instagram_insights.caption, excluded.caption),
        published_at = COALESCE(sb_instagram_insights.published_at, excluded.published_at)`,
      [
        input.igMediaId,
        input.channelId,
        input.postId ?? null,
        mediaType,
        String(input.caption ?? "").slice(0, 2200),
        ts,
        ts,
      ]
    );
  } catch {
    /* never block publishing */
  }
}

function upsertInsightItem(params: {
  channelId: number;
  igMediaId: string;
  postId: number | null;
  mediaType: IgMediaType;
  caption: string;
  permalink: string | null;
  thumbnailUrl: string | null;
  publishedAt: string | null;
  views: number;
  reach: number;
  likes: number;
  comments: number;
  saves: number;
  shares: number;
  totalInteractions: number;
  avgWatchTimeMs: number | null;
  totalWatchTimeMs: number | null;
  syncedAt: string;
  lastError: string | null;
}): void {
  execute(
    `INSERT INTO sb_instagram_insights(
      ig_media_id, channel_id, post_id, media_type, caption, permalink, thumbnail_url,
      published_at, views, reach, likes, comments, saves, shares, total_interactions,
      avg_watch_time_ms, total_watch_time_ms, synced_at, last_error
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(channel_id, ig_media_id) DO UPDATE SET
      post_id = COALESCE(excluded.post_id, sb_instagram_insights.post_id),
      media_type = excluded.media_type,
      caption = excluded.caption,
      permalink = COALESCE(excluded.permalink, sb_instagram_insights.permalink),
      thumbnail_url = COALESCE(excluded.thumbnail_url, sb_instagram_insights.thumbnail_url),
      published_at = COALESCE(excluded.published_at, sb_instagram_insights.published_at),
      views = excluded.views,
      reach = excluded.reach,
      likes = excluded.likes,
      comments = excluded.comments,
      saves = excluded.saves,
      shares = excluded.shares,
      total_interactions = excluded.total_interactions,
      avg_watch_time_ms = excluded.avg_watch_time_ms,
      total_watch_time_ms = excluded.total_watch_time_ms,
      synced_at = excluded.synced_at,
      last_error = excluded.last_error`,
    [
      params.igMediaId,
      params.channelId,
      params.postId,
      params.mediaType,
      params.caption,
      params.permalink,
      params.thumbnailUrl,
      params.publishedAt,
      params.views,
      params.reach,
      params.likes,
      params.comments,
      params.saves,
      params.shares,
      params.totalInteractions,
      params.avgWatchTimeMs,
      params.totalWatchTimeMs,
      params.syncedAt,
      params.lastError,
    ]
  );
}

function getInstagramChannelOrThrow(channelId: number) {
  const c = queryRow<any>(
    "SELECT * FROM sb_channels WHERE id=? AND platform='instagram' AND archived_at IS NULL",
    [channelId]
  );
  if (!c) throw new SbError(404, "not_found", "کانال اینستاگرام پیدا نشد.");
  const creds = openInstagramChannelCreds(c);
  if (!creds) {
    throw new SbError(
      400,
      "bot_off",
      "توکن دسترسی یا شناسهٔ حساب اینستاگرام برای این کانال ثبت نشده است."
    );
  }
  return { channel: c, creds };
}

function mapDbRowToInsight(r: any): IgInsightPostRow {
  const reach = Number(r.reach) || 0;
  const totalInteractions = Number(r.total_interactions) || 0;
  const engagementRate =
    reach > 0 ? Math.round((totalInteractions / reach) * 10000) / 100 : 0;
  return {
    id: Number(r.id),
    igMediaId: String(r.ig_media_id),
    channelId: Number(r.channel_id),
    channelTitle: String(r.channel_title ?? ""),
    channelRef: String(r.channel_ref ?? ""),
    postId: r.post_id != null ? Number(r.post_id) : null,
    mediaType: normalizeMediaType(r.media_type),
    caption: String(r.caption ?? ""),
    permalink: r.permalink ? String(r.permalink) : null,
    thumbnailUrl: r.thumbnail_url ? String(r.thumbnail_url) : null,
    publishedAt: r.published_at ? String(r.published_at) : null,
    views: Number(r.views) || 0,
    reach,
    likes: Number(r.likes) || 0,
    comments: Number(r.comments) || 0,
    saves: Number(r.saves) || 0,
    shares: Number(r.shares) || 0,
    totalInteractions,
    engagementRate,
    avgWatchTimeMs: r.avg_watch_time_ms != null ? Number(r.avg_watch_time_ms) : null,
    totalWatchTimeMs: r.total_watch_time_ms != null ? Number(r.total_watch_time_ms) : null,
    syncedAt: String(r.synced_at),
    lastError: r.last_error ? String(r.last_error) : null,
  };
}

export interface SyncChannelInsightsResult {
  channelId: number;
  syncedCount: number;
  failedCount: number;
  permissionError: string | null;
  syncedAt: string;
}

/**
 * Syncs recent Instagram media + CRM-published posts and their Insights metrics for a channel.
 */
export async function syncInstagramChannelInsights(
  channelId: number,
  userId?: number | null
): Promise<SyncChannelInsightsResult> {
  ensureSbSchema();
  const { creds } = getInstagramChannelOrThrow(channelId);
  const syncedAt = getSbNow();

  const mediaFields =
    "id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count";
  const mediaUrl =
    GRAPH_API +
    "/" +
    encodeURIComponent(creds.igUserId) +
    "/media?fields=" +
    encodeURIComponent(mediaFields) +
    "&limit=25&access_token=" +
    encodeURIComponent(creds.accessToken);

  const mediaRes = await graphGet(mediaUrl, creds.accessToken);
  if (!mediaRes.ok) {
    sbLog(userId ?? null, "insights.sync", "error", {
      channelId,
      code: mediaRes.err.code,
    });
    if (mediaRes.err.isPermissionError) {
      return {
        channelId,
        syncedCount: 0,
        failedCount: 0,
        permissionError: mediaRes.err.message,
        syncedAt,
      };
    }
    throw new SbError(
      mediaRes.err.code === "token_rejected" ? 401 : mediaRes.err.code === "rate_limited" ? 429 : 502,
      mediaRes.err.code,
      mediaRes.err.message
    );
  }

  // Match CRM-published posts for this channel
  const crmTargets = queryRows<{ post_id: number; remote_id: string }>(
    "SELECT post_id, remote_id FROM sb_post_targets WHERE channel_id=? AND remote_id IS NOT NULL AND status='sent' ORDER BY id DESC LIMIT 50",
    [channelId]
  );
  const postIdByMedia = new Map<string, number>();
  for (const t of crmTargets) {
    if (t.remote_id && !postIdByMedia.has(t.remote_id)) {
      postIdByMedia.set(String(t.remote_id), Number(t.post_id));
    }
  }

  const rawItems: any[] = Array.isArray(mediaRes.json?.data) ? mediaRes.json.data : [];
  const seenIds = new Set<string>(rawItems.map((m) => String(m?.id ?? "")).filter(Boolean));

  // Also fetch any CRM-published media IDs not returned in the latest 25 (up to 10 extra)
  let extraFetched = 0;
  for (const [remoteId] of postIdByMedia) {
    if (seenIds.has(remoteId) || extraFetched >= 10) continue;
    extraFetched++;
    const singleMediaUrl =
      GRAPH_API +
      "/" +
      encodeURIComponent(remoteId) +
      "?fields=" +
      encodeURIComponent(mediaFields) +
      "&access_token=" +
      encodeURIComponent(creds.accessToken);
    const singleRes = await graphGet(singleMediaUrl, creds.accessToken);
    if (singleRes.ok && singleRes.json?.id) {
      rawItems.push(singleRes.json);
      seenIds.add(String(singleRes.json.id));
    }
  }

  let syncedCount = 0;
  let failedCount = 0;
  let permissionError: string | null = null;

  for (const item of rawItems) {
    const igMediaId = String(item?.id ?? "").trim();
    if (!igMediaId) continue;

    const mediaType = normalizeMediaType(item.media_type, item.media_product_type);
    const likes = Math.max(0, Number(item.like_count) || 0);
    const comments = Math.max(0, Number(item.comments_count) || 0);
    const thumbnailUrl =
      item.thumbnail_url ||
      (mediaType === "IMAGE" || mediaType === "CAROUSEL_ALBUM" ? item.media_url : null) ||
      null;
    const publishedAt = item.timestamp ? new Date(item.timestamp).toISOString() : null;
    const caption = String(item.caption ?? "").slice(0, 2200);
    const permalink = item.permalink ? String(item.permalink) : null;
    const postId = postIdByMedia.get(igMediaId) ?? null;

    const metrics = await fetchMediaInsightsMetrics(igMediaId, creds.accessToken, mediaType);
    if (metrics.fatalError) {
      failedCount++;
      if (metrics.fatalError.isPermissionError) {
        permissionError = metrics.fatalError.message;
      }
      upsertInsightItem({
        channelId,
        igMediaId,
        postId,
        mediaType,
        caption,
        permalink,
        thumbnailUrl,
        publishedAt,
        views: 0,
        reach: 0,
        likes,
        comments,
        saves: 0,
        shares: 0,
        totalInteractions: likes + comments,
        avgWatchTimeMs: null,
        totalWatchTimeMs: null,
        syncedAt,
        lastError: metrics.fatalError.message,
      });
      if (metrics.fatalError.isPermissionError || metrics.fatalError.code === "token_rejected") {
        break;
      }
      continue;
    }

    const computedInteractions =
      metrics.totalInteractions !== null && metrics.totalInteractions >= 0
        ? metrics.totalInteractions
        : likes + comments + metrics.saves + metrics.shares;

    upsertInsightItem({
      channelId,
      igMediaId,
      postId,
      mediaType,
      caption,
      permalink,
      thumbnailUrl,
      publishedAt,
      views: metrics.views,
      reach: metrics.reach,
      likes,
      comments,
      saves: metrics.saves,
      shares: metrics.shares,
      totalInteractions: computedInteractions,
      avgWatchTimeMs: metrics.avgWatchTimeMs,
      totalWatchTimeMs: metrics.totalWatchTimeMs,
      syncedAt,
      lastError: metrics.partialError,
    });
    syncedCount++;
  }

  sbLog(userId ?? null, "insights.sync", permissionError ? "partial" : "ok", {
    channelId,
    syncedCount,
    failedCount,
  });

  return { channelId, syncedCount, failedCount, permissionError, syncedAt };
}

/**
 * Refreshes Insights for a single Instagram post idempotently.
 */
export async function syncSingleInstagramPostInsights(
  channelId: number,
  igMediaId: string,
  userId?: number | null
): Promise<{
  ok: boolean;
  post: IgInsightPostRow | null;
  permissionError: string | null;
  syncedAt: string;
}> {
  ensureSbSchema();
  const cleanId = String(igMediaId ?? "").trim();
  if (!cleanId) throw new SbError(400, "bad_request", "شناسهٔ پست اینستاگرام معتبر نیست.");
  const { creds } = getInstagramChannelOrThrow(channelId);
  const syncedAt = getSbNow();

  const mediaFields =
    "id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count";
  const mediaUrl =
    GRAPH_API +
    "/" +
    encodeURIComponent(cleanId) +
    "?fields=" +
    encodeURIComponent(mediaFields) +
    "&access_token=" +
    encodeURIComponent(creds.accessToken);

  const mediaRes = await graphGet(mediaUrl, creds.accessToken);
  if (!mediaRes.ok) {
    if (mediaRes.err.isPermissionError) {
      return { ok: false, post: null, permissionError: mediaRes.err.message, syncedAt };
    }
    throw new SbError(
      mediaRes.err.code === "media_not_found"
        ? 404
        : mediaRes.err.code === "token_rejected"
          ? 401
          : 502,
      mediaRes.err.code,
      mediaRes.err.message
    );
  }

  const item = mediaRes.json;
  const mediaType = normalizeMediaType(item.media_type, item.media_product_type);
  const likes = Math.max(0, Number(item.like_count) || 0);
  const comments = Math.max(0, Number(item.comments_count) || 0);
  const thumbnailUrl =
    item.thumbnail_url ||
    (mediaType === "IMAGE" || mediaType === "CAROUSEL_ALBUM" ? item.media_url : null) ||
    null;
  const publishedAt = item.timestamp ? new Date(item.timestamp).toISOString() : null;
  const caption = String(item.caption ?? "").slice(0, 2200);
  const permalink = item.permalink ? String(item.permalink) : null;

  const target = queryRow<{ post_id: number }>(
    "SELECT post_id FROM sb_post_targets WHERE channel_id=? AND remote_id=? ORDER BY id DESC LIMIT 1",
    [channelId, cleanId]
  );
  const postId = target ? Number(target.post_id) : null;

  const metrics = await fetchMediaInsightsMetrics(cleanId, creds.accessToken, mediaType);
  if (metrics.fatalError) {
    if (metrics.fatalError.isPermissionError) {
      return { ok: false, post: null, permissionError: metrics.fatalError.message, syncedAt };
    }
    throw new SbError(
      metrics.fatalError.code === "token_rejected" ? 401 : 502,
      metrics.fatalError.code,
      metrics.fatalError.message
    );
  }

  const totalInteractions =
    metrics.totalInteractions !== null && metrics.totalInteractions >= 0
      ? metrics.totalInteractions
      : likes + comments + metrics.saves + metrics.shares;

  upsertInsightItem({
    channelId,
    igMediaId: cleanId,
    postId,
    mediaType,
    caption,
    permalink,
    thumbnailUrl,
    publishedAt,
    views: metrics.views,
    reach: metrics.reach,
    likes,
    comments,
    saves: metrics.saves,
    shares: metrics.shares,
    totalInteractions,
    avgWatchTimeMs: metrics.avgWatchTimeMs,
    totalWatchTimeMs: metrics.totalWatchTimeMs,
    syncedAt,
    lastError: metrics.partialError,
  });

  const row = queryRow<any>(
    `SELECT i.*, c.title AS channel_title, c.chat_ref AS channel_ref
     FROM sb_instagram_insights i
     LEFT JOIN sb_channels c ON c.id = i.channel_id
     WHERE i.channel_id=? AND i.ig_media_id=?`,
    [channelId, cleanId]
  );
  sbLog(userId ?? null, "insights.sync_post", "ok", { channelId, igMediaId: cleanId });

  return {
    ok: true,
    post: row ? mapDbRowToInsight(row) : null,
    permissionError: null,
    syncedAt,
  };
}

/**
 * Syncs all active Instagram channels that have credentials.
 */
export async function syncAllInstagramChannelsInsights(userId?: number | null) {
  ensureSbSchema();
  const rows = queryRows<any>(
    "SELECT * FROM sb_channels WHERE platform='instagram' AND archived_at IS NULL ORDER BY id"
  );
  const ready = rows.filter((c) => !!openInstagramChannelCreds(c));
  if (!ready.length) {
    throw new SbError(
      400,
      "no_ig_channels",
      "هیچ کانال اینستاگرام متصل با توکن معتبر پیدا نشد. ابتدا کانال اینستاگرام را در تب «کانال‌ها» ثبت کنید."
    );
  }
  const results: SyncChannelInsightsResult[] = [];
  let totalSynced = 0;
  let totalFailed = 0;
  let permissionError: string | null = null;
  for (const c of ready) {
    const r = await syncInstagramChannelInsights(Number(c.id), userId);
    results.push(r);
    totalSynced += r.syncedCount;
    totalFailed += r.failedCount;
    if (r.permissionError && !permissionError) permissionError = r.permissionError;
  }
  return {
    channelsSynced: results.length,
    syncedCount: totalSynced,
    failedCount: totalFailed,
    permissionError,
    syncedAt: getSbNow(),
    results,
  };
}

/**
 * Returns aggregated KPIs, top posts, and sorted per-post rows for Instagram Insights.
 */
export function getInstagramInsightsSummary(opts?: {
  channelId?: number | null;
  days?: string | null;
  sort?: string | null;
}): IgInsightsSummaryResponse {
  ensureSbSchema();

  const daysRaw = String(opts?.days ?? "30");
  const days: IgInsightsDays =
    daysRaw === "7" || daysRaw === "30" || daysRaw === "90" || daysRaw === "all"
      ? daysRaw
      : "30";

  const sortRaw = String(opts?.sort ?? "recent");
  const sort: IgInsightsSort =
    sortRaw === "recent" || sortRaw === "views" || sortRaw === "reach" || sortRaw === "interactions"
      ? sortRaw
      : "recent";

  const channelId =
    opts?.channelId && Number.isSafeInteger(opts.channelId) && opts.channelId > 0
      ? opts.channelId
      : null;

  const chRows = queryRows<any>(
    "SELECT id, title, chat_ref, ig_user_id, token_ct FROM sb_channels WHERE platform='instagram' AND archived_at IS NULL ORDER BY id"
  );
  const channels = chRows.map((c) => ({
    id: Number(c.id),
    title: String(c.title),
    chatRef: String(c.chat_ref),
    igUserId: c.ig_user_id ? String(c.ig_user_id) : null,
    hasCreds: !!openInstagramChannelCreds(c),
  }));

  const where: string[] = ["c.archived_at IS NULL"];
  const params: any[] = [];
  if (channelId) {
    where.push("i.channel_id = ?");
    params.push(channelId);
  }
  if (days !== "all") {
    const cutoff = new Date(getSbNowDate().getTime() - Number(days) * 86_400_000).toISOString();
    where.push("(i.published_at IS NOT NULL AND i.published_at >= ?)");
    params.push(cutoff);
  }

  const orderBy =
    sort === "views"
      ? "i.views DESC, i.reach DESC, i.published_at DESC"
      : sort === "reach"
        ? "i.reach DESC, i.views DESC, i.published_at DESC"
        : sort === "interactions"
          ? "i.total_interactions DESC, i.reach DESC, i.published_at DESC"
          : "COALESCE(i.published_at, i.synced_at) DESC, i.id DESC";

  const rows = queryRows<any>(
    `SELECT i.*, c.title AS channel_title, c.chat_ref AS channel_ref
     FROM sb_instagram_insights i
     INNER JOIN sb_channels c ON c.id = i.channel_id
     WHERE ${where.join(" AND ")}
     ORDER BY ${orderBy}
     LIMIT 200`,
    params
  );

  const posts = rows.map(mapDbRowToInsight);

  let views = 0;
  let reach = 0;
  let likes = 0;
  let comments = 0;
  let saves = 0;
  let shares = 0;
  let totalInteractions = 0;
  let lastSyncedAt: string | null = null;

  for (const p of posts) {
    views += p.views;
    reach += p.reach;
    likes += p.likes;
    comments += p.comments;
    saves += p.saves;
    shares += p.shares;
    totalInteractions += p.totalInteractions;
    if (!lastSyncedAt || p.syncedAt > lastSyncedAt) lastSyncedAt = p.syncedAt;
  }

  if (!lastSyncedAt) {
    const latest = queryRow<{ s: string | null }>(
      channelId
        ? "SELECT MAX(synced_at) s FROM sb_instagram_insights WHERE channel_id=?"
        : "SELECT MAX(synced_at) s FROM sb_instagram_insights",
      channelId ? [channelId] : []
    );
    lastSyncedAt = latest?.s ?? null;
  }

  const engagementRate =
    reach > 0 ? Math.round((totalInteractions / reach) * 10000) / 100 : 0;

  const topPosts = [...posts]
    .sort((a, b) => b.totalInteractions - a.totalInteractions || b.reach - a.reach)
    .slice(0, 3);

  return {
    channels,
    selectedChannelId: channelId,
    days,
    sort,
    lastSyncedAt,
    summary: {
      postCount: posts.length,
      views,
      reach,
      likes,
      comments,
      saves,
      shares,
      totalInteractions,
      engagementRate,
    },
    topPosts,
    posts,
  };
}
