#!/usr/bin/env bash
set -euo pipefail

# Scheduled local update & health verification script
APP_DIR="${APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
LOCK_FILE="${LOCK_FILE:-/run/song-request-update.lock}"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] SKIP: another song-request update is already running"
  exit 0
fi

cd "$APP_DIR"

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

PUBLIC_HEALTH_URL="${PUBLIC_HEALTH_URL:-}"

echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] song-request update start in $APP_DIR"

if [ -d .git ] && git remote get-url origin >/dev/null 2>&1; then
  git fetch --quiet origin
  LOCAL_SHA="$(git rev-parse HEAD)"
  REMOTE_SHA="$(git rev-parse '@{u}' 2>/dev/null || echo "$LOCAL_SHA")"
  if [ "$LOCAL_SHA" != "$REMOTE_SHA" ]; then
    echo "Pulling upstream changes: $LOCAL_SHA -> $REMOTE_SHA"
    git pull --ff-only origin
    docker compose up -d --build --remove-orphans
  else
    echo "Git already up to date ($LOCAL_SHA); checking container health"
    if ! docker compose ps --status running --services | grep -q '^song-request$'; then
      docker compose up -d --remove-orphans
    fi
  fi
else
  echo "No git origin configured; ensuring container is running and healthy"
  if ! docker compose ps --status running --services | grep -q '^song-request$'; then
    docker compose up -d --build --remove-orphans
  fi
fi

for i in $(seq 1 15); do
  if docker exec song-request node -e "fetch('http://127.0.0.1:3000/health').then(r=>r.json()).then(d=>process.exit(d&&d.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
    echo "Container /health OK on attempt $i"
    break
  fi
  if [ "$i" -eq 15 ]; then
    echo "ERROR: song-request container failed /health check" >&2
    exit 1
  fi
  sleep 2
done

if [ -n "$PUBLIC_HEALTH_URL" ] && command -v curl >/dev/null 2>&1; then
  if curl -fsS --max-time 10 "$PUBLIC_HEALTH_URL" | grep -q '"ok":true'; then
    echo "Public health OK: $PUBLIC_HEALTH_URL"
  else
    echo "WARN: Public health probe did not return ok:true ($PUBLIC_HEALTH_URL)" >&2
  fi
fi

echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] song-request update complete"
