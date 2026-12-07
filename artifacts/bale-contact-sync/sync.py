"""Nafis CRM — Bale CONTACT-SYNC service (read-only identity resolver).

Purpose (t1036u): ONE dedicated Bale account holds the customers' phone numbers in its address book. This service imports
phones as contacts in small, rate-limited batches and reports which Bale user id each phone belongs to. The CRM then
recognises an inbound chat whose chat_id equals one of those user ids, without the customer pressing «اشتراک شماره».

THIS SERVICE NEVER SENDS ANYTHING TO ANYONE. That is enforced in code, not by convention:
  * The only live-session operations are the four methods of AiobaleOps below: me / import_contacts / full_users / search.
    They execute exactly two aiobale request classes (ImportContacts, SearchContact — see ALLOWED_REQUESTS) plus the two
    library read helpers get_me / load_full_users. The aiobale Client object is private to AiobaleOps and is never exposed
    through HTTP, so no route can reach a send / forward / upload / edit / delete method.
  * No dispatcher / message handler is registered: inbound Bale messages are not read, stored or forwarded.
  * tests/test_sync.py parses this file's syntax tree and fails when any attribute named like a send operation appears,
    and records every client attribute touched during a full import to prove it stays inside the allow-list.
Other rules (same as artifacts/bale-sidecar):
  * Listens on 127.0.0.1 only; every request needs `x-bale-sync-token` (file BALE_SYNC_TOKEN_FILE, >= 32 chars).
  * No session is ever written to disk (Client(session_file=None)). The CRM seals the session token with AES-256-GCM.
  * The Bale transaction_hash stays in memory (flow TTL 5 min). Codes / 2FA passwords / tokens travel only in JSON bodies and
    are never logged. Logs are `<route> <status>` plus counts only: never phones, names, ids or tokens.
  * Not started by anything yet: nafisvam-bale-sync.service is installed disabled; Mohammad logs the account in later.
Contract: see CONTRACT.md.
"""
from __future__ import annotations

import asyncio
import hmac
import logging
import os
import re
import secrets
import sys
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

_HERE = os.path.dirname(os.path.abspath(__file__))
# aiobale 0.3.10 is vendored once for both services (artifacts/bale-sidecar/vendor); on the server install.sh copies it here.
for _v in (os.environ.get("BALE_SYNC_VENDOR"), os.path.join(_HERE, "vendor"), os.path.join(os.path.dirname(_HERE), "bale-sidecar", "vendor")):
    if _v and os.path.isdir(os.path.join(_v, "aiobale")):
        sys.path.insert(0, _v)
        break

from aiohttp import web  # noqa: E402

VERSION = "cs-0.1"
FLOW_TTL_S = 300
ATTACH_TIMEOUT_S = 25
OP_TIMEOUT_S = 40
MAX_BODY = 32 * 1024
BATCH_MAX = 25                 # phones per /v1/resolve call (the CRM sends far fewer by default)
MIN_RESOLVE_GAP_S = 4.0        # hard floor between two /v1/resolve calls, whatever the CRM asks
SEARCH_PAUSE_S = 1.5           # pause between the per-phone fallback lookups
LIB_DEFAULT_DEVICE_HASH = "ce5ced83-a9ab-47fa-80c8-ed425eeb2ace"
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
PHONE_RE = re.compile(r"^09\d{9}$")
LABEL_RE = re.compile(r"^[A-Za-z0-9_-]{1,24}$")
# The ONLY aiobale request classes this service may execute (checked by class identity in AiobaleOps._run).
ALLOWED_REQUESTS = ("ImportContacts", "SearchContact")
log = logging.getLogger("bale-contact-sync")


class SessionLoadError(Exception):
    pass


def prime_identity(client: Any) -> None:
    """aiobale 0.3.10: Client(token=..., session_file=None) leaves client.id empty. Rebuild it from the JWT user_id claim."""
    if getattr(client, "id", None) is not None or not hasattr(client, "_check_token"):
        return
    from aiobale.types import UserAuth  # vendored
    from aiobale.utils import parse_jwt  # vendored
    parsed = parse_jwt(getattr(client, "token", None) or "")
    payload = (parsed[0] if parsed else {}).get("payload") or {}
    uid = payload.get("user_id", payload.get("userId", payload.get("id")))
    if not isinstance(uid, int) and not (isinstance(uid, str) and uid.isdigit()):
        raise SessionLoadError("token has no user id")
    client._me = client._check_token(UserAuth(id=int(uid), name=""))


