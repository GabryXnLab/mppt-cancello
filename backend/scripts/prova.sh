#!/usr/bin/env bash
# Prove di scenario: avvia `serve` e `sim` su porte effimere con dati temporanei e prova dall'API HTTP.
# Uso: prova.sh <scenario>. Mai contro il regolatore vero: porte effimere, codice di prova, niente 2502.
set -euo pipefail
[ -z "${MPPT_REGISTER:-}" ] || { echo "✗ MPPT_REGISTER è nell'ambiente: toglilo"; exit 1; }
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
cd "$(dirname "$0")/.."
export CARGO_TARGET_DIR="$PWD/target"
SCENARIO="${1:-}"
CODE="codice-di-prova"
PIDS=()
WORK="$(mktemp -d)"
cleanup() { for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null || true; done; rm -rf "$WORK"; }
trap cleanup EXIT

passo() { # passo "descrizione" comando...
  local d="$1"; shift
  if "$@" >"$WORK/out" 2>&1; then echo "  ✓ $d"; else echo "  ✗ $d"; sed 's/^/    /' "$WORK/out"; exit 1; fi
}
attendi() { # attendi secondi comando...  (riprova ogni 0,2 s)
  local n=$(( $1 * 5 )); shift
  for _ in $(seq "$n"); do "$@" >/dev/null 2>&1 && return 0; sleep 0.2; done; return 1
}

avvia() { # avvia serve + sim; imposta HTTP=http://host:porta
  cargo build -q -p mpptd
  local bin="$CARGO_TARGET_DIR/debug/mpptd"
  MPPT_CODE="$CODE" "$bin" serve --http 127.0.0.1:0 --elfin 127.0.0.1:0 --db "$WORK/mppt.sqlite" --tz Europe/Rome \
    >"$WORK/serve.log" 2>&1 &
  SERVE=$!; PIDS+=("$SERVE")
  attendi 10 grep -q '^listening' "$WORK/serve.log" || { cat "$WORK/serve.log"; echo "✗ serve non è partito"; exit 1; }
  HTTP="http://$(sed -n 's/.*http=\([^ ]*\).*/\1/p' "$WORK/serve.log")"
  ELFIN="$(sed -n 's/.*elfin=\([^ ]*\).*/\1/p' "$WORK/serve.log")"
  MPPT_SIM_CODE="$CODE" "$bin" sim "$ELFIN" 60 >"$WORK/sim.log" 2>&1 &
  PIDS+=("$!")
}

scenario_base() {
  echo "scenario base"
  avvia
  passo "/health è 200 anche prima dell'Elfin" bash -c "curl -sf '$HTTP/health' | grep -q '\"status\":\"ok\"'"
  passo "il collegamento diventa online" attendi 15 bash -c "curl -sf '$HTTP/health' | grep -q '\"link\":\"online\"'"
  passo "/metrics espone le serie" attendi 20 bash -c "curl -sf '$HTTP/metrics' | grep -q '^mppt_batt_volts '"
  passo "/metrics: link_up 1 e byte contati" bash -c "m=\$(curl -sf '$HTTP/metrics'); echo \"\$m\" | grep -q '^mppt_link_up 1' && echo \"\$m\" | grep -q 'mppt_link_bytes_total{dir=\"rx\"} [1-9]'"
  passo "/api/v1/meta" bash -c "curl -sf '$HTTP/api/v1/meta' | grep -q '\"name\":\"mpptd\"'"
  passo "/api/v1/me senza token: 401" bash -c "curl -s -o /dev/null -w '%{http_code}' '$HTTP/api/v1/me' | grep -q '^401'"
  passo "rotta ignota: 404 problem+json" bash -c "curl -s -o /dev/null -w '%{http_code} %{content_type}' '$HTTP/nulla' | grep -q '^404 application/problem+json'"
  kill -TERM "$SERVE"
  if wait "$SERVE"; then echo "  ✓ SIGTERM: spegnimento ordinato, codice 0"; else echo "  ✗ serve non è uscito con 0 dopo SIGTERM"; exit 1; fi
}

scenario_letture() {
  echo "scenario letture"
  avvia
  local bin="$CARGO_TARGET_DIR/debug/mpptd"
  passo "il collegamento diventa online" attendi 15 bash -c "curl -sf '$HTTP/health' | grep -q '\"link\":\"online\"'"
  VIEWER="$("$bin" token prova viewer 1 "$WORK/mppt.sqlite")"
  OPER="$("$bin" token prova-op operator 1 "$WORK/mppt.sqlite")"
  
  passo "primo campione e impostazioni letti" attendi 20 bash -c "curl -sf -H 'Authorization: Bearer $VIEWER' '$HTTP/api/v1/state' | grep -q '\"batt_v\"' && curl -sf -H 'Authorization: Bearer $VIEWER' '$HTTP/api/v1/settings' | grep -q '\"values\"'"
  for r in state link frames device/schema settings settings/history me; do
    passo "/$r senza token: 401" bash -c "curl -s -o /dev/null -w '%{http_code}' '$HTTP/api/v1/$r' | grep -q '^401'"
  done
  passo "/state: campione, derivate, avvisi" bash -c "get() { curl -sf -H 'Authorization: Bearer $VIEWER' '$HTTP/api/v1/state'; }; s=\$(get); echo \"\$s\" | grep -q '\"power_w\"' && echo \"\$s\" | grep -q '\"phase\"' && echo \"\$s\" | grep -q '\"alerts\":\\[\\]' && echo \"\$s\" | grep -q '\"stale\":false'"
  passo "/link: byte rx contati" bash -c "curl -sf -H 'Authorization: Bearer $VIEWER' '$HTTP/api/v1/link' | grep -q '\"rx\":[1-9]'"
  passo "/frames: tx e rx in esadecimale, limit rispettato" bash -c "f=\$(curl -sf -H 'Authorization: Bearer $VIEWER' '$HTTP/api/v1/frames?limit=3'); echo \"\$f\" | grep -q '\"hex\":\"01b3' && [ \$(echo \"\$f\" | grep -o '\"unix_ms\"' | wc -l) -le 3 ]"
  passo "/device/schema: valori attuali e limiti effettivi" bash -c "s=\$(curl -sf -H 'Authorization: Bearer $VIEWER' '$HTTP/api/v1/device/schema'); echo \"\$s\" | grep -q '\"effective_max\"' && echo \"\$s\" | grep -q '\"current\":[0-9]'"
  passo "/settings/history: almeno una riga" bash -c "curl -sf -H 'Authorization: Bearer $VIEWER' '$HTTP/api/v1/settings/history' | grep -q '\"source\":\"poll\"'"
  passo "/me con token viewer" bash -c "curl -sf -H 'Authorization: Bearer $VIEWER' '$HTTP/api/v1/me' | grep -q '\"role\":\"viewer\"'"
  passo "refresh con viewer: 403" bash -c "curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Authorization: Bearer $VIEWER' '$HTTP/api/v1/settings/refresh' | grep -q '^403'"
  passo "refresh con operator: 202" bash -c "curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Authorization: Bearer $OPER' '$HTTP/api/v1/settings/refresh' | grep -q '^202'"
  passo "il refresh aggiorna l'età delle impostazioni" attendi 10 bash -c "curl -sf -H 'Authorization: Bearer $VIEWER' '$HTTP/api/v1/settings' | grep -q '\"age_s\":[01][,}]'"
}

