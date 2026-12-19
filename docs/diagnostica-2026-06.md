# Diagnostica RS485 — Elfin-EE11A → MPPT AP60C
**Data sessione:** 27 giugno 2026  
**Obiettivo:** Comunicare via rete con un regolatore di carica MPPT via convertitore seriale Elfin-EE11A (RS485 ↔ Ethernet)

---

## 1. Architettura del sistema

```
PC (<PC_IP> Wi-Fi)
    │
    ▼ TCP porta 8899
Router (192.168.1.x)
    │
    ▼ Ethernet
Elfin-EE11A (<ELFIN_IP>)
    │
    ▼ RS485 (A/B)
MPPT AP60C 60A
```

> **Nota:** Il PC ha due interfacce di rete:
> - Ethernet: `<ETH_IP>/24` (subnet diversa dall'Elfin)
> - Wi-Fi: `<PC_IP>/24` ← questa raggiunge l'Elfin

---

## 2. Dispositivi — Dati certi

### Elfin-EE11A (convertitore RS485 ↔ Ethernet)
| Parametro | Valore | Certezza |
|-----------|--------|----------|
| MAC | `<ELFIN_MAC>` | ✅ Certo |
| IP | `<ELFIN_IP>` ⚠️ (**cambiato via DHCP** — vedi nota) | ✅ Verificato 27/06 |
| Porta TCP seriale | `8899` | ✅ Certo |
| Porta web | `80 HTTP` | ✅ Certo |
| Credenziali web | di fabbrica del dispositivo (manuale Elfin) | ✅ Certo |
| Baud rate supportati | `600 … 460800` — **1200 È SUPPORTATO** (modello EE11) | ✅ Verificato (da uart.js) |

> ⚠️ **TRAPPOLA IP/DHCP (27/06):** l'Elfin NON è più a `.103`. Via DHCP il PC (Wi-Fi) ha
> preso il vecchio IP e l'Elfin è migrato. Pingare il vecchio IP "funziona"
> ma è il PC che pinga sé stesso. **Trovare sempre l'Elfin via MAC**, non via IP fisso:
> ```
> arp -a | findstr <ELFIN_MAC>
> ```
> Correzione precedente errata: l'EE11 **supporta 1200 baud** (min reale 600). Il limite
> "2400" del README originale era sbagliato.
| Firmware build | `build23092615012212889` | ✅ Certo |

**Configurazione socket.html (verificata da screenshot):**
- Protocol: `TCP Server`
- Local Port: `8899`
- Route: `Uart` ← fondamentale, conferma che i dati TCP vanno alla seriale RS485
- Name: `netp`
- Buffer Size: 512, Keep Alive: 60s

**Configurazione uart.html attuale (⚠️ INCERTA — vedi sezione 5):**
- Baud Rate: `9600` (impostato durante la sessione)
- Data Bit: `8`
- Stop Bit: `1` oppure `2` ← **DUBBIO: l'ultimo test era a Stop Bit=2, potrebbe non essere stato ripristinato a 1**
- Parity: `None` oppure altro ← **DUBBIO: stessa ragione**
- Protocol (UART): `None` (transparent/pass-through)
- Gap Time: `50 ms`
- Buffer Size: `512`

---

### MPPT AP60C 60A (regolatore di carica solare)
| Parametro | Valore | Certezza |
|-----------|--------|----------|
| Tipo | OEM cinese 60A MPPT | ✅ Certo |
| Brand commerciali noti | AMPINVT, PowMr, Y.Solar | ✅ Certo |
| Indirizzo RS485 nel menu | `001` | ✅ Certo |
| Baud rate originale (di fabbrica) | `1200` | ✅ Certo |
| Baud rate impostato durante sessione | `9600` | ✅ Certo (ma vedi dubbi sotto) |
| Baud rate max supportato | `9600` | ✅ Certo |
| Opzioni RS485 nel menu | Solo `address` e `baud rate`, niente altro | ✅ Certo |
| Protocollo RS485 | **SCONOSCIUTO** | ⚠️ Non determinato |
| Riavviato durante sessione | Sì (power cycle) | ✅ Certo |

---

## 3. Problemi risolti

| # | Problema | Soluzione |
|---|----------|-----------|
| 1 | IP Elfin sconosciuto | Ping sweep subnet LAN → trovato via ARP (`<ELFIN_MAC> → <ELFIN_IP>`) |
| 2 | API web `/cmd` restituisce corpo vuoto | Non risolto completamente, ma irrilevante: i parametri si leggono/cambiano aprendo le pagine HTML nel browser |
| 3 | Connettore RS485 mal collegato | L'utente ha sistemato la connessione fisica durante la sessione |
| 4 | Cavi A/B invertiti | Verificati e corretti (Blu→A, Bianco-Blu→B) |
| 5 | Protocol=Modbus in uart.html | Rimesso a `None` (trasparente) — il mode Modbus richiedeva client TCP, non raw RTU |
| 6 | Elfin non trasmette su RS485? | **Confermato che trasmette**: LED verde (ETH) e arancione (seriale) lampeggiano quando si inviano dati |
| 7 | GND non collegato fisicamente | Non necessario: entrambi i dispositivi condividono lo stesso banco di batterie solari → GND comune attraverso il negativo dell'alimentazione |
| 8 | Baudrate Elfin (115200) ≠ AP60C (1200) | Elfin non supporta 1200; AP60C portato a 9600; Elfin impostato a 9600 |

---

## 4. Cosa è stato testato — Tutto senza risposta

### Software inviato
- **pymodbus 3.13.1** installato: `pip install pymodbus`
- Script raw RTU in Python con CRC16 manuale

### Test Modbus RTU eseguiti (tutti TIMEOUT)
| Slave ID | Function Code | Indirizzi testati |
|----------|--------------|-------------------|
| 0–32 | FC1, FC2, FC3, FC4 | `0x0000` |
| 1 | FC3 | `0x0100, 0x3100, 0x3110, 0x311A, 0x3200, 0x4000, 0x8000, 0x9000, 0xE000` |
| 254, 255 | FC3 | `0x0000` |

### Parametri seriali testati (tutti TIMEOUT)
| Baud | Data | Stop | Parity |
|------|------|------|--------|
| 9600 | 8 | 1 | None (8N1) |
| 9600 | 8 | 1 | Even (8E1) |
| 9600 | 8 | 1 | Odd (8O1) |
| 9600 | 8 | 2 | None (8N2) |

> ⚠️ **1200 baud NON testato**: l'Elfin non lo supporta (minimo 2400).  
> Questo è il baud rate originale del AP60C e potrebbe essere il baud rate nativo del suo protocollo.

### Altri protocolli testati (tutti TIMEOUT/nessuna risposta)
- Modbus ASCII (frame `:01030000000500F7\r\n`)
- MPPSOLAR ASCII: `QPI\r\n`, `QPIGS\r\n`, `QMOD\r\n`, `Q1\r\n`, `?\r\n`
- Ascolto passivo 10+ secondi: **zero byte ricevuti** dal AP60C

---

## 5. Stato attuale — Da fare prima di riprendere

> ⚠️ **AZIONE OBBLIGATORIA prima di qualsiasi test:** ripristinare uart.html a valori noti.

Aprire `http://<ELFIN_IP>/uart.html` (credenziali di fabbrica) e impostare:
- Baud Rate: **9600**
- Data Bit: **8**
- Stop Bit: **1**
- Parity: **None**
- Protocol: **None**
→ Submit

Questo riporta l'Elfin a uno stato certo (8N1), l'ultimo test aveva lasciato Stop Bit=2.

---

## 6. Problemi ancora aperti

### Problema principale: AP60C non risponde a nulla
**Ipotesi in ordine di probabilità:**

1. **⚠️ Alta probabilità — Protocollo non-Modbus:**  
   Il baud rate di fabbrica a 1200 è insolito per Modbus (che quasi sempre usa 9600+). Il menu RS485 con solo "address" e "baud rate" (senza "Modbus enable") suggerisce un protocollo proprietario. Molti MPPT OEM cinesi usano RS485 per collegare display o software proprietari, non Modbus standard.

2. **⚠️ Media probabilità — Baudrate AP60C non applicato:**  
   Il cambio da 1200 a 9600 sul AP60C potrebbe non aver salvato correttamente. Il regolatore è stato riavviato ma non si è potuto verificare se post-riavvio il baudrate fosse effettivamente 9600.

3. **⚠️ Bassa probabilità — 1200 baud hardcoded:**  
   Alcuni controller OEM hanno il baudrate RS485 fisso a 1200 nel firmware, con il menu che mostra il valore ma non lo cambia davvero.

---

## 7. Prossimi passi consigliati

### Opzione A — Verificare il protocollo (più efficace)
1. Procurarsi un adattatore **USB-RS485** (CH340 o FTDI, costo ~5-10€)
2. Collegarlo direttamente al AP60C
3. Aprire un terminale seriale a **1200 baud, 8N1** e osservare cosa arriva dal controller quando si accende o cambiano le condizioni (pannello solare, carico)
4. Questo rivela immediatamente il protocollo (Modbus RTU/ASCII, o byte proprietari)

### Opzione B — Software ufficiale
1. Cercare online: `PowMr PC software`, `Y.Solar solar monitor`, `AMPINVT MPPT software`
2. Connettersi tramite USB-RS485 con il software ufficiale
3. Usare un port monitor (es. **Serial Port Monitor** di Eltima) per intercettare i frame scambiati
4. Analizzare il protocollo e reimplementarlo

### Opzione C — Test a 2400 baud
L'Elfin supporta 2400 come minimo. Si potrebbe:
1. Impostare Elfin a **2400 baud**
2. Impostare AP60C a **2400 baud** (se disponibile nel menu)
3. Testare — se il protocollo è proprietario ma funziona a 2400, potremmo catturare qualcosa

### Opzione D — Identificare il chip/firmware
Cercare sul prodotto fisico o nel manuale: numero di modello esatto del chip di controllo (spesso si vede aprendo il dispositivo o è scritto sull'etichetta interna). Modelli comuni: `SRNE`, `EPsolar`, `MPPSOLAR`. Ognuno ha una register map documentata online.

---

## 8. Tool e script disponibili

Tutti i file sono nella cartella scratchpad della sessione. Per la prossima sessione, ricrea lo script:

```python
# Test base Modbus RTU raw (Protocol=None su Elfin)
import socket, struct

def crc16(data):
    crc = 0xFFFF
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = (crc >> 1) ^ 0xA001 if crc & 1 else crc >> 1
    return crc

def req(slave, fc, addr, count):
    pdu = struct.pack('>BBHH', slave, fc, addr, count)
    return pdu + struct.pack('<H', crc16(pdu))

sock = socket.create_connection(('<ELFIN_IP>', 8899), timeout=5)
sock.settimeout(3.0)
sock.sendall(req(1, 3, 0, 4))  # slave=1, FC3, addr=0, count=4
resp = sock.recv(256)
print(resp.hex())
sock.close()
```

**Dipendenze Python:** `pymodbus==3.13.1` (installato, ma non necessario per raw RTU)  
**Nota API pymodbus 3.x:** il parametro slave si chiama `device_id` (non `slave`)

---

## 9. Riferimenti utili

- Elfin web: `http://<ELFIN_IP>` (credenziali di fabbrica)
- uart.html: `http://<ELFIN_IP>/uart.html`
- socket.html: `http://<ELFIN_IP>/socket.html`
- La pagina web usa SPA JavaScript — i valori non sono nel HTML statico ma caricati via JS.
  **NON serve il browser:** la config si legge/scrive via API HTTP (vedi sezione 10).

---

## 10. SESSIONE 27 giugno 2026 (continuazione) — Scoperte decisive

### 10.1 Protocollo del regolatore IDENTIFICATO ✅
**L'AP60C NON parla Modbus.** È un MPPT brand **AMPINVT** con protocollo **proprietario**.
Questo spiega perché TUTTI i test pymodbus/Modbus della sessione precedente sono andati in timeout.

Protocollo AMPINVT (fonti: `github.com/TripitakaBC/ampinvt_esphome`, forum Home Assistant):
- Seriale: **9600 8N1** (non 1200! il 1200 era solo il default di fabbrica del display)
- Frame richiesta: `[addr] [cmd] 01 00 00 00 00 [checksum]`
- **Checksum = ADD8** = `somma di tutti i byte precedenti & 0xFF` (NON è il CRC16 di Modbus)
- `addr = 0x01` (corrisponde all'address "001" nel menu)
- Comandi: `0xB3`=real-time (serie B/nuova), `0xA3`=real-time (serie A/vecchia),
  `0xB2`=parametri, `0xA1`=dump completo
- Risposta attesa: 37 byte (firmware B) o 93 byte (firmware A), con checksum ADD8
- Frame pronti: `01 B3 01 00 00 00 00 B5` (real-time) / `01 A3 01 00 00 00 00 A5`

### 10.2 API HTTP dell'Elfin SCOPERTA ✅ (niente più browser)
L'Elfin Hi-Flying si configura via `POST http://<ip>/cmd` con body `msg={"CID":<id>,"PL":<pl>}`:
- `GET_CONFIG_REQ = 10003` PL=`["UART"]` → legge config seriale
- `SET_CONFIG_REQ = 10005` PL=`{"UART":{"Baudrate":9600,"Databits":8,"Stopbits":1,"Parity":"NONE"}}`
- `GET_STATE_REQ  = 10001` PL=`["UART"]` → **statistiche TX/RX della linea fisica**
- `DO_RESTART_REQ = 20003`
Il cambio baud/parità si applica **LIVE alla UART fisica, senza riavvio** (verificato).
Script: `elfin_api.py` (client riusabile).

### 10.3 DIAGNOSI DEFINITIVA — il problema NON è lato PC/Elfin ❌➡️🔌
Test eseguiti questa sessione (tutti automatizzati):
- ✅ Config Elfin corretta e ripristinata a 9600 8N1 (l'ultimo test l'aveva lasciata a **Stop=2**)
- ✅ Inviati i comandi AMPINVT corretti (B3/A3/B2/A1) — nessuna risposta
- ✅ **Sweep automatico** di TUTTI i baud `1200/2400/4800/9600/19200` × `8N1/8N2/8E1`
  (riconfigurando l'Elfin via API ad ogni passo, verificato che la UART fisica cambiasse davvero) — **nessuna risposta**
- ✅ Ascolto passivo ad ogni baud — **zero byte**

**Statistiche UART fisiche dell'Elfin (`GET_STATE`) — la prova schiacciante:**
```
"UART": { "Config":"9600,8,1,NONE",
          "SendBytes":816, "SentFrames":102,   <- l'Elfin HA trasmesso su RS485
          "RecvBytes":0,   "RecvFrames":0,      <- il regolatore non ha MAI risposto
          "FailedBytes":0 }                     <- nessun errore di framing
```
**Conclusione:** l'Elfin trasmette correttamente su RS485 (TX path OK, 0 errori), ma il
regolatore restituisce **0 byte** in qualsiasi condizione. Il problema è **fisico / lato
regolatore**, non nella configurazione di rete o seriale (ormai provata corretta ed esaurita).

### 10.3-bis Aggiornamento dopo verifiche fisiche dell'utente
- **Tester A↔B (a riposo): +2V** (rosso su A, nero su B) → bus vivo e polarizzato, ma segno
  opposto allo standard (a riposo dovrebbe essere B>A) → sospetto polarità invertita.
- Utente ha **invertito A/B** sulla morsettiera dell'Elfin → **rilanciato sweep completo
  su entrambe le polarità: RecvBytes ancora 0 su tutto.** → la polarità NON era la causa (o
  non l'unica).
- Utente ha confermato baud regolatore = **9600 salvato anche dopo power-cycle** → ipotesi
  baud eliminata.
- Morsettiera dell'Elfin: ordine `A, +, -, B`; `+/-` è l'alimentazione dell'Elfin dal gruppo
  batterie. *(Correzione del 2026-12-07: qui c'era scritto «morsettiera del regolatore», ma il
  regolatore ha solo una presa RS485 a forma di presa Ethernet; vedi `diagnostica-2026-12.md`.)*

**Stato:** esaurito tutto ciò che è verificabile attraverso l'Elfin. L'Elfin trasmette
(SendBytes sale, 0 errori) ma non riceve nulla in nessuna condizione. Restano solo due
possibilità, entrambe dirimibili SOLO con strumentazione fisica diretta sul regolatore:
(a) il regolatore non trasmette / RS485 guasto o contatto difettoso;
(b) l'RX dell'Elfin non funziona (mai provato in ricezione da sorgente esterna).

### 10.4 PROSSIMI PASSI (in ordine di priorità) — richiedono intervento FISICO
1. **🔌 INVERTIRE A/B** (costo zero, causa #1). Il contatore `SendBytes` che sale NON prova
   la polarità giusta: conta solo ciò che l'Elfin mette sul filo, non ciò che il regolatore
   riceve. Con A/B invertiti il regolatore vede spazzatura e tace. **Scambiare i due fili e
   rilanciare `python ampinvt_sweep.py`.**
2. **Verificare sul regolatore:** address davvero = 001 e che il baud impostato sia stato
   salvato (rientrare nel menu dopo il power-cycle e ricontrollare).
3. **Adattatore USB-RS485 (~5€)** collegato direttamente all'AP60C: confermare se il
   regolatore trasmette qualcosa e con quale polarità, bypassando l'Elfin.
4. Controllare il **pinout fisico** del connettore RS485 del regolatore (quale pin è A, quale B).

### 10.5 Script disponibili (cartella progetto)
- `elfin_api.py` — client API Elfin (leggi/scrivi config, statistiche)
- `ampinvt_test.py` — invio comandi AMPINVT singoli + decodifica risposta
- `ampinvt_sweep.py` — sweep automatico baud/parità con riconfig Elfin via API
