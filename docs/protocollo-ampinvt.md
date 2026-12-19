# Protocollo AMPINVT del regolatore AP60C: cosa si può leggere e comandare

Base per l'app di monitoraggio e controllo. Fonte: «NEW MPPT communication protocol V1.0» (Foshan Jinguangyuan,
2018; PDF cinese con traduzione inglese in `github.com/TripitakaBC/ampinvt_esphome` e `github.com/syssi/esphome-ampinvt/docs`).
Il documento descrive i comandi `0xA*`; questo regolatore risponde anche ai `0xB*`, con gli stessi campi.
Le prove sono del 2026-12-08, fatte dal server attraverso l'Elfin (TCP client su 2502).

## Trasporto
- 9600 8N1, indirizzo 1. Ogni richiesta è di 8 byte: `[indirizzo][comando][codice di controllo][d1][d2][d3][d4][checksum]`.
- Checksum = somma di tutti i byte precedenti & 0xFF. Valori su 2 o 4 byte in big-endian.
- L'Elfin apre **una sola** connessione, oggi tenuta da `mppt-collector`. Letture e comandi dell'app devono passare dal
  collector (oggi non ha un'interfaccia per farlo); un secondo programma in ascolto su 2502 deve fermarlo prima.

## Comandi

| Comando | Cosa fa | Risposta | Provato |
|---|---|---|---|
| `B1` (codice 01) | dump completo: stato, parametri e misure | 93 B | sì, letto |
| `B2` (01) | solo i parametri impostati | 64 B | sì, letto |
| `B3` (01) | solo i dati in tempo reale | 37 B | sì, in uso nel collector |
| `A1`, `A2`, `A3` (01) | versioni ridotte (serie A) | 45, 26, 21 B | sì, letti (inutili: B1/B2/B3 danno di più) |
| `C0` + azione | comando immediato (tabella sotto) | eco della richiesta | sì, solo `06` (retroilluminazione) |
| `D0` + codice parametro | scrive un parametro (tabella sotto) | eco se accettato, `EE` se rifiutato | no |
| `DF` | imposta l'orologio secondo il PDF: anno, mese, giorno, ora, minuto in BCD. **Rifiutato da questo regolatore** (2026-12-09: `01 DF 26 12 09 14 09 3E` → `01 EE 02 DF 26 00 00 F6`) | `EE 02` | no |
| `DE` (indirizzo 0) | cambia la velocità seriale di tutti i dispositivi | nessuna | no, **da non usare** |

Rifiuto (`EE`, 8 B): byte 2 = errore (`01` stato attuale non lo consente, `02` parametro sconosciuto, `03` valore fuori
limite), byte 3-4 = comando e codice rifiutati.

### Comandi immediati `C0`
`01` consente la carica · `02` blocca la carica · `03` accende l'uscita DC (carico) · `04` spegne l'uscita DC ·
`05` silenzia il cicalino (ritorna con un nuovo guasto) · `06` accende la retroilluminazione (si spegne dopo 1 min).
`03`/`04` agiscono solo con la modalità uscita «controllo remoto» (parametro `0x0C` = 4; ipotesi del documento, non provato).

### Parametri scrivibili `D0`
Dati in d1-d4: 1 byte in d4, 2 byte in d3-d4, 4 byte in d1-d4.

| Codice | Parametro | Formato |
|---|---|---|
| `09` | tipo batteria | 0 AGM/senza manutenzione, 1 gel, 2 acido libero, 3 litio |
| `0A` | tensione nominale | 0 automatica, 1 = 12 V, 2 = 24 V… |
| `0C` | modalità uscita DC | 0 spenta, 1 automatica, 2 a orario, 3 crepuscolare, 4 remota |
| `11` | codice modello | non toccare |
| `12` | fasce orarie attive | bit0 fascia 1, bit1 fascia 2 |
| `21` | tensione di carica (equalizzazione) | /100 V; ignorata con litio o riconoscimento automatico |
| `22` | tensione di mantenimento (float) | /100 V |
| `23` | stacco per batteria scarica | /100 V |
| `25` | corrente massima di carica | /100 A, non oltre il limite hardware |
| `26` | riaggancio dopo batteria scarica | /100 V |
| `27` / `28` | protezione da sovratensione / rientro | /100 V |
| `29` / `2A` | soglia crepuscolare di accensione / spegnimento | V interi sul pannello, max 999 |
| `2B` / `2C` | ritardo di accensione / spegnimento | secondi, max 999 |
| `2D`…`30` | fascia 1 on/off, fascia 2 on/off | 4 cifre hh mm, una per byte |

## Mappa di `B3` (37 B, tempo reale)
Byte 3 allarmi: bit0 errore di riconoscimento batteria, bit1 batteria scarica (stacco), bit2 ventola guasta,
bit3 sovratemperatura, bit4 corto o sovracorrente sull'uscita DC, bit5-6 sensori interni guasti, bit7 sensore esterno guasto.
Byte 4 carica: bit0 in carica, bit1 equalizzazione, bit2 MPPT, bit3 float, bit4 limite di corrente, bit5 riduzione
per temperatura, bit6 carica bloccata da remoto, bit7 sovratensione del pannello.
Byte 5 uscite: bit0 relè di carica, bit1 **uscita DC (carico) accesa**, bit2 ventola, bit4 protezione da sovraccarica,
bit5 protezione da sovratensione. Il valore `02` letto finora = carico acceso (confermato dalla spia DC LOAD).
Byte 6-7 tensione pannello /10 V · 8-9 batteria /100 V · 10-11 corrente /100 A · 12-13 temperatura interna s16 /10 °C ·
16-17 temperatura batteria s16 /10 °C · 20-23 energia del giorno Wh · 24-27 energia totale Wh.

`B1` contiene gli stessi dati con altri offset (stato 3-5, parametri 8-29 e 52-83, misure 30-51): mappa completa nella
tabella `0xA1` del PDF, che corrisponde byte per byte alla risposta `B1` di questo regolatore.

## Impostazioni attuali (lette con `B2` il 2026-12-08)
Batteria gel, 1 elemento (sistema 12 V nominale), tensione impostata a mano · uscita DC in automatico (sempre accesa
se c'è tensione) · indirizzo 1, 9600 · carica 14,50 V · float 13,80 V · stacco 10,50 V · riaggancio 12,00 V ·
sovratensione 16,00 V, rientro 14,50 V · corrente massima 60 A (limite hardware 60 A) · crepuscolare on 12 V / off 14 V,
ritardi 1 s · fasce orarie disattivate (memorizzate 18:00-01:00 e 05:00-08:30) · codice modello 1.

## Cose da chiarire
- **Orologio**: l'energia del giorno si è azzerata alle 16:16 (ora italiana) con il sole ancora presente. Probabilmente
  l'orologio interno è indietro o avanti di ore; non esiste un comando per leggerlo, solo `DF` per impostarlo.
- Il ritardo di spegnimento vale 1 s in `B2` e 2 s in `B1`.
- `C0 03/04` e le scritture `D0` non sono provati: la prima scrittura va fatta di persona o con un valore innocuo,
  rileggendo `B2` dopo.

## Frame grezzi del 2026-12-08 17:08 (sera, pannello a ~2,5 V)
```
B3: 01 b3 01 00 00 02 00 19 04 f5 00 00 00 7b 00 00 00 48 00 00 00 00 00 01 00 01 8d fe 00 00 00 00 00 00 00 00 19
B2: 01 b2 01 01 01 01 01 01 04 04 b0 05 aa 05 64 04 1a 17 70 17 70 17 70 01 00 04 b0 06 40 05 aa 00 0c 00 0e 00 01 00 01 01 08 00 00 00 01 00 00 00 05 00 00 00 08 03 00 00 00 00 00 00 00 00 00 1c
B1: 01 b1 01 00 00 02 00 01 01 01 01 01 01 04 00 00 04 b0 05 aa 05 64 04 1a 17 70 17 70 17 70 00 18 04 f6 00 00 00 7b 00 00 00 48 00 00 00 00 00 01 00 01 8d fe 01 00 04 b0 06 40 05 aa 00 0c 00 0e 00 01 00 02 01 08 00 00 00 01 00 00 00 05 00 00 00 08 03 00 00 00 00 00 00 00 00 00 81
C0 06: 01 c0 06 00 00 00 00 c7 -> 01 c0 06 00 00 00 00 c7
```

## Fonte delle scritture
Letti il 2026-12-08: `NEW MPPT communication protocol V1.0.pdf` (14 pagine, **testo estraibile, non scansione**; nonostante
il nome è in inglese, con interruzioni di tabella) e `Translated_communication protocol V1.0_English.pdf` (8 pagine, testo,
traduzione automatica di Google) dal repo `syssi/esphome-ampinvt/docs`, più le issue #25 e #28 dello stesso repo (nessun
commento). **Il PDF descrive solo i comandi serie A (`A1`/`A2`/`A3`, `C0`, `D0`, `DE`, `DF`, `EE`); i `B*` non vi compaiono.**
La traduzione inglese contiene solo la lettura `B3`/`B2` in forma di tabella Modbus: nessuna scrittura.

| Comando | Fonte nel PDF cinese | Frame |
|---|---|---|
| `A1`/`A2`/`A3` | pag. 1-2 (93 B), 5-8 (64 B), 8-10 (37 B) | richiesta 8 B `[ind][A*][01][0][0][0][0][chk]` |
| `C0` controlli | pag. 10-11, §D | 8 B, byte 2 = azione `01`-`06` (tabella sopra), byte 3-6 = 0; risposta = eco identico |
| `D0` parametri | pag. 11-12, §E | 8 B `[ind][D0][codice][d1][d2][d3][d4][chk]`; risposta corretta = eco identico dei dati ricevuti |
| `EE` errore | pag. 12-13 | 8 B `[ind][EE][motivo][comando][codice][0][0][chk]`; motivo `01` stato attuale non consente l'operazione, `02` codice parametro non riconosciuto, `03` dato fuori limite (overflow) |
| `DF` orologio | pag. 13-14, §F | 8 B `[ind][DF][anno][mese][giorno][ora][minuto][chk]`; indirizzo 0 = tutti i regolatori del bus, **nessuna risposta**; indirizzo 1-F0 = eco |
| `DE` baud | pag. 13, §E (il secondo «E») | 8 B `[00][DE][42][codice][0][0][0][chk]`, codice 1=1200 2=2400 3=4800 4=9600; nessuna risposta |

- Checksum di tutti: somma dei byte 0-6 & 0xFF (PDF pag. 1). Valori a più byte big-endian. Il master interroga al massimo
  una volta al secondo e lascia ≥3,5 caratteri di silenzio fra i frame.
- `D0`: 1 byte valido in d4, 2 byte in d3-d4, 4 byte in d1-d4. Le tensioni a 2 decimali (`21`…`28`) sono centesimi di volt,
  `25` centesimi di ampere. `29`/`2A`/`2B`/`2C`: interi, max 999. `2D`…`30`: d1 = decine di ora, d2 = unità di ora,
  d3 = decine di minuto, d4 = unità di minuto. Il PDF dice che senza pannello di visualizzazione le fasce orarie sono
  «invalide» (ignorate) e che `21` è ignorato con litio o riconoscimento automatico.
- Anno di `DF`: «0x12 = 2018», cioè cifre decimali una per nibble (BCD). Dal vivo (2026-12-09, mpptd, be-70) il frame
  `01 DF 26 12 09 14 09 3E` è rifiutato con `01 EE 02 DF 26 00 00 F6`: l'`EE` riporta `DF` e il byte dell'anno come se fosse
  un codice di parametro (forma di `D0`), quindi `DF` su questo regolatore non è l'orologio del PDF o ha un altro formato.
  Non ritentato: un'altra forma è da decidere a documento, non per prove.
  Ricerca del 2026-12-09 (syssi/esphome-ampinvt: codice, issue #25 e #28, `docs/pdus/traffic*.txt`; TripitakaBC/ampinvt_esphome;
  PDF tradotto; ricerche web): **nessuna fonte dà il formato per la serie B**. Solo l'issue #28 nomina `0xDF` «Set RTC clock»,
  senza frame né traffico catturato; i `DF` nei log di syssi sono checksum di `B3`. Decisione del proprietario: l'orologio
  si imposta dal tastierino alla visita (be-74), niente altre prove di `DF` dal vivo.

**Risolto dal vivo**
- **Scrittura dei parametri con `D0`** (2026-12-09, mpptd, be-71): `2B` riscritto 1 → 1 → 2 → 1 s, a ogni passo eco
  identica al frame (`01 D0 2B 00 00 00 01 FD`) e rilettura `B2` col valore scritto. `DB` non serve; il dubbio qui sotto è chiuso.
- `C0 06` (retroilluminazione) e `C0 05` (silenzia il cicalino) dal piano dell'API: eco identica (be-70).

**Incerto o di seconda mano**
- **`D0` o `DB`: non risolto dalle fonti** (chiuso dal vivo, vedi sopra). Il PDF (A-series) dice `D0`. L'issue #28 di syssi (scritta da un utente, senza
  prove di traffico) elenca `C0`, `DB`, `DE`, `DF` come comandi di scrittura «del protocollo» e dice che `DB` con
  codice `0x25` imposta la corrente massima di carica; l'issue #25 dice che il regolatore risponde a `DB` con l'eco del
  frame. Ipotesi coerente: la serie B cambia solo il primo byte dei comandi di lettura e di scrittura dei parametri
  (`A1`-`A3` → `B1`-`B3`, `D0` → `DB`), mentre `C0`, `DE`, `DF` restano (`C0 06` provato su questo regolatore).
  Questa è un'ipotesi: nessuno dei due è stato provato qui. La prima scrittura va tentata con `DB` e, se risponde `EE`
  con codice `02`, o resta muta, con `D0`, con un valore uguale a quello attuale (rilettura con `B2`).
