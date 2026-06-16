#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [[ ! -f .httpkvdb.env ]]; then
  echo "missing .httpkvdb.env" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
. ./.httpkvdb.env
set +a

npm run build

exec ./workerd serve config.capnp
