#Requires -Version 5.1
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$state = Join-Path $repo 'packages\server\.streaming-data'
$key = Join-Path $state 'relay-ed25519'
$first = '149.154.68.12'
[void] [IO.Directory]::CreateDirectory($state)

if (-not [IO.File]::Exists($key)) {
    # Windows PowerShell must preserve the empty argument for ssh-keygen.
    if ($PSVersionTable.PSVersion.Major -lt 7) {
        ssh-keygen -q -t ed25519 -N '""' -f $key
    } else {
        ssh-keygen -q -t ed25519 -N '' -f $key
    }
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the dedicated SSH key.' }
}
$public = (ssh-keygen -y -f $key) -split ' '
if ($LASTEXITCODE -ne 0 -or $public[0] -ne 'ssh-ed25519' -or
    $public[1] -notmatch '^[A-Za-z0-9+/=]+$') {
    throw 'Could not read the dedicated public SSH key.'
}

$remote = @'
set -euo pipefail
user=streaming-relay-ssh
home=/var/lib/streaming-relay-ssh
if ! id "$user" >/dev/null 2>&1; then
    useradd --system --home-dir "$home" --no-create-home --shell /usr/sbin/nologin "$user"
fi
[[ "$(getent passwd "$user" | cut -d: -f6-7)" == "$home:/usr/sbin/nologin" ]]
install -d -m 755 -o root -g root "$home"
install -d -m 755 -o root -g root "$home/.ssh"
printf 'restrict,port-forwarding,command="/bin/false",permitopen="10.77.42.1:1935",permitopen="10.77.42.1:8080",permitopen="10.77.42.2:8080" ssh-ed25519 %s streaming-solution\n' "$1" > "$home/.ssh/authorized_keys"
chown root:root "$home/.ssh/authorized_keys"
chmod 644 "$home/.ssh/authorized_keys"
'@
$remote | ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "root@$first" "tr -d '\r' | bash -s -- $($public[1])"
if ($LASTEXITCODE -ne 0) { throw 'Could not install the restricted SSH key on FirstVDS.' }

$config = @{ host = "streaming-relay-ssh@$first"; identityFile = 'relay-ed25519' }
[IO.File]::WriteAllText(
    (Join-Path $state 'ssh-tunnel.json'),
    (ConvertTo-Json $config -Compress),
    [Text.UTF8Encoding]::new($false)
)
Write-Output 'Restricted SSH forwarding is configured.'
