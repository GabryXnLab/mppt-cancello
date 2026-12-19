#!/usr/bin/env python3
"""
Test comunicazione MPPT AMPINVT AP60C tramite Elfin-EE11A (RS485<->TCP).

PROTOCOLLO: NON e' Modbus standard. E' un protocollo proprietario AMPINVT.
  - Frame richiesta: [addr][cmd][0x01][0x00][0x00][0x00][0x00][checksum]
  - checksum = (somma di tutti i byte precedenti) & 0xFF   (ADD8 / CheckSum8 mod 256)
  - addr = 0x01 (corrisponde a "address 001" nel menu del regolatore)
  - Risposta tipica: 37 byte (firmware serie B / AP-80A) oppure 93 byte (firmware serie A)

Comandi noti:
  0xB3 = dati real-time      (serie B / AP-80A, AP60C nuovi)
  0xB2 = parametri impostati (serie B)
  0xA3 = dati real-time      (serie A, firmware vecchio)
  0xA1 = dump completo       (serie A)

Fonte: github.com/TripitakaBC/ampinvt_esphome
        community.home-assistant.io thread "MODBUS help needed - Ampinvt"

Seriale: 9600 8N1, Elfin in modalita' trasparente (Protocol=None).
"""

import socket
import time

ELFIN_IP = "<ELFIN_IP>"  # Impostare l'IP LAN assegnato all'Elfin via DHCP
ELFIN_PORT = 8899
TIMEOUT = 4.0


def add8(payload: bytes) -> int:
    """Checksum AMPINVT: byte basso della somma di tutti i byte."""
    return sum(payload) & 0xFF


def build_frame(addr: int, cmd: int) -> bytes:
    payload = bytes([addr, cmd, 0x01, 0x00, 0x00, 0x00, 0x00])
    return payload + bytes([add8(payload)])


def looks_valid(resp: bytes) -> bool:
    """Risposta plausibile: almeno 6 byte e checksum ADD8 sull'ultimo byte."""
    if len(resp) < 6:
        return False
    return add8(resp[:-1]) == resp[-1]


def parse_realtime(r: bytes):
    """Parsing risposta real-time (cmd 0xB3/0xA3), struttura 37 byte."""
    def u16(i):
        return (r[i] << 8) | r[i + 1]

    def s16(i):
        v = u16(i)
        return v - 0x10000 if v >= 0x8000 else v

    def u32(i):
        return (r[i] << 24) | (r[i + 1] << 16) | (r[i + 2] << 8) | r[i + 3]

    try:
        print("    --- Decodifica (ipotesi, verificare scala) ---")
        print(f"    Tensione PV   (b6-7):   {u16(6)}  (raw)")
        print(f"    Tensione batt (b8-9):   {u16(8)}  (raw)")
        print(f"    Corrente carica(b10-11):{u16(10)} (raw)")
        print(f"    Temp MPPT     (b12-13):  {s16(12)} C")
        print(f"    Temp batteria (b16-17):  {s16(16)} C")
        if len(r) >= 24:
            print(f"    Energia oggi  (b20-23): {u32(20)}")
        if len(r) >= 28:
            print(f"    Energia totale(b24-27): {u32(24)}")
    except IndexError:
        print("    (risposta troppo corta per decodifica completa)")


def try_command(name: str, frame: bytes):
    print(f"\n[>] {name}: invio {frame.hex(' ').upper()}")
    try:
        sock = socket.create_connection((ELFIN_IP, ELFIN_PORT), timeout=TIMEOUT)
    except Exception as e:
        print(f"    ERRORE connessione TCP all'Elfin: {e}")
        return False
    sock.settimeout(TIMEOUT)
    try:
        sock.sendall(frame)
        time.sleep(0.3)
        chunks = b""
        # il regolatore e' lento: leggiamo a piu' riprese
        end = time.time() + TIMEOUT
        while time.time() < end:
            try:
                data = sock.recv(256)
                if not data:
                    break
                chunks += data
                # se abbiamo gia' un frame plausibile, fermiamoci
                if len(chunks) >= 37:
                    break
            except socket.timeout:
                break
        if not chunks:
            print("    [x] TIMEOUT - nessun byte ricevuto")
            return False
        print(f"    [OK] Ricevuti {len(chunks)} byte:")
        print(f"    {chunks.hex(' ').upper()}")
        if looks_valid(chunks):
            print("    [OK] Checksum ADD8 VALIDO -> protocollo riconosciuto!")
        else:
            print("    [!] Checksum non corrisponde (ma byte ricevuti = progresso!)")
        if chunks[1:2] in (b"\xB3", b"\xA3"):
            parse_realtime(chunks)
        return True
    finally:
        sock.close()


def main():
    print("=" * 60)
    print("TEST PROTOCOLLO AMPINVT - MPPT AP60C via Elfin-EE11A")
    print("=" * 60)
    print(f"Target: {ELFIN_IP}:{ELFIN_PORT}  (seriale attesa: 9600 8N1)")

    # Prova tutti gli indirizzi probabili x tutti i comandi noti.
    # address del menu = 001 -> 0x01, ma proviamo anche broadcast/varianti.
    commands = [
        ("B3 real-time (serie B/AP60C nuovo)", 0x01, 0xB3),
        ("A3 real-time (serie A/vecchio)",     0x01, 0xA3),
        ("B2 parametri (serie B)",             0x01, 0xB2),
        ("A1 dump completo (serie A)",         0x01, 0xA1),
    ]

    got_any = False
    for name, addr, cmd in commands:
        if try_command(name, build_frame(addr, cmd)):
            got_any = True
        time.sleep(0.5)

    if not got_any:
        print("\n" + "=" * 60)
        print("Nessuna risposta con address=0x01. Provo scan address 0x00-0x10...")
        print("=" * 60)
        for addr in range(0x00, 0x11):
            if try_command(f"B3 addr=0x{addr:02X}", build_frame(addr, 0xB3)):
                got_any = True
                break
            time.sleep(0.2)

    print("\n" + "=" * 60)
    if got_any:
        print("RISULTATO: ricevuti dati dal regolatore. Analizzare i frame sopra.")
    else:
        print("RISULTATO: ancora nessuna risposta. Vedi note diagnostiche nel README.")
    print("=" * 60)


if __name__ == "__main__":
    main()
