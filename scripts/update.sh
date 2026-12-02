#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

BRANCH="claude/dreamy-gauss-fjyzh8"
HEALTH_URL="http://localhost:3000/api/health"

git pull --ff-only origin "$BRANCH"
docker compose up -d --build --remove-orphans

docker image prune -af
docker builder prune -af

df -h /
curl -fsS "$HEALTH_URL" || echo "Sveikatos patikra nepavyko — žr. docker compose logs app"
