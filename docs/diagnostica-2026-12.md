# Diagnostica 2026-12-07: adattatore USB-RS485 diretto sul regolatore

Prova chiesta da `diagnostica-2026-06.md` §10.4 punto 3: togliere l'Elfin dal percorso. Eseguita da remoto
su un portatile di campo, con l'Elfin scollegato e il cavo del regolatore sull'adattatore.

## Montaggio
- Adattatore USB-RS485 con chip **CH340** (`USB\VID_1A86&PID_7523`), morsetti A e B, **una sola spia rossa = TX** (provato:
  lampeggia solo mentre il PC trasmette). Driver WCH `3.9.2024.9` dal Microsoft Update Catalog (firmato Microsoft,
  `oem24.inf`) → **COM3**. Windows Update non lo installa da una sessione SSH (`E_ACCESSDENIED`).
- **Cablaggio (chiarito dal proprietario il 2026-12-07):** il regolatore ha una sola **presa RS485** a forma di presa Ethernet
  (etichetta «RS485»), nessuna morsettiera. Ci entra un **cavo di rete** con la spina da una parte; l'altra estremità è tagliata e
  sbucciata e va alla **morsettiera dell'Elfin** (`A, +, -, B`; `+`/`-` = alimentazione dell'Elfin dal gruppo batterie). Oggi la stessa
  estremità è andata alla morsettiera dell'adattatore USB con **solo A e B** (fili blu e bianco-blu); `+`/`-` (batterie) non collegati,
  nessun GND fra regolatore e adattatore. Gli altri 6 fili del cavo non sono usati.
  Con un cavo standard T568A/B, blu = pin 4 e bianco-blu = pin 5 della presa (da confermare con la misura).
- Display del regolatore (`foto-display-comunicazione-2026-12-07.jpg`): *Communication Setting*, **Baud Rate 9600bps, Address 001**
  (il campo baud era evidenziato con la tendina: non verificato se fosse in modifica o solo selezionato).

## Cronologia delle prove (ora locale)
1. ~17:10 driver assente (codice 28). Windows Update trova `wch.cn - Ports - 3.9.2024.9` ma da SSH download/installazione → `E_ACCESSDENIED`;
   attività pianificata SYSTEM: la prima non scrive nulla, la seconda (`schtasks`) resta «In coda» perché il PC è a batteria. Installato
   con il CAB del catalogo (ID catalogo `537d53e2-68c8-4c60-a39e-2e17eccf2a0f`, Windows 10) + `pnputil /add-driver /install` → COM3.
2. Cablaggio 1 sull'adattatore: **blu → B, bianco-blu → A**. Sweep completo + `usb_probe.ps1`: 0 byte.
3. Cablaggio 2: **blu → A, bianco-blu → B**. Prima ripetizione non valida: il proprietario ha poi detto che **il cavo era scollegato**.
   Ricollegato e ripetuto tutto: 0 byte. Questo è l'ultimo cablaggio lasciato (blu → A, bianco-blu → B).
4. 17:39 ascolto puro 60 s a 9600: 0 byte, 0 errori. 17:41-17:43 prova a fasi (45 s ascolto, 45 s un `B3` ogni 0,5 s): 0 byte in
   entrambe; il proprietario ha visto la spia rossa lampeggiare **solo nella seconda fase** → è la TX, il regolatore non trasmette nulla.

## Rete vista dal portatile al sito
Wi-Fi del sito, portatile `<PC_IP>/24`, gateway `<GATEWAY_IP>`. L'Elfin (`<ELFIN_MAC>`) non c'era: era scollegato dalla rete per la prova.
Ethernet del portatile su un'altra rete.

## Esito: 0 byte in ogni prova, su entrambe le polarità
`src/usb_probe.ps1` (AMPINVT `B3`/`A3` agli indirizzi 0/1/2/255, Modbus RTU FC3/FC4 agli indirizzi 1/255, a 9600 e 1200) e uno sweep
9600/1200/2400/4800/19200 × N/E con ascolto passivo: **0 byte ricevuti, 0 errori seriali**, sia con blu→B/bianco-blu→A sia invertiti.
`src/usb_listen.ps1` 60 s a 9600 senza trasmettere: 0 byte.

