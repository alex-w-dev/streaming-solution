# Деплой лендинга на VM (Windows). Из корня репо:
#   powershell -File packages/landing/deploy/deploy.ps1
$ErrorActionPreference = "Stop"

$HostTarget = if ($env:DEPLOY_HOST) { $env:DEPLOY_HOST } else { "root@149.154.68.12" }
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
$TmpDir = Join-Path $RepoRoot "tmp"
$Archive = Join-Path $TmpDir "landing-deploy.tar.gz"

New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null
if (Test-Path $Archive) { Remove-Item $Archive -Force }

Write-Host "==> Pack landing"
Push-Location (Join-Path $RepoRoot "packages")
tar -czf $Archive --exclude=".venv" --exclude="__pycache__" --exclude="*.pyc" landing
Pop-Location

Write-Host "==> Upload to $HostTarget"
scp -o BatchMode=yes $Archive "${HostTarget}:/tmp/landing-deploy.tar.gz"

Write-Host "==> Remote setup"
ssh -o BatchMode=yes $HostTarget @'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq nginx python3-venv python3-pip >/dev/null
mkdir -p /opt/streaming-solution/packages
rm -rf /opt/streaming-solution/packages/landing
tar -xzf /tmp/landing-deploy.tar.gz -C /opt/streaming-solution/packages
rm -f /tmp/landing-deploy.tar.gz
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
'@

Write-Host "==> Public check"
(Invoke-WebRequest -Uri "http://149.154.68.12/health" -UseBasicParsing).Content
Write-Host "Site: http://149.154.68.12/"
