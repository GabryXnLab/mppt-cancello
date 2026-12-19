//! `mpptd ctl`: client a riga di comando dell'API pubblica. Solo HTTP (ureq): non importa api, control né store,
//! così prova che il contratto basta a un client. Uscita: JSON su stdout; errori su stderr.
//! Codici: 0 ok, 1 errore HTTP o di rete, 2 uso. Il token sta solo in `MPPT_TOKEN` (mai su argv).

use std::io::{BufRead, BufReader, Write};

const USO: &str = "uso: MPPT_TOKEN=<token> mpptd ctl [--url http://host:porta] <comando>
  state
  watch [--count N] [--topics a,b] [--live]
  history [--from S] [--to S] [--step auto|raw|1m|…] [--series a,b]
  plan <json|@file>
  apply <plan_id> [--confirm [frase]]
  actions [--limit N] [--kind k]
  rules list | get <id> | dry-run <id> | replay <id> [--from S] [--to S]";

const DEFAULT_URL: &str = "http://127.0.0.1:8000";

enum Fail {
    Usage(String),
    Http(String),
}

type Res<T> = Result<T, Fail>;

struct Client {
    base: String,
    token: Option<String>,
    agent: ureq::Agent,
}

impl Client {
    fn new(url: &str) -> Self {
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .new_agent();
        Client {
            base: url.trim_end_matches('/').to_string(),
            token: std::env::var("MPPT_TOKEN").ok().filter(|t| !t.is_empty()),
            agent,
        }
    }

    /// Risposta con stato 2xx, altrimenti l'errore (problem+json) com'è arrivato.
    fn send(
        &self,
        method: &str,
        path: &str,
        body: Option<&str>,
    ) -> Res<ureq::http::Response<ureq::Body>> {
        let url = format!("{}{path}", self.base);
        let auth = self.token.as_ref().map(|t| format!("Bearer {t}"));
        let io = |e: ureq::Error| Fail::Http(format!("{{\"title\":\"rete\",\"detail\":\"{e}\"}}"));
        let mut resp = if method == "POST" {
            let mut r = self
                .agent
                .post(&url)
                .header("Content-Type", "application/json");
            if let Some(a) = &auth {
                r = r.header("Authorization", a);
            }
            match body {
                Some(b) => r.send(b),
                None => r.send_empty(),
            }
        } else {
            let mut r = self.agent.get(&url);
            if let Some(a) = &auth {
                r = r.header("Authorization", a);
            }
            r.call()
        }
        .map_err(io)?;
        if resp.status().is_success() {
            Ok(resp)
        } else {
            Err(Fail::Http(
                resp.body_mut().read_to_string().unwrap_or_default(),
            ))
        }
    }

    fn json(&self, method: &str, path: &str, body: Option<&str>) -> Res<String> {
        let mut r = self.send(method, path, body)?;
        r.body_mut()
            .read_to_string()
            .map_err(|e| Fail::Http(format!("{{\"title\":\"lettura\",\"detail\":\"{e}\"}}")))
    }
}

/// Opzioni `--nome valore` tolte da `args`; il resto sono i posizionali.
struct Opts {
    pos: Vec<String>,
    named: Vec<(String, Option<String>)>,
}

impl Opts {
    fn parse(args: &[String], flags_with_value: &[&str], optional_value: &[&str]) -> Res<Opts> {
        let (mut pos, mut named) = (vec![], vec![]);
        let mut it = args.iter().peekable();
        while let Some(a) = it.next() {
            if let Some(n) = a.strip_prefix("--") {
                if n == "live" {
                    named.push((n.to_string(), None));
                } else if flags_with_value.contains(&n) {
                    let v = it
                        .next()
                        .ok_or_else(|| Fail::Usage(format!("--{n} vuole un valore")))?;
                    named.push((n.to_string(), Some(v.clone())));
                } else if optional_value.contains(&n) {
                    let v = it.next_if(|v| !v.starts_with("--")).cloned();
                    named.push((n.to_string(), v));
                } else {
                    return Err(Fail::Usage(format!("opzione sconosciuta --{n}")));
                }
            } else {
                pos.push(a.clone());
            }
        }
        Ok(Opts { pos, named })
    }

    fn get(&self, n: &str) -> Option<&Option<String>> {
        self.named.iter().find(|(k, _)| k == n).map(|(_, v)| v)
    }

    fn val(&self, n: &str) -> Option<&str> {
        self.get(n).and_then(|v| v.as_deref())
    }

    fn int(&self, n: &str) -> Res<Option<i64>> {
        self.val(n)
            .map(|v| {
                v.parse()
                    .map_err(|_| Fail::Usage(format!("--{n}: intero atteso")))
            })
            .transpose()
    }
}

/// Parametri di query: valori solo di caratteri sicuri (numeri, nomi, virgole), altrimenti errore d'uso.
fn query(pairs: &[(&str, Option<String>)]) -> Res<String> {
    let mut out = vec![];
    for (k, v) in pairs {
        if let Some(v) = v {
            if !v
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_.,:".contains(c))
            {
                return Err(Fail::Usage(format!("{k}: caratteri non ammessi")));
            }
            out.push(format!("{k}={v}"));
        }
    }
    Ok(if out.is_empty() {
        String::new()
    } else {
        format!("?{}", out.join("&"))
    })
}

fn only_id(o: &Opts, what: &str) -> Res<String> {
    match o.pos.as_slice() {
        [id] if id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) =>
        {
            Ok(id.clone())
        }
        _ => Err(Fail::Usage(format!("{what}: serve un solo identificatore"))),
    }
}