- Le issue #25 e #28 sono seconda mano; il PDF è prima mano ma non riguarda la serie B. Dove la tabella dice una cosa e
  questo regolatore un'altra vince il regolatore (`B3`, `B2`, `B1` sono stati letti, il resto no).
- Le dimensioni dei PDF per `A2` (64 B) e `A3` (37 B) coincidono con `B2`/`B3`; la tabella sopra («45, 26, 21 B») riporta
  invece misure diverse: da riverificare quando si rileggono le `A*`.
- `0C` = 4 (controllo remoto) compare solo nei parametri `D0` del PDF; l'elenco di `B1`/`A2` del PDF arriva a 3
  («Output when there is electricity» e fasce), quindi il valore 4 è dichiarato in una tabella e non nell'altra.
- Il PDF non dice se i valori scritti persistono dopo un riavvio, né limiti di scritture per EEPROM.

## Mappa di `B2`
64 B: `[ind][B2][01]` + 59 byte di parametri (offset 3-62) + checksum (63, somma dei byte 0-62 & 0xFF). Tabella dal PDF
(`A2`, pag. 6-8) confrontata byte per byte con il frame del 2026-12-08 17:08 riportato sotto («Frame grezzi»), usato anche in
`handoff/backend/MAPPA.md` §Protocollo (le due copie coincidono, checksum `1c` verificato). Le 2 colonne di destra sono
valori letti da questo regolatore.

