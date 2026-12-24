//! Comandi e scritture (ARCHITETTURA §6): ogni cambiamento sul regolatore, da chiunque arrivi, diventa un piano
//! (`plan`), passa dalle guardie (`guard`) e solo poi va sul bus (`execute`, be-41).

pub mod execute;
pub mod flow;
pub mod gate;
pub mod guard;
pub mod plan;
pub mod profile;
pub mod site;
pub mod timed;

/// Rifiuto motivato: `code` stabile per la UI, `detail` in italiano.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub code: &'static str,
    pub detail: String,
}

impl Refusal {
    pub fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.detail)
    }
}
