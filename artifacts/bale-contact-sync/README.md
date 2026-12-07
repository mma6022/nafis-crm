# nafisvam-bale-sync (t1036u)

Read-only helper that tells the CRM **which Bale user id belongs to which customer phone**, so a customer who writes to the bot is recognised without the
«اشتراک شماره» step. It logs in ONE dedicated Bale account (a spare SIM, not a staff member's personal account), imports customer phones as contacts in slow,
capped batches, and reads back the Bale user id. It never sends anything: see "No-send guarantee" in `CONTRACT.md`.

* Code: `sync.py` (aiohttp, loopback `127.0.0.1:18471`), vendored `aiobale` 0.3.10 reused from `artifacts/bale-sidecar/vendor` (unmodified).
* Tests (no network, no Bale): `python -m unittest discover -s tests -v` — fake client/ops; covers login steps, batch resolve, rate floor, error mapping, and the no-send checks.
* `tests/fake_server.py` is a DEV-only runner of the real HTTP app with fake Bale objects (used for the masked-stack demo). Never run it on the server.
* Server install: `install.sh` (run by hand as root after approval; installs the unit **disabled**, builds the venv from the existing wheelhouse with `pip --no-index`,
  generates `/etc/nafisvam/bale-sync.token` 0640 `www-data:nafisbalesync`, never prints it). It is not part of the CRM release (A.sh/B.sh do not touch it).
* After install, by hand: add `BALE_SYNC_URL=http://127.0.0.1:18471` and `BALE_SYNC_TOKEN_FILE=/etc/nafisvam/bale-sync.token` to `/etc/nafisvam/crm.env`, restart the API,
  `systemctl start nafisvam-bale-sync`. The service then idles until a super-admin logs the dedicated account in from «ربات‌ها ← شناسایی خودکار از دفترچه» (flag
  `flag.bale_contact_sync_v1` must be on). The OTP code / 2FA password are typed into masked fields, relayed once, never stored or logged.
* Remove: `systemctl disable --now nafisvam-bale-sync`, delete `/etc/systemd/system/nafisvam-bale-sync.service`, `/opt/nafisvam/bale-contact-sync`, `/etc/nafisvam/bale-sync.token`,
  and press «قطع حساب» in the wizard (signs the session out; the numbers already in that Bale account's contact book can be deleted from the Bale app).
