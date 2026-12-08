#!/bin/bash
# Run once on the VM, from a git checkout of the repo at ~/botlr. Installs a systemd timer that runs
# deploy/autodeploy.sh every 2 minutes as the current user. Safe to re-run.
set -euo pipefail
cd "$(dirname "$0")/.."
DIR=$PWD
[ -d .git ] || { echo "$DIR is not a git checkout. Clone https://github.com/TheKatariya/botlr there first." >&2; exit 1; }
chmod +x deploy/autodeploy.sh

sudo tee /etc/systemd/system/botlr-autodeploy.service >/dev/null <<EOF
[Unit]
Description=Deploy Botlr if GitHub main has new commits
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=oneshot
User=$USER
ExecStart=$DIR/deploy/autodeploy.sh
EOF

sudo tee /etc/systemd/system/botlr-autodeploy.timer >/dev/null <<EOF
[Unit]
Description=Check GitHub for Botlr updates every 2 minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=2min
RandomizedDelaySec=15s

[Install]
WantedBy=timers.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now botlr-autodeploy.timer
systemctl list-timers botlr-autodeploy.timer --no-pager
