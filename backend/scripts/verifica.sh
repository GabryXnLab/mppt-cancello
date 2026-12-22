#!/usr/bin/env bash
# Verifica del workspace: fmt, clippy -D warnings, test e deriva dello schema. Mai contro il regolatore vero.
# Uso: verifica.sh [--full|schema]  (`schema` = solo il controllo di deriva di schema/openapi.json e schema/api.d.ts)
# Test: `tachys prova` dove c'è (riusa gli esiti), `--full` li esegue tutti senza cache; la CI non ha tachys e usa cargo.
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

prove() {
  if [ "$1" = --full ] && cargo nextest --version >/dev/null 2>&1; then
    cargo nextest run --workspace
  elif [ -z "$1" ] && command -v tachys >/dev/null; then
    tachys prova
  else
    cargo test --workspace
  fi
}

case "${1:-}" in
  schema) schema ;;
  ""|--full)
    cargo fmt --all --check
    cargo clippy --workspace --all-targets -- -D warnings
    prove "${1:-}"
    schema
    echo "✓ verifica: ok" ;;
  *) echo "uso: verifica.sh [--full|schema]"; exit 64 ;;
esac
