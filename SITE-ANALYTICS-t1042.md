# t1042 «آمار بازدید سایت» (nafisvam.com analytics)

Flag: `flag.site_analytics_v1` in `call_queue_settings` (default OFF). OFF → public beacon routes fall through (API unchanged),
`/api/site-analytics/report|live` 404, `/me` → `enabled:false`, nav item hidden. Access: admin + «مدیر فروش» only.
Optional staff IP exclusion: `site_analytics.exclude_ips` (comma separated). Staff with a CRM session are dropped automatically.

## Data
- `site_sessions`, `site_pageviews`, `site_clicks`, `site_backfill_runs` (created lazily). Tehran day/hour/weekday buckets.
- Stored: random visitor id (first-party `_nv_vid` cookie on nafisvam.com, 1 year), per-tab session id (`_nv_sid`, 30 min idle),
  path, page title, referrer host, utm_source/medium/campaign, coarse device/OS/browser, engaged ms, max scroll %, click label/section/target.
- Never stored: IP, user-agent string, query string (other than utm_*), form values. Digit runs ≥ 7 in labels are masked.
- Dropped: bots (UA regex, `navigator.webdriver`), prefetch, foreign origins, staff session cookie, excluded IPs, `?nv_optout=1` devices.

## Live deploy (needs Mohammad's approval for each step)
1. CRM release with this branch (normal A.sh/B.sh routine). Flag stays OFF.
2. CRM nginx (`/etc/nginx/sites-enabled/nafisvam-crm`, inside the crm.nafisvam.com 443 server, next to `/api/public/leads`):
   ```nginx
   location ^~ /api/public/site-analytics/ {
       if ($host != crm.nafisvam.com) { return 403; }
       client_max_body_size 16k;
       proxy_pass http://127.0.0.1:5001;
       proxy_http_version 1.1;
       proxy_set_header Host $host;
       proxy_set_header X-Real-IP $remote_addr;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
   }
   ```
3. Public site loads the beacon — either in nafisvam-web `src/layouts/BaseLayout.astro` `<head>`:
   `<script defer src="https://crm.nafisvam.com/api/public/site-analytics/beacon.js"></script>`
   or without a site rebuild, in the nafisvam.com 443 server's `location = /` and `location /` blocks:
   `sub_filter '</head>' '<script defer src="https://crm.nafisvam.com/api/public/site-analytics/beacon.js"></script></head>'; sub_filter_once on;`
4. Turn `flag.site_analytics_v1` ON (Mohammad's own words).
5. Optional backfill (pageviews only, no clicks/time) from nginx logs, dry run first:
   `CRM_DATABASE_PATH=<db> SESSION_SECRET=<same as service> node dist/site-analytics-backfill-cli.mjs /var/log/nginx/access.log*`
   `--apply` on the live DB also needs `SITE_ANALYTICS_BACKFILL_LIVE_OK=1`.
   Optional: add `$host` to the nginx log format so future backfills need no path heuristic.

Better section names: add `data-nv-section="..."` to site sections and `data-nv-track="..."` to buttons (auto-labels work without them).

Tests: `pnpm --filter @workspace/api-server run test:site-analytics`.
