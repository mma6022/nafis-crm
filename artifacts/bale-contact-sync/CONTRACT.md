# Bale contact-sync service — API ↔ service contract (cs-0.1)

Loopback only (`127.0.0.1:18471`). Every request: header `x-bale-sync-token` = contents of `BALE_SYNC_TOKEN_FILE` (≥ 32 chars). JSON in/out.
Errors: `{ "error": "<code>", ... }` with the HTTP status below. Logs carry `path status` and counts only — never phones, ids, codes, passwords or tokens.

## No-send guarantee (what this service can and cannot do)
The service can do exactly four things at Bale, all with ONE dedicated account: log in (phone → code → optional 2FA), `ImportContacts`, `SearchContact`,
and read `contact_info` of the users it just imported (`load_full_users`). There is **no send route**, **no message client**, **no Dispatcher** (inbound
messages are never read or handled). Enforced three ways: (1) `AiobaleOps._run` refuses any request whose class is not `ImportRaw`/`SearchRaw`;
(2) the aiobale `Client` is private to `AiobaleOps` (no dispatcher, no handlers); (3) `tests/test_sync.py` scans the source (AST) for send-like names
and records every client attribute touched during a run against an allow-list. The CRM side (`bale-contact-sync.ts`) has no path to the bot API / Safir /
message queue either (asserted in `scripts/t1036-contact-sync-fixture.mjs`).

## Auth flow (same shape as the personal sidecar; flows live in memory for 5 minutes)
* `GET /v1/health` → `{ok, version, bootId, attached:boolean, flows}`. `bootId` changes on restart so the API re-attaches.
* `POST /v1/auth/start {phone:"09…", deviceHash:<uuid>}` → `{flowId, expiresInS}`. The library's default device hash is refused (400 `device_hash_invalid`).
  Errors: 422 `phone_invalid`, 403 `number_banned`, 429 `rate_limited`.
* `POST /v1/auth/code {flowId, code}` → `{status:"connected", token, baleUserId}` or `{status:"password_needed"}`. 422 `wrong_code`, 410 `flow_expired`/`code_expired`.
* `POST /v1/auth/password {flowId, password}` → `{status:"connected", token, baleUserId}`. 422 `wrong_password`.
* `POST /v1/auth/cancel {flowId}`.
* `token` is the Bale session JWT. The CRM seals it (AES-256-GCM, `BALE_BOT_KEY_FILE`, AAD `bale-contact-sync-session:v1`); the service never writes it to disk.

## Session
* `POST /v1/session/attach {token, deviceHash}` → `{baleUserId}` (starts the one live client; 401 `session_invalid`, 403 `account_banned`).
* `POST /v1/session/detach`, `POST /v1/session/signout {token}`.

## Resolve (the whole point)
`POST /v1/resolve {items:[{phone:"09xxxxxxxxx", label:"NV-<customerId>"}, …]}` — 1…25 items, labels `[A-Za-z0-9_-]{1,24}` (a customer id, **never a name**).
1. `ImportContacts` for the batch (this adds the numbers to the dedicated account's contact book);
2. `load_full_users` on the returned ids; each user's `contact_info` phone is matched back to the requested phone;
3. leftovers are paired only if exactly one phone and one id remain (and `contact_info` does not contradict it), else one `SearchContact` per leftover phone;
4. anything unresolved is `not_found` (the number has no Bale account, or hides it).
→ `{results:[{phone, status:"found"|"not_found"|"error", baleUserId, via:"full"|"import"|"search"}]}`.
Errors: 409 `not_attached`, 401 `session_invalid`, 403 `account_banned`, 429 `rate_limited` (with `retryAfterS` when it is the service's own 4 s floor between batches;
without it Bale itself throttled → the CRM pauses for an hour), 400 `bad_request`.

## CRM side (bale-contact-sync.ts)
`flag.bale_contact_sync_v1` (default OFF) gates everything. Importing needs a second, explicit super-admin switch (`bale_contact_sync.import_enabled`), runs in
batches of `batch_size` (≤ 25, default 10) every `interval_s` (≥ 15, default 45), at most `daily_cap` phones per Tehran day (default 500) and `max_total`
overall (0 = no limit; the wizard's «آزمایش با ۵ شماره» sets it to 5). `session_invalid`/`account_banned` stop importing and switch it off.
Tables (additive): `bale_contact_ids(phone, bale_user_id, status found|not_found|error, via, label, resolved_at)`, `bale_contact_sync_config` (sealed session, status),
`bale_contact_sync_suggestions`. Matching: see `csEvaluate` — unique match links with `link_method='contact_sync'`; anything ambiguous or contradicting
(two customers behind one Bale user, a different customer already linked on another bot, a typed number that disagrees) becomes a suggestion and is never linked.
