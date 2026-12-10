#!/usr/bin/env bash
# bootstrap-server.sh - one-time setup of a new Ubuntu 24.04 server. Safe to run again.
#
#   scp -r deploy ubuntu@<server>:/tmp/deploy
#   ssh ubuntu@<server> 'sudo bash /tmp/deploy/bootstrap-server.sh'
#
# Installs Docker, adds swap, creates /opt/lead-nurturing with a .env holding freshly generated passwords,
# and schedules the nightly database backup. It never overwrites an existing .env.
set -euo pipefail

APP_DIR=/opt/lead-nurturing
APP_USER="${SUDO_USER:-ubuntu}"
SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

log() { printf '\n==> %s\n' "$*"; }
die() { printf 'xx  %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "run it with sudo"
id "$APP_USER" >/dev/null 2>&1 || die "there is no user called $APP_USER"

log "Installing Docker"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq docker.io docker-compose-v2 openssl curl >/dev/null
systemctl enable --now docker >/dev/null
usermod -aG docker "$APP_USER"

if [[ -z "$(swapon --show --noheadings)" ]]; then
  log "Adding 2 GB of swap"
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# Redis needs this to be able to save to disk when memory is tight
echo 'vm.overcommit_memory = 1' > /etc/sysctl.d/60-lead-nurturing.conf
sysctl -q -p /etc/sysctl.d/60-lead-nurturing.conf

log "Preparing $APP_DIR"
install -d -o "$APP_USER" -g "$APP_USER" "$APP_DIR" "$APP_DIR/caddy" "$APP_DIR/backups"
install -o "$APP_USER" -g "$APP_USER" -m 755 "$SOURCE_DIR/deploy.sh" "$SOURCE_DIR/backup.sh" -t "$APP_DIR"
install -o "$APP_USER" -g "$APP_USER" -m 644 "$SOURCE_DIR/compose.yaml" "$SOURCE_DIR/server.env.example" -t "$APP_DIR"
install -o "$APP_USER" -g "$APP_USER" -m 644 "$SOURCE_DIR/caddy/Caddyfile" -t "$APP_DIR/caddy"

if [[ -f "$APP_DIR/.env" ]]; then
  log "$APP_DIR/.env exists, left as it is"
else
  log "Creating $APP_DIR/.env with new passwords"
  install -o "$APP_USER" -g "$APP_USER" -m 600 "$SOURCE_DIR/server.env.example" "$APP_DIR/.env"
  for key in MYSQL_PASSWORD MYSQL_ROOT_PASSWORD REDIS_PASSWORD UNSUBSCRIBE_SECRET AISENSY_WEBHOOK_SECRET; do
    sed -i "s/^$key=$/$key=$(openssl rand -hex 24)/" "$APP_DIR/.env"
  done
fi

log "Scheduling the nightly backup (02:00 IST)"
cat > /etc/cron.d/lead-nurturing-backup <<CRON
# 02:00 IST, written in UTC (the server's clock)
30 20 * * * $APP_USER $APP_DIR/backup.sh >> $APP_DIR/backups/backup.log 2>&1
CRON

log "Done"
cat <<NEXT
Next:
  1. Log out and in again, so that $APP_USER can use Docker.
  2. Fill in $APP_DIR/.env: API_DOMAIN, PUBLIC_API_URL, ALLOWED_ORIGINS and AISENSY_API_KEY at least.
  3. Add the GitHub secrets and push to main (see deploy/README.md).
NEXT