scenario_storico() {
  echo "scenario storico"
  command -v jq >/dev/null || { echo "✗ serve jq"; exit 1; }
  local bin="$CARGO_TARGET_DIR/debug/mpptd"
  cargo build -q -p mpptd
  # 3 giorni a passi di 30 s che finiscono 1 giorno fa, con un buco di 3 ore al giorno 2 (da +30 h a +33 h).
  START=$(( $(date +%s) - 4 * 86400 )); START=$(( START - START % 60 ))
  awk -v s="$START" 'BEGIN { for (k = 0; k < 8640; k++) { ts = s + k * 30; o = k * 30
      if (o >= 108000 && o < 118800) continue
      printf "{\"ts\": %d, \"pv_v\": 24.5, \"batt_v\": %.2f, \"charge_a\": 1.5, \"temp_mppt_c\": 20.0, \"temp_batt_c\": 10.0, \"today_wh\": 0, \"total_kwh\": %.3f, \"fault\": 0, \"charge_state\": 13, \"relay\": 2}\n", ts, 12.5 + (k % 10) / 100, 100 + k / 1000 } }' > "$WORK/h.jsonl"
  passo "import-history di 3 giorni con un buco" "$bin" import-history "$WORK/h.jsonl" "$WORK/mppt.sqlite"
  avvia
  VIEWER="$("$bin" token prova viewer 1 "$WORK/mppt.sqlite")"
  local END=$(( START + 3 * 86400 )) H=(-H "Authorization: Bearer $VIEWER")
  for r in history history/days energy history/export.csv; do
    passo "/$r senza token: 401" bash -c "curl -s -o /dev/null -w '%{http_code}' '$HTTP/api/v1/$r' | grep -q '^401'"
  done
  passo "/history auto su 3 giorni: ≤ 2000 punti, min ≤ avg ≤ max" bash -c "
    j=\$(curl -sf ${H[*]@Q} '$HTTP/api/v1/history?from=$START&to=$END')
    echo \"\$j\" | jq -e '. as \$j | (.t|length) > 100 and (.t|length) <= 2000 and .source == \"rollup_1m\" and (.series|keys|length) == 4
      and ([range(0; .t|length)] | all(. as \$i | \$j.series.batt_v.min[\$i] <= \$j.series.batt_v.avg[\$i] and \$j.series.batt_v.avg[\$i] <= \$j.series.batt_v.max[\$i]))'"
  passo "/history: il buco di 3 ore è dichiarato" bash -c "
    curl -sf ${H[*]@Q} '$HTTP/api/v1/history?from=$START&to=$END&series=batt_v' | jq -e '.gap_s == 120 and (.series|keys) == [\"batt_v\"]
      and ([.gaps[] | select(.to - .from >= 10000 and .to - .from <= 11500)] | length) == 1'"
  passo "/history su 1 ora senza dati recenti: raw, un campione ogni 30 s" bash -c "
    curl -sf ${H[*]@Q} '$HTTP/api/v1/history?from=$START&to=$(( START + 3600 ))&step=raw' | jq -e '.step == \"raw\" and (.t|length) == 121 and .source == \"samples\"'"
  passo "/history step=1h usa le ore" bash -c "
    curl -sf ${H[*]@Q} '$HTTP/api/v1/history?from=$START&to=$END&step=1h' | jq -e '.source == \"rollup_1h\" and .step == \"1h\" and (.t|length) <= 73'"
  passo "/history raw troppo largo: 400 problem+json" bash -c "
    curl -s -o /dev/null -w '%{http_code} %{content_type}' ${H[*]@Q} '$HTTP/api/v1/history?from=$START&to=$END&step=raw' | grep -q '^400 application/problem+json'"
  passo "/history serie o intervallo errati: 400" bash -c "
    [ \$(curl -s -o /dev/null -w '%{http_code}' ${H[*]@Q} '$HTTP/api/v1/history?series=nulla') = 400 ] &&
    [ \$(curl -s -o /dev/null -w '%{http_code}' ${H[*]@Q} '$HTTP/api/v1/history?from=10&to=5') = 400 ]"
  passo "/history/days: 4 giorni locali, buchi nel giorno col buco" bash -c "
    curl -sf ${H[*]@Q} '$HTTP/api/v1/history/days?from=$(date -d @$(( START - 86400 )) +%F)&to=$(date -d @$(( END + 86400 )) +%F)' | jq -e '(.days|length) >= 3 and ([.days[].gaps] | add) == 1 and ([.days[].energy_wh] | add) > 0 and (.days[0].secs|has(\"load_off\"))'"
  passo "/energy by=day, month, year coerenti" bash -c "
    d=\$(curl -sf ${H[*]@Q} '$HTTP/api/v1/energy?by=day' | jq '[.items[].energy_wh] | add')
    m=\$(curl -sf ${H[*]@Q} '$HTTP/api/v1/energy?by=month' | jq '[.items[].energy_wh] | add')
    y=\$(curl -sf ${H[*]@Q} '$HTTP/api/v1/energy?by=year' | jq '[.items[].energy_wh] | add')
    [ \"\$d\" -gt 0 ] && [ \"\$d\" = \"\$m\" ] && [ \"\$m\" = \"\$y\" ]"
  passo "/energy con by errato: 400" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${H[*]@Q} '$HTTP/api/v1/energy?by=week') = 400 ]"
  passo "/history/export.csv: intestazione, colonna gap, un solo 1" bash -c "
    curl -sf -D '$WORK/h.txt' ${H[*]@Q} '$HTTP/api/v1/history/export.csv?from=$START&to=$END&step=raw' -o '$WORK/e.csv'
    grep -qi '^content-type: text/csv' '$WORK/h.txt' &&
    [ \"\$(head -1 '$WORK/e.csv')\" = 't,time,batt_v_min,batt_v_avg,batt_v_max,pv_v_min,pv_v_avg,pv_v_max,charge_a_min,charge_a_avg,charge_a_max,temp_batt_c_min,temp_batt_c_avg,temp_batt_c_max,gap' ] &&
    [ \$(tail -n +2 '$WORK/e.csv' | wc -l) = 8280 ] && [ \$(tail -n +2 '$WORK/e.csv' | grep -c ',1\$') = 1 ]"
}