# ---------------------------------------------------------------- raw response helpers (same decoder quirks as the sidecar)
def _raw(res: Any) -> dict:
    d = getattr(res, "model_extra", None)
    return d if isinstance(d, dict) else (res if isinstance(res, dict) else {})


def _f(d: Any, k: str) -> Any:
    if not isinstance(d, dict):
        return None
    if k in d:
        return d[k]
    for kk, v in d.items():
        if isinstance(kk, str) and kk.split("-")[0] == k:
            return v
    return None


def _list(v: Any) -> list:
    return v if isinstance(v, list) else ([] if v is None else [v])


def _int(v: Any) -> Optional[int]:
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return v
    if isinstance(v, str) and v.isdigit():
        return int(v)
    return None


def peer_ids(raw: dict, keys: tuple = ("4", "3", "2", "1")) -> list:
    """User ids found in a raw ImportContacts / lookup response: the first of `keys` that holds peers wins; each peer is
    {"1": id, ...} or a bare int. Order preserved, duplicates and non-positive ids dropped."""
    for k in keys:
        out = []
        for it in _list(_f(raw, k)):
            uid = _int(_f(it, "1")) if isinstance(it, dict) else _int(it)
            if uid and uid > 0 and uid not in out:
                out.append(uid)
        if out:
            return out
    return []


def to_mobile(v: Any) -> Optional[str]:
    """98912… / 0912… / +98912… → 0912xxxxxxx; anything else → None."""
    d = re.sub(r"\D", "", str(v)) if v is not None else ""
    if d.startswith("0098"):
        d = d[4:]
    elif d.startswith("98") and len(d) == 12:
        d = d[2:]
    elif d.startswith("0") and len(d) == 11:
        d = d[1:]
    return "0" + d if re.fullmatch(r"9\d{9}", d) else None


def contact_phone(full: Any) -> Optional[str]:
    return to_mobile(getattr(getattr(full, "contact_info", None), "value", None))


_REDACT = ((re.compile(r"eyJ[\w.-]+"), "<jwt>"), (re.compile(r"[A-Za-z0-9+/=_-]{24,}"), "<blob>"), (re.compile(r"\d{5,}"), "<n>"))


def describe(e: BaseException) -> str:
    name = type(e).__name__
    errs = getattr(e, "errors", None)
    if callable(errs) and name == "ValidationError":
        try:
            return name + " " + "; ".join(".".join(map(str, x.get("loc", ()))) + ":" + str(x.get("type")) for x in errs()[:3])
        except Exception:
            return name
    m = str(getattr(e, "message", "") or e or "")
    for rx, rep in _REDACT:
        m = rx.sub(rep, m)
    return (name + " " + " ".join(m.split()))[:200]


def auth_error_code(e: Any) -> str:
    name = getattr(e, "name", str(e))
    return {"NUMBER_BANNED": "number_banned", "AUTH_LIMIT": "rate_limited", "RATE_LIMIT": "rate_limited", "INVALID": "phone_invalid",
            "WRONG_CODE": "wrong_code", "SIGN_UP_NEEDED": "sign_up_needed", "WRONG_PASSWORD": "wrong_password"}.get(name, "unknown")


def bale_error_code(e: Any) -> str:
    if getattr(e, "topic", None) is None and not hasattr(e, "message"):
        return "unknown"
    m = str(getattr(e, "message", "") or "").upper()
    if any(k in m for k in ("FLOOD", "RATE", "LIMIT", "TOO_MANY")):
        return "rate_limited"
    if any(k in m for k in ("BAN", "BLOCK", "DEACTIVATED")):
        return "account_banned"
    if any(k in m for k in ("AUTH", "TOKEN", "SESSION", "UNAUTHORIZED")):
        return "session_invalid"
    return "unknown"


