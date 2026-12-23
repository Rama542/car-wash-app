#!/usr/bin/env bash
# Dumps the Clean Ova database to /opt/cleanova-backups (kept 14 days). Run by cron from server-setup.sh.
# Restore: gunzip -c FILE.sql.gz | docker compose exec -T db sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" clean_ova_db'
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p /opt/cleanova-backups
file="/opt/cleanova-backups/clean_ova_db-$(date +%Y%m%d-%H%M).sql.gz"
docker compose exec -T db sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines --triggers clean_ova_db' | gzip > "$file"
find /opt/cleanova-backups -name 'clean_ova_db-*.sql.gz' -mtime +14 -delete
echo "backup written: $file"