scenario_stream() {
  echo "scenario stream"
  command -v jq >/dev/null || { echo "✗ serve jq"; exit 1; }
  avvia
  local bin="$CARGO_TARGET_DIR/debug/mpptd" S="$HTTP/api/v1/stream"
  passo "il collegamento diventa online" attendi 15 bash -c "curl -sf '$HTTP/health' | grep -q '\"link\":\"online\"'"
  VIEWER="$("$bin" token prova viewer 1 "$WORK/mppt.sqlite")"
  local H=(-H "Authorization: Bearer $VIEWER")
  passo "/stream senza token: 401" bash -c "curl -s -o /dev/null -w '%{http_code}' '$S' | grep -q '^401'"
  passo "argomento sconosciuto: 400 problem+json" bash -c "curl -s -o /dev/null -w '%{http_code} %{content_type}' ${H[*]@Q} '$S?topics=nulla' | grep -q '^400 application/problem+json'"
  # A riposo (30 s): in 17 s niente campioni nuovi (al più uno), ma l'heartbeat (15 s) arriva, senza id.
  curl -sN --max-time 17 "${H[@]}" "$S?topics=sample" >"$WORK/riposo.txt" || true
  passo "a riposo: heartbeat senza id, al più un campione" bash -c "
    grep -q '^event: heartbeat' '$WORK/riposo.txt' && [ \$(grep -c '^event: sample' '$WORK/riposo.txt') -le 1 ] &&
    ! grep -A2 '^event: heartbeat' '$WORK/riposo.txt' | grep -q '^id:'"
  # Live: il poller passa a 3 s e i campioni arrivano con id crescenti.
  curl -sN --max-time 10 "${H[@]}" "$S?topics=sample&live=1" >"$WORK/live1.txt" || true
  passo "live=1: campioni ogni ~3 s con id crescenti e dati" bash -c "
    ids=\$(sed -n 's/^id: //p' '$WORK/live1.txt'); [ \$(echo \"\$ids\" | wc -l) -ge 3 ] &&
    [ \"\$ids\" = \"\$(echo \"\$ids\" | sort -n)\" ] && [ \$(echo \"\$ids\" | sort -nu | wc -l) = \$(echo \"\$ids\" | wc -l) ] &&
    sed -n 's/^data: //p' '$WORK/live1.txt' | head -1 | jq -e '.sample.batt_v > 0 and (.derived|has(\"power_w\"))'"
  # Ripresa: mentre il client è assente il live resta (coda 60 s) e i campioni finiscono nell'anello.
  LAST=$(sed -n 's/^id: //p' "$WORK/live1.txt" | tail -1)
  sleep 7
  curl -sN --max-time 4 "${H[@]}" -H "Last-Event-ID: $LAST" "$S?topics=sample" >"$WORK/ripresa.txt" || true
  passo "ripresa: il primo id è LAST+1, senza duplicati né buchi" bash -c "
    ids=\$(sed -n 's/^id: //p' '$WORK/ripresa.txt'); [ \$(echo \"\$ids\" | wc -l) -ge 2 ] && [ \$(echo \"\$ids\" | head -1) = $((LAST + 1)) ] &&
    [ \$(echo \"\$ids\" | sort -nu | wc -l) = \$(echo \"\$ids\" | wc -l) ]"
  passo "ripresa: nessun resync (l'anello copre il vuoto)" bash -c "! grep -q '^event: resync' '$WORK/ripresa.txt'"
  # Id di un'altra vita del servizio: il client lo sa.
  curl -sN --max-time 2 "${H[@]}" -H "Last-Event-ID: 999999" "$S" >"$WORK/vita.txt" || true
  passo "Last-Event-ID oltre l'ultimo: evento resync" bash -c "head -1 '$WORK/vita.txt' | grep -q '^event: resync'"
  # Argomenti: un solo argomento non lascia passare gli altri.
  curl -sN --max-time 4 "${H[@]}" -H "Last-Event-ID: 0" "$S?topics=link" >"$WORK/link.txt" || true
  passo "topics=link: nessun campione" bash -c "! grep -q '^event: sample' '$WORK/link.txt'"
  # Rilascio: 60 s dopo l'ultimo spettatore il poller torna a 30 s (nessun campione in 20 s).
  sleep 50
  curl -sN --max-time 20 "${H[@]}" "$S?topics=sample" >"$WORK/dopo.txt" || true
  passo "60 s dopo l'ultimo spettatore live: cadenza a riposo" bash -c "[ \$(grep -c '^event: sample' '$WORK/dopo.txt') -le 1 ]"
}

scenario_azioni() {
  echo "scenario azioni"
  command -v jq >/dev/null || { echo "✗ serve jq"; exit 1; }
  avvia
  local bin="$CARGO_TARGET_DIR/debug/mpptd" A="$HTTP/api/v1"
  passo "il collegamento diventa online" attendi 15 bash -c "curl -sf '$HTTP/health' | grep -q '\"link\":\"online\"'"
  OPER="$("$bin" token prova-op operator 1 "$WORK/mppt.sqlite")"
  VIEWER="$("$bin" token prova-v viewer 1 "$WORK/mppt.sqlite")"
  local O=(-H "Authorization: Bearer $OPER") V=(-H "Authorization: Bearer $VIEWER")
  passo "impostazioni lette" attendi 20 bash -c "curl -sf ${O[*]@Q} '$A/settings' | grep -q '\"values\"'"
  curl -sN --max-time 25 "${V[@]}" "$A/stream?topics=action" >"$WORK/azioni-stream.txt" 2>/dev/null &
  PIDS+=("$!")
  sleep 1
  post() { curl -s -w '\n%{http_code}' "${O[@]}" -H 'Content-Type: application/json' -X POST "$@"; }
  passo "/actions/plan senza token: 401" bash -c "curl -s -o /dev/null -w '%{http_code}' -X POST '$A/actions/plan' | grep -q '^401'"
  passo "viewer non pianifica: 403" bash -c "curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} -X POST -d '{\"steps\":[{\"type\":\"command\",\"key\":\"backlight\"}]}' '$A/actions/plan' | grep -q '^403'"
  # safe: backlight
  P=$(curl -sf "${O[@]}" -X POST -d '{"steps":[{"type":"command","key":"backlight"}]}' "$A/actions/plan")
  ID=$(echo "$P" | jq -r .id)
  passo "piano backlight: classe safe, frame C0 06" bash -c "echo '$P' | jq -e '.class == \"safe\" and (.steps[0].frame | startswith(\"01 C0 06\"))'"
  passo "apply backlight: applied" bash -c "curl -sf ${O[*]@Q} -X POST '$A/actions/$ID/apply' | jq -e '.state == \"applied\"'"
  passo "apply ripetuto: 410 problem+json" bash -c "curl -s -o /dev/null -w '%{http_code} %{content_type}' ${O[*]@Q} -X POST '$A/actions/$ID/apply' | grep -q '^410 application/problem+json'"
  # caution: delay_on ±1, con conferma
  CUR=$(curl -sf "${O[@]}" "$A/settings" | jq .values.delay_on_s)
  passo "delay_on_s attuale letto" test -n "$CUR" -a "$CUR" != null
  NEW=$(( CUR + 1 )); NEW2=$(( CUR + 2 ))
  W() { echo "{\"steps\":[{\"type\":\"write\",\"key\":\"delay_on\",\"value\":$1}]}"; }
  PA=$(curl -sf "${O[@]}" -X POST -d "$(W $NEW)" "$A/actions/plan"); IDA=$(echo "$PA" | jq -r .id)
  PB=$(curl -sf "${O[@]}" -X POST -d "$(W $NEW2)" "$A/actions/plan"); IDB=$(echo "$PB" | jq -r .id)
  passo "piano di scrittura: classe caution, prima → dopo" bash -c "echo '$PB' | jq -e '.class == \"caution\" and .requires.confirm and .steps[0].before == $CUR and .steps[0].after == $NEW2'"
  passo "apply senza conferma: 428" bash -c "curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST '$A/actions/$IDB/apply' | grep -q '^428'"
  passo "apply con conferma: applied e riletto uguale" bash -c "curl -sf ${O[*]@Q} -X POST -d '{\"confirm\":true}' '$A/actions/$IDB/apply' | jq -e '.state == \"applied\" and .steps[0].observed == $NEW2'"
  sleep 2 # il poller rilegge B2 dopo la scrittura (note_write)
  passo "piano vecchio con impostazioni cambiate: 409" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST -d '{\"confirm\":true}' '$A/actions/$IDA/apply') = 409 ]"
  passo "ripristino del valore iniziale" bash -c "
    p=\$(curl -sf ${O[*]@Q} -X POST -d '$(W $CUR)' '$A/actions/plan'); i=\$(echo \"\$p\" | jq -r .id)
    curl -sf ${O[*]@Q} -X POST -d '{\"confirm\":true}' \"$A/actions/\$i/apply\" | jq -e '.state == \"applied\"'"
  # orologio e console
  passo "orologio: piano DF caution" bash -c "curl -sf ${O[*]@Q} -X POST -d '{\"steps\":[{\"type\":\"clock\"}]}' '$A/actions/plan' | jq -e '.class == \"caution\" and (.steps[0].frame | startswith(\"01 DF\"))'"
  passo "/raw con operator: 403 problem+json" bash -c "curl -s -o /dev/null -w '%{http_code} %{content_type}' ${O[*]@Q} -X POST -d '{\"hex\":\"01 DE 00 00 00 00 00 DF\"}' '$A/raw' | grep -q '^403 application/problem+json'"
  passo "nessun frame vietato sul bus" bash -c "! curl -sf ${V[*]@Q} '$A/frames?limit=2000' | grep -qiE '\"hex\":\"01(de|d011|d00a)'"
  # registro e stream
  passo "GET /actions: backlight e scritture" bash -c "curl -sf ${V[*]@Q} '$A/actions' | jq -e '([.items[].key] | index(\"backlight\")) != null and ([.items[] | select(.kind == \"write\" and .state == \"applied\")] | length) == 2'"
  passo "GET /actions?kind=command&limit=1" bash -c "curl -sf ${V[*]@Q} '$A/actions?kind=command&limit=1' | jq -e '(.items | length) == 1 and .items[0].key == \"backlight\"'"
  passo "GET /actions?kind=zz: 400" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} '$A/actions?kind=zz') = 400 ]"
  passo "evento action sullo stream" attendi 20 bash -c "grep -q '^event: action' '$WORK/azioni-stream.txt' && grep '^data:' '$WORK/azioni-stream.txt' | grep -q '\"key\":\"backlight\"'"
}

scenario_regole() {
  echo "scenario regole"
  command -v jq >/dev/null || { echo "✗ serve jq"; exit 1; }
  avvia
  local bin="$CARGO_TARGET_DIR/debug/mpptd" A="$HTTP/api/v1"
  passo "il collegamento diventa online" attendi 15 bash -c "curl -sf '$HTTP/health' | grep -q '\"link\":\"online\"'"
  OPER="$("$bin" token prova-op operator 1 "$WORK/mppt.sqlite")"
  VIEWER="$("$bin" token prova-v viewer 1 "$WORK/mppt.sqlite")"
  local O=(-H "Authorization: Bearer $OPER") V=(-H "Authorization: Bearer $VIEWER")
  local R='{"id":"prova-alta","name":"prova","trigger":{"type":"threshold","series":"batt_v","op":">","value":1},"actions":[{"type":"notify","title":"alta"}]}'
  passo "/rules senza token: 401" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' '$A/rules') = 401 ]"
  passo "predefinite: 13, accese, di sola notifica" bash -c "curl -sf ${V[*]@Q} '$A/rules' | jq -e '(.items|length) == 13 and all(.items[]; .enabled and (.rule.permissions | all(.[]; . == false)) and all(.rule.actions[]; .type == \"notify\"))'"
  passo "predefinite: batteria bassa 12,0 V e critica 11,6 V" bash -c "curl -sf ${V[*]@Q} '$A/rules/batteria-critica' | jq -e '.rule.trigger.value == 11.6' && curl -sf ${V[*]@Q} '$A/rules/batteria-bassa' | jq -e '.rule.trigger.value == 12.0'"
  passo "viewer non crea: 403" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} -X POST -d '$R' '$A/rules') = 403 ]"
  passo "operator crea di sola notifica: 201, spenta" bash -c "curl -s -w '\n%{http_code}' ${O[*]@Q} -X POST -d '$R' '$A/rules' | { read -r j; read -r c; [ \"\$c\" = 201 ] && echo \"\$j\" | jq -e '.enabled == false'; }"
  passo "stessa regola di nuovo: 409" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST -d '$R' '$A/rules') = 409 ]"
  passo "operator non accende: 403" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST '$A/rules/prova-alta/enable') = 403 ]"
  passo "operator non dà permessi: 403" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X PUT -d '{\"id\":\"prova-alta\",\"trigger\":{\"type\":\"no_data\",\"for_s\":60},\"actions\":[{\"type\":\"notify\",\"title\":\"x\"}],\"permissions\":{\"may_command\":true}}' '$A/rules/prova-alta') = 403 ]"
  passo "regola non valida: 400 problem+json" bash -c "curl -s -o /dev/null -w '%{http_code} %{content_type}' ${O[*]@Q} -X POST -d '{\"id\":\"x\"}' '$A/rules' | grep -q '^400 application/problem+json'"
  passo "PUT cambia la soglia" bash -c "curl -sf ${O[*]@Q} -X PUT -d '$R' '$A/rules/prova-alta' | jq -e '.rule.name == \"prova\"'"
  passo "campioni nello storico" attendi 40 bash -c "curl -sf ${V[*]@Q} '$A/state' | grep -q '\"batt_v\"'"
  passo "dry-run: scatterebbe (batteria > 1 V)" bash -c "curl -sf ${V[*]@Q} -X POST '$A/rules/prova-alta/dry-run' | jq -e '.decision == \"fire\" and .conditions_hold'"
  passo "dry-run di una regola ignota: 404" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} -X POST '$A/rules/nulla/dry-run') = 404 ]"
  local NOW; NOW=$(date +%s)
  passo "replay sull'ultima ora: almeno uno scatto" bash -c "curl -sf ${V[*]@Q} -X POST '$A/rules/prova-alta/replay?from=$((NOW - 3600))&to=$((NOW + 60))' | jq -e '.samples >= 1 and .fired == 1'"
  passo "replay con intervallo errato: 400" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} -X POST '$A/rules/prova-alta/replay?from=10&to=5') = 400 ]"
  passo "replay di una regola a evento: 422" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} -X POST '$A/rules/collegamento-perso/replay') = 422 ]"
  passo "runs: elenco (vuoto) con 200" bash -c "curl -sf ${V[*]@Q} '$A/rules/prova-alta/runs' | jq -e '.items == []'"
  passo "pausa: 200 e stato in /automation" bash -c "curl -sf ${O[*]@Q} -X POST -d '{\"duration_s\":600}' '$A/automation/pause' | jq -e '.paused' && curl -sf ${V[*]@Q} '$A/automation' | jq -e '.paused'"
  passo "pausa con viewer: 403" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} -X POST '$A/automation/pause') = 403 ]"
  passo "ripresa: non più in pausa" bash -c "curl -sf ${O[*]@Q} -X POST '$A/automation/resume' | jq -e '.paused == false'"
  passo "DELETE dell'operator: 204 poi 404" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X DELETE '$A/rules/prova-alta') = 204 ] && [ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} '$A/rules/prova-alta') = 404 ]"
}

