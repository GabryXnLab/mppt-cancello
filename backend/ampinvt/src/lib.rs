//! Protocollo AMPINVT: puro, nessun I/O. I moduli arrivano con be-11..be-14.

/// Indirizzo del regolatore sul bus: l'unico ammesso (ARCHITETTURA §6).
pub const ADDRESS: u8 = 1;

pub mod decode;
pub mod frame;
pub mod registry;
pub mod sim;

#[cfg(test)]
mod tests {
    #[test]
    fn address_is_one() {
        assert_eq!(super::ADDRESS, 1);
    }
}
