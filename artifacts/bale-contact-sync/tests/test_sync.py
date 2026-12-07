"""Offline tests for sync.py with FAKE Bale objects (never talks to Bale, never sends a code, never sends a message).
Run (from artifacts/bale-contact-sync, with the pinned requirements installed):  python -m unittest discover -s tests -v"""
import ast
import asyncio
import os
import re
import sys
import unittest
from enum import Enum
from types import SimpleNamespace

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
import sync  # noqa: E402
from aiohttp.test_utils import TestClient, TestServer  # noqa: E402

TOKEN = "s" * 40
H = {"x-bale-sync-token": TOKEN}
DH = "0b7c3f5e-1d2a-4c3b-9e8f-112233445566"


class AE(Enum):
    UNKNOWN = 0; NUMBER_BANNED = 1; WRONG_CODE = 3; PASSWORD_NEEDED = 4; SIGN_UP_NEEDED = 5; WRONG_PASSWORD = 6; RATE_LIMIT = 7; INVALID = 8


class FakeLoginClient:
    instances = []

    def __init__(self, token=None):
        self.token = token; self.stopped = False; self.signed_out = False
        FakeLoginClient.instances.append(self)

    async def start_phone_auth(self, phone, device_title, device_hash):
        if phone == 989990000009:
            return AE.NUMBER_BANNED
        if phone == 989990000007:
            return AE.RATE_LIMIT
        return SimpleNamespace(transaction_hash="TX-SECRET", sent_code_type=SimpleNamespace(name="BALEONLY"))

    async def validate_code(self, code, tx):
        assert tx == "TX-SECRET"
        if code == "111111":
            return SimpleNamespace(jwt=SimpleNamespace(value="JWT-SECRET"), user=SimpleNamespace(id=424242))
        if code == "222222":
            return AE.PASSWORD_NEEDED
        return AE.WRONG_CODE

    async def validate_password(self, pw, tx):
        if pw == "good":
            return SimpleNamespace(jwt=SimpleNamespace(value="JWT-SECRET"), user=SimpleNamespace(id=424242))
        return AE.WRONG_PASSWORD

    async def sign_out(self, delete_session=False):
        self.signed_out = True

    async def stop(self):
        self.stopped = True


class FakeOps:
    """Stands in for AiobaleOps. `book` = {phone09: user_id} is who exists on Bale; `show_phone` = users whose contact info reveals a phone."""
    instances = []

    def __init__(self, token, book=None, show_phone=True):
        self.token = token; self.book = book or {}; self.show_phone = show_phone
        self.calls = []; self.stopped = False; self.started = False
        self.fail_with = None
        FakeOps.instances.append(self)

    async def start(self):
        self.started = True

    async def stop(self):
        self.stopped = True

    async def me(self):
        return 424242

    async def import_contacts(self, items):
        self.calls.append(("import", [p for p, _ in items]))
        if self.fail_with:
            raise self.fail_with
        out = []
        for p98, _lab in items:
            uid = self.book.get("0" + p98[2:])
            if uid is not None and uid not in out:
                out.append(uid)
        return out

    async def full_users(self, ids):
        self.calls.append(("full", list(ids)))
        if not self.show_phone:
            return {}
        rev = {v: k for k, v in self.book.items()}
        return {i: rev[i] for i in ids if i in rev}

    async def search(self, phone98):
        self.calls.append(("search", phone98))
        return self.book.get("0" + phone98[2:])


class Clock:
    def __init__(self): self.t = 1000.0
    def __call__(self): return self.t


class BaleErr(Exception):
    def __init__(self, message): self.message = message; self.topic = "x"


def make_state(book=None, show_phone=True):
    clock = Clock()
    async def nosleep(_s): return None
    st = sync.State(token=TOKEN, client_factory=lambda token=None: FakeLoginClient(token), clock=clock, sleep=nosleep,
                    ops_factory=lambda tok: FakeOps(tok, book, show_phone))
    return st, clock