def error_code(e: BaseException) -> str:
    if isinstance(e, asyncio.TimeoutError):
        return "timeout"
    if getattr(e, "topic", None) is None and not hasattr(e, "message"):
        return "client_error"
    return bale_error_code(e)


STATUS = {"client_error": 502, "timeout": 504, "phone_invalid": 422, "wrong_code": 422, "wrong_password": 422, "sign_up_needed": 422,
          "rate_limited": 429, "number_banned": 403, "flow_expired": 410, "code_expired": 410, "unknown": 502, "not_attached": 409,
          "session_invalid": 401, "account_banned": 403, "bad_request": 400, "unauthorized": 401}


# ---------------------------------------------------------------- the read-only Bale operations
class AiobaleOps:
    """The whole live-session surface. Owns the aiobale Client privately; exposes exactly four operations. No send exists here."""

    def __init__(self, token: str):
        from aiobale import Client  # vendored; NO dispatcher: inbound messages are never handled
        self._c = Client(session_file=None, token=token)
        prime_identity(self._c)
        self._cls: Any = None

    def _classes(self) -> Any:
        if self._cls is None:
            from types import SimpleNamespace
            from aiobale.types.base import BaleObject
            from aiobale.methods import ImportContacts, SearchContact

            class LooseResponse(BaleObject):
                pass

            class ImportRaw(ImportContacts):
                __returning__ = LooseResponse

            class SearchRaw(SearchContact):
                __returning__ = LooseResponse

            self._cls = SimpleNamespace(imp=ImportRaw, srch=SearchRaw, allowed=(ImportRaw, SearchRaw))
        return self._cls

    async def _run(self, method: Any) -> dict:
        if type(method) not in self._classes().allowed:  # defence in depth: nothing else may ever be executed
            raise PermissionError("request class not allowed")
        return _raw(await asyncio.wait_for(self._c(method), OP_TIMEOUT_S))

    async def start(self) -> None:
        await asyncio.wait_for(self._c.start(run_in_background=True, signal_handling=False), ATTACH_TIMEOUT_S)

    async def stop(self) -> None:
        try:
            await self._c.stop()
        except Exception:
            pass

    async def me(self) -> Optional[int]:
        m = await asyncio.wait_for(self._c.get_me(), ATTACH_TIMEOUT_S)
        uid = getattr(getattr(m, "user", m), "id", None)
        return int(uid) if uid is not None else None

    async def import_contacts(self, items: list) -> list:
        """items: [(98912…, label)]. Adds them to the account's address book; returns the Bale user ids the server answered with."""
        from aiobale.types import ContactData
        from aiobale.types.values import StringValue
        M = self._classes()
        req = M.imp(phones=[ContactData(phone_number=int(p), name=StringValue(value=lab)) for p, lab in items])
        return peer_ids(await self._run(req))

    async def full_users(self, ids: list) -> dict:
        """{user_id: 0912…} from the users' contact info (best effort; phones the server does not show are simply absent)."""
        from aiobale.types import InfoPeer
        from aiobale.enums import ChatType
        peers = [InfoPeer(id=x, type=ChatType.PRIVATE) for x in ids]
        out = {}
        for f in await asyncio.wait_for(self._c.load_full_users(peers), OP_TIMEOUT_S) or []:
            uid, ph = getattr(f, "id", None), contact_phone(f)
            if uid is not None and ph:
                out[int(uid)] = ph
        return out

    async def search(self, phone98: str) -> Optional[int]:
        """Lookup by phone (read-only). Returns the user id or None."""
        ids = peer_ids(await self._run(self._classes().srch(request=phone98)), keys=("2", "1"))
        return ids[0] if ids else None


def default_client_factory(token: Optional[str] = None):
    """Login-only client (start_phone_auth / validate_code / validate_password / sign_out). Never used for anything else."""
    from aiobale import Client  # vendored
    c = Client(session_file=None, token=token)
    if token:
        try:
            prime_identity(c)
        except Exception as e:
            log.warning("client identity not primed %s", describe(e))
    return c


def default_ops_factory(token: str) -> AiobaleOps:
    return AiobaleOps(token)


