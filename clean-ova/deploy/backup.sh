#!/usr/bin/env bash
# Dumps the Clean Ova database and the washer photos to /opt/cleanova-backups (kept 14 days). Run by cron from server-setup.sh.
# Restore database: gunzip -c FILE.sql.gz | docker compose exec -T db sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" clean_ova_db'
# Restore photos:   docker compose exec -T api tar -xzf - -C /app < uploads-FILE.tar.gz
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p /opt/cleanova-backups
stamp=$(date +%Y%m%d-%H%M)
file="/opt/cleanova-backups/clean_ova_db-$stamp.sql.gz"
photos="/opt/cleanova-backups/uploads-$stamp.tar.gz"
docker compose exec -T db sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines --triggers clean_ova_db' | gzip > "$file"
# Photos live in the api container's "uploads" volume (empty when Cloudflare R2 is used).
docker compose exec -T api tar -czf - -C /app uploads > "$photos"
find /opt/cleanova-backups \( -name 'clean_ova_db-*.sql.gz' -o -name 'uploads-*.tar.gz' \) -mtime +14 -delete
echo "backup written: $file and $photos"
