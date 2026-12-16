#!/usr/bin/env bash
set -euo pipefail
umask 077

interface=wg-streaming
key="/etc/wireguard/$interface.key"
config="/etc/wireguard/$interface.conf"
port=51820

usage() {
    printf 'Usage: %s public-key | {first|singapore} OTHER_VM_PUBLIC_KEY WINDOWS_PUBLIC_KEY\n' "$0" >&2
    exit 2
}

case "${1:-}" in
    public-key)
        [[ $# == 1 ]] || usage
        ;;
    first|singapore)
        [[ $# == 3 && $2 =~ ^[A-Za-z0-9+/]{43}=$ && $3 =~ ^[A-Za-z0-9+/]{43}=$ && $2 != "$3" ]] || usage
        ;;
    *) usage ;;
esac

install -d -m 700 /etc/wireguard
if [[ ! -s $key ]]; then
    wg genkey > "$key"
fi
chmod 600 "$key"
local_public_key=$(wg pubkey < "$key")

case "$1" in
    public-key)
        printf '%s\n' "$local_public_key"
        exit
        ;;
    first)
        local_ip=10.77.42.1
        peer_ip=10.77.42.2
        peer_endpoint=45.76.162.9
        ;;
    singapore)
        local_ip=10.77.42.2
        peer_ip=10.77.42.1
        peer_endpoint=149.154.68.12
        ;;
esac
[[ $local_public_key != "$2" && $local_public_key != "$3" ]] || usage

# Public WireGuard transport only. API and RTMP are allowed only on this tunnel.
ufw allow "$port/udp" comment 'Streaming WireGuard'
ufw allow in on "$interface" proto tcp from 10.77.42.0/24 to "$local_ip" port 1935,8080 comment 'Private Restreamer'

new_config=$(mktemp "/etc/wireguard/.$interface.XXXXXX")
trap 'rm -f -- "$new_config"' EXIT
cat > "$new_config" <<EOF
[Interface]
Address = $local_ip/24
ListenPort = $port
PostUp = wg set %i private-key $key

[Peer]
PublicKey = $2
AllowedIPs = $peer_ip/32
Endpoint = $peer_endpoint:$port
PersistentKeepalive = 25

[Peer]
PublicKey = $3
AllowedIPs = 10.77.42.3/32
EOF

unit="wg-quick@$interface.service"
if ! cmp -s -- "$new_config" "$config"; then
    old_config=
    if [[ -f $config ]]; then
        old_config=$(<"$config")
    fi
    install -m 600 -- "$new_config" "$config"
    if ! systemctl restart "$unit"; then
        if [[ -n $old_config ]]; then
            printf '%s\n' "$old_config" > "$config"
            systemctl start "$unit" || true
        else
            rm -f -- "$config"
        fi
        exit 1
    fi
fi
systemctl enable --now "$unit"
