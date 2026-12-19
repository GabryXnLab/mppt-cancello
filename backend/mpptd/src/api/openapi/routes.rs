//! Elenco delle rotte con ciò che lo schema deve dire di ciascuna. Il test `rotte_e_schema_coincidono` lo confronta
//! con `router()`: una rotta nuova senza riga qui (o una riga senza rotta) rompe `cargo test`.

use super::{Body, Out, Param, Route};

fn r(
    method: &'static str,
    path: impl Into<String>,
    tag: &'static str,
    role: Option<&'static str>,
    summary: &'static str,
) -> Route {
    let path = path.into();
    Route {
        method,
        path,
        tag,
        role,
        summary,
        query: vec![],
        body: Body::None,
        out: Out::NoContent,
        also: vec![],
    }
}

fn q(name: &'static str, ty: &'static str, desc: &'static str) -> Param {
    Param { name, ty, desc }
}

impl Route {
    fn q(mut self, name: &'static str, ty: &'static str, desc: &'static str) -> Self {
        self.query.push(q(name, ty, desc));
        self
    }
    fn body(mut self, b: Body) -> Self {
        self.body = b;
        self
    }
    fn out(mut self, o: Out) -> Self {
        self.out = o;
        self
    }
    fn also(mut self, status: u16, schema: &'static str) -> Self {
        self.also.push((status, schema));
        self
    }
    fn ok(self, schema: &'static str) -> Self {
        self.out(Out::Json(200, schema))
    }
}