| Offset | Campo | Unità / codifica | Frame | Valore |
|---|---|---|---|---|
| 3 | tipo batteria | 0 senza manutenzione, 1 gel, 2 liquida, 3 litio | `01` | gel |
| 4 | riconoscimento | 0 automatico, 1 manuale | `01` | manuale |
| 5 | numero batterie | 1-8 | `01` | 1 |
| 6 | modalità uscita DC | 0 spenta, 1 automatica, 2 a orario, 3 crepuscolare (4 remota solo in `D0`) | `01` | automatica |
| 7 | indirizzo | 1-0xF0 | `01` | 1 |
| 8 | baud | 1=1200 2=2400 3=4800 4=9600 | `04` | 9600 |
| 9-10 | tensione nominale | /100 V | `04b0` | 12,00 V |
| 11-12 | tensione di carica (equalizzazione) | /100 V | `05aa` | 14,50 V |
| 13-14 | tensione di mantenimento (float) | /100 V | `0564` | 13,80 V |
| 15-16 | stacco per batteria scarica | /100 V | `041a` | 10,50 V |
| 17-18 | corrente massima hardware | /100 A, non scrivibile | `1770` | 60,00 A |
| 19-20 | corrente massima di carica | /100 A, ≤ hardware | `1770` | 60,00 A |
| 21-22 | corrente di carica in funzione | /100 A, non scrivibile | `1770` | 60,00 A |
| 23 | codice modello | scrivibile con `D0 11`; non toccare | `01` | 1 |
| 24 | flag fasce orarie | bit0 fascia 1, bit1 fascia 2 | `00` | disattivate |
| 25-26 | riaggancio dopo stacco | /100 V | `04b0` | 12,00 V |
| 27-28 | sovratensione batteria | /100 V | `0640` | 16,00 V |
| 29-30 | rientro da sovratensione | /100 V | `05aa` | 14,50 V |
| 31-32 | crepuscolare: accensione | V interi del pannello | `000c` | 12 V |
| 33-34 | crepuscolare: spegnimento | V interi | `000e` | 14 V |
| 35-36 | ritardo di accensione | secondi, max 999 | `0001` | 1 s |
| 37-38 | ritardo di spegnimento | secondi, max 999 | `0001` | 1 s |
| 39-42 | fascia 1 accensione | una cifra per byte: ora decine, ora unità, minuti decine, minuti unità | `01 08 00 00` | 18:00 |
| 43-46 | fascia 1 spegnimento | idem | `00 01 00 00` | 01:00 |
| 47-50 | fascia 2 accensione | idem | `00 05 00 00` | 05:00 |
| 51-54 | fascia 2 spegnimento | idem | `00 08 03 00` | 08:30 |
| 55-62 | riservati | sempre 0 | tutti `00` | – |
| 63 | checksum | somma byte 0-62 & 0xFF | `1c` | ok |

Differenze fra PDF e regolatore: nessuna sui valori; il PDF dice che le fasce sono invalide senza pannello e che il
codice del parametro 0x0C arriva a 4, mentre la tabella di `A2` si ferma a 3. Il ritardo di spegnimento vale 1 s in `B2` e 2 s in `B1` (già annotato sopra, causa ignota).
`B1` ha la stessa mappa con offset spostati (stato 3-5, parametri 8-29 e 52-83, misure 30-51): il PDF la dà per `A1` a pag. 1-5.
