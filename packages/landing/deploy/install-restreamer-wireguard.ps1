param(
    [string] $Configuration = (Join-Path $PSScriptRoot '..\..\server\.streaming-data\wg-streaming.conf')
)

$ErrorActionPreference = 'Stop'
$principal = [Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this script from an already elevated PowerShell. No elevation is requested by this script.'
}

$configPath = (Resolve-Path -LiteralPath $Configuration).ProviderPath
if ([System.IO.Path]::GetFileName($configPath) -ne 'wg-streaming.conf') {
    throw 'The WireGuard configuration file must be named wg-streaming.conf.'
}

$wireguard = Join-Path $env:ProgramFiles 'WireGuard\wireguard.exe'
if (-not (Test-Path -LiteralPath $wireguard)) {
    winget.exe install --id WireGuard.WireGuard --exact --silent --disable-interactivity --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $wireguard)) {
        throw 'Silent installation of WireGuard failed.'
    }
}

$serviceName = 'WireGuardTunnel$wg-streaming'
$service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
if (-not $service) {
    $install = Start-Process -FilePath $wireguard -ArgumentList '/installtunnelservice', ('"{0}"' -f $configPath) -Wait -PassThru -NoNewWindow
    if ($install.ExitCode -ne 0) {
        throw "WireGuard tunnel service installation failed ($($install.ExitCode))."
    }
}
Start-Service -Name $serviceName
Get-Service -Name $serviceName | Select-Object Name, Status
