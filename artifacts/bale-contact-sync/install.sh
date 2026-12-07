#!/bin/bash
# Bale contact-sync service: SERVER INSTALL (run by hand, as root, ONLY after Mohammad approves the install; NOT part of the CRM release / B.sh).
# Idempotent. Never prints the token. Installs the unit DISABLED and does NOT start it. Does NOT log into Bale.
#   bash install.sh            # do it
#   bash install.sh --dry-run  # only print what it would do
set -euo pipefail
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1
SRC=$(cd "$(dirname "$0")" && pwd)
DEST=/opt/nafisvam/bale-contact-sync
SIDE=/opt/nafisvam/bale-sidecar            # existing personal-account sidecar: source of the wheelhouse + vendored aiobale (read only)
TOKEN=/etc/nafisvam/bale-sync.token
run() { if [ $DRY = 1 ]; then echo "DRY: $*"; else "$@"; fi; }
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 2; }
[ -d "$SIDE/wheels" ] && [ -d "$SIDE/vendor/aiobale" ] || { echo "missing $SIDE/wheels or vendor/aiobale"; exit 3; }
[ -f "$SRC/sync.py" ] && [ -f "$SRC/requirements.txt" ] && [ -f "$SRC/nafisvam-bale-sync.service" ] || { echo "incomplete kit"; exit 4; }
if systemctl is-active --quiet nafisvam-bale-sync 2>/dev/null; then echo "service already running: stop it first"; exit 5; fi

id nafisbalesync >/dev/null 2>&1 || run useradd --system --no-create-home --shell /usr/sbin/nologin nafisbalesync
run install -d -m 0755 -o root -g root "$DEST"
run install -m 0644 -o root -g root "$SRC/sync.py" "$SRC/CONTRACT.md" "$SRC/README.md" "$SRC/requirements.txt" "$DEST/"
run rm -rf "$DEST/vendor"; run cp -a "$SIDE/vendor" "$DEST/vendor"; run chown -R root:root "$DEST/vendor"
run python3 -m venv "$DEST/venv"
run "$DEST/venv/bin/pip" install --no-index --find-links "$SIDE/wheels" -r "$DEST/requirements.txt"
# internal API<->service token: generated here, never printed. API (www-data) owns it; the service gets it via systemd LoadCredential.
if [ ! -f "$TOKEN" ]; then
  if [ $DRY = 1 ]; then echo "DRY: generate $TOKEN (0640 www-data:nafisbalesync)"; else
    (umask 077; head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$TOKEN"); chown www-data:nafisbalesync "$TOKEN"; chmod 0640 "$TOKEN"; fi
fi
run install -m 0644 -o root -g root "$SRC/nafisvam-bale-sync.service" /etc/systemd/system/nafisvam-bale-sync.service
run systemctl daemon-reload
run systemctl disable nafisvam-bale-sync 2>/dev/null || true
echo "installed (disabled, NOT started). Next, by hand and only with approval:"
echo "  1. add to /etc/nafisvam/crm.env:  BALE_SYNC_URL=http://127.0.0.1:18471   BALE_SYNC_TOKEN_FILE=/etc/nafisvam/bale-sync.token   then restart the API"
echo "  2. systemctl start nafisvam-bale-sync    (it stays idle until a super-admin logs the dedicated account in from the wizard)"