scenario_script() {
  echo "scenario script"
  command -v jq >/dev/null || { echo "✗ serve jq"; exit 1; }
  avvia
  local bin="$CARGO_TARGET_DIR/debug/mpptd" A="$HTTP/api/v1"
  passo "il collegamento diventa online" attendi 15 bash -c "curl -sf '$HTTP/health' | grep -q '\"link\":\"online\"'"
  OPER="$("$bin" token prova-op operator 1 "$WORK/mppt.sqlite")"
  VIEWER="$("$bin" token prova-v viewer 1 "$WORK/mppt.sqlite")"
  local O=(-H "Authorization: Bearer $OPER") V=(-H "Authorization: Bearer $VIEWER")
  local T='"trigger":{"type":"threshold","series":"batt_v","op":">","value":1}'
  local S="{\"id\":\"prova\",\"name\":\"prova\",$T,\"source\":\"notify(\\\"avviso\\\", \\\"corpo\\\"); print(\\\"riga\\\");\"}"
  local L="{\"id\":\"giro\",$T,\"source\":\"loop {}\"}"
  passo "/scripts senza token: 401" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' '$A/scripts') = 401 ]"
  passo "check di uno script valido: ok" bash -c "curl -sf ${V[*]@Q} -X POST -d '{\"source\":\"let x = 1 + 2;\"}' '$A/scripts/check' | jq -e '.ok'"
  passo "check con eval: rifiutato" bash -c "curl -sf ${V[*]@Q} -X POST -d '{\"source\":\"eval(\\\"1\\\");\"}' '$A/scripts/check' | jq -e '.ok == false and (.error | length) > 0'"
  passo "viewer non crea: 403" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} -X POST -d '$S' '$A/scripts') = 403 ]"
  passo "operator crea: 201, spento" bash -c "curl -s -w '\n%{http_code}' ${O[*]@Q} -X POST -d '$S' '$A/scripts' | { read -r j; read -r c; [ \"\$c\" = 201 ] && echo \"\$j\" | jq -e '.enabled == false'; }"
  passo "creazione con eval: 400" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST -d '{\"id\":\"cattivo\",$T,\"source\":\"eval(\\\"1\\\");\"}' '$A/scripts') = 400 ]"
  passo "operator dà permessi: 403" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X PUT -d '{\"id\":\"prova\",$T,\"source\":\"let x = 1;\",\"permissions\":{\"may_command\":true}}' '$A/scripts/prova') = 403 ]"
  passo "operator non accende: 403" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST '$A/scripts/prova/enable') = 403 ]"
  passo "dry-run: riporta l'avviso e il log" bash -c "curl -sf ${V[*]@Q} -X POST '$A/scripts/prova/dry-run' | jq -e '.notices[0].title == \"avviso\" and .log == [\"riga\"] and .error == null'"
  passo "ciclo infinito in dry-run: errore entro 5 s" bash -c "curl -sf ${O[*]@Q} -X POST -d '$L' '$A/scripts' >/dev/null && curl -sf -m 5 ${V[*]@Q} -X POST '$A/scripts/giro/dry-run' | jq -e '.error | test(\"fermato\")'"
  passo "dry-run di uno script ignoto: 404" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} -X POST '$A/scripts/nulla/dry-run') = 404 ]"
  passo "runs: elenco (vuoto) con 200" bash -c "curl -sf ${V[*]@Q} '$A/scripts/prova/runs' | jq -e '.items == []'"
  passo "DELETE dell'operator: 204 poi 404" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X DELETE '$A/scripts/prova') = 204 ] && [ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} '$A/scripts/prova') = 404 ]"
}

