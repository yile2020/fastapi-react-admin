#!/usr/bin/env bash
# Run from the repository root. Leave the selected build in apps/docs/dist.
set -euo pipefail
mode=$1
peer=$2
if [[ "$mode" != legacy && -e "$peer" ]]; then
  echo "Pages peer directory already exists: $peer" >&2
  exit 1
fi
build_legacy() {
  DOCS_SITE=https://yile2020.github.io DOCS_BASE=/fastapi-react-admin pnpm --filter @admin/docs build
}
build_root() {
  DOCS_SITE=https://docs-fra.qihanglabs.com DOCS_BASE=/ pnpm --filter @admin/docs build
}

case "$mode" in
  legacy) build_legacy ;;
  transition)
    build_root
    mv apps/docs/dist "$peer"
    build_legacy
    ;;
  root)
    build_legacy
    mv apps/docs/dist "$peer"
    build_root
    ;;
  *) exit 2 ;;
esac
