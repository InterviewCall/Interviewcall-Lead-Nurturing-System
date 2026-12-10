#!/usr/bin/env bash
# deploy.sh - runs on the server, in /opt/lead-nurturing. GitHub Actions calls it after every push to main.
#
#   ./deploy.sh deploy <image-repo> <tag>    pull, migrate, replace the API and worker, undo if unhealthy
#   ./deploy.sh rollback [<tag> [<repo>]]    go back to the previous release, or to a tag (no migrations)
#   ./deploy.sh seed                         create the first admin and load the WorkR sequence
#   ./deploy.sh status
#   ./deploy.sh logs [service...]
#
# Pulling a private image needs a registry login. GitHub Actions sets REGISTRY_USER and sends a short-lived
# token on standard input; the login is thrown away when the script ends.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ENV_FILE="$APP_DIR/.env"
STATE_DIR="$APP_DIR/.deploy"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-120}"
SETTLE_SECONDS="${SETTLE_SECONDS:-10}"
REGISTRY="${REGISTRY:-ghcr.io}"

# Must be present and non-empty in .env
REQUIRED_ENV=(API_DOMAIN ALLOWED_ORIGINS PUBLIC_API_URL UNSUBSCRIBE_SECRET MYSQL_PASSWORD MYSQL_ROOT_PASSWORD
  REDIS_PASSWORD MAIL_DRIVER AWS_REGION WHATSAPP_DRIVER AISENSY_API_KEY)

# Exits 0 when the API answers and the worker has reported in since the time given. Runs inside the API container.
# shellcheck disable=SC2016 # the $1 is JavaScript's, not the shell's
HEALTH_CHECK='
const since = Date.parse(process.argv[1].replace(/(\.\d{3})\d+/, "$1"));
fetch("http://127.0.0.1:4000/api/v1/health")
  .then((r) => (r.ok ? r.json() : Promise.reject()))
  .then((b) => process.exit(Date.parse(b.worker?.lastSeenAt) >= since ? 0 : 1))
  .catch(() => process.exit(1));'

