# Comandi

Tutti dalla cartella `src/`; gli script non hanno argomenti (Python 3, solo libreria standard; `pymodbus` serve solo per i test Modbus, che non servono più).

```bash
# 1. Trovare l'Elfin tramite il suo MAC (l'IP cambia con il DHCP)
arp -a | findstr <ELFIN_MAC>                 # Windows

# 2. Riportare l'Elfin a uno stato noto (pagina web http://<ip>/uart.html, credenziali di fabbrica):
#    Baud 9600, Data 8, Stop 1, Parity None, Protocol None -> Submit

# 3. Frame AMPINVT di lettura in tempo reale (serie B / AP60C): 01 B3 01 00 00 00 00 B5 verso ELFIN_IP:8899
# l'IP è la costante ELFIN_IP in elfin_api.py (env ELFIN_IP) e ampinvt_test.py: aggiornarla
python ampinvt_test.py

# 4. Prova di tutte le combinazioni seriali (riconfigura l'Elfin via API, ascolto passivo incluso)
python ampinvt_sweep.py
```

Per procedere senza l'Elfin: USB-RS485 diretto al regolatore a 1200 baud 8N1, ascolto passivo (vedi `docs/diagnostica-2026-06.md` §7).
