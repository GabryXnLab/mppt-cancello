#!/usr/bin/env bash
# Verifica del workspace: fmt, clippy -D warnings, test e deriva dello schema. Mai contro il regolatore vero.
# Uso: verifica.sh [schema]  (`schema` = solo il controllo di deriva di schema/openapi.json e schema/api.d.ts)
set -euo pipefail
[ -z "${MPPT_REGISTER:-}" ] || { echo "✗ MPPT_REGISTER è nell'ambiente: toglilo (i test non toccano il regolatore vero)"; exit 1; }
cd "$(dirname "$0")/.."
# Un solo target, dentro il backend (disco: soglia 15 GB liberi).
export CARGO_TARGET_DIR="$PWD/target"

schema() {
  local tmp rc=0
  tmp="$(mktemp -d)"
  cargo run -q -p mpptd -- openapi --out "$tmp"
  for f in openapi.json api.d.ts; do
    diff -u "schema/$f" "$tmp/$f" >"$tmp/$f.diff" 2>&1 || { rc=1; head -20 "$tmp/$f.diff"; }
  done
  rm -rf "$tmp"
  [ "$rc" = 0 ] || { echo "✗ schema derivato: rigenera con \`cargo run -q -p mpptd -- openapi --out schema\` (dalla cartella backend) e committa"; exit 1; }
  echo "✓ schema: ok"
}

case "${1:-}" in
  schema) schema ;;
  "")
    cargo fmt --all --check
    cargo clippy --workspace --all-targets -- -D warnings
    cargo test --workspace
    schema
    echo "✓ verifica: ok" ;;
  *) echo "uso: verifica.sh [schema]"; exit 64 ;;
esac
