#!/bin/bash
# Run on the botlr VM as the admin user (sudo). Installs Docker, Tailscale and the guest agent,
# then builds and starts Botlr from ~/botlr. Safe to re-run.
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v docker >/dev/null; then
  sudo apt-get update -q
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q docker.io docker-compose-v2 qemu-guest-agent sqlite3
  sudo systemctl enable --now docker qemu-guest-agent
  sudo usermod -aG docker "$USER"
fi
command -v tailscale >/dev/null || curl -fsSL https://tailscale.com/install.sh | sudo sh

mkdir -p data backups
[ -f .env ] || { printf "BOTLR_TOKEN=%s\nBOTLR_OWNER=%s\n" "$(openssl rand -hex 24)" "${BOTLR_OWNER:-}" > .env; chmod 600 .env; }
sudo chown 1000:1000 data

sudo docker compose up -d --build
( crontab -l 2>/dev/null | grep -v botlr/deploy/backup.sh || true; echo "15 3 * * * $PWD/deploy/backup.sh >> $PWD/backups/backup.log 2>&1" ) | crontab -
sleep 3
curl -fsS http://127.0.0.1:8080/healthz && echo " <- Botlr is up"
