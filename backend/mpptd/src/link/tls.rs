//! TLS sulla porta dell'Elfin (ARCHITETTURA §2): certificato proprio autofirmato, generato se manca.
//! L'Elfin non verifica il certificato: la cifratura protegge dall'ascolto passivo, non dall'impersonificazione;
//! l'autenticazione resta il codice di registrazione.

use std::path::Path;
use std::sync::Arc;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{ring, CryptoProvider};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, ServerConfig, SignatureScheme};

const CERT_FILE: &str = "elfin-tls-cert.der";
const KEY_FILE: &str = "elfin-tls-key.der";

#[allow(deprecated)] // la variante non deprecata richiede aws-lc
fn provider() -> Arc<CryptoProvider> {
    Arc::new(ring::default_provider())
}

/// Carica il certificato da `dir`; se manca (o è illeggibile) ne genera uno nuovo e lo salva
/// (chiave 0600 su Unix; su Windows eredita i permessi della cartella).
pub fn server_config(dir: &Path) -> Result<Arc<ServerConfig>, String> {
    let (cert, key) = match (
        std::fs::read(dir.join(CERT_FILE)),
        std::fs::read(dir.join(KEY_FILE)),
    ) {
        (Ok(c), Ok(k)) => (c, k),
        _ => generate(dir)?,
    };
    let cfg = ServerConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .with_no_client_auth()
        .with_single_cert(
            vec![CertificateDer::from(cert)],
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key)),
        )
        .map_err(|e| format!("certificato TLS: {e}"))?;
    Ok(Arc::new(cfg))
}

fn generate(dir: &Path) -> Result<(Vec<u8>, Vec<u8>), String> {
    let rcgen::CertifiedKey { cert, key_pair } =
        rcgen::generate_simple_self_signed(vec!["mpptd".to_string()])
            .map_err(|e| format!("generazione certificato: {e}"))?;
    let (c, k) = (cert.der().to_vec(), key_pair.serialize_der());
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    write_private(&dir.join(KEY_FILE), &k)?;
    std::fs::write(dir.join(CERT_FILE), &c).map_err(|e| format!("{CERT_FILE}: {e}"))?;
    Ok((c, k))
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    opts.open(path)
        .and_then(|mut f| f.write_all(bytes))
        .map_err(|e| format!("{}: {e}", path.display()))
}

/// Client che non verifica il certificato (come l'Elfin): solo per `mpptd sim --tls` e le prove.
pub fn insecure_client_config() -> Arc<ClientConfig> {
    #[derive(Debug)]
    struct NoVerify(Arc<CryptoProvider>);
    impl ServerCertVerifier for NoVerify {
        fn verify_server_cert(
            &self,
            _: &CertificateDer<'_>,
            _: &[CertificateDer<'_>],
            _: &ServerName<'_>,
            _: &[u8],
            _: UnixTime,
        ) -> Result<ServerCertVerified, rustls::Error> {
            Ok(ServerCertVerified::assertion())
        }
        fn verify_tls12_signature(
            &self,
            m: &[u8],
            c: &CertificateDer<'_>,
            d: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, rustls::Error> {
            rustls::crypto::verify_tls12_signature(
                m,
                c,
                d,
                &self.0.signature_verification_algorithms,
            )
        }
        fn verify_tls13_signature(
            &self,
            m: &[u8],
            c: &CertificateDer<'_>,
            d: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, rustls::Error> {
            rustls::crypto::verify_tls13_signature(
                m,
                c,
                d,
                &self.0.signature_verification_algorithms,
            )
        }
        fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
            self.0.signature_verification_algorithms.supported_schemes()
        }
    }
    let p = provider();
    let cfg = ClientConfig::builder_with_provider(p.clone())
        .with_safe_default_protocol_versions()
        .expect("versioni TLS di default")
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(NoVerify(p)))
        .with_no_client_auth();
    Arc::new(cfg)
}

#[cfg(test)]
mod tests;
