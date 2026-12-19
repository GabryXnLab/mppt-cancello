//! Finto Elfin: client TCP che si registra e fa rispondere un `SimRegulator` (sottocomando `mpptd sim`).

use std::time::Duration;

use ampinvt::sim::SimRegulator;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

/// Serve richieste di 8 byte su `io` finché si chiude; il tempo del simulatore avanza `accel` volte il reale.
pub async fn serve<T: AsyncRead + AsyncWrite + Unpin>(
    mut io: T,
    mut sim: SimRegulator,
    accel: u64,
) -> SimRegulator {
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    let mut req = [0u8; 8];
    loop {
        tokio::select! {
            _ = tick.tick() => sim.advance(accel),
            r = io.read_exact(&mut req) => {
                if r.is_err() { return sim; }
                for c in sim.respond(&req).0 {
                    tokio::time::sleep(Duration::from_millis(c.delay_ms)).await;
                    if io.write_all(&c.bytes).await.is_err() { return sim; }
                }
            }
        }
    }
}

/// Come `run`, ma in TLS senza verificare il certificato (come l'Elfin).
pub async fn run_tls(
    addr: &str,
    code: &[u8],
    sim: SimRegulator,
    accel: u64,
) -> std::io::Result<()> {
    let stream = TcpStream::connect(addr).await?;
    let name = rustls::pki_types::ServerName::try_from("mpptd").expect("nome costante");
    let mut tls = tokio_rustls::TlsConnector::from(crate::link::tls::insecure_client_config())
        .connect(name, stream)
        .await?;
    tls.write_all(code).await?;
    tls.flush().await?;
    serve(tls, sim, accel).await;
    Ok(())
}

/// Si collega a `addr`, invia il codice di registrazione e serve il simulatore.
pub async fn run(addr: &str, code: &[u8], sim: SimRegulator, accel: u64) -> std::io::Result<()> {
    let mut stream = TcpStream::connect(addr).await?;
    stream.write_all(code).await?;
    serve(stream, sim, accel).await;
    Ok(())
}