scenario_profili() {
  echo "scenario profili"
  command -v jq >/dev/null || { echo "✗ serve jq"; exit 1; }
  avvia
  local bin="$CARGO_TARGET_DIR/debug/mpptd" A="$HTTP/api/v1"
  passo "il collegamento diventa online" attendi 15 bash -c "curl -sf '$HTTP/health' | grep -q '\"link\":\"online\"'"
  OPER="$("$bin" token prova-op operator 1 "$WORK/mppt.sqlite")"
  VIEWER="$("$bin" token prova-v viewer 1 "$WORK/mppt.sqlite")"
  local O=(-H "Authorization: Bearer $OPER") V=(-H "Authorization: Bearer $VIEWER")
  passo "impostazioni lette" attendi 20 bash -c "curl -sf ${O[*]@Q} '$A/settings' | grep -q '\"values\"'"
  passo "/profiles senza token: 401" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' '$A/profiles') = 401 ]"
  passo "baseline: B2 del 2026-12-08, uguale allo stato attuale" bash -c "curl -sf ${V[*]@Q} '$A/profiles/baseline' | jq -e '.builtin and .values.charge_voltage == 1450 and .values.cutoff_voltage == 1050 and .values.slot2_off == 830 and .diff == [] and (.values | has(\"model_code\") | not)'"
  passo "baseline non si cancella né si cambia: 409" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X DELETE '$A/profiles/baseline') = 409 ] && [ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X PUT -d '{\"name\":\"x\",\"values\":{\"delay_on\":2}}' '$A/profiles/baseline') = 409 ]"
  local P='{"name":"Prova","values":{"delay_on":4,"delay_off":3,"slot1_on":1900,"float_voltage":1380}}'
  passo "viewer non crea: 403" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} -X PUT -d '$P' '$A/profiles/prova') = 403 ]"
  passo "codice modello e tensione nominale rifiutati: 422" bash -c "for k in model_code nominal_voltage; do [ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X PUT -d \"{\\\"name\\\":\\\"x\\\",\\\"values\\\":{\\\"\$k\\\":1}}\" '$A/profiles/x') = 422 ] || exit 1; done"
  passo "operator crea il profilo: 201 con la differenza" bash -c "curl -s -w '\n%{http_code}' ${O[*]@Q} -X PUT -d '$P' '$A/profiles/prova' | { read -r j; read -r c; [ \"\$c\" = 201 ] && echo \"\$j\" | jq -e '(.diff | map(.key) | sort) == [\"delay_off\",\"delay_on\",\"slot1_on\"]'; }"
  passo "profilo uguale all'attuale: nessun piano (400)" bash -c "curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST '$A/profiles/baseline/plan' | grep -q '^400'"
  passo "viewer non pianifica: 403" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} -X POST '$A/profiles/prova/plan') = 403 ]"
  PL=$(curl -sf "${O[@]}" -X POST "$A/profiles/prova/plan"); ID=$(echo "$PL" | jq -r .id)
  passo "piano del profilo: 3 passi caution, solo le differenze" bash -c "echo '$PL' | jq -e '.class == \"caution\" and (.steps | length) == 3 and .requires.confirm and all(.steps[]; (.frame | startswith(\"01 D0\")))'"
  passo "apply senza conferma: 428" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST '$A/actions/$ID/apply') = 428 ]"
  passo "apply: tutti i passi applied e riletti" bash -c "curl -sf ${O[*]@Q} -X POST -d '{\"confirm\":true}' '$A/actions/$ID/apply' | jq -e '.state == \"applied\" and (.steps | length) == 3 and all(.steps[]; .state == \"applied\")'"
  sleep 2 # il poller rilegge B2 dopo le scritture
  passo "il profilo ora coincide con lo stato attuale" bash -c "curl -sf ${V[*]@Q} '$A/profiles/prova' | jq -e '.diff == []'"
  passo "baseline differisce di 3 valori" bash -c "curl -sf ${V[*]@Q} '$A/profiles/baseline' | jq -e '(.diff | map(.key) | sort) == [\"delay_off\",\"delay_on\",\"slot1_on\"]'"
  W=$(curl -sf "${O[@]}" -X POST -d '{"steps":[{"type":"write","key":"delay_on","value":7}]}' "$A/actions/plan"); WI=$(echo "$W" | jq -r .id)
  passo "cambio di un valore a mano: applied" bash -c "curl -sf ${O[*]@Q} -X POST -d '{\"confirm\":true}' '$A/actions/$WI/apply' | jq -e '.state == \"applied\"'"
  sleep 2
  passo "il profilo ora differisce per delay_on (4, attuale 7)" bash -c "curl -sf ${V[*]@Q} '$A/profiles/prova' | jq -e '(.diff | length) == 1 and .diff[0].key == \"delay_on\" and .diff[0].current == 7 and .diff[0].profile == 4'"
  B=$(curl -sf "${O[@]}" -X POST "$A/profiles/baseline/plan"); BI=$(echo "$B" | jq -r .id)
  passo "ritorno a baseline: piano di 3 passi (delay_on a 1, delay_off a 1, slot1_on a 1800)" bash -c "echo '$B' | jq -e '(.steps | map({(.key): .after}) | add) == {delay_on: 1, delay_off: 1, slot1_on: 1800}'"
  passo "apply del ritorno: applied" bash -c "curl -sf ${O[*]@Q} -X POST -d '{\"confirm\":true}' '$A/actions/$BI/apply' | jq -e '.state == \"applied\" and all(.steps[]; .state == \"applied\")'"
  sleep 2
  passo "baseline coincide di nuovo (simulatore, non il regolatore vero)" bash -c "curl -sf ${V[*]@Q} '$A/profiles/baseline' | jq -e '.diff == []'"
  passo "ogni passo è nel registro azioni" bash -c "curl -sf ${V[*]@Q} '$A/actions?kind=write&limit=50' | jq -e '[.items[] | select(.state == \"applied\")] | length == 7'"
  passo "profilo con scritture danger: l'operator non pianifica (403)" bash -c "curl -sf ${O[*]@Q} -X PUT -d '{\"name\":\"alto\",\"values\":{\"float_voltage\":1370}}' '$A/profiles/alto' >/dev/null && [ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST '$A/profiles/alto/plan') = 403 ]"
  passo "DELETE del profilo: 204 poi 404" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X DELETE '$A/profiles/prova') = 204 ] && [ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} '$A/profiles/prova') = 404 ]"
}

