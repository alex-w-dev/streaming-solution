#Requires -Version 5.1
<#
.SYNOPSIS
Sets up the current OBS profile for FirstVDS and enables authenticated OBS WebSocket.
.DESCRIPTION
Run as the Windows user who runs OBS, with OBS closed. Existing credentials
are backed up under tmp/ with access restricted to that user. The script does
not start OBS or publish a stream. Set OBS_RTMP_TOKEN in the process environment
only if datarhei requires a token. The existing WebSocket password is reused.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [ValidateNotNullOrEmpty()]
    [string] $VerticalOutputName = 'Vertical Stream'
)

$ErrorActionPreference = 'Stop'
$obsRoot = Join-Path $env:APPDATA 'obs-studio'
$repoRoot = Split-Path -Parent $PSScriptRoot
$tunnel = Join-Path $repoRoot 'packages\server\.streaming-data\ssh-tunnel.json'
$server = if (Test-Path -LiteralPath $tunnel -PathType Leaf) {
    'rtmp://127.0.0.1:11935/live'
} else {
    'rtmp://10.77.42.1:1935/live'
}
$utf8 = [System.Text.UTF8Encoding]::new($false)

function Read-BasicSetting([string] $Name) {
    foreach ($file in 'user.ini', 'global.ini') {
        $path = Join-Path $obsRoot $file
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
        $inBasic = $false
        $pattern = '^' + [regex]::Escape($Name) + '=(.+)$'
        foreach ($line in [IO.File]::ReadLines($path)) {
            if ($line.StartsWith('[')) {
                $inBasic = $line -eq '[Basic]'
            } elseif ($inBasic -and $line -match $pattern) {
                return $Matches[1]
            }
        }
    }
}

function Read-Config([string] $Path) {
    try {
        return (ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($Path)))
    } catch {
        throw "Cannot read OBS configuration: $Path"
    }
}

function Set-Field($Object, [string] $Name, $Value) {
    if ($Object.PSObject.Properties[$Name]) {
        $Object.$Name = $Value
    } else {
        Add-Member -InputObject $Object -MemberType NoteProperty -Name $Name -Value $Value
    }
}

$profile = Read-BasicSetting 'ProfileDir'
if (-not $profile -or $profile -in '.', '..' -or
    $profile.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0) {
    throw 'No valid active OBS profile directory found.'
}
$profileRoot = Join-Path $obsRoot "basic\profiles\$profile"
$basicPath = Join-Path $profileRoot 'basic.ini'
$servicePath = Join-Path $profileRoot 'service.json'
$aitumPath = Join-Path $profileRoot 'aitum.json'
$streamEncoderPath = Join-Path $profileRoot 'streamEncoder.json'
$wsPath = Join-Path $obsRoot 'plugin_config\obs-websocket\config.json'
# Gold standard for this route: 1080p30 H.264 at YouTube's recommended 14 Mbps.
# Horizontal and vertical frames have the same pixel count, so both outputs use
# the same bitrate. Twitch is expected to stay off while this value is in use.
$horizontalBitrate = 14000
$verticalBitrate = 14000

if (-not $WhatIfPreference -and (Get-Process -Name obs64,obs32 -ErrorAction SilentlyContinue)) {
    throw 'Close OBS before changing the profile or plugin configuration.'
}

$service = Read-Config $servicePath
$aitum = Read-Config $aitumPath
$streamEncoder = if (Test-Path -LiteralPath $streamEncoderPath -PathType Leaf) {
    Read-Config $streamEncoderPath
} else {
    [pscustomobject]@{}
}
$ws = Read-Config $wsPath
if (-not $service.type -or -not $service.settings -or
    $null -eq $aitum.outputs -or -not $ws.PSObject.Properties['server_enabled']) {
    throw 'Unexpected OBS or Aitum Stream Suite configuration format.'
}

$vertical = @($aitum.outputs | Where-Object { $_.name -ceq $VerticalOutputName -and $_.type -ceq 'stream' })
if ($vertical.Count -ne 1 -or -not $vertical[0].enabled -or
    -not ($aitum.canvas | Where-Object { $_.name -ceq $vertical[0].canvas -or $_.uuid -ceq $vertical[0].canvas })) {
    throw 'Expected one enabled Aitum stream output attached to an extra canvas.'
}
$vertical = $vertical[0]

$horizontalKey = 'horizontal.stream'
$verticalKey = 'vertical.stream'
if (-not [string]::IsNullOrEmpty($env:OBS_RTMP_TOKEN)) {
    $query = '?token=' + [uri]::EscapeDataString($env:OBS_RTMP_TOKEN)
    $horizontalKey += $query
    $verticalKey += $query
}

$changes = [ordered]@{}
# OBS loads account authorization separately from service.json. Leaving
# [Auth] Type=YouTube enabled makes StartStream open the broadcast setup dialog
# even when the selected service is Custom RTMP. Preserve provider credentials
# and detach only the active account type from this profile.
$basic = [IO.File]::ReadAllText($basicPath)
$authType = '(?m)(^\[Auth\][ \t]*\r?\n(?:(?!^\[)[^\r\n]*\r?\n)*?)^Type=[^\r\n]*(?:\r?\n|$)'
$withoutAuth = [regex]::Replace($basic, $authType, '$1')
if ($withoutAuth -cne $basic) {
    $changes[$basicPath] = $withoutAuth
}
if ($service.type -cne 'rtmp_custom' -or $service.settings.server -cne $server -or
    $service.settings.key -cne $horizontalKey -or $service.settings.use_auth -ne $false) {
    if ($service.type -cne 'rtmp_custom') {
        $service.type = 'rtmp_custom'
        $service.settings = [pscustomobject]@{}
    }
    Set-Field $service.settings 'server' $server
    Set-Field $service.settings 'key' $horizontalKey
    Set-Field $service.settings 'use_auth' $false
    $changes[$servicePath] = $service
}

