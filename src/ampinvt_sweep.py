#!/usr/bin/env python3
"""
SWEEP automatico: riconfigura l'Elfin via API HTTP per ogni combinazione
seriale, poi invia i comandi AMPINVT su TCP 8899 e ascolta una risposta.
Include anche un ASCOLTO PASSIVO (il regolatore potrebbe trasmettere da solo).

Logica: il baud effettivo dell'AP60C e' incerto (fabbrica=1200). L'EE11
supporta 600..460800, quindi possiamo provare anche 1200/2400.
"""
import socket
import time
import elfin_api as e

ELFIN_IP = e.ELFIN_IP
PORT = 8899

# baud in ordine di probabilita': fabbrica 1200, poi i piu' comuni
BAUDS = [1200, 2400, 9600, 4800, 19200]
# parity quasi sempre NONE su questi OEM; 1 stop bit standard
SERIAL_MODES = [(1, "NONE"), (2, "NONE"), (1, "EVEN")]


def add8(p):
    return sum(p) & 0xFF


def frame(addr, cmd):
    p = bytes([addr, cmd, 0x01, 0x00, 0x00, 0x00, 0x00])
    return p + bytes([add8(p)])


# comandi AMPINVT da provare (real-time + dump)
COMMANDS = [frame(0x01, c) for c in (0xB3, 0xA3, 0xB2, 0xA1)]


def set_serial(baud, stop, parity):
    e.set_uart({"Baudrate": baud, "Databits": 8, "Stopbits": stop, "Parity": parity})
    time.sleep(0.8)  # lascia applicare la config


def probe(timeout=2.5):
    """Apre TCP, invia i comandi e fa anche ascolto passivo. Ritorna bytes ricevuti."""
    try:
        s = socket.create_connection((ELFIN_IP, PORT), timeout=3)
    except Exception as ex:
        return None, f"TCP err: {ex}"
    s.settimeout(timeout)
    got = b""
    try:
        # 1) ascolto passivo breve: il controller trasmette spontaneamente?
        s.settimeout(1.2)
        try:
            d = s.recv(256)
            if d:
                got += d
        except socket.timeout:
            pass
        # 2) invio comandi attivi
        s.settimeout(timeout)
        for cmd in COMMANDS:
            s.sendall(cmd)
            time.sleep(0.25)
            end = time.time() + timeout
            while time.time() < end:
                try:
                    d = s.recv(256)
                    if not d:
                        break
                    got += d
                    if len(got) >= 30:
                        return got, "ok"
                except socket.timeout:
                    break
        return (got or None), "ok"
    finally:
        s.close()


def main():
    print("=" * 64)
    print("SWEEP SERIALE AUTOMATICO - AMPINVT AP60C via Elfin EE11A")
    print("=" * 64)
    hits = []
    for baud in BAUDS:
        for stop, parity in SERIAL_MODES:
            label = f"{baud} 8{parity[0]}{stop}"
            print(f"\n[*] Config Elfin -> {label} ...", end=" ", flush=True)
            try:
                set_serial(baud, stop, parity)
            except Exception as ex:
                print(f"SET fallito: {ex}")
                continue
            data, status = probe()
            if data:
                print(f"RICEVUTI {len(data)} byte!")
                print(f"    HEX: {data.hex(' ').upper()}")
                valid = len(data) >= 6 and add8(data[:-1]) == data[-1]
                print(f"    Checksum ADD8: {'VALIDO' if valid else 'no'}")
                hits.append((label, data, valid))
            else:
                print(f"nessuna risposta ({status})")

    print("\n" + "=" * 64)
    if hits:
        print(f"TROVATE {len(hits)} risposte:")
        for label, data, valid in hits:
            print(f"  {label}: {len(data)}B  checksum={'OK' if valid else 'no'}  {data.hex(' ').upper()}")
        # ripristina al primo hit valido
        best = next((h for h in hits if h[2]), hits[0])
        print(f"\n>>> Config consigliata: {best[0]}")
    else:
        print("NESSUNA risposta su nessuna combinazione seriale.")
        print("Ripristino Elfin a 9600 8N1.")
        set_serial(9600, 1, "NONE")
    print("=" * 64)


if __name__ == "__main__":
    main()
