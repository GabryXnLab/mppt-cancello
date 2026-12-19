"""Prova a mano: ferma prima mppt-collector, attende l'Elfin su 2502 e invia un comando AMPINVT.
Uso: MPPT_REGISTER=... python3 src/probe.py B1 01   (comando e codice di controllo in esadecimale)
"""
import asyncio, os, sys
REG = os.environ["MPPT_REGISTER"].encode()
CMDS = [int(sys.argv[1], 16)]
CTL = int(sys.argv[2], 16)
def frame(cmd, ctl=None, d=(0,0,0,0)):
    ctl = CTL if ctl is None else ctl
    b = bytes([1, cmd, ctl, *d]); return b + bytes([sum(b) & 0xFF])
async def handle(r, w):
    first = await asyncio.wait_for(r.read(256), 10)
    if REG not in first:
        w.close(); return
    print("Elfin collegato", flush=True)
    for c in CMDS:
        f = frame(c); w.write(f); await w.drain()
        buf = b""
        try:
            while True:
                buf += await asyncio.wait_for(r.read(512), 2.5)
        except asyncio.TimeoutError:
            pass
        ok = len(buf) > 1 and sum(buf[:-1]) & 0xFF == buf[-1]
        print(f"{f.hex(' ')} -> {len(buf)} B ck={'ok' if ok else 'NO'}: {buf.hex(' ')}", flush=True)
    done.set_result(None)
async def main():
    global done
    done = asyncio.get_running_loop().create_future()
    srv = await asyncio.start_server(handle, "0.0.0.0", 2502)
    await asyncio.wait_for(done, 120)
    srv.close()
asyncio.run(main())