**Conclusione:** stesso sintomo con un convertitore diverso → **l'Elfin non è la causa**. Il PC trasmette (spia TX), il regolatore
non risponde: il problema è sulla presa del regolatore o sui pin usati.

## Ipotesi aperte, in ordine
1. **Pin sbagliati.** Il pinout della presa RS485 AMPINVT non è pubblicato. Su regolatori simili: EPEVER 3/4 = B, 5/6 = A, 7/8 = GND, 1/2 =
   alimentazione; un MPPT economico (forum Arduino) 3 = B, 5 = A, 7 = GND. Con i fili blu/bianco-blu (4/5) si potrebbe prendere un solo filo del bus.
2. **GND assente.** Il portatile a batteria è flottante rispetto al regolatore: collegare il GND dell'adattatore (se c'è) al filo del cavo che risulta GND.
3. La presa serve un accessorio AMPINVT (display remoto o modulo Wi-Fi) e il regolatore risponde solo a quello, o la porta è guasta.

## Misura del 2026-12-08: nessun filo ha tensione verso il negativo
Spina nella presa RS485 del regolatore (acceso), estremità sbucciata libera. Batteria rosso-nero: 12 V (tester a posto). Nero sul
negativo della batteria, rosso su ciascuno degli 8 fili: **tutti sotto 0,1 V**. Quindi niente alimentazione in uscita sulla presa, e A/B
non polarizzati verso il negativo. Le +2 V A↔B di giugno erano misurate con l'Elfin acceso e collegato: venivano probabilmente
dalla polarizzazione dell'Elfin, non provano che la porta del regolatore sia attiva.
Spiegazioni possibili: (a) porta RS485 **isolata** dalla batteria (tensioni solo fra filo e filo); (b) porta spenta, passiva o guasta;
(c) cavo che non arriva (spina non a fondo, fili interrotti).

### Misure fra coppie del 2026-12-08 (regolatore acceso)
| Coppia | Volt fra i due fili | Ohm fra i due fili | Lettura |
|---|---|---|---|
| blu / bianco-blu | 0 V | 200 kΩ | nessun segnale: **non è la coppia dati** (usata a giugno e il 2026-12-07) |
| arancio / bianco-arancio | **0,6 V** | 0,7 MΩ | polarizzazione a riposo di una linea RS485: **coppia A/B (molto probabile)** |
| verde / bianco-verde | 0 V | 300 kΩ | nessun segnale |
| marrone / bianco-marrone | **5 V** | «0 Ω» (non valida: ohm misurati su un punto sotto tensione) | **alimentazione isolata della porta: GND e +5 V** |
Con tutti i fili a meno di 0,1 V verso il negativo della batteria → **porta isolata**: la massa di riferimento è uno dei marroni, non la batteria.
Causa probabile di tutti gli zero byte (giugno ed Elfin compresi): **coppia sbagliata** (blu invece di arancio).

### Pinout misurato del cavo (2026-12-08)
Nero sul marrone, rosso sul bianco-marrone: **+5 V** → **marrone = GND** della porta, **bianco-marrone = +5 V**. Verso il marrone:
**bianco-arancio 2,3-2,4 V**, **arancio 1,8 V** (differenza ~0,55 V, coerente con lo 0,6 V fra la coppia).
Cablaggio da provare: **bianco-arancio → A, arancio → B, marrone → GND** dell'adattatore (se ha il morsetto), bianco-marrone libero.
Convenzione: a riposo A > B; alcuni costruttori invertono i nomi, quindi se non risponde si scambiano A e B.

Osservazione aggiuntiva: **verde verso il marrone = 1 V** (fra verde e bianco-verde 0 V). Se anche il bianco-verde è ~1 V, la coppia
verde può essere una **seconda linea RS485 non polarizzata** (ricevitore senza resistenze di polarizzazione: i due fili restano allo stesso livello).
Poi misurato **bianco-verde verso il marrone = 0 V**: incoerente con verde 1 V e 0 V fra verde e bianco-verde, a meno che il
bianco-verde sia **scollegato** (filo flottante: segue il puntale). Il verde da solo a 1 V sembra un segnale singolo, non la metà di una coppia.
**Candidata principale: arancio**; verde ultima scelta. Ordine di prova: (1) bianco-arancio A / arancio B; (2) invertiti; (3) verde con bianco-verde e con blu, in entrambe le polarità. GND marrone sempre, bianco-marrone mai. Da misurare ancora verso il marrone: blu, bianco-blu.