log()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!!  %s\033[0m\n' "$*" >&2; }
die()  { printf '\033[1;31mxx  %s\033[0m\n' "$*" >&2; exit 1; }

usage() { sed -n '2,11p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

compose() { docker compose --project-directory "$APP_DIR" -f "$APP_DIR/compose.yaml" "$@"; }

# KEY from .env: the last assignment wins, surrounding quotes are stripped
env_value() {
  grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- \
    | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/" || true
}

# Sets KEY=VALUE in .env, leaving every other line as it is. The file stays readable by its owner only.
set_env_value() {
  local tmp
  tmp="$(mktemp "$APP_DIR/.env.XXXXXX")"
  awk -v key="$1" -v value="$2" '
    index($0, key "=") == 1 { if (!done) print key "=" value; done = 1; next }
    { print }
    END { if (!done) print key "=" value }' "$ENV_FILE" > "$tmp"
  mv "$tmp" "$ENV_FILE"
}

preflight() {
  command -v docker >/dev/null 2>&1 || die "Docker is not installed (run bootstrap-server.sh)"
  docker compose version >/dev/null 2>&1 || die "the Docker Compose plugin is not installed (run bootstrap-server.sh)"
  docker info >/dev/null 2>&1 || die "cannot talk to Docker. Is this user in the docker group? (log in again after bootstrap)"
  [[ -f "$ENV_FILE" ]] || die "missing $ENV_FILE (run bootstrap-server.sh)"

  local key missing=()
  for key in "${REQUIRED_ENV[@]}"; do
    [[ -n "$(env_value "$key")" ]] || missing+=("$key")
  done
  (( ${#missing[@]} == 0 )) || die "fill these in $ENV_FILE first: ${missing[*]}"

  [[ "$(env_value MAIL_DRIVER)" == "ses" ]] || die "MAIL_DRIVER must be 'ses' on a server"
  [[ "$(env_value WHATSAPP_DRIVER)" == "aisensy" ]] || die "WHATSAPP_DRIVER must be 'aisensy' on a server"
  [[ "$(env_value MYSQL_PASSWORD)" =~ ^[A-Za-z0-9]+$ ]] || die "MYSQL_PASSWORD may only use letters and digits (it goes into a connection address)"
  # the API and the worker both refuse to start on these, so say so now rather than after a failed release
  [[ "$(env_value PUBLIC_API_URL)" == https://* ]] || die "PUBLIC_API_URL must start with https:// (it is the address in unsubscribe links)"
  local unsubscribe_secret
  unsubscribe_secret="$(env_value UNSUBSCRIBE_SECRET)"
  (( ${#unsubscribe_secret} >= 32 )) || die "UNSUBSCRIBE_SECRET must be at least 32 characters (bootstrap-server.sh makes one)"
  local webhook_secret
  webhook_secret="$(env_value AISENSY_WEBHOOK_SECRET)"
  [[ -z "$webhook_secret" ]] || (( ${#webhook_secret} >= 16 )) || die "AISENSY_WEBHOOK_SECRET must be at least 16 characters (or leave it empty)"
  [[ -n "$(env_value COOKIE_DOMAIN)" ]] || warn "COOKIE_DOMAIN is empty: the dashboard only signs in if it is served from the API's own domain"
  [[ "$(env_value SWAGGER_ENABLED)" != "true" ]] || warn "SWAGGER_ENABLED=true publishes the API docs"
  [[ "$(env_value COOKIE_SECURE)" != "false" ]] || warn "COOKIE_SECURE=false sends the session cookie over plain HTTP"
}

lock() {
  mkdir -p "$STATE_DIR"
  exec 9>"$STATE_DIR/lock"
  flock -n 9 || die "another deploy is already running"
}

registry_login() {
  [[ -n "${REGISTRY_USER:-}" ]] || return 0
  local token
  IFS= read -r token || [[ -n "$token" ]] || die "REGISTRY_USER is set but no token arrived on standard input"
  DOCKER_CONFIG="$(mktemp -d)"
  export DOCKER_CONFIG
  trap 'rm -rf "$DOCKER_CONFIG"' EXIT
  printf '%s' "$token" | docker login "$REGISTRY" -u "$REGISTRY_USER" --password-stdin >/dev/null \
    || die "could not sign in to $REGISTRY"
}

# Pulls an image. A copy already on the server will do if the registry can't be reached (an offline rollback).
fetch_image() {
  if docker pull --quiet "$1" </dev/null >/dev/null 2>&1; then return 0; fi
  docker image inspect "$1" >/dev/null 2>&1 || die "cannot pull $1, and the server has no copy of it"
  warn "could not pull $1 - using the copy already on this server"
}

replace_apps() { compose up -d --no-deps --force-recreate api worker; }

container_state() { docker inspect -f "$2" "$(compose ps -q "$1")" 2>/dev/null; }

wait_healthy() {
  local deadline=$(( SECONDS + HEALTH_TIMEOUT )) started
  printf 'Waiting for the API and the worker'
  while (( SECONDS < deadline )); do
    # a heartbeat older than the worker container came from the release before it
    started="$(container_state worker '{{.State.StartedAt}}' || true)"
    if [[ -n "$started" ]] && compose exec -T api node -e "$HEALTH_CHECK" "$started" </dev/null >/dev/null 2>&1; then
      # and neither of them may fall over right afterwards
      sleep "$SETTLE_SECONDS"
      if [[ "$(container_state api '{{.State.Running}} {{.RestartCount}}')" == "true 0" &&
            "$(container_state worker '{{.State.Running}} {{.RestartCount}}')" == "true 0" ]]; then
        printf ' healthy\n'
        return 0
      fi
    fi
    printf '.'
    sleep 3
  done
  printf ' not healthy\n'
  return 1
}

# Keeps the images of the release now running and the one before it. Older ones can be pulled again.
prune_images() {
  local repo="$1" current="$2" previous="$3" name tag
  for name in "$repo" "$repo-tools"; do
    while read -r tag; do
      [[ -z "$tag" || "$tag" == "$current" || "$tag" == "$previous" ]] || docker rmi "$name:$tag" >/dev/null 2>&1 || true
    done < <(docker images "$name" --format '{{.Tag}}')
  done
  docker image prune -f >/dev/null 2>&1 || true
}

# release <repo> <tag> <migrate: yes|no>
release() {
  local repo="$1" tag="$2" migrate="$3" previous_repo previous_tag
  previous_repo="$(env_value IMAGE_REPO)"
  previous_tag="$(env_value IMAGE_TAG)"
  # the shell's variables win over .env, so .env is only updated once the release has proved itself
  export IMAGE_REPO="$repo" IMAGE_TAG="$tag"
  compose config --quiet || die "compose.yaml or .env is not valid"

  log "Fetching $repo:$tag"
  fetch_image "$repo:$tag"
  [[ "$migrate" != "yes" ]] || fetch_image "$repo-tools:$tag"

  log "Starting MySQL and Redis"
  compose up -d --wait mysql redis </dev/null || die "MySQL or Redis did not become healthy: ./deploy.sh logs mysql redis"

  if [[ "$migrate" == "yes" ]]; then
    log "Applying database migrations"
    compose run --rm -T migrate </dev/null || die "the migration failed. The API and worker that were running have not been touched."
  fi

  log "Starting the API and worker ($tag)"
  if replace_apps </dev/null && wait_healthy; then
    set_env_value IMAGE_REPO "$repo"
    set_env_value IMAGE_TAG "$tag"
    if [[ -n "$previous_tag" && "$previous_tag" != "$tag" ]]; then
      printf '%s %s\n' "$previous_repo" "$previous_tag" > "$STATE_DIR/previous"
    fi
    printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$repo:$tag" >> "$STATE_DIR/history"
    compose up -d --no-deps caddy </dev/null
    compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile </dev/null >/dev/null 2>&1 \
      || warn "Caddy did not reload its configuration: ./deploy.sh logs caddy"
    prune_images "$repo" "$tag" "$previous_tag"
    log "Released $tag"
    return 0
  fi

  warn "the release is not healthy. The last lines from the API and the worker:"
  compose logs --no-color --tail 40 api worker </dev/null || true
  if [[ -z "$previous_tag" || "$previous_tag" == "$tag" ]]; then
    die "release of $tag failed, and there is no earlier release to go back to"
  fi
  export IMAGE_REPO="$previous_repo" IMAGE_TAG="$previous_tag"
  log "Putting $previous_tag back"
  if replace_apps </dev/null && wait_healthy; then
    die "release of $tag failed. $previous_tag is running again. Database migrations are not undone."
  fi
  die "release of $tag failed, and $previous_tag did not come back healthy either: ./deploy.sh logs"
}

cmd_deploy() {
  [[ $# -eq 2 ]] || die "usage: ./deploy.sh deploy <image-repo> <tag>"
  preflight
  lock
  registry_login
  release "$1" "$2" yes
}

cmd_rollback() {
  preflight
  lock
  registry_login
  local tag="${1:-}" repo="${2:-}"
  if [[ -z "$tag" ]]; then
    [[ -f "$STATE_DIR/previous" ]] || die "no earlier release is recorded"
    read -r repo tag < "$STATE_DIR/previous"
  fi
  repo="${repo:-$(env_value IMAGE_REPO)}"
  [[ -n "$repo" ]] || die "no image repository: ./deploy.sh rollback <tag> <repo>"
  release "$repo" "$tag" no
}

require_release() {
  preflight
  [[ -n "$(env_value IMAGE_TAG)" ]] || die "nothing has been released on this server yet"
}

cmd_seed() {
  require_release
  lock
  compose run --rm -T seed </dev/null
}

cmd_status() {
  require_release
  printf 'release  : %s:%s\n' "$(env_value IMAGE_REPO)" "$(env_value IMAGE_TAG)"
  printf 'previous : %s\n' "$(cut -d' ' -f2 "$STATE_DIR/previous" 2>/dev/null || echo none)"
  compose ps
  printf '\nhealth   : '
  compose exec -T api node -e 'fetch("http://127.0.0.1:4000/api/v1/health").then((r) => r.text()).then(console.log)' </dev/null \
    || echo "the API is not answering"
}

cmd_logs() {
  (( $# > 0 )) || set -- api worker
  compose logs --follow --tail 100 "$@"
}

main() {
  local command="${1:-help}"
  (( $# == 0 )) || shift
  case "$command" in
    deploy)   cmd_deploy "$@" ;;
    rollback) cmd_rollback "$@" ;;
    seed)     cmd_seed ;;
    status)   cmd_status ;;
    logs)     cmd_logs "$@" ;;
    help|-h|--help) usage ;;
    *) usage; die "unknown command: $command" ;;
  esac
}

# read to the end before running, so a new copy arriving mid-run can't change this one
main "$@"; exit