scenario_demo() {
  echo "scenario demo"
  command -v jq >/dev/null || { echo "✗ serve jq"; exit 1; }
  cargo build -q -p mpptd
  local bin="$CARGO_TARGET_DIR/debug/mpptd" TOKEN="mppt_demo-solo-dimostrazione"
  passo "--demo con --elfin: rifiutato (64)" bash -c "'$bin' serve --demo --elfin 127.0.0.1:0 >/dev/null 2>&1; [ \$? = 64 ]"
  passo "--demo con un archivio di produzione: rifiutato (64)" bash -c "'$bin' serve --demo --db '$WORK/mppt.sqlite' >/dev/null 2>&1; [ \$? = 64 ]"
  # Nessun MPPT_CODE: la demo non ne ha bisogno.
  env -u MPPT_CODE "$bin" serve --demo --http 127.0.0.1:0 --db "$WORK/demo.sqlite" >"$WORK/serve.log" 2>&1 &
  SERVE=$!; PIDS+=("$SERVE")
  attendi 10 grep -q '^listening' "$WORK/serve.log" || { cat "$WORK/serve.log"; echo "✗ serve --demo non è partito"; exit 1; }
  HTTP="http://$(sed -n 's/.*http=\([^ ]*\).*/\1/p' "$WORK/serve.log")"
  local A="$HTTP/api/v1" H=(-H "Authorization: Bearer $TOKEN")
  passo "listening: demo=1, nessun elfin= annunciato" bash -c "grep -q '^listening .* demo=1' '$WORK/serve.log' && ! grep -q 'elfin=' '$WORK/serve.log'"
  passo "ascolta solo su loopback, mai 2502" bash -c "l=\$(ss -H -ltn -p | grep \"pid=$SERVE,\" | awk '{print \$4}'); [ -n \"\$l\" ] && ! echo \"\$l\" | grep -qv '^127\\.0\\.0\\.1:' && ! echo \"\$l\" | grep -q ':2502\$' && [ \$(echo \"\$l\" | wc -l) -le 2 ]"
  passo "il collegamento col simulatore interno diventa online" attendi 15 bash -c "curl -sf '$HTTP/health' | grep -q '\"link\":\"online\"'"
  passo "token sbagliato: 401" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' -H 'Authorization: Bearer mppt_sbagliato' '$A/state') = 401 ]"
  passo "senza token: 401" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' '$A/state') = 401 ]"
  passo "token demo: operator, mai admin" bash -c "curl -sf ${H[*]@Q} '$A/me' | jq -e '.role == \"operator\"'"
  passo "token admin demo (be-84): admin, annunciato" bash -c "grep -q 'admin_token=mppt_demo-admin-solo-dimostrazione' '$WORK/serve.log' && curl -sf -H 'Authorization: Bearer mppt_demo-admin-solo-dimostrazione' '$A/me' | jq -e '.role == \"admin\"'"
  passo "primo campione" attendi 20 bash -c "curl -sf ${H[*]@Q} '$A/state' | jq -e '.sample.batt_v > 0'"
  local v1 v2 v3
  v1=$(curl -sf "${H[@]}" "$A/state" | jq -c '[.sample.batt_v, .sample.pv_v, .sample.charge_a]')
  sleep 6; v2=$(curl -sf "${H[@]}" "$A/state" | jq -c '[.sample.batt_v, .sample.pv_v, .sample.charge_a]')
  sleep 6; v3=$(curl -sf "${H[@]}" "$A/state" | jq -c '[.sample.batt_v, .sample.pv_v, .sample.charge_a]')
  passo "lo stato cambia nel tempo accelerato ($v1 → $v2 → $v3)" bash -c "[ '$v1' != '$v2' ] && [ '$v2' != '$v3' ]"
  curl -sN --max-time 6 "${H[@]}" "$A/stream?topics=sample" >"$WORK/demo-stream.txt" || true
  passo "SSE: almeno 3 campioni in 6 s" bash -c "[ \$(grep -c '^event: sample' '$WORK/demo-stream.txt') -ge 3 ]"
  local FROM=$(( $(date +%s) - 3600 ))
  passo "lo storico si riempie" attendi 10 bash -c "curl -sf ${H[*]@Q} '$A/history?from=$FROM&step=raw' | jq -e '(.t|length) >= 4'"
  kill -TERM "$SERVE"
  if wait "$SERVE"; then echo "  ✓ SIGTERM: spegnimento ordinato, codice 0"; else echo "  ✗ serve non è uscito con 0 dopo SIGTERM"; exit 1; fi
}

