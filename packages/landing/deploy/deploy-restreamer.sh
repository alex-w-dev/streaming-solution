#!/usr/bin/env bash
set -euo pipefail

source_dir=$(dirname "$(realpath "$0")")
install_dir=/opt/streaming-restreamer
env_file=/etc/restreamer-streaming/api.env
unit=streaming-restreamer.service
base=docker-compose.restreamer.yml
override=docker-compose.restreamer.sg.yml

case "${1:-}" in
    first) ip=10.77.42.1 ;;
    singapore) ip=10.77.42.2 ;;
    *)
        printf 'Usage: %s {first|singapore}\n' "$0" >&2
        exit 2
        ;;
esac

if ! ip -4 -o addr show dev wg-streaming | grep -Fq " $ip/24 "; then
    printf 'Configure wg-streaming with %s/24 first.\n' "$ip" >&2
    exit 1
fi

if [[ ! -f $env_file || $(stat -c '%u:%a' "$env_file") != 0:600 ]]; then
    printf 'Create the root-owned, mode-600 %s before deployment.\n' "$env_file" >&2
    exit 1
fi
for variable in CORE_API_AUTH_USERNAME CORE_API_AUTH_PASSWORD CORE_API_AUTH_JWT_SECRET; do
    if ! grep -Eq "^${variable}=.+" "$env_file"; then
        printf '%s is required in %s.\n' "$variable" "$env_file" >&2
        exit 1
    fi
done

ufw allow in on wg-streaming proto tcp from 10.77.42.0/24 to "$ip" port 1935,8080 comment 'Private Restreamer'

install -d -m 755 "$install_dir"
options=( --project-name streaming-restreamer -f "$install_dir/$base" )
[[ "$source_dir" == "$install_dir" ]] || install -m 644 "$source_dir/$base" "$install_dir/$base"
if [[ $1 == singapore ]]; then
    [[ "$source_dir" == "$install_dir" ]] || install -m 644 "$source_dir/$override" "$install_dir/$override"
    options+=( -f "$install_dir/$override" )
fi

docker compose "${options[@]}" config --quiet
docker compose "${options[@]}" pull --quiet

cat > "/etc/systemd/system/$unit" <<EOF
[Unit]
Description=Private datarhei Restreamer
Requires=docker.service wg-quick@wg-streaming.service
After=docker.service wg-quick@wg-streaming.service
PartOf=docker.service wg-quick@wg-streaming.service

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=$install_dir
ExecStart=/usr/bin/docker compose ${options[*]} up --detach --wait
ExecStop=/usr/bin/docker compose ${options[*]} stop
TimeoutStartSec=120

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "$unit"
systemctl restart "$unit"
