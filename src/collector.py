#!/usr/bin/env python3
"""Ricevitore TCP: l'Elfin-EE11A (TCP Client) si collega qui, il servizio interroga il regolatore AMPINVT
(comando 0xB3, sola lettura) e scrive l'ultima lettura e lo storico. Mappa dei byte: docs/diagnostica-2026-12.md.

Ambiente: MPPT_PORT (2502), MPPT_DATA (~/.local/share/mppt-cancello), MPPT_REGISTER (stringa che l'Elfin manda
come pacchetto di registrazione appena connesso; connessioni senza di essa vengono chiuse), MPPT_INTERVAL (30 s).
"""
import asyncio, json, os, time
from pathlib import Path

PORT = int(os.environ.get("MPPT_PORT", "2502"))
DATA = Path(os.environ.get("MPPT_DATA", Path.home() / ".local/share/mppt-cancello"))
REGISTER = os.environ["MPPT_REGISTER"].encode()
INTERVAL = int(os.environ.get("MPPT_INTERVAL", "30"))
REQUEST = bytes([0x01, 0xB3, 0x01, 0, 0, 0, 0, 0xB5])
FRAME_LEN = 37

current = None  # writer della connessione autenticata attiva


def decode(r: bytes) -> dict:
    u = lambda i, n: int.from_bytes(r[i:i + n], "big")
    s16 = lambda i: int.from_bytes(r[i:i + 2], "big", signed=True)
    return {
        "ts": int(time.time()), "pv_v": u(6, 2) / 10, "batt_v": u(8, 2) / 100, "charge_a": u(10, 2) / 100,
        "temp_mppt_c": s16(12) / 10, "temp_batt_c": s16(16) / 10, "today_wh": u(20, 4), "total_kwh": u(24, 4) / 1000,
        "fault": r[3], "charge_state": r[4], "relay": r[5],
    }


def find_frame(buf: bytearray):
    """Estrae il primo frame 0xB3 valido (checksum = somma & 0xFF); scarta i byte prima di esso."""
    while True:
        i = buf.find(b"\x01\xb3\x01")
        if i < 0:
            del buf[:-2]
            return None
        del buf[:i]
        if len(buf) < FRAME_LEN:
            return None
        f = bytes(buf[:FRAME_LEN])
        if sum(f[:-1]) & 0xFF == f[-1]:
            del buf[:FRAME_LEN]
            return f
        del buf[:1]


def store(rec: dict):
    DATA.mkdir(parents=True, exist_ok=True)
    tmp = DATA / "latest.json.tmp"
    tmp.write_text(json.dumps(rec))
    tmp.replace(DATA / "latest.json")
    with open(DATA / "history.jsonl", "a") as h:
        h.write(json.dumps(rec) + "\n")


async def handle(reader, writer):
    global current
    peer = writer.get_extra_info("peername")
    try:
        first = await asyncio.wait_for(reader.read(256), 10)
    except asyncio.TimeoutError:
        first = b""
    if REGISTER not in first:
        print(f"{peer}: rifiutata (registrazione assente)", flush=True)
        writer.close()
        return
    if current is not None:
        current.close()  # l'Elfin si è ricollegato: vale l'ultima connessione
    current = writer
    print(f"{peer}: Elfin collegato", flush=True)
    buf = bytearray()
    try:
        while not writer.is_closing():
            writer.write(REQUEST)
            await writer.drain()
            deadline = time.monotonic() + 3
            frame = None
            while frame is None and time.monotonic() < deadline:
                try:
                    chunk = await asyncio.wait_for(reader.read(512), deadline - time.monotonic())
                except asyncio.TimeoutError:
                    break
                if not chunk:
                    raise ConnectionError("chiusa dall'Elfin")
                buf += chunk
                frame = find_frame(buf)
            if frame:
                store(decode(frame))
            else:
                print(f"{peer}: nessuna risposta dal regolatore", flush=True)
            await asyncio.sleep(INTERVAL)
    except (ConnectionError, OSError) as e:
        print(f"{peer}: {e}", flush=True)
    finally:
        if current is writer:
            current = None
        writer.close()


async def main():
    server = await asyncio.start_server(handle, "0.0.0.0", PORT)
    print(f"in ascolto su {PORT}", flush=True)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