### Prossime misure e prova (sul posto) — punti 1 e 2 fatti, vedi sopra
1. Quale marrone è GND: nero sul bianco-marrone, rosso sul marrone. +5 V → bianco-marrone = GND; −5 V → marrone = GND.
2. Rispetto a quel GND, volt su arancio e su bianco-arancio (ci si aspetta ~2-3 V ciascuno, con 0,6 V fra loro). Il filo più alto a
   riposo è di norma **A**, l'altro **B**.
3. Cablaggio: arancio/bianco-arancio su A/B dell'adattatore, GND (marrone giusto) sul morsetto GND dell'adattatore se c'è. **Il filo
   +5 V non va collegato a niente.** Poi `usb_probe.ps1`; se 0 byte, invertire A/B e ripetere.
4. Con una risposta: Elfin con la stessa coppia (+/− della morsettiera restano l'alimentazione dell'Elfin dalle batterie).

### Misure successive (generiche, superate dalla tabella sopra)
1. **Ohm verso il negativo** (sicuro: nessun filo ha tensione): nero sul negativo della batteria, rosso su ogni filo. Circa 0 Ω = filo di
   massa (porta non isolata); OL su tutti = nessuna massa in comune (porta isolata o fili scollegati).
2. **Ohm fra coppie di fili**: 120 Ω (terminazione) o 10-100 kΩ (ingresso di un ricetrasmettitore) fra due fili = coppia A/B; un valore
   basso fra un filo e un altro = coppia di massa o alimentazione. Partire dalle coppie dei colori (blu/bianco-blu, arancio/bianco-arancio,
   verde/bianco-verde, marrone/bianco-marrone) e da blu verso gli altri.
3. **Volt fra coppie di fili** (regolatore acceso): cercare 0,2-5 V fra due fili (porta isolata ma alimentata).
4. **Cavo**: spina inserita fino allo scatto; continuità da ogni contatto della spina al filo sbucciato (tester in continuità con la
   spina staccata, o un tester per cavi di rete). Annotare quale colore va a quale contatto (1-8).
Esito atteso: tutto OL e 0 V con un cavo integro → la presa non ha un ricetrasmettitore attivo (accessorio dedicato, guasto o protocollo
che parte solo da un modulo AMPINVT): servono il manuale o il venditore, o la seriale interna.

## Esito del 2026-12-08: il regolatore risponde
Cablaggio sull'adattatore CH340: **bianco-arancio → A, arancio → B, marrone → GND**, bianco-marrone (+5 V) libero, Elfin scollegato.
Prima prova (`usb_probe.ps1`, 9600 8N1, indirizzo 1): risposta **solo** ai comandi AMPINVT all'indirizzo 1, checksum (somma & 0xFF) giusto.
Muti: indirizzi 0, 2, 0xFF, Modbus RTU, 1200 baud. **Protocollo AMPINVT confermato, polarità giusta al primo colpo.**

- `01 B3 01 00 00 00 00 B5` → 37 byte: `01 B3 01 00 0D 02 00 FD 05 2C 00 BA 00 B5 00 00 00 58 00 00 00 00 01 7A 00 01 8D ED 00 00 00 00 00 00 00 00 AF`
- `01 A3 01 00 00 00 00 A5` → 21 byte, stessi campi fino al byte 19 (niente energia): `01 A3 01 00 0D 02 00 FD 05 2C 00 BA 00 B5 00 00 00 58 00 00 A9`

Mappa del frame 0xB3 (dal progetto ESPHome `Ge0Lin/ampinvt_esphome`, `ampinvt.h`; valori big-endian) e lettura delle 15:22:

| Byte | Campo | Scala | Letto |
|---|---|---|---|
| 3 | anomalie (bit0 riconoscimento batteria, bit1 scarica profonda, bit2 ventola, bit3 sovratemperatura, bit4 corto/sovracorrente uscita, bit5-7 sensori temperatura) | bit | `00` nessuna |
| 4 | carica (bit0 in carica, bit1 equalizzazione, bit2 MPPT, bit3 float, bit4 limite corrente, bit5 derating, bit6 carica vietata da remoto, bit7 sovratensione PV) | bit | `0D` in carica, MPPT, float |
| 5 | relè (bit0 uscita carica aperta, bit1 uscita carico aperta, bit2 relè ventola aperto, bit4 protezione sovraccarica, bit5 sovratensione) | bit | `02` uscita carico aperta |
| 6-7 | tensione PV | /10 V | 25,5 V |
| 8-9 | tensione batteria | /100 V | 13,24 V |
| 10-11 | corrente di carica | /100 A | 1,92 A |
| 12-13 | temperatura interna (con segno) | /10 °C | 18,0 °C |
| 16-17 | temperatura batteria (con segno) | /10 °C | 8,8 °C |
| 20-23 | energia di oggi | Wh (unità da confermare) | 379 |
| 24-27 | energia totale | /1000 kWh (unità da confermare) | 101,87 |
| 14-15, 18-19, 28-35 | non documentati | | tutti 0 |

Tre letture a 6 s di distanza (`usb_read.ps1 -Count 3`): 13,24 → 13,26 V, 1,92 → 1,94 A, valori stabili. **Non ancora confrontati con il
display del regolatore**: le scale vengono da un altro modello (AP-80A) e vanno verificate leggendo tensione batteria e corrente sul display.

## Conferme dal display (2026-12-08)
Il proprietario ha confrontato le letture con il display: scale giuste. Display alle ~16:00: PV 24,9 V, 0,68 A, batteria 12,87 V,
«Daily 0,393 kWh», «Total 101,884 kWh» → il campo 20-23 è in **Wh**, il 24-27 in **Wh/1000 = kWh**. La spia **DC LOAD è accesa**
mentre il byte 5 vale `02`: il bit 1 «uscita carico aperta» della mappa ESPHome va letto al contrario (o significa altro) su questo modello.

## Elfin collegato al server (2026-12-08)
- **Alimentazione**: l'Elfin era spento perché nella scatola fusibili Kohree «12 Vdc» il suo posto (colonna destra, seconda riga, sotto
  ROUTER) era **senza fusibile**: la spia rossa del posto era accesa e lasciava passare solo pochi mA (10-11 V a vuoto, 4,3 V col carico).
  Messo un fusibile da 3 A: Elfin acceso. Morsettiera dell'Elfin (etichetta `A + − B`): bianco-arancio A, rosso +, nero −, arancio B;
  marrone **non collegato** (funziona senza GND). Rete: switch → router (DHCP `<ELFIN_IP>`).
- **Prova via Elfin** (TCP server 8899 dal portatile): 37 byte validi, batteria 12,80 V.
- **Configurazione** (API `POST /cmd`, `msg={"CID":…,"PL":…}`; sezioni `SYS`, `UART`, `SOCK`; il socket si chiama `netp`): `SOCK` →
  `Protocol TCP-CLIENT`, `Server <SERVER_HOST>`, `ServerPort 2502`, `ConnectMode Always`, `HeartBeatEn 0`,
  `RegistMode Link` + `RegistCode` (segreto fuori dal repo). UART già 9600 8N1, `UartProto NONE`.
  Credenziali web cambiate (fuori dal repo): `elfin_api.py` legge `ELFIN_USER`/`ELFIN_PASS` dall'ambiente.
  Firmware build `23092615012212889`, hostname `Eport-EE11C`. Il socket supporta anche `Security TLS/AES/DES3` (non usato).
- **Esito**: l'Elfin si collega da sé a `mppt-collector` (IP di uscita del 4G `95.74.73.118`), prime letture in `history.jsonl`.
  Si ricollega in 17 s dopo un riavvio dell'Elfin e in 3 s dopo un riavvio del servizio. Il portatile non è più nel percorso dei dati.

## Prossimi passi
1. Soglia della batteria → avviso (ntfy/Telegram) e integrazione con Hestia/Iris.
2. Valutare `Security TLS` del socket dell'Elfin al posto del TCP in chiaro.