fn watch(c: &Client, args: &[String]) -> Res<()> {
    let o = Opts::parse(args, &["count", "topics"], &[])?;
    let count = o.int("count")?;
    let live = o.get("live").map(|_| "1".to_string());
    let q = query(&[
        ("topics", o.val("topics").map(str::to_string)),
        ("live", live),
    ])?;
    let resp = c.send("GET", &format!("/api/v1/stream{q}"), None)?;
    let reader = BufReader::new(resp.into_body().into_reader());
    let (mut event, mut id, mut data) = (String::new(), None::<String>, String::new());
    let mut seen = 0;
    let out = std::io::stdout();
    for line in reader.lines() {
        let line =
            line.map_err(|e| Fail::Http(format!("{{\"title\":\"stream\",\"detail\":\"{e}\"}}")))?;
        if let Some(v) = line.strip_prefix("event:") {
            event = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("id:") {
            id = Some(v.trim().to_string());
        } else if let Some(v) = line.strip_prefix("data:") {
            data.push_str(v.strip_prefix(' ').unwrap_or(v));
        } else if line.is_empty() {
            if !data.is_empty() && event != "heartbeat" {
                let d: serde_json::Value =
                    serde_json::from_str(&data).unwrap_or(data.clone().into());
                let ev = serde_json::json!({"event": event, "id": id, "data": d});
                let mut w = out.lock();
                let _ = writeln!(w, "{ev}");
                let _ = w.flush();
                seen += 1;
                if count.is_some_and(|n| seen >= n) {
                    return Ok(());
                }
            }
            (event, id, data) = (String::new(), None, String::new());
        }
    }
    Ok(())
}

fn plan_body(arg: &str) -> Res<String> {
    match arg.strip_prefix('@') {
        Some(f) => std::fs::read_to_string(f).map_err(|e| Fail::Usage(format!("{f}: {e}"))),
        None => Ok(arg.to_string()),
    }
}

fn dispatch(c: &Client, cmd: &str, rest: &[String]) -> Res<Option<String>> {
    let api = "/api/v1";
    Ok(Some(match cmd {
        "state" => c.json("GET", &format!("{api}/state"), None)?,
        "history" => {
            let o = Opts::parse(rest, &["from", "to", "step", "series"], &[])?;
            let q = query(&[
                ("from", o.val("from").map(str::to_string)),
                ("to", o.val("to").map(str::to_string)),
                ("step", o.val("step").map(str::to_string)),
                ("series", o.val("series").map(str::to_string)),
            ])?;
            c.json("GET", &format!("{api}/history{q}"), None)?
        }
        "plan" => {
            let o = Opts::parse(rest, &[], &[])?;
            let [arg] = o.pos.as_slice() else {
                return Err(Fail::Usage("plan: serve <json|@file>".into()));
            };
            c.json(
                "POST",
                &format!("{api}/actions/plan"),
                Some(&plan_body(arg)?),
            )?
        }
        "apply" => {
            let o = Opts::parse(rest, &[], &["confirm"])?;
            let id = only_id(&o, "apply")?;
            let body = o.get("confirm").map(|phrase| match phrase {
                Some(p) => serde_json::json!({"confirm": true, "phrase": p}).to_string(),
                None => "{\"confirm\":true}".to_string(),
            });
            c.json(
                "POST",
                &format!("{api}/actions/{id}/apply"),
                body.as_deref(),
            )?
        }
        "actions" => {
            let o = Opts::parse(rest, &["limit", "kind"], &[])?;
            let q = query(&[
                ("limit", o.val("limit").map(str::to_string)),
                ("kind", o.val("kind").map(str::to_string)),
            ])?;
            c.json("GET", &format!("{api}/actions{q}"), None)?
        }
        "rules" => {
            let (sub, rest) = rest
                .split_first()
                .ok_or_else(|| Fail::Usage("rules: list|get|dry-run|replay".into()))?;
            let o = Opts::parse(rest, &["from", "to"], &[])?;
            match sub.as_str() {
                "list" => c.json("GET", &format!("{api}/rules"), None)?,
                "get" => c.json(
                    "GET",
                    &format!("{api}/rules/{}", only_id(&o, "rules get")?),
                    None,
                )?,
                "dry-run" => c.json(
                    "POST",
                    &format!("{api}/rules/{}/dry-run", only_id(&o, "rules dry-run")?),
                    None,
                )?,
                "replay" => {
                    let q = query(&[
                        ("from", o.val("from").map(str::to_string)),
                        ("to", o.val("to").map(str::to_string)),
                    ])?;
                    c.json(
                        "GET",
                        &format!("{api}/rules/{}/replay{q}", only_id(&o, "rules replay")?),
                        None,
                    )?
                }
                s => return Err(Fail::Usage(format!("rules {s}: sottocomando sconosciuto"))),
            }
        }
        _ => return Err(Fail::Usage(format!("comando sconosciuto `{cmd}`"))),
    }))
}

pub fn run(args: &[String]) -> i32 {
    let res = (|| {
        let mut url = DEFAULT_URL.to_string();
        let mut rest = args;
        if let [flag, v, tail @ ..] = rest {
            if flag == "--url" {
                url = v.clone();
                rest = tail;
            }
        }
        let (cmd, rest) = rest
            .split_first()
            .ok_or_else(|| Fail::Usage("manca il comando".into()))?;
        let c = Client::new(&url);
        if cmd == "watch" {
            watch(&c, rest).map(|()| None)
        } else {
            dispatch(&c, cmd, rest)
        }
    })();
    match res {
        Ok(Some(body)) => {
            println!("{}", body.trim_end());
            0
        }
        Ok(None) => 0,
        Err(Fail::Http(b)) => {
            eprintln!("{}", b.trim_end());
            1
        }
        Err(Fail::Usage(m)) => {
            eprintln!("mpptd ctl: {m}\n{USO}");
            2
        }
    }
}