class Base(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        FakeLoginClient.instances.clear(); FakeOps.instances.clear()
        self.state, self.clock = make_state({"09120000001": 1001, "09120000002": 1002, "09120000003": 1003})
        self.cl = TestClient(TestServer(sync.make_app(self.state)))
        await self.cl.start_server()

    async def asyncTearDown(self):
        await self.cl.close()

    async def post(self, path, j, headers=H):
        r = await self.cl.post(path, json=j, headers=headers)
        return r.status, await r.json()

    async def attach(self):
        s, j = await self.post("/v1/session/attach", {"token": "JWT-SECRET", "deviceHash": DH})
        self.assertEqual(s, 200, j)
        return j


class Auth(Base):
    async def test_requires_token_and_loopback(self):
        s, _ = await self.post("/v1/resolve", {"items": []}, headers={})
        self.assertEqual(s, 401)
        r = await self.cl.get("/v1/health", headers={"x-bale-sync-token": "x" * 40}); self.assertEqual(r.status, 401)
        r = await self.cl.get("/v1/health", headers=H); j = await r.json()
        self.assertTrue(j["ok"]); self.assertFalse(j["attached"])

    async def test_login_code_then_connected(self):
        s, j = await self.post("/v1/auth/start", {"phone": "09120000099", "deviceHash": DH})
        self.assertEqual(s, 200); self.assertNotIn("TX-SECRET", str(j)); fid = j["flowId"]
        s, j = await self.post("/v1/auth/code", {"flowId": fid, "code": "000000"}); self.assertEqual((s, j["error"]), (422, "wrong_code"))
        s, j = await self.post("/v1/auth/code", {"flowId": fid, "code": "111111"})
        self.assertEqual((s, j["status"], j["token"], j["baleUserId"]), (200, "connected", "JWT-SECRET", "424242"))
        s, j = await self.post("/v1/auth/code", {"flowId": fid, "code": "111111"}); self.assertEqual(s, 410)

    async def test_login_password_step(self):
        s, j = await self.post("/v1/auth/start", {"phone": "09120000099", "deviceHash": DH}); fid = j["flowId"]
        s, j = await self.post("/v1/auth/code", {"flowId": fid, "code": "222222"}); self.assertEqual(j["status"], "password_needed")
        s, j = await self.post("/v1/auth/password", {"flowId": fid, "password": "bad"}); self.assertEqual((s, j["error"]), (422, "wrong_password"))
        s, j = await self.post("/v1/auth/password", {"flowId": fid, "password": "good"}); self.assertEqual(j["status"], "connected")

    async def test_bad_inputs(self):
        for body, want in [({"phone": "123", "deviceHash": DH}, 422), ({"phone": "09120000099", "deviceHash": sync.LIB_DEFAULT_DEVICE_HASH}, 400),
                           ({"phone": "09120000099", "deviceHash": "nope"}, 400), ({"phone": "09990000009", "deviceHash": DH}, 403),
                           ({"phone": "09990000007", "deviceHash": DH}, 429)]:
            s, _ = await self.post("/v1/auth/start", body)
            self.assertEqual(s, want, body)

    async def test_cancel_and_signout(self):
        s, j = await self.post("/v1/auth/start", {"phone": "09120000099", "deviceHash": DH})
        s, _ = await self.post("/v1/auth/cancel", {"flowId": j["flowId"]}); self.assertEqual(s, 200)
        self.assertTrue(FakeLoginClient.instances[0].stopped)
        await self.attach()
        s, _ = await self.post("/v1/session/signout", {"token": "JWT-SECRET"}); self.assertEqual(s, 200)
        self.assertTrue(any(c.signed_out for c in FakeLoginClient.instances)); self.assertIsNone(self.state.ops)


class Resolve(Base):
    async def test_not_attached(self):
        s, j = await self.post("/v1/resolve", {"items": [{"phone": "09120000001", "label": "NV-1"}]})
        self.assertEqual((s, j["error"]), (409, "not_attached"))

    async def test_single_found_and_not_found(self):
        await self.attach()
        s, j = await self.post("/v1/resolve", {"items": [{"phone": "09120000001", "label": "NV-1"}]})
        self.assertEqual(s, 200); r = j["results"][0]
        self.assertEqual((r["phone"], r["status"], r["baleUserId"]), ("09120000001", "found", "1001"))
        self.clock.t += 10
        s, j = await self.post("/v1/resolve", {"items": [{"phone": "09125550000", "label": "NV-2"}]})
        self.assertEqual(j["results"][0]["status"], "not_found")

    async def test_batch_maps_by_contact_info(self):
        await self.attach()
        items = [{"phone": p, "label": f"NV-{i}"} for i, p in enumerate(["09120000003", "09120000001", "09125550000", "09120000002"])]
        s, j = await self.post("/v1/resolve", {"items": items})
        got = {r["phone"]: (r["status"], r["baleUserId"]) for r in j["results"]}
        self.assertEqual(got, {"09120000001": ("found", "1001"), "09120000002": ("found", "1002"), "09120000003": ("found", "1003"), "09125550000": ("not_found", None)})
        ops = FakeOps.instances[-1]; self.assertEqual([c[0] for c in ops.calls], ["import", "full"])  # no per-phone lookups needed

    async def test_batch_falls_back_to_search_when_phone_not_shown(self):
        self.state, self.clock = make_state({"09120000001": 1001, "09120000002": 1002}, show_phone=False)
        await self.cl.close(); self.cl = TestClient(TestServer(sync.make_app(self.state))); await self.cl.start_server()
        await self.attach()
        items = [{"phone": "09120000002", "label": "NV-2"}, {"phone": "09120000001", "label": "NV-1"}, {"phone": "09125550000", "label": "NV-3"}]
        s, j = await self.post("/v1/resolve", {"items": items})
        got = {r["phone"]: (r["status"], r["baleUserId"], r["via"]) for r in j["results"]}
        self.assertEqual(got["09120000001"], ("found", "1001", "search")); self.assertEqual(got["09120000002"][1], "1002")
        self.assertEqual(got["09125550000"][0], "not_found")

    async def test_pair_is_cross_checked_against_contact_info(self):
        ops = FakeOps("t", {"09120000001": 1001})
        async def nosleep(_s): return None
        # server answers with id 777 for the single phone, but its contact info says that user has ANOTHER number → must not be accepted
        async def imp(items): return [777]
        async def full(ids): return {777: "09129998888"}
        async def srch(p): return None
        ops.import_contacts, ops.full_users, ops.search = imp, full, srch
        out = await sync.resolve_batch(ops, [{"phone": "09120000001", "label": "NV-1"}], nosleep)
        self.assertEqual(out[0]["status"], "not_found")

    async def test_rate_floor_and_busy(self):
        await self.attach()
        one = {"items": [{"phone": "09120000001", "label": "NV-1"}]}
        s, _ = await self.post("/v1/resolve", one); self.assertEqual(s, 200)
        s, j = await self.post("/v1/resolve", one); self.assertEqual((s, j["error"]), (429, "rate_limited")); self.assertGreaterEqual(j["retryAfterS"], 1)
        self.clock.t += sync.MIN_RESOLVE_GAP_S + 1
        s, _ = await self.post("/v1/resolve", one); self.assertEqual(s, 200)

    async def test_validation(self):
        await self.attach()
        for items in ([], "x", [{"phone": "9120000001", "label": "a"}], [{"phone": "09120000001", "label": "bad label!"}],
                      [{"phone": f"0912{i:07d}", "label": "ok"} for i in range(sync.BATCH_MAX + 1)]):
            s, j = await self.post("/v1/resolve", {"items": items}); self.assertEqual((s, j["error"]), (400, "bad_request"))

    async def test_session_error_drops_ops(self):
        await self.attach()
        FakeOps.instances[-1].fail_with = BaleErr("AUTH_TOKEN_EXPIRED")
        s, j = await self.post("/v1/resolve", {"items": [{"phone": "09120000001", "label": "NV-1"}]})
        self.assertEqual((s, j["error"]), (401, "session_invalid")); self.assertIsNone(self.state.ops)
        s, j = await self.post("/v1/resolve", {"items": [{"phone": "09120000001", "label": "NV-1"}]}); self.assertEqual(j["error"], "not_attached")

    async def test_rate_limited_keeps_session(self):
        await self.attach()
        FakeOps.instances[-1].fail_with = BaleErr("FLOOD_WAIT_30")
        s, j = await self.post("/v1/resolve", {"items": [{"phone": "09120000001", "label": "NV-1"}]})
        self.assertEqual((s, j["error"]), (429, "rate_limited")); self.assertIsNotNone(self.state.ops)

    async def test_duplicates_collapsed(self):
        await self.attach()
        s, j = await self.post("/v1/resolve", {"items": [{"phone": "09120000001", "label": "NV-1"}] * 3})
        self.assertEqual(len(j["results"]), 1)


class NoSend(unittest.IsolatedAsyncioTestCase):
    """Code-enforced: this service cannot message anyone."""
    DENY = re.compile(r"send|forward|reply|upload|edit_|delete_|answer|react|pin_|copy_message|post_message|create_chat|add_chat|invite", re.I)
    ALLOWED_CLIENT_ATTRS = {"start", "stop", "get_me", "load_full_users", "start_phone_auth", "validate_code", "validate_password", "sign_out"}

    def test_source_has_no_send_surface(self):
        src = open(os.path.join(HERE, "sync.py"), encoding="utf-8").read()
        tree = ast.parse(src)
        names = set()
        for n in ast.walk(tree):
            if isinstance(n, ast.Attribute): names.add(n.attr)
            elif isinstance(n, ast.Name): names.add(n.id)
            elif isinstance(n, ast.FunctionDef) or isinstance(n, ast.AsyncFunctionDef): names.add(n.name)
            elif isinstance(n, ast.ImportFrom):
                names.update(a.name for a in n.names)
        bad = sorted(x for x in names if self.DENY.search(x))
        self.assertEqual(bad, [], f"send-like names in sync.py: {bad}")

    def test_routes_have_no_send_path(self):
        app = sync.make_app(sync.State(token=TOKEN))
        paths = sorted({r.resource.canonical for r in app.router.routes()})
        self.assertEqual(paths, sorted(["/v1/health", "/v1/auth/start", "/v1/auth/code", "/v1/auth/password", "/v1/auth/cancel",
                                        "/v1/session/attach", "/v1/session/detach", "/v1/session/signout", "/v1/resolve"]))

    def test_no_dispatcher_or_message_handler(self):
        src = open(os.path.join(HERE, "sync.py"), encoding="utf-8").read()
        self.assertNotIn("Dispatcher(", src); self.assertNotIn(".message()", src)

    async def test_real_ops_runs_only_the_two_allowed_requests(self):
        # Build the real AiobaleOps without a network: the vendored Client is constructed but never started.
        real = object.__new__(sync.AiobaleOps)
        touched = []

        class RecClient:
            def __getattribute__(self, name):
                if not name.startswith("__"):
                    touched.append(name)
                return object.__getattribute__(self, name)
            async def __call__(self, method):
                touched.append("__call__:" + type(method).__name__)
                return {"4": [{"1": 1001}]} if type(method).__name__.startswith("Import") else {"2": {"1": 1001}}
            async def get_me(self): return SimpleNamespace(user=SimpleNamespace(id=5))
            async def load_full_users(self, peers): return [SimpleNamespace(id=1001, contact_info=SimpleNamespace(value="989120000001"))]
            async def start(self, **kw): return None
            async def stop(self): return None
        real._c = RecClient(); real._cls = None
        await real.start(); self.assertEqual(await real.me(), 5)
        self.assertEqual(await real.import_contacts([("989120000001", "NV-1")]), [1001])
        self.assertEqual(await real.full_users([1001]), {1001: "09120000001"})
        self.assertEqual(await real.search("989120000001"), 1001)
        await real.stop()
        extra = {t for t in touched if not t.startswith("__call__")} - self.ALLOWED_CLIENT_ATTRS
        self.assertEqual(extra, set(), f"client attributes outside the allow-list: {extra}")
        called = {t for t in touched if t.startswith("__call__")}
        self.assertTrue(all(any(a in c for a in ("ImportRaw", "SearchRaw")) for c in called), called)
        # anything else is refused before it reaches the client
        from aiobale.methods import GetContacts
        for bad in (object(), GetContacts()):
            with self.assertRaises(PermissionError):
                await real._run(bad)
        self.assertEqual(sync.ALLOWED_REQUESTS, ("ImportContacts", "SearchContact"))

    async def test_resolve_batch_touches_only_four_operations(self):
        ops = FakeOps("t", {"09120000001": 1001, "09120000002": 1002})
        async def nosleep(_s): return None
        await sync.resolve_batch(ops, [{"phone": "09120000001", "label": "a"}, {"phone": "09120000002", "label": "b"}], nosleep)
        self.assertTrue({c[0] for c in ops.calls} <= {"import", "full", "search"})


class Helpers(unittest.TestCase):
    def test_peer_ids_and_mobile(self):
        self.assertEqual(sync.peer_ids({"4": [{"1": 5}, {"1": 6}, {"1": 5}]}), [5, 6])
        self.assertEqual(sync.peer_ids({"4": {"1": 7}}), [7])
        self.assertEqual(sync.peer_ids({"3-x": [{"1": "9"}]}), [9])
        self.assertEqual(sync.peer_ids({}), [])
        self.assertEqual(sync.to_mobile("989121234567"), "09121234567"); self.assertEqual(sync.to_mobile("+989121234567"), "09121234567")
        self.assertIsNone(sync.to_mobile("12345"))

    def test_describe_redacts(self):
        e = BaleErr("token eyJabc.def.ghi phone 989120000001"); s = sync.describe(e)
        self.assertNotIn("989120000001", s); self.assertNotIn("eyJabc", s)


if __name__ == "__main__":
    unittest.main()
