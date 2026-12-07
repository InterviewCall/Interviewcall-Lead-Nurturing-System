#!/usr/bin/env bash
# backup.sh - dumps the database into backups/ and keeps the newest 14. Cron runs it every night.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
PATH="$PATH:/usr/local/bin:/snap/bin" # cron starts with a short PATH, and the AWS CLI is often installed there
KEEP="${KEEP:-14}"
umask 077
mkdir -p backups
file="backups/db-$(date +%Y%m%d-%H%M%S).sql.gz"
trap 'rm -f "$file.partial"' EXIT

# The $ variables below are read inside the MySQL container
# shellcheck disable=SC2016
docker compose exec -T mysql sh -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump -uroot --single-transaction --routines --events --databases "$MYSQL_DATABASE"' \
  </dev/null | gzip > "$file.partial"
mv "$file.partial" "$file"
echo "backup written: $file ($(du -h "$file" | cut -f1))"

# the names sort by date, so everything but the last $KEEP goes
find backups -name 'db-*.sql.gz' | sort | head -n -"$KEEP" | xargs -r rm --

s3="$(grep -E '^BACKUP_S3_URI=' .env | tail -1 | cut -d= -f2- || true)"
if [[ -n "$s3" ]]; then
  aws s3 cp "$file" "$s3" --only-show-errors
  echo "copied to $s3"
fi