/// CRUD di una collezione di automazioni (`rules`, `macros`, `scripts`) con i suoi oggetti.
fn collection(
    v: &mut Vec<Route>,
    base: &'static str,
    tag: &'static str,
    (list, item, body): (&'static str, &'static str, &'static str),
) {
    let id = |p: &str| format!("{base}/{{id}}{p}");
    v.push(r("GET", base, tag, Some("viewer"), "Elenco").ok(list));
    v.push(
        r(
            "POST",
            base,
            tag,
            Some("operator"),
            "Crea (operator solo notifica e spenta; il resto è da admin)",
        )
        .body(Body::WithEnabled(body))
        .out(Out::Json(201, item)),
    );
    v.push(r("GET", id(""), tag, Some("viewer"), "Legge").ok(item));
    v.push(
        r(
            "PUT",
            id(""),
            tag,
            Some("operator"),
            "Sostituisce (stessi limiti di operator del `POST`)",
        )
        .body(Body::WithEnabled(body))
        .ok(item),
    );
    v.push(r("DELETE", id(""), tag, Some("operator"), "Cancella").out(Out::NoContent));
    v.push(r("POST", id("/enable"), tag, Some("admin"), "Accende").ok(item));
    v.push(r("POST", id("/disable"), tag, Some("admin"), "Spegne").ok(item));
}

pub fn all() -> Vec<Route> {
    let mut v = vec![
        r(
            "GET",
            "/health",
            "base",
            None,
            "Salute: archivio scrivibile (il collegamento è un campo, mai la salute)",
        )
        .ok("Health"),
        r("GET", "/metrics", "base", None, "Metriche Prometheus")
            .out(Out::Text("text/plain; version=0.0.4")),
        r(
            "GET",
            "/api/v1/meta",
            "base",
            None,
            "Versione, fuso e avvio del servizio",
        )
        .ok("Meta"),
        r(
            "GET",
            "/api/v1/openapi.json",
            "base",
            None,
            "Questo schema OpenAPI 3.1",
        )
        .out(Out::Free),
        r(
            "GET",
            "/api/v1/me",
            "base",
            Some("any"),
            "Chi è il chiamante e con quale ruolo",
        )
        .ok("Me"),
        r(
            "GET",
            "/api/v1/state",
            "stato",
            Some("viewer"),
            "Ultima lettura, derivate, impostazioni, collegamento",
        )
        .ok("State"),
        r(
            "GET",
            "/api/v1/link",
            "stato",
            Some("viewer"),
            "Collegamento con l'Elfin: byte, rifiuti, esiti dei frame",
        )
        .ok("Link"),
        r(
            "POST",
            "/api/v1/link/identity/confirm",
            "stato",
            Some("admin"),
            "Conferma il dispositivo dopo un evento `link.identity` (accesso recente): comandi e automazioni riprendono",
        )
        .ok("IdentityConfirmed"),
        r(
            "GET",
            "/api/v1/timed",
            "azioni",
            Some("viewer"),
            "Azioni a tempo in corso e recenti (in corso prima): scadenza, ritorno, stato",
        )
        .q("limit", "integer", "1..500 (default 50)")
        .ok("TimedList"),
        r(
            "GET",
            "/api/v1/frames",
            "stato",
            Some("viewer"),
            "Ultimi frame dell'anello in memoria, dal più vecchio",
        )
        .q("limit", "integer", "1..2000 (default 200)")
        .q("since", "integer", "solo i frame con `unix_ms` maggiore")
        .ok("Frames"),
        r(
            "GET",
            "/api/v1/history",
            "storico",
            Some("viewer"),
            "Serie colonnari con buchi espliciti",
        )
        .q(
            "series",
            "string",
            "serie separate da virgola (default tutte)",
        )
        .q("from", "integer", "secondi unix (default `to` meno 24 h)")
        .q("to", "integer", "secondi unix (default adesso)")
        .q("step", "string", "auto, raw, 1m, 1h o 1d")
        .ok("History"),
        r(
            "GET",
            "/api/v1/history/days",
            "storico",
            Some("viewer"),
            "Riepilogo per giorno locale",
        )
        .q("from", "string", "data locale AAAA-MM-GG")
        .q("to", "string", "data locale AAAA-MM-GG")
        .ok("DaysRows"),
        r(
            "GET",
            "/api/v1/history/export.csv",
            "storico",
            Some("viewer"),
            "Esporta le serie in CSV",
        )
        .q("series", "string", "serie separate da virgola")
        .q("from", "integer", "secondi unix")
        .q("to", "integer", "secondi unix")
        .q("step", "string", "raw, 1m o 1h")
        .out(Out::Text("text/csv")),
        r(
            "GET",
            "/api/v1/energy",
            "storico",
            Some("viewer"),
            "Energia per giorno, mese o anno",
        )
        .q("by", "string", "day, month o year")
        .q("from", "string", "data locale")
        .q("to", "string", "data locale")
        .ok("EnergyRows"),
        r(
            "GET",
            "/api/v1/stream",
            "stream",
            Some("viewer"),
            "Flusso SSE degli eventi (vedi `StreamEvent`)",
        )
        .q(
            "topics",
            "string",
            "sample, link, settings, action, alert, rule separati da virgola (default tutti)",
        )
        .q(
            "live",
            "string",
            "`1` chiede letture a ritmo vivace finché il flusso è aperto",
        )
        .out(Out::Sse),
        r(
            "GET",
            "/api/v1/device/schema",
            "dispositivo",
            Some("viewer"),
            "Registro dei parametri con valori e limiti attuali: basta per disegnare i form",
        )
        .out(Out::Free),
        r(
            "GET",
            "/api/v1/device/info",
            "dispositivo",
            Some("viewer"),
            "Frame B1 decodificato (impostazioni, campi noti, byte non mappati) in cache con la sua età; lo legge se manca",
        )
        .ok("DeviceInfo"),
        r(
            "POST",
            "/api/v1/device/info/refresh",
            "dispositivo",
            Some("operator"),
            "Rilegge B1 (solo lettura, classe safe) e risponde col risultato",
        )
        .ok("DeviceInfo"),
        r(
            "GET",
            "/api/v1/settings",
            "dispositivo",
            Some("viewer"),
            "Ultime impostazioni lette",
        )
        .ok("SettingsValues"),
        r(
            "GET",
            "/api/v1/settings/history",
            "dispositivo",
            Some("viewer"),
            "Storia delle impostazioni, dalla più recente",
        )
        .q("limit", "integer", "1..500 (default 50)")
        .q("before", "integer", "solo prima di questo `ts`")
        .ok("SettingsHistory"),
        r(
            "POST",
            "/api/v1/settings/refresh",
            "dispositivo",
            Some("operator"),
            "Chiede una nuova lettura delle impostazioni",
        )
        .out(Out::Json(202, "Requested")),
        r(
            "GET",
            "/api/v1/members",
            "accessi",
            Some("admin"),
            "Utenti con un ruolo",
        )
        .ok("Members"),
        r(
            "PUT",
            "/api/v1/members",
            "accessi",
            Some("admin"),
            "Assegna o toglie un ruolo",
        )
        .body(Body::Json("MemberBody"))
        .ok("Member")
        .also(204, ""),
        r(
            "GET",
            "/api/v1/tokens",
            "accessi",
            Some("admin"),
            "Token macchina (mai il valore)",
        )
        .ok("Tokens"),
        r(
            "POST",
            "/api/v1/tokens",
            "accessi",
            Some("admin"),
            "Crea un token; il valore compare solo nella risposta",
        )
        .body(Body::Json("TokenBody"))
        .out(Out::Json(201, "TokenCreated")),
        r(
            "DELETE",
            "/api/v1/tokens/{id}",
            "accessi",
            Some("admin"),
            "Revoca un token (id intero)",
        )
        .out(Out::NoContent),
        r(
            "GET",
            "/api/v1/alerts",
            "avvisi",
            Some("viewer"),
            "Avvisi aperti e rientrati",
        )
        .ok("Alerts"),
        r(
            "POST",
            "/api/v1/alerts/{id}/ack",
            "avvisi",
            Some("operator"),
            "Presa visione di un avviso (id intero; idempotente, resta la prima)",
        )
        .ok("Alert"),
        r(
            "POST",
            "/api/v1/notify/test",
            "avvisi",
            Some("admin"),
            "Messaggio di prova su ogni canale",
        )
        .ok("NotifyTest"),
        r(
            "GET",
            "/api/v1/notify/channels",
            "avvisi",
            Some("admin"),
            "Preferenze per canale (acceso, priorità minima, attesa minima); mai i segreti, solo `configured`",
        )
        .ok("NotifyChannels"),
        r(
            "PUT",
            "/api/v1/notify/channels",
            "avvisi",
            Some("admin"),
            "Cambia le preferenze dei canali indicati (solo i campi presenti); risponde con lo stato nuovo",
        )
        .body(Body::Json("NotifyChannelsBody"))
        .ok("NotifyChannels"),
        r(
            "GET",
            "/api/v1/actions",
            "azioni",
            Some("viewer"),
            "Registro delle azioni, dalla più recente",
        )
        .q("kind", "string", "command, write, clock, raw o site")
        .q(
            "state",
            "string",
            "applied, unverified, rejected, failed o skipped",
        )
        .q("limit", "integer", "righe")
        .ok("Actions"),
        r(
            "GET",
            "/api/v1/actions/{id}",
            "azioni",
            Some("viewer"),
            "Una riga del registro con i frame `tx` e `rx` in hex (404 se non esiste)",
        )
        .ok("ActionRow"),
        r(
            "POST",
            "/api/v1/actions/plan",
            "azioni",
            Some("operator"),
            "Pianifica comandi e scritture (`steps`) o un cambio delle impostazioni di sito (`site`, sempre `critical`); non tocca il regolatore",
        )
        .body(Body::Json("PlanBody"))
        .ok("Plan"),
        r(
            "POST",
            "/api/v1/actions/{plan}/apply",
            "azioni",
            Some("operator"),
            "Applica un piano (conferma, frase e accesso recente secondo la classe)",
        )
        .body(Body::Optional("ApplyBody"))
        .ok("Applied")
        .also(202, "ApplyStarted"),
        r(
            "POST",
            "/api/v1/raw",
            "azioni",
            Some("admin"),
            "Console di frame: piano `critical` da applicare; i frame vietati sono rifiutati",
        )
        .body(Body::Json("RawBody"))
        .ok("Plan"),
        r(
            "GET",
            "/api/v1/site",
            "azioni",
            Some("viewer"),
            "Impostazioni di sito in vigore (interblocco, cadenze, tetto SIM, limiti, durate massime) con l'origine di ognuna (`module`|`app`); si cambiano con un piano `site` (`critical`)",
        )
        .ok("SiteSettings"),
        r(
            "GET",
            "/api/v1/profiles",
            "profili",
            Some("viewer"),
            "Profili con la differenza dal regolatore",
        )
        .ok("Profiles"),
        r(
            "GET",
            "/api/v1/profiles/{id}",
            "profili",
            Some("viewer"),
            "Legge un profilo",
        )
        .ok("Profile"),
        r(
            "PUT",
            "/api/v1/profiles/{id}",
            "profili",
            Some("operator"),
            "Crea (201) o sostituisce (200); `baseline` non si cambia",
        )
        .body(Body::Json("ProfileBody"))
        .ok("Profile")
        .also(201, "Profile"),
        r(
            "DELETE",
            "/api/v1/profiles/{id}",
            "profili",
            Some("operator"),
            "Cancella; `baseline` no",
        )
        .out(Out::NoContent),
        r(
            "POST",
            "/api/v1/profiles/{id}/plan",
            "profili",
            Some("operator"),
            "Piano che porta il regolatore al profilo",
        )
        .ok("Plan"),
    ];
    collection(
        &mut v,
        "/api/v1/rules",
        "regole",
        ("Rules", "RuleItem", "Rule"),
    );
    v.push(
        r(
            "GET",
            "/api/v1/rules/{id}/dry-run",
            "regole",
            Some("viewer"),
            "La regola sullo stato attuale, senza agire",
        )
        .ok("RuleDryRun"),
    );
    v.push(
        r(
            "POST",
            "/api/v1/rules/{id}/dry-run",
            "regole",
            Some("viewer"),
            "Come il `GET`",
        )
        .ok("RuleDryRun"),
    );
    for m in ["GET", "POST"] {
        v.push(
            r(
                m,
                "/api/v1/rules/{id}/replay",
                "regole",
                Some("viewer"),
                "La regola sullo storico, senza agire",
            )
            .q("from", "integer", "secondi unix (default 24 h fa)")
            .q(
                "to",
                "integer",
                "secondi unix (default adesso); al più 31 giorni",
            )
            .ok("Replay"),
        );
    }
    v.push(
        r(
            "GET",
            "/api/v1/rules/{id}/runs",
            "regole",
            Some("viewer"),
            "Ultimi giri della regola",
        )
        .q("limit", "integer", "righe")
        .ok("Runs"),
    );
    collection(
        &mut v,
        "/api/v1/scripts",
        "script",
        ("Scripts", "ScriptItem", "Script"),
    );
    v.push(
        r(
            "POST",
            "/api/v1/scripts/check",
            "script",
            Some("viewer"),
            "Compila un sorgente nella sandbox senza salvarlo",
        )
        .body(Body::Json("ScriptSource"))
        .ok("ScriptCheck"),
    );
    for m in ["GET", "POST"] {
        v.push(
            r(
                m,
                "/api/v1/scripts/{id}/dry-run",
                "script",
                Some("viewer"),
                "Esegue lo script nella sandbox senza agire",
            )
            .ok("ScriptDryRun"),
        );
    }
    v.push(
        r(
            "GET",
            "/api/v1/scripts/{id}/runs",
            "script",
            Some("viewer"),
            "Ultimi giri dello script",
        )
        .q("limit", "integer", "righe")
        .ok("Runs"),
    );
    collection(
        &mut v,
        "/api/v1/macros",
        "macro",
        ("Macros", "MacroItem", "Macro"),
    );
    for m in ["GET", "POST"] {
        v.push(
            r(
                m,
                "/api/v1/macros/{id}/dry-run",
                "macro",
                Some("viewer"),
                "Il piano della macro sulle impostazioni attuali",
            )
            .ok("MacroDryRun"),
        );
    }
    v.push(
        r(
            "POST",
            "/api/v1/macros/{id}/plan",
            "macro",
            Some("operator"),
            "Piano di avvio della macro, da applicare con `/actions/{plan}/apply`",
        )
        .ok("Plan"),
    );
    v.push(
        r(
            "GET",
            "/api/v1/macros/{id}/runs",
            "macro",
            Some("viewer"),
            "Ultimi giri della macro",
        )
        .q("limit", "integer", "righe")
        .ok("Runs"),
    );
    v.push(
        r(
            "GET",
            "/api/v1/automation",
            "regole",
            Some("viewer"),
            "Le automazioni sono in pausa?",
        )
        .ok("Automation"),
    );
    v.push(
        r(
            "POST",
            "/api/v1/automation/pause",
            "regole",
            Some("operator"),
            "Mette in pausa comandi e scritture delle automazioni (duration_s null: senza scadenza, solo admin con accesso recente)",
        )
        .body(Body::Optional("PauseBody"))
        .ok("Automation"),
    );
    v.push(
        r(
            "POST",
            "/api/v1/automation/resume",
            "regole",
            Some("operator"),
            "Toglie la pausa",
        )
        .ok("Automation"),
    );
    v
}