# ---------------------------------------------------------------- resolver (pure logic over an ops object)
async def resolve_batch(ops: Any, items: list, sleep: Callable[..., Any]) -> list:
    """items: [{"phone": "09…", "label": "NV-1"}]. Returns [{"phone", "status": found|not_found|error, "baleUserId"|None, "via"}].
    1) ImportContacts (adds the numbers to the dedicated account's address book).
    2) Map ids → phones: a single phone + a single id pairs directly (cross-checked against the user's contact info when shown);
       otherwise the users' contact info decides.
    3) Phones still unmapped while unmatched ids remain are looked up one by one (SearchContact).
    A phone with no id in the answer is not on Bale."""
    phones = [(it["phone"], it["label"]) for it in items]
    ids = await ops.import_contacts([("98" + p[1:], lab) for p, lab in phones])
    res: dict = {}
    if not ids:
        return [{"phone": p, "status": "not_found", "baleUserId": None, "via": "import"} for p, _ in phones]
    full: dict = {}
    try:
        full = await ops.full_users(ids)
    except Exception as e:
        log.warning("resolve full_users unavailable %s", describe(e))
    by_phone = {ph: uid for uid, ph in full.items()}
    used: set = set()
    for p, _ in phones:
        uid = by_phone.get(p)
        if uid is not None and uid in ids and uid not in used:
            res[p] = {"phone": p, "status": "found", "baleUserId": str(uid), "via": "full"}; used.add(uid)
    left_p = [p for p, _ in phones if p not in res]
    left_i = [i for i in ids if i not in used]
    if len(left_p) == 1 and len(left_i) == 1 and (left_i[0] not in full or full[left_i[0]] == left_p[0]):
        res[left_p[0]] = {"phone": left_p[0], "status": "found", "baleUserId": str(left_i[0]), "via": "import"}
        used.add(left_i[0]); left_p = []; left_i = []
    if left_p and left_i:
        for n, p in enumerate(left_p):
            if n:
                await sleep(SEARCH_PAUSE_S)
            uid = await ops.search("98" + p[1:])
            if uid is not None:
                res[p] = {"phone": p, "status": "found", "baleUserId": str(uid), "via": "search"}; used.add(uid)
    return [res.get(p) or {"phone": p, "status": "not_found", "baleUserId": None, "via": "import"} for p, _ in phones]


# ---------------------------------------------------------------- HTTP app
@dataclass
class Flow:
    client: Any
    tx_hash: str
    expires: float
    step: str = "code"


@dataclass
class State:
    token: str
    client_factory: Callable[..., Any] = default_client_factory
    ops_factory: Callable[[str], Any] = default_ops_factory
    flows: dict = field(default_factory=dict)
    clock: Callable[[], float] = time.monotonic
    sleep: Callable[[float], Any] = asyncio.sleep
    ops: Any = None
    me_id: Optional[int] = None
    boot_id: str = field(default_factory=lambda: secrets.token_hex(8))
    last_resolve: Optional[float] = None
    busy: bool = False


def err(status: int, code: str, step: Optional[str] = None, **extra: Any) -> web.Response:
    return web.json_response({"error": code, **({"step": step} if step else {}), **extra}, status=status)


async def _stop(client: Any) -> None:
    try:
        await client.stop()
    except Exception:
        pass


