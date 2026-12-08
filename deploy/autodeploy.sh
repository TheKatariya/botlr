#!/bin/bash
# Pull-based auto deploy. A systemd timer runs this on the VM every 2 minutes (see install-autodeploy.sh).
# If origin/main has moved, it checks out the new commit, rebuilds the container and checks /healthz.
# Pulling instead of a GitHub runner means nothing reaches into the VM, and no repo secrets are needed.
set -euo pipefail

main() {
  cd "$(dirname "$0")/.."
  git fetch -q origin main
  local here there
  here=$(git rev-parse HEAD)
  there=$(git rev-parse origin/main)
  [ "$here" = "$there" ] && return 0

  echo "deploying ${here:0:7} -> ${there:0:7}: $(git log -1 --format=%s origin/main)"
  # Untracked files (data/, backups/, .env) are left alone by reset.
  git reset -q --hard origin/main
  docker compose up -d --build
  docker image prune -f >/dev/null

  for _ in $(seq 1 30); do
    if curl -fsS http://127.0.0.1:8080/healthz >/dev/null 2>&1; then echo "up at ${there:0:7}"; return 0; fi
    sleep 2
  done
  echo "health check failed after deploying ${there:0:7}" >&2
  return 1
}

# Wrapped in main so bash has read the whole script before git reset can rewrite it.
main "$@"
exit $?