# Stream Suite saves the endpoint at the output level; some versions duplicate
# it in the per-encoder data. Keep existing copies in sync without adding any.
$endpointRecords = @($vertical)
$endpointRecords += @($vertical.video_encoders | Where-Object {
    $_.PSObject.Properties['stream_server'] -or $_.PSObject.Properties['stream_key']
})
foreach ($record in $endpointRecords) {
    if ($record.stream_server -cne $server -or $record.stream_key -cne $verticalKey) {
        Set-Field $record 'stream_server' $server
        Set-Field $record 'stream_key' $verticalKey
        $changes[$aitumPath] = $aitum
    }
}

$horizontalEncoder = [ordered]@{
    rate_control = 'CBR'
    bitrate = $horizontalBitrate
    keyint_sec = 2
    preset = 'p5'
    tune = 'hq'
    multipass = 'qres'
    profile = 'high'
    bf = 2
    lookahead = $true
    adaptive_quantization = $true
}
$horizontalChanged = $false
foreach ($name in $horizontalEncoder.Keys) {
    if ($streamEncoder.$name -ne $horizontalEncoder[$name]) {
        $horizontalChanged = $true
        break
    }
}
if ($horizontalChanged) {
    foreach ($name in $horizontalEncoder.Keys) {
        Set-Field $streamEncoder $name $horizontalEncoder[$name]
    }
    $changes[$streamEncoderPath] = $streamEncoder
}

$verticalEncoders = @($vertical.video_encoders)
if ($verticalEncoders.Count -lt 1 -or -not $verticalEncoders[0].video_encoder_settings) {
    throw 'Aitum vertical output has no video encoder settings.'
}

foreach ($output in @($aitum.outputs | Where-Object { $_.type -ceq 'stream' })) {
    foreach ($encoder in @($output.video_encoders)) {
        $settings = $encoder.video_encoder_settings
        if (-not $settings) { continue }
        $targetBitrate = if ($encoder.canvas -ceq $vertical.canvas -or $output.canvas -ceq $vertical.canvas) {
            $verticalBitrate
        } else {
            $horizontalBitrate
        }
        if ($settings.bitrate -ne $targetBitrate -or
            $settings.max_bitrate -ne $targetBitrate -or
            $settings.rate_control -cne 'cbr' -or
            $settings.keyint_sec -ne 2) {
            Set-Field $settings 'bitrate' $targetBitrate
            Set-Field $settings 'max_bitrate' $targetBitrate
            Set-Field $settings 'rate_control' 'cbr'
            Set-Field $settings 'keyint_sec' 2
            $changes[$aitumPath] = $aitum
        }
    }
}

if ($ws.server_port -ne 4455 -or $ws.server_host -ne '127.0.0.1' -or
    $ws.server_enabled -ne $true -or $ws.auth_required -ne $true -or
    [string]::IsNullOrWhiteSpace($ws.server_password)) {
    Set-Field $ws 'server_port' 4455
    Set-Field $ws 'server_host' '127.0.0.1'
    Set-Field $ws 'server_enabled' $true
    Set-Field $ws 'auth_required' $true
    if ([string]::IsNullOrWhiteSpace($ws.server_password)) {
        $bytes = [byte[]]::new(32)
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        Set-Field $ws 'server_password' ([Convert]::ToBase64String($bytes))
    }
    $changes[$wsPath] = $ws
}

if ($changes.Count -eq 0) {
    Write-Output 'OBS is already configured.'
    return
}
if (-not $PSCmdlet.ShouldProcess("active OBS profile '$profile' and OBS WebSocket", 'Back up and configure')) {
    return
}

$ignorePath = Join-Path $repoRoot '.gitignore'
if (-not ([IO.File]::ReadAllLines($ignorePath) -match '^(tmp/|/tmp|/tmp/)\s*$')) {
    throw 'The repository .gitignore must ignore tmp/ before creating backups.'
}

# Protect old stream keys and the WebSocket password even when the repo's
# parent directory has broader inherited permissions.
$backup = Join-Path $repoRoot ('tmp\obs-config-' + (Get-Date -Format 'yyyyMMdd-HHmmss') +
    '-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetOwner($sid)
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
    $sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
[void] [IO.Directory]::CreateDirectory($backup)
Set-Acl -LiteralPath $backup -AclObject $acl

$json = @{}
$backups = @{}
foreach ($path in $changes.Keys) {
    $json[$path] = if ($path -eq $basicPath) { $changes[$path] } else {
        (ConvertTo-Json -InputObject $changes[$path] -Depth 100) + "`n"
    }
    $backups[$path] = Join-Path $backup ([IO.Path]::GetFileName($path))
    [IO.File]::Copy($path, $backups[$path])
}

$attempted = @()
try {
    if (Get-Process -Name obs64,obs32 -ErrorAction SilentlyContinue) {
        throw 'OBS started while preparing the configuration; no config was changed.'
    }
    foreach ($path in $changes.Keys) {
        $attempted += $path
        [IO.File]::WriteAllText($path, $json[$path], $utf8)
    }
} catch {
    foreach ($path in $attempted) {
        try {
            [IO.File]::Copy($backups[$path], $path, $true)
        } catch {
            Write-Warning "Could not restore $path; use the backup in $backup."
        }
    }
    throw
}

Write-Output "OBS configured. Backups: $backup"
