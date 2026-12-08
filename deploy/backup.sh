#!/bin/sh
# Nightly SQLite backup, keeps 14 days. Installed to cron by setup.
set -e
cd "$(dirname "$0")/.."
mkdir -p backups
docker exec botlr node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/botlr.db').exec(\"VACUUM INTO '/data/backup.db'\")"
mv data/backup.db "backups/botlr-$(date +%F).db"
find backups -name 'botlr-*.db' -mtime +14 -delete
