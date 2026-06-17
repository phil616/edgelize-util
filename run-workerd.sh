#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [[ ! -f .env ]]; then
  echo "missing .env" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a

npm run build

if command -v ss >/dev/null 2>&1 && ss -ltn 'sport = :8080' | grep -q ':8080'; then
  if curl -fsS http://127.0.0.1:8080/health >/dev/null 2>&1; then
    echo "workerd already appears to be running on http://127.0.0.1:8080" >&2
    echo "stop it first if you need to reload .env or dist/api.mjs:" >&2
    echo "  pkill -f './workerd serve config.capnp'" >&2
    exit 0
  fi
  echo "port 8080 is already in use by another process" >&2
  ss -ltnp 'sport = :8080' >&2 || true
  exit 1
fi

exec ./workerd serve config.capnp