def make_app(state: State) -> web.Application:
    @web.middleware
    async def guard(request: web.Request, handler):
        given = request.headers.get("x-bale-sync-token", "")
        if not hmac.compare_digest(given.encode(), state.token.encode()):
            log.warning("%s unauthorized", request.path)
            return err(401, "unauthorized")
        try:
            resp = await handler(request)
        except web.HTTPException:
            raise
        except Exception as e:
            log.error("%s exception %s", request.path, describe(e))
            return err(502, "client_error")
        (log.debug if request.path == "/v1/health" and resp.status == 200 else log.info)("%s %s", request.path, resp.status)
        return resp

    async def body(request: web.Request) -> dict:
        try:
            j = await request.json()
        except Exception:
            raise web.HTTPBadRequest(text='{"error":"bad_request"}', content_type="application/json")
        return j if isinstance(j, dict) else {}

    def gc() -> None:
        now = state.clock()
        for fid in [k for k, f in state.flows.items() if f.expires <= now]:
            asyncio.ensure_future(_stop(state.flows.pop(fid).client))

    def take(fid: Any, step: str) -> Optional[Flow]:
        gc()
        f = state.flows.get(fid) if isinstance(fid, str) else None
        return f if f and f.step == step else None

    async def health(_r: web.Request):
        gc()
        return web.json_response({"ok": True, "version": VERSION, "bootId": state.boot_id, "attached": state.ops is not None, "flows": len(state.flows)})

    async def start(request: web.Request):
        j = await body(request)
        phone, dh = str(j.get("phone", "")), str(j.get("deviceHash", ""))
        title = str(j.get("deviceTitle", ""))[:64] or "Nafis CRM sync"
        if not PHONE_RE.match(phone):
            return err(422, "phone_invalid")
        if not UUID_RE.match(dh) or dh == LIB_DEFAULT_DEVICE_HASH:
            return err(400, "bad_request")
        client = state.client_factory()
        res = await client.start_phone_auth(int("98" + phone[1:]), device_title=title, device_hash=dh)
        tx = getattr(res, "transaction_hash", None)
        if not tx:
            await _stop(client)
            code = auth_error_code(res)
            return err(STATUS[code], code)
        gc()
        fid = secrets.token_urlsafe(24)
        state.flows[fid] = Flow(client=client, tx_hash=tx, expires=state.clock() + FLOW_TTL_S)
        sent = getattr(getattr(res, "sent_code_type", None), "name", "")
        return web.json_response({"flowId": fid, "codeType": "app" if sent == "BALEONLY" else "unknown", "expiresInS": FLOW_TTL_S})

    def connected(fid: str, f: Flow, res: Any) -> web.Response:
        state.flows.pop(fid, None)
        token = getattr(getattr(res, "jwt", None), "value", None)
        user = getattr(res, "user", None)
        asyncio.ensure_future(_stop(f.client))
        if not token:
            return err(502, "unknown")
        uid = getattr(user, "id", None)
        return web.json_response({"status": "connected", "token": token, "baleUserId": str(uid) if uid is not None else None})

    async def code(request: web.Request):
        j = await body(request)
        fid = j.get("flowId"); f = take(fid, "code")
        if not f:
            return err(410, "flow_expired")
        c = str(j.get("code", ""))
        if not re.fullmatch(r"\d{4,6}", c):
            return err(422, "wrong_code")
        res = await f.client.validate_code(c, f.tx_hash)
        if getattr(res, "jwt", None) is not None:
            return connected(fid, f, res)
        if getattr(res, "name", "") == "PASSWORD_NEEDED":
            f.step = "password"
            return web.json_response({"status": "password_needed"})
        code_ = auth_error_code(res)
        if code_ == "sign_up_needed":
            state.flows.pop(fid, None); await _stop(f.client)
        return err(STATUS[code_], code_)

    async def password(request: web.Request):
        j = await body(request)
        fid = j.get("flowId"); f = take(fid, "password")
        if not f:
            return err(410, "flow_expired")
        p = j.get("password")
        if not isinstance(p, str) or not p or len(p) > 256:
            return err(422, "wrong_password")
        res = await f.client.validate_password(p, f.tx_hash)
        if getattr(res, "jwt", None) is not None:
            return connected(fid, f, res)
        code_ = auth_error_code(res)
        return err(STATUS[code_], code_)

    async def cancel(request: web.Request):
        j = await body(request)
        f = state.flows.pop(j.get("flowId"), None) if isinstance(j.get("flowId"), str) else None
        if f:
            await _stop(f.client)
        return web.json_response({"ok": True})

    async def attach(request: web.Request):
        j = await body(request)
        tok = j.get("token")
        if not isinstance(tok, str) or not tok:
            return err(400, "bad_request")
        old, state.ops = state.ops, None
        if old:
            await old.stop()
        ops, step = None, "load"
        try:
            ops = state.ops_factory(tok)
            step = "connect"
            await ops.start()
            step = "get_me"
            uid = await ops.me()
        except Exception as e:
            if ops is not None:
                await ops.stop()
            code_ = error_code(e)
            log.warning("/v1/session/attach failed step=%s code=%s %s", step, code_, describe(e))
            return err(STATUS[code_], code_, step)
        state.ops, state.me_id = ops, uid
        return web.json_response({"ok": True, "baleUserId": str(uid) if uid is not None else None})

    async def detach(_request: web.Request):
        old, state.ops = state.ops, None
        if old:
            await old.stop()
        return web.json_response({"ok": True})

    async def signout(request: web.Request):
        j = await body(request)
        tok = j.get("token")
        if not isinstance(tok, str) or not tok:
            return err(400, "bad_request")
        old, state.ops = state.ops, None
        if old:
            await old.stop()
        client = state.client_factory(token=tok)
        try:
            await client.sign_out(delete_session=False)
        finally:
            await _stop(client)
        return web.json_response({"ok": True})

    async def resolve(request: web.Request):
        j = await body(request)
        raw_items = j.get("items")
        if not isinstance(raw_items, list) or not raw_items or len(raw_items) > BATCH_MAX:
            return err(400, "bad_request")
        items, seen = [], set()
        for it in raw_items:
            p = it.get("phone") if isinstance(it, dict) else None
            lab = it.get("label") if isinstance(it, dict) else None
            if not isinstance(p, str) or not PHONE_RE.match(p) or not isinstance(lab, str) or not LABEL_RE.match(lab):
                return err(400, "bad_request")
            if p not in seen:
                seen.add(p); items.append({"phone": p, "label": lab})
        if state.ops is None:
            return err(409, "not_attached")
        now = state.clock()
        if state.busy or (state.last_resolve is not None and now - state.last_resolve < MIN_RESOLVE_GAP_S):
            wait = MIN_RESOLVE_GAP_S if state.busy else int(MIN_RESOLVE_GAP_S - (now - state.last_resolve)) + 1
            return err(429, "rate_limited", retryAfterS=int(wait))
        state.busy = True
        try:
            state.last_resolve = now
            out = await resolve_batch(state.ops, items, state.sleep)
        except Exception as e:
            code_ = error_code(e)
            log.warning("/v1/resolve error code=%s %s", code_, describe(e))
            if code_ in ("session_invalid", "account_banned"):
                old, state.ops = state.ops, None
                if old:
                    await old.stop()
            return err(STATUS[code_], code_)
        finally:
            state.busy = False
        log.info("/v1/resolve ok n=%d found=%d", len(out), sum(1 for r in out if r["status"] == "found"))
        return web.json_response({"results": out})

    app = web.Application(middlewares=[guard], client_max_size=MAX_BODY)
    app.router.add_get("/v1/health", health)
    for path, h in (("/v1/auth/start", start), ("/v1/auth/code", code), ("/v1/auth/password", password), ("/v1/auth/cancel", cancel),
                    ("/v1/session/attach", attach), ("/v1/session/detach", detach), ("/v1/session/signout", signout), ("/v1/resolve", resolve)):
        app.router.add_post(path, h)

    async def on_cleanup(_app: web.Application) -> None:
        for f in list(state.flows.values()):
            await _stop(f.client)
        if state.ops:
            await state.ops.stop()
    app.on_cleanup.append(on_cleanup)
    return app


def read_token(path: Optional[str]) -> str:
    if not path:
        raise SystemExit("BALE_SYNC_TOKEN_FILE is required")
    with open(path, "r", encoding="utf-8") as f:
        t = f.read().strip()
    if len(t) < 32:
        raise SystemExit("sync token file too short")
    return t


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("aiobale").setLevel(logging.WARNING)
    host = os.environ.get("BALE_SYNC_HOST", "127.0.0.1")
    if host not in ("127.0.0.1", "::1"):
        raise SystemExit("sync service must listen on loopback only")
    port = int(os.environ.get("BALE_SYNC_PORT", "18471"))
    web.run_app(make_app(State(token=read_token(os.environ.get("BALE_SYNC_TOKEN_FILE")))), host=host, port=port, access_log=None, print=None)


if __name__ == "__main__":
    main()
