#!/usr/bin/env bash
# Деплой лендинга на VM. Запускать с локальной машины из корня репо:
#   bash packages/landing/deploy/deploy.sh
set -euo pipefail

HOST="${DEPLOY_HOST:-root@149.154.68.12}"
REMOTE_ROOT="/opt/streaming-solution"
LOCAL_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"

echo "==> Sync to ${HOST}:${REMOTE_ROOT}"
ssh -o BatchMode=yes "$HOST" "mkdir -p ${REMOTE_ROOT}"
rsync -az --delete \
  --exclude '.venv' \
  --exclude '__pycache__' \
  --exclude '*.pyc' \
  --exclude 'node_modules' \
  --exclude '.git' \
  "${LOCAL_ROOT}/packages/landing/" \
  "${HOST}:${REMOTE_ROOT}/packages/landing/"

echo "==> Remote setup"
ssh -o BatchMode=yes "$HOST" bash -s <<'REMOTE'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

apt-get update -qq
apt-get install -y -qq nginx python3-venv python3-pip rsync >/dev/null

APP=/opt/streaming-solution/packages/landing
cd "$APP"
python3 -m venv .venv
.venv/bin/pip install -q --upgrade pip
.venv/bin/pip install -q -r requirements.txt

chown -R www-data:www-data "$APP"

install -m 644 "$APP/deploy/landing.service" /etc/systemd/system/landing.service
install -m 644 "$APP/deploy/nginx-landing.conf" /etc/nginx/sites-available/landing
rm -f /etc/nginx/sites-enabled/default
ln -sfn /etc/nginx/sites-available/landing /etc/nginx/sites-enabled/landing

# Порты под будущий restreamer
ufw allow 1935/tcp || true
ufw allow 1935/udp || true
ufw allow 8181/tcp || true

nginx -t
systemctl daemon-reload
systemctl enable --now landing
systemctl restart landing
systemctl reload nginx

curl -fsS http://127.0.0.1/health
echo
echo "OK: landing is up"
REMOTE

echo "==> Public check"
curl -fsS "http://149.154.68.12/health"
echo
echo "Site: http://149.154.68.12/"
