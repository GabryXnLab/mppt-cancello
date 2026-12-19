#!/usr/bin/env python3
"""
Client API per Elfin-EE11A (Hi-Flying) via HTTP POST /cmd.

Endpoint: POST http://<ip>/cmd   body: msg={"CID":<id>,"PL":<payload>}
Auth: Basic via variabili d'ambiente ELFIN_USER / ELFIN_PASS (default: credenziali di fabbrica non incluse)
CID noti (da base.js):
  GET_STATE_REQ  = 10001
  GET_CONFIG_REQ = 10003   PL=["UART"] / ["SOCKET"] / ...
  SET_CONFIG_REQ = 10005   PL={"UART":{...campi...}}
  DO_RELOAD_REQ  = 20001   (reload config)
  DO_RESTART_REQ = 20003   (riavvio dispositivo)
Risposta: {"RC":0,"PL":{...}}   RC=0 => ok

NB: EE11 supporta baud 600..460800 (1200 INCLUSO).
"""
import urllib.request
import base64
import json
import os
import sys

ELFIN_IP = os.environ.get("ELFIN_IP", "<ELFIN_IP>")
ELFIN_USER = os.environ.get("ELFIN_USER", "")
ELFIN_PASS = os.environ.get("ELFIN_PASS", "")

GET_CONFIG_REQ = 10003
SET_CONFIG_REQ = 10005
DO_RESTART_REQ = 20003


def cmd(cid, pl, ip=ELFIN_IP, timeout=10):
    body = "msg=" + json.dumps({"CID": cid, "PL": pl})
    req = urllib.request.Request("http://" + ip + "/cmd", data=body.encode())
    auth = f"{ELFIN_USER}:{ELFIN_PASS}".encode()
    req.add_header("Authorization", "Basic " + base64.b64encode(auth).decode())
    req.add_header("Content-Type", "application/json; charset=utf-8")
    raw = urllib.request.urlopen(req, timeout=timeout).read().decode("utf-8", "replace")
    if not raw.strip():
        return {"RC": None, "raw": ""}
    return json.loads(raw)


def get_uart(ip=ELFIN_IP):
    return cmd(GET_CONFIG_REQ, ["UART"], ip)


def set_uart(fields, ip=ELFIN_IP):
    return cmd(SET_CONFIG_REQ, {"UART": fields}, ip)


if __name__ == "__main__":
    print("== Config UART attuale dell'Elfin ==")
    try:
        r = get_uart()
        print(json.dumps(r, indent=2, ensure_ascii=False))
    except Exception as e:
        print("ERRORE:", e)
        sys.exit(1)
