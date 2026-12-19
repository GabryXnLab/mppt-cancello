#!/usr/bin/env bash
# Contratto lato client con un Hestia usa e getta (docs/contratto-hestia-2026-12-13.md): avvia
# ~/repos/hestia/scripts/banco-client.sh (Postgres, hestia-auth, -rest e gateway su 127.0.0.1, porte casuali), esegue
# scripts/contratto-hestia.mjs e chiude il banco. Nessun servizio vero: né il Hestia di produzione né mpptd.
# uso: scripts/contratto-hestia.sh [--registra]     (HESTIA_REPO per un'altra copia di hestia)
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
hestia=${HESTIA_REPO:-$HOME/repos/hestia}
[ -x "$hestia/scripts/banco-client.sh" ] || { echo "✗ manca $hestia/scripts/banco-client.sh"; exit 2; }
# Prima la build, in coda al semaforo di compilazione della macchina senza limite di tempo: il banco ripete la build
# con `timeout 590`, e con la macchina carica la sola attesa dello slot lo superava («build fallita», 2026-12-13).
# Già compilato, il banco passa diretto (GX_CARGO_SLOT=1, previsto dal semaforo per le build già fatte).
(cd "$hestia" && CARGO_TARGET_DIR="$hestia/target" cargo build -q -p hestia-gateway -p hestia-auth -p hestia-rest) \
  || { echo "✗ build di Hestia fallita"; exit 1; }
export GX_CARGO_SLOT=1
log=$(mktemp "${CLAUDE_JOB_DIR:+$CLAUDE_JOB_DIR/tmp/}banco.XXXXXX")
# TOTP: hestia-auth cifra i segreti con una chiave locale (hestia-vault, H109); qui una usa e getta, mai riusata.
HESTIA_VAULT_KEY=$(head -c 32 /dev/urandom | base64)
export HESTIA_VAULT_KEY
# Conferma per email spenta: il contratto riguarda sessioni, MFA e utenti del progetto, non la posta.
BANCO_POLICY='{"autoconfirm": true, "min_length": 8}' "$hestia/scripts/banco-client.sh" --ore 1 >"$log" 2>&1 &
banco=$!
trap 'kill -TERM $banco 2>/dev/null; wait $banco 2>/dev/null; rm -f "$log"' EXIT

# Pronto quando stampa la chiave anon (la compilazione di Hestia può richiedere minuti).
for _ in $(seq 1800); do
  grep -q 'chiave anon:' "$log" && break
  kill -0 $banco 2>/dev/null || { echo "✗ banco uscito:"; tail -20 "$log"; exit 1; }
  sleep 1
done
grep -q 'chiave anon:' "$log" || { echo "✗ banco non pronto in 30 min"; tail -20 "$log"; exit 1; }
url=$(sed -n 's/^ *URL: *\(http[^ ]*\).*/\1/p' "$log" | head -1)
anon=$(sed -n 's/^ *chiave anon: *\([^ ]*\).*/\1/p' "$log" | head -1)
# La chiave di servizio non è stampata: la si firma col segreto del progetto, come fa il banco per la anon.
tmp=$(sed -n 's/^ *log: *\(.*\)\/{auth.*/\1/p' "$log" | head -1)
env_file=$(ls "$tmp"/projects/*.env)
svc=$(python3 -I - "$env_file" <<'P'
import base64, hashlib, hmac, json, sys, time
cfg = dict(l.split("=", 1) for l in open(sys.argv[1]).read().split("\n") if "=" in l)
b = lambda d: base64.urlsafe_b64encode(d).rstrip(b"=")
now = int(time.time())
c = {"iss": "hestia", "ref": cfg["HESTIA_PROJECT"], "role": "service_role", "iat": now, "exp": now + 3600}
s = b(b'{"alg":"HS256","typ":"JWT"}') + b"." + b(json.dumps(c, separators=(",", ":")).encode())
print((s + b"." + b(hmac.new(cfg["JWT_SECRET"].encode(), s, hashlib.sha256).digest())).decode())
P
)
echo "banco pronto: $url"
cd "$here"
HESTIA_REVISION=$(git -C "$hestia" rev-parse --short HEAD 2>/dev/null || echo "copia di $hestia") \
  HESTIA_URL=$url HESTIA_ANON_KEY=$anon HESTIA_SERVICE_KEY=$svc node scripts/contratto-hestia.mjs "$@"