scenario_macro() {
  echo "scenario macro"
  command -v jq >/dev/null || { echo "✗ serve jq"; exit 1; }
  avvia
  local bin="$CARGO_TARGET_DIR/debug/mpptd" A="$HTTP/api/v1"
  passo "il collegamento diventa online" attendi 15 bash -c "curl -sf '$HTTP/health' | grep -q '\"link\":\"online\"'"
  OPER="$("$bin" token prova-op operator 1 "$WORK/mppt.sqlite")"
  VIEWER="$("$bin" token prova-v viewer 1 "$WORK/mppt.sqlite")"
  local O=(-H "Authorization: Bearer $OPER") V=(-H "Authorization: Bearer $VIEWER")
  passo "impostazioni lette" attendi 20 bash -c "curl -sf ${O[*]@Q} '$A/settings' | grep -q '\"values\"'"
  passo "campione letto" attendi 20 bash -c "curl -sf ${V[*]@Q} '$A/state' | grep -q '\"batt_v\"'"
  local M='{"id":"prova","name":"Prova","steps":[{"type":"command","key":"backlight"},{"type":"wait","seconds":1},{"type":"write","key":"delay_on","value":6},{"type":"expect","condition":{"type":"series","series":"batt_v","op":">","value":1}},{"type":"notify","title":"macro fatta"}]}'
  passo "/macros senza token: 401" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' '$A/macros') = 401 ]"
  passo "viewer non crea: 403" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} -X POST -d '$M' '$A/macros') = 403 ]"
  passo "macro con D0 11 (model_code): 400" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST -d '{\"id\":\"x\",\"steps\":[{\"type\":\"write\",\"key\":\"model_code\",\"value\":1}]}' '$A/macros') = 400 ]"
  passo "macro con attesa oltre 10 minuti: 400" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST -d '{\"id\":\"x\",\"steps\":[{\"type\":\"command\",\"key\":\"backlight\"},{\"type\":\"wait\",\"seconds\":601}]}' '$A/macros') = 400 ]"
  passo "operator crea la macro: 201, spenta" bash -c "curl -s -w '\n%{http_code}' ${O[*]@Q} -X POST -d '$M' '$A/macros' | { read -r j; read -r c; [ \"\$c\" = 201 ] && echo \"\$j\" | jq -e '.enabled == false and (.macro.steps | length) == 5'; }"
  passo "stessa macro di nuovo: 409" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST -d '$M' '$A/macros') = 409 ]"
  passo "operator non accende: 403" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST '$A/macros/prova/enable') = 403 ]"
  passo "dry-run: piano caution di 2 passi, expect vero, niente sul bus" bash -c "curl -sf ${V[*]@Q} -X POST '$A/macros/prova/dry-run' | jq -e '.class == \"caution\" and (.steps | length) == 2 and .total_wait_s == 1 and .expects[0].holds'"
  passo "viewer non avvia: 403" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} -X POST '$A/macros/prova/plan') = 403 ]"
  PL=$(curl -sf "${O[@]}" -X POST "$A/macros/prova/plan"); ID=$(echo "$PL" | jq -r .id)
  passo "piano: classe caution, flusso con attesa ed expect" bash -c "echo '$PL' | jq -e '.class == \"caution\" and .requires.confirm and (.flow.items | map(.type)) == [\"step\",\"wait\",\"step\",\"expect\",\"notify\"]'"
  passo "apply senza conferma: 428" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST '$A/actions/$ID/apply') = 428 ]"
  passo "apply: 202 running" bash -c "curl -s -w '\n%{http_code}' ${O[*]@Q} -X POST -d '{\"confirm\":true}' '$A/actions/$ID/apply' | { read -r j; read -r c; [ \"\$c\" = 202 ] && echo \"\$j\" | jq -e '.state == \"running\" and .macro_id == \"prova\"'; }"
  passo "stesso piano di nuovo: 410" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST -d '{\"confirm\":true}' '$A/actions/$ID/apply') = 410 ]"
  passo "il giro finisce applied" attendi 15 bash -c "curl -sf ${V[*]@Q} '$A/macros/prova/runs' | jq -e '.items[0].state == \"applied\" and (.items[0].action_ids | length) == 2'"
  passo "registro: i due passi hanno lo stesso piano e sono applied" bash -c "curl -sf ${V[*]@Q} '$A/actions?limit=10' | jq -e '[.items[] | select(.plan_id == \"$ID\")] | length == 2 and all(.state == \"applied\")'"
  passo "la scrittura è stata riletta: delay_on 6" bash -c "curl -sf ${V[*]@Q} '$A/actions?kind=write' | jq -e '.items[0].key == \"delay_on\" and .items[0].observed == 6'"
  local F='{"id":"ferma","steps":[{"type":"command","key":"backlight"},{"type":"expect","condition":{"type":"series","series":"batt_v","op":">","value":99}},{"type":"write","key":"delay_on","value":2},{"type":"notify","title":"mai"}]}'
  passo "macro con expect falso: creata" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST -d '$F' '$A/macros') = 201 ]"
  passo "dry-run: l'expect non varrebbe" bash -c "curl -sf ${V[*]@Q} '$A/macros/ferma/dry-run' | jq -e '.expects[0].holds == false'"
  sleep 2
  FP=$(curl -sf "${O[@]}" -X POST "$A/macros/ferma/plan"); FI=$(echo "$FP" | jq -r .id)
  passo "apply: 202" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST -d '{\"confirm\":true}' '$A/actions/$FI/apply') = 202 ]"
  passo "il giro si ferma: expect_failed" attendi 15 bash -c "curl -sf ${V[*]@Q} '$A/macros/ferma/runs' | jq -e '.items[0].state == \"expect_failed\"'"
  passo "la scrittura dopo l'expect è skipped e non è partita" bash -c "curl -sf ${V[*]@Q} '$A/actions?limit=10' | jq -e '[.items[] | select(.plan_id == \"$FI\")] | (map(.state) | sort) == [\"applied\",\"skipped\"]'"
  passo "il valore resta 6 (nessuna scrittura di delay_on a 2)" bash -c "curl -sf ${V[*]@Q} '$A/actions?kind=write&limit=50' | jq -e '[.items[] | select(.state == \"applied\")] | length == 1'"
  local D='{"id":"alta","steps":[{"type":"write","key":"float_voltage","value":1370}]}'
  passo "macro con scrittura danger: l'operator crea ma non avvia (403)" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST -d '$D' '$A/macros') = 201 ] && [ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X POST '$A/macros/alta/plan') = 403 ]"
  passo "DELETE: 204 poi 404" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' ${O[*]@Q} -X DELETE '$A/macros/ferma') = 204 ] && [ \$(curl -s -o /dev/null -w '%{http_code}' ${V[*]@Q} '$A/macros/ferma') = 404 ]"
}

scenario_ctl() {
  echo "scenario ctl"
  command -v jq >/dev/null || { echo "✗ serve jq"; exit 1; }
  avvia
  local bin="$CARGO_TARGET_DIR/debug/mpptd"
  passo "il collegamento diventa online" attendi 15 bash -c "curl -sf '$HTTP/health' | grep -q '\"link\":\"online\"'"
  # `ctl` è un piccolo script: il token passa dall'ambiente, mai da argv.
  export MPPT_TOKEN; MPPT_TOKEN="$("$bin" token prova-op operator 1 "$WORK/mppt.sqlite")"
  printf '#!/bin/sh\nexec "%s" ctl --url "%s" "$@"\n' "$bin" "$HTTP" >"$WORK/ctl" && chmod +x "$WORK/ctl"
  local C="$WORK/ctl"
  passo "state: campione con batteria" attendi 20 bash -c "$C state | jq -e '.sample.batt_v'"
  passo "watch --live --count 2: due eventi, uno per riga" bash -c "[ \$(timeout 30 $C watch --count 2 --topics sample --live | jq -c .event | wc -l) = 2 ]"
  passo "history: tabella di serie" bash -c "$C history --from \$(( \$(date +%s) - 600 )) --to \$(date +%s) | jq -e 'type == \"object\"'"
  local ID
  ID="$("$C" plan '{"steps":[{"type":"command","key":"backlight"}]}' | tee "$WORK/piano.json" | jq -r .id)"
  passo "plan: classe safe" jq -e '.class == "safe"' "$WORK/piano.json"
  passo "apply: applied" bash -c "$C apply '$ID' | jq -e '.state == \"applied\"'"
  passo "actions --limit 1: il backlight" bash -c "$C actions --limit 1 | jq -e '.items[0].key == \"backlight\"'"
  passo "rules list: 13 predefinite" bash -c "$C rules list | jq -e '(.items|length) == 13'"
  passo "rules get e dry-run" bash -c "$C rules get batteria-bassa | jq -e '.rule.trigger.value == 12.0' && $C rules dry-run batteria-bassa | jq -e '.decision'"
  passo "rules replay" bash -c "$C rules replay batteria-bassa | jq -e 'type == \"object\"'"
  passo "apply ripetuto: uscita 1 e problem+json su stderr" bash -c "e=\$($C apply '$ID' 2>&1 >/dev/null) && exit 1; echo \"\$e\" | jq -e '.status == 410'"
  passo "token sbagliato: uscita 1 e 401" bash -c "e=\$(MPPT_TOKEN=mppt_sbagliato $C state 2>&1 >/dev/null); rc=\$?; [ \$rc = 1 ] && echo \"\$e\" | jq -e '.status == 401'"
  passo "uso errato: uscita 2" bash -c "$C nulla >/dev/null 2>&1; [ \$? = 2 ]"
}

