"""DEV ONLY: the REAL sync.py HTTP app with FAKE Bale objects (no network, no Bale account). Used by the masked-stack demo and the CRM end-to-end check.
   python tests/fake_server.py  (env BALE_SYNC_PORT, BALE_SYNC_TOKEN_FILE)   login code: 424242, 2FA (if BALE_FAKE_2FA=1): fake-2fa.
   Phones ending in 1/2/3/5 'exist on Bale'."""
import asyncio, os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE)); sys.path.insert(0, HERE)
import sync
from aiohttp import web
import test_sync as T

class Ops(T.FakeOps):
    def __init__(self, token):
        super().__init__(token, {}, True)
    async def import_contacts(self, items):
        self.book = {("0" + p[2:]): int("77" + p[-9:]) for p, _ in items if p[-1] in "1235"}
        return await super().import_contacts(items)

class Login(T.FakeLoginClient):
    async def validate_code(self, code, tx):
        if os.environ.get("BALE_FAKE_2FA") == "1" and code == "424242":
            return T.AE.PASSWORD_NEEDED
        return await super().validate_code("111111" if code == "424242" else code, tx)
    async def validate_password(self, pw, tx):
        return await super().validate_password("good" if pw == "fake-2fa" else pw, tx)

def main():
    tok = open(os.environ["BALE_SYNC_TOKEN_FILE"]).read().strip()
    async def nosleep(_s): return None
    st = sync.State(token=tok, client_factory=lambda token=None: Login(token), ops_factory=lambda t: Ops(t), sleep=nosleep)
    web.run_app(sync.make_app(st), host="127.0.0.1", port=int(os.environ.get("BALE_SYNC_PORT", "18471")), print=None)
main()
