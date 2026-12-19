#!/usr/bin/env python3
"""Avviso provvisorio (be-03, da togliere al taglio be-66): batteria sotto soglia o letture ferme → topic Sistema.

Da cron ogni 5 min. Avvisa al passaggio di stato (normale → allarme e ritorno), non a ogni giro: stato in STATE.
`--prova`: controlla la logica di soglia e isteresi senza leggere file veri né mandare messaggi.
"""
import json, os, sys, time, urllib.parse, urllib.request
from pathlib import Path

LATEST = Path.home() / ".local/share/mppt-cancello/latest.json"
STATE = Path.home() / ".local/state/mppt-cancello/avviso.json"
LOW_V, RECOVER_V, STALE_S = 12.0, 12.4, 600
TOPIC = "303"  # Sistema, supergruppo Mainframe (infra-wiki registro/telegram.jsonl)


def evaluate(latest, now, prev):
    """Ritorna (nuovo stato, messaggi da mandare). Stato: {"low": bool, "stale": bool}."""
    state, msgs = dict(prev), []
    stale = latest is None or now - latest["ts"] > STALE_S
    if stale != prev.get("stale", False):
        state["stale"] = stale
        msgs.append("⚠️ Cancello: nessuna lettura dal regolatore da oltre 10 min" if stale
                    else "✅ Cancello: letture dal regolatore riprese")
    if not stale:
        v = latest["batt_v"]
        if not prev.get("low") and v < LOW_V:
            state["low"] = True
            msgs.append(f"🔋 Cancello: batteria bassa, {v:.2f} V (soglia {LOW_V} V)")
        elif prev.get("low") and v >= RECOVER_V:
            state["low"] = False
            msgs.append(f"✅ Cancello: batteria tornata a {v:.2f} V")
    return state, msgs


def send(text):
    token = (Path.home() / "secrets/telegram-ci-token").read_text().strip()
    chat = (Path.home() / "secrets/telegram-chat-id").read_text().strip()
    data = urllib.parse.urlencode({"chat_id": chat, "message_thread_id": TOPIC, "text": text}).encode()
    urllib.request.urlopen(f"https://api.telegram.org/bot{token}/sendMessage", data, timeout=20).read()


def selftest():
    s, m = evaluate({"ts": 100, "batt_v": 12.7}, 110, {})
    assert m == [] and not s.get("low")
    s, m = evaluate({"ts": 100, "batt_v": 11.9}, 110, s)
    assert s["low"] and len(m) == 1
    s, m = evaluate({"ts": 100, "batt_v": 12.2}, 110, s)  # isteresi: ancora basso, niente messaggi
    assert s["low"] and m == []
    s, m = evaluate({"ts": 100, "batt_v": 12.5}, 110, s)
    assert not s["low"] and len(m) == 1
    s, m = evaluate({"ts": 100, "batt_v": 12.5}, 100 + STALE_S + 1, s)
    assert s["stale"] and len(m) == 1
    s, m = evaluate(None, 0, s)
    assert m == []
    print("ok")


def main():
    if "--prova" in sys.argv:
        return selftest()
    try:
        latest = json.loads(LATEST.read_text())
    except (OSError, ValueError):
        latest = None
    prev = json.loads(STATE.read_text()) if STATE.exists() else {}
    state, msgs = evaluate(latest, time.time(), prev)
    for m in msgs:
        send(m)
    STATE.parent.mkdir(parents=True, exist_ok=True)
    STATE.write_text(json.dumps(state))


if __name__ == "__main__":
    main()