scenario_migrazione() {
  echo "scenario migrazione"
  command -v jq >/dev/null || { echo "✗ serve jq"; exit 1; }
  cargo build -q -p mpptd
  local bin="$CARGO_TARGET_DIR/debug/mpptd" orig="$HOME/.local/share/mppt-cancello/history.jsonl"
  # Copia in sola lettura dell'originale (vivo: lo scrive il collector); mai scritto, mai toccato.
  if [ -s "$orig" ]; then
    cp "$orig" "$WORK/history.jsonl"; echo "  · dati: copia di $orig"
  else
    echo "  · dati: history.jsonl assente o vuoto, uso un estratto SINTETICO"
    local s=$(( $(date +%s) - 7200 ))
    awk -v s="$s" 'BEGIN { for (k = 0; k < 200; k++) printf "{\"ts\": %d, \"pv_v\": 24.5, \"batt_v\": %.2f, \"charge_a\": 1.5, \"temp_mppt_c\": 20.0, \"temp_batt_c\": 10.0, \"today_wh\": 0, \"total_kwh\": 100.000, \"fault\": 0, \"charge_state\": 13, \"relay\": 2}\n", s + k * 30, 12.5 + (k % 10) / 100 }' > "$WORK/history.jsonl"
  fi
  local righe from to
  righe=$(grep -c '[^[:space:]]' "$WORK/history.jsonl")
  from=$(jq -s 'map(.ts?) | map(select(. != null)) | min' "$WORK/history.jsonl" 2>/dev/null || true)
  to=$(jq -s 'map(.ts?) | map(select(. != null)) | max' "$WORK/history.jsonl" 2>/dev/null || true)
  [ -n "$from" ] && [ "$from" != null ] || { from=$(( $(date +%s) - 86400 )); to=$(date +%s); }
  "$bin" import-history "$WORK/history.jsonl" "$WORK/mppt.sqlite" >"$WORK/imp.txt" 2>&1 || { cat "$WORK/imp.txt"; echo "✗ import-history fallito"; exit 1; }
  local letti inseriti scartati campioni
  read -r letti inseriti scartati < <(sed -n 's/letti \([0-9]*\), inseriti \([0-9]*\), scartati \([0-9]*\)/\1 \2 \3/p' "$WORK/imp.txt")
  campioni=$(python3 -I -c 'import sqlite3,sys; print(sqlite3.connect("file:"+sys.argv[1]+"?mode=ro", uri=True).execute("select count(*) from samples").fetchone()[0])' "$WORK/mppt.sqlite")
  echo "  · righe del file $righe; import: letti $letti, inseriti $inseriti, scartati $scartati; righe in samples $campioni"
  passo "letti = righe non vuote del file" [ "$letti" = "$righe" ]
  passo "righe in samples = righe valide (letti - scartati)" [ "$campioni" = "$(( letti - scartati ))" ]
  passo "reimport idempotente: nessun inserito in più" bash -c "'$bin' import-history '$WORK/history.jsonl' '$WORK/mppt.sqlite' | grep -q 'inseriti 0,'"
  # serve su porte effimere, poi riavviato sulle stesse porte; sim si ricollega in ciclo come l'Elfin.
  local VIEWER
  VIEWER="$("$bin" token prova viewer 1 "$WORK/mppt.sqlite")"
  MPPT_CODE="$CODE" "$bin" serve --http 127.0.0.1:0 --elfin 127.0.0.1:0 --db "$WORK/mppt.sqlite" --tz Europe/Rome >"$WORK/serve.log" 2>&1 &
  SERVE=$!; PIDS+=("$SERVE")
  attendi 10 grep -q '^listening' "$WORK/serve.log" || { cat "$WORK/serve.log"; echo "✗ serve non è partito"; exit 1; }
  local HP EL
  HP="$(sed -n 's/.*http=\([^ ]*\).*/\1/p' "$WORK/serve.log")"; EL="$(sed -n 's/.*elfin=\([^ ]*\).*/\1/p' "$WORK/serve.log")"
  HTTP="http://$HP"
  ( while true; do MPPT_SIM_CODE="$CODE" "$bin" sim "$EL" 60 >>"$WORK/sim.log" 2>&1 || true; sleep 1; done ) &
  PIDS+=("$!")
  passo "sim si collega come l'Elfin: link online" attendi 20 bash -c "curl -sf '$HTTP/health' | grep -q '\"link\":\"online\"'"
  passo "/history sull'intervallo del file restituisce i dati importati" bash -c "
    curl -sf -H 'Authorization: Bearer $VIEWER' '$HTTP/api/v1/history?from=$from&to=$(( to + 1 ))' | jq -e '(.t|length) > 0 and (.series.batt_v.avg|length) > 0'"
  # Riavvio di serve: SIGTERM, ripartenza sulle stesse porte, tempo fino a link online.
  kill -TERM "$SERVE"; wait "$SERVE" || { echo "  ✗ serve non è uscito con 0 dopo SIGTERM"; exit 1; }
  local t0 t1
  t0=$(date +%s.%N)
  MPPT_CODE="$CODE" "$bin" serve --http "$HP" --elfin "$EL" --db "$WORK/mppt.sqlite" --tz Europe/Rome >"$WORK/serve2.log" 2>&1 &
  SERVE=$!; PIDS+=("$SERVE")
  attendi 60 bash -c "curl -sf '$HTTP/health' | grep -q '\"link\":\"online\"'" || { cat "$WORK/serve2.log"; echo "✗ link non tornato online entro 60 s"; exit 1; }
  t1=$(date +%s.%N)
  printf '  · riconnessione dopo il riavvio di serve: %.1f s\n' "$(echo "$t1 - $t0" | bc -l)"
  passo "riconnessione sotto i 60 s" bash -c "[ \$(echo '$t1 - $t0 < 60' | bc -l) = 1 ]"
  passo "dopo il riavvio i dati importati ci sono ancora" bash -c "
    curl -sf -H 'Authorization: Bearer $VIEWER' '$HTTP/api/v1/history?from=$from&to=$(( to + 1 ))' | jq -e '(.t|length) > 0'"
  kill -TERM "$SERVE"
  if wait "$SERVE"; then echo "  ✓ SIGTERM: spegnimento ordinato, codice 0"; else echo "  ✗ serve non è uscito con 0 dopo SIGTERM"; exit 1; fi
}

scenario_tutto() { # tutti gli scenari in sequenza, ciascuno in un processo; si ferma al primo rosso. PROVA_SALTA="a b" ne esclude.
  local elenco=(base letture storico stream azioni regole profili macro ctl demo migrazione) n
  declare -F scenario_script >/dev/null && elenco+=(script)
  local ok=() saltati=()
  for n in "${elenco[@]}"; do
    if [[ " ${PROVA_SALTA:-} " == *" $n "* ]]; then saltati+=("$n"); continue; fi
    if "$SELF" "$n"; then ok+=("$n"); else echo "✗ tutto: rosso allo scenario $n (verdi: ${ok[*]:-nessuno})"; exit 1; fi
  done
  echo "riassunto tutto: verdi ${ok[*]}; saltati ${saltati[*]:-nessuno}"
}

case "$SCENARIO" in
  base) scenario_base ;;
  letture) scenario_letture ;;
  storico) scenario_storico ;;
  stream) scenario_stream ;;
  azioni) scenario_azioni ;;
  regole) scenario_regole ;;
  profili) scenario_profili ;;
  macro) scenario_macro ;;
  script) scenario_script ;;
  ctl) scenario_ctl ;;
  demo) scenario_demo ;;
  migrazione) scenario_migrazione ;;
  tutto) scenario_tutto ;;
  *) echo "uso: prova.sh <base|letture|storico|stream|azioni|regole|profili|macro|script|ctl|demo|migrazione|tutto>"; exit 64 ;;
esac
echo "✓ prova $SCENARIO: ok"
