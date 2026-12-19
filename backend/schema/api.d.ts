// Generato da `mpptd openapi --ts` (backend/schema): non modificare a mano.

export interface components {
  schemas: {
    ActionEvent: {
      data: components["schemas"]["ActionEventData"];
      event: "action";
      id: number;
    };
    ActionEventData: {
      action_id?: number | null;
      actor: string;
      class: string;
      detail?: string | null;
      key?: string | null;
      plan_id: string;
      state: string;
      step: number;
      timed?: components["schemas"]["Timed"] | null;
      ts: number;
    };
    ActionRow: {
      actor: string;
      after?: number | null;
      before?: number | null;
      class: string;
      detail?: string | null;
      duration_s?: number | null;
      id: number;
      key?: string | null;
      kind: string;
      observed?: number | null;
      origin?: string | null;
      plan_id?: string | null;
      rx?: string | null;
      state: string;
      step?: number | null;
      ts: number;
      tx?: string | null;
    };
    Actions: {
      items: components["schemas"]["ActionRow"][];
      link: string;
    };
    Alert: {
      acked_at?: number | null;
      acked_by?: string | null;
      body: string;
      id: number;
      key: string;
      last_sent?: number | null;
      opened_at: number;
      priority: string;
      repeats: number;
      resolved_at?: number | null;
      state: string;
      suppressed: number;
      title: string;
    };
    AlertEvent: {
      data: components["schemas"]["AlertEventData"];
      event: "alert";
      id: number;
    };
    /** Apertura, ripetizione inviata, rientro o conferma di un avviso, con l'episodio dopo la modifica (be-78). */
    AlertEventData: {
      alert: components["schemas"]["Alert"];
      kind: components["schemas"]["AlertEventKind"];
    };
    AlertEventKind: "open" | "repeat" | "resolve" | "ack";
    Alerts: {
      alerts: components["schemas"]["Alert"][];
    };
    /** Esito dell'applicazione di un piano semplice. */
    Applied: {
      plan_id: string;
      state: string;
      steps: components["schemas"]["AppliedStep"][];
      timed: number[];
    };
    AppliedStep: {
      action_id?: number | null;
      detail?: string | null;
      key?: string | null;
      observed?: number | null;
      rx?: string | null;
      state: string;
    };
    ApplyBody: {
      confirm?: boolean;
      phrase?: string | null;
    };
    /** Un piano con un flusso (macro) parte in background: 202, l'esito arriva dagli eventi `rule` e `action`. */
    ApplyStarted: {
      macro_id?: string | null;
      plan_id: string;
      state: components["schemas"]["ApplyState"];
      steps: number;
    };
    ApplyState: "running";
    Automation: {
      paused: boolean;
      paused_until?: number | null;
    };
    Bytes: {
      rx: number;
      tx: number;
    };
    Condition: {
      op: components["schemas"]["Op"];
      series: components["schemas"]["Series"];
      type: "series";
      value: number;
    } | {
      phases: components["schemas"]["Phase"][];
      type: "phase";
    } | {
      bit: number;
      byte: components["schemas"]["StatusByte"];
      set?: boolean;
      type: "bit";
    } | {
      from: number;
      to: number;
      type: "hours";
    };
    CvRange: {
      max: number;
      min: number;
    };
    /** `GET /history/days`: una riga per giorno locale. */
    DaysRows: {
      days: ({ [key: string]: unknown })[];
      from: string;
      to: string;
    };
    Derived: {
      clock_drift_s?: number | null;
      day_energy_wh?: number | null;
      phase?: components["schemas"]["Phase"] | null;
      power_w?: number | null;
    };
    DeviceInfo: {
      address: number;
      age_s: number;
      baud_code: number;
      frame: string;
      model_code: number;
      read_at: number;
      settings: { [key: string]: unknown };
      unmapped: components["schemas"]["UnmappedByte"][];
    };
    /** Nel corpo di `POST`/`PUT` di regole, macro e script, accanto ai campi dell'oggetto. */
    EnabledFlag: {
      enabled?: boolean | null;
    };
    /** `GET /energy`: una riga per giorno, mese o anno. */
    EnergyRows: {
      by: string;
      items: ({ [key: string]: unknown })[];
    };
    Expect: {
      condition: { [key: string]: unknown };
      holds: boolean;
    };
    Frame: {
      dir: string;
      hex: string;
      outcome: string;
      unix_ms: number;
    };
    Frames: {
      frames: components["schemas"]["Frame"][];
    };
    Health: {
      link: string;
      status: string;
    };
    HeartbeatEvent: {
      data: components["schemas"]["HeartbeatEventData"];
      event: "heartbeat";
    };
    HeartbeatEventData: {
      latest: number;
      ts: number;
    };
    /** Storico colonnare: `t[]` più una colonna per serie (`min/avg/max`), con i buchi espliciti. */
    History: {
      from: number;
      gap_s: number;
      gaps: ({ [key: string]: unknown })[];
      series: { [key: string]: unknown };
      source: components["schemas"]["HistorySource"];
      step: string;
      step_s: number;
      t: number[];
      to: number;
    };
    /** Da dove vengono i punti di `GET /history`. */
    HistorySource: "samples" | "rollup_1m" | "rollup_1h";
    /** Esito di `POST /link/identity/confirm`: `action_id` nullo se l'identità era già confermata. */
    IdentityConfirmed: {
      action_id?: number | null;
      identity_ok: boolean;
    };
    Link: {
      bytes: components["schemas"]["Bytes"];
      frames: {
        [key: string]: number;
      };
      identity_ok: boolean;
      intruders: number;
      rejected: number;
      status: string;
    };
    LinkEvent: {
      data: components["schemas"]["LinkEventData"];
      event: "link";
      id: number;
    };
    LinkEventData: {
      detail?: string | null;
      event: string;
      status: string;
    };
    /** Che cosa alimenta router ed Elfin del sito (Q1): finché non si sa, `Unknown` vale come `Load`. */
    LinkPower: "unknown" | "battery" | "load";
    Macro: {
      id: string;
      name?: string;
      steps: components["schemas"]["MacroStep"][];
    };
    /** `GET/POST /macros/{id}/dry-run`: il piano della macro sulle impostazioni attuali, senza eseguirlo. */
    MacroDryRun: {
      actor: string;
      class: string;
      created: number;
      expects: components["schemas"]["Expect"][];
      expires: number;
      flow?: { [key: string]: unknown } | null;
      id: string;
      macro_id: string;
      phrase?: string | null;
      requires: components["schemas"]["PlanRequires"];
      steps: components["schemas"]["PlanStep"][];
      total_wait_s: number;
      warnings: string[];
    };
    MacroItem: {
      enabled: boolean;
      error?: string | null;
      id: string;
      macro?: components["schemas"]["Macro"] | null;
    };
    MacroStep: {
      duration_s?: number | null;
      key: string;
      type: "command";
    } | {
      key: string;
      type: "write";
      value: number;
    } | {
      seconds: number;
      type: "wait";
    } | {
      condition: components["schemas"]["Condition"];
      type: "expect";
    } | {
      body?: string;
      priority?: components["schemas"]["Priority"];
      title: string;
      type: "notify";
    };
    Macros: {
      items: components["schemas"]["MacroItem"][];
    };
    /** Chi è il chiamante: `kind` = `user` (con `sub`, `iat`, `aal`) o `token` (con `id`, `name`). */
    Me: {
      aal?: string | null;
      iat?: number | null;
      id?: number | null;
      kind: string;
      name?: string | null;
      role?: string | null;
      sub?: string | null;
    };
    Member: {
      added_at?: number | null;
      added_by?: string | null;
      label?: string | null;
      role: string;
      sub: string;
    };
    /** `PUT /members`: `sub` dell'utente Hestia e ruolo (`viewer`, `operator`, `admin`). */
    MemberBody: {
      label?: string | null;
      role?: string | null;
      sub: string;
    };
    Members: {
      members: components["schemas"]["Member"][];
    };
    Meta: {
      name: string;
      schema_version?: number | null;
      started_at: number;
      tz: string;
      version: string;
    };
    NotifyChannel: {
      channel: string;
      error?: string | null;
      ok: boolean;
    };
    NotifyChannelPatch: {
      channel: string;
      enabled?: boolean | null;
      min_gap_s?: number | null;
      min_priority?: components["schemas"]["Priority"] | null;
    };
    NotifyChannelPrefs: {
      channel: string;
      configured: boolean;
      enabled: boolean;
      min_gap_s: number;
      min_priority: components["schemas"]["Priority"];
    };
    NotifyChannels: {
      channels: components["schemas"]["NotifyChannelPrefs"][];
    };
    NotifyChannelsBody: {
      channels: components["schemas"]["NotifyChannelPatch"][];
    };
    NotifyTest: {
      channels: components["schemas"]["NotifyChannel"][];
      ok: boolean;
    };
    Op: "<" | "<=" | ">" | ">=";
    PauseBody: {
      duration_s?: number | null;
    };
    /** Permessi per regola: senza nulla è `notify_only`. Li dà solo un admin (be-52). */
    Permissions: {
      may_command?: boolean;
      may_touch_load?: boolean;
      may_write?: boolean;
    };
    Phase: "night" | "bulk" | "absorb" | "float" | "blocked";
    /** Piano di azioni in attesa di conferma (ARCHITETTURA §6). */
    Plan: {
      actor: string;
      class: string;
      created: number;
      expires: number;
      flow?: { [key: string]: unknown } | null;
      id: string;
      phrase?: string | null;
      requires: components["schemas"]["PlanRequires"];
      site?: components["schemas"]["SiteDiff"][] | null;
      steps: components["schemas"]["PlanStep"][];
      warnings: string[];
    };
    /** O `steps` (comandi e scritture sul regolatore) o `site` (impostazioni di sito, be-81), non entrambi. */
    PlanBody: {
      site?: components["schemas"]["SiteChange"] | null;
      steps?: components["schemas"]["StepBody"][];
    };
    /** Piano ridotto che una macro o uno script produrrebbe. */
    PlanPreview: {
      class: string;
      id: string;
      steps: components["schemas"]["PlanPreviewStep"][];
      warnings: string[];
    };
    PlanPreviewStep: {
      after: { [key: string]: unknown };
      before: { [key: string]: unknown };
      key?: string | null;
    };
    PlanRequires: {
      aal2: boolean;
      confirm: boolean;
      phrase: boolean;
      recent: boolean;
      role: string;
    };
    PlanStep: {
      after?: number | null;
      before?: number | null;
      class: string;
      duration_s?: number | null;
      frame: string;
      key: string;
    };
    Priority: "low" | "default" | "high" | "urgent";
    /** `application/problem+json` (RFC 9457). Alcune rotte aggiungono `code`; i 403 dell'autenticazione (be-83) sempre: `role` (ruolo insufficiente), `no_role`, `recent` (rifai il login), `aal2` (serve il TOTP), `user_only`. */
    Problem: {
      code?: string | null;
      detail: string;
      status: number;
      title: string;
      type: string;
    };
    Profile: {
      builtin: boolean;
      diff?: components["schemas"]["ProfileChange"][] | null;
      id: string;
      name: string;
      updated_at?: number | null;
      updated_by?: string | null;
      values: { [key: string]: unknown };
    };
    ProfileBody: {
      name: string;
      values: { [key: string]: unknown };
    };
    ProfileChange: {
      class: string;
      current?: number | null;
      key: string;
      profile: number;
    };
    Profiles: {
      items: components["schemas"]["Profile"][];
    };
    /** `POST /raw`: un frame in esadecimale; i comandi vietati li rifiuta il codec. */
    RawBody: {
      hex: string;
    };
    /** Le volte in cui la regola sarebbe scattata sullo storico. */
    Replay: {
      fired: number;
      from: number;
      hits: ({ [key: string]: unknown })[];
      rule_id: string;
      samples: number;
      to: number;
    };
    Requested: {
      requested: boolean;
    };
    ResyncEvent: {
      data: components["schemas"]["ResyncEventData"];
      event: "resync";
    };
    /** L'anello non copre più `Last-Event-ID`: il client ha perso eventi e deve rileggere `/state`. */
    ResyncEventData: {
      last_event_id: number;
      latest: number;
    };
    Rule: {
      actions: components["schemas"]["RuleAction"][];
      conditions?: components["schemas"]["Condition"][];
      cooldown_s?: number;
      id: string;
      name?: string;
      permissions?: components["schemas"]["Permissions"];
      trigger: components["schemas"]["Trigger"];
    };
    RuleAction: {
      body?: string;
      priority?: components["schemas"]["Priority"];
      title: string;
      type: "notify";
    } | {
      duration_s?: number | null;
      key: string;
      type: "command";
    } | {
      key: string;
      type: "write";
      value: number;
    } | {
      name: string;
      type: "macro";
    } | {
      duration_s: number;
      type: "pause";
    };
    RuleDecision: "nothing" | "fire" | "resolve" | "held";
    /** La regola sullo stato attuale, senza agire. */
    RuleDryRun: {
      at: number;
      conditions_hold: boolean;
      decision: components["schemas"]["RuleDecision"];
      note?: string | null;
      rule_id: string;
    };
    RuleEvent: {
      data: components["schemas"]["RuleEventData"];
      event: "rule";
      id: number;
    };
    RuleEventData: {
      macro_id: string;
      plan_id: string;
      state: string;
      ts: number;
    };
    /** Una regola salvata con il suo stato; `rule` è nullo se il JSON salvato non si legge più (`error` dice perché). */
    RuleItem: {
      enabled: boolean;
      error?: string | null;
      id: string;
      rule?: components["schemas"]["Rule"] | null;
    };
    Rules: {
      items: components["schemas"]["RuleItem"][];
    };
    /** Un giro di regola, macro o script: la regola ha `rule_id` e `decision`, la macro `macro_id` e `state`, lo script `script_id` e `decision`. */
    Run: {
      action_ids: number[];
      decision?: string | null;
      detail?: string | null;
      id: number;
      macro_id?: string | null;
      rule_id?: string | null;
      script_id?: string | null;
      state?: string | null;
      ts: number;
    };
    Runs: {
      items: components["schemas"]["Run"][];
    };
    /** Misure in unità SI. */
    Sample: {
      age_s?: number | null;
      alarms: number;
      batt_v: number;
      charge_a: number;
      charge_bits: number;
      output_bits: number;
      pv_v: number;
      stale: boolean;
      temp_batt_c: number;
      temp_int_c: number;
      today_wh: number;
      total_wh: number;
      ts?: number | null;
    };
    SampleEvent: {
      data: components["schemas"]["SampleEventData"];
      event: "sample";
      id: number;
    };
    SampleEventData: {
      derived: components["schemas"]["Derived"];
      sample?: components["schemas"]["Sample"] | null;
    };
    Script: {
      conditions?: components["schemas"]["Condition"][];
      cooldown_s?: number;
      id: string;
      name?: string;
      permissions?: components["schemas"]["Permissions"];
      source: string;
      trigger: components["schemas"]["Trigger"];
    };
    ScriptCheck: {
      error?: string | null;
      ok: boolean;
    };
    /** Anteprima di uno script: avvisi, piani che produrrebbe, log, errore. */
    ScriptDryRun: {
      apply?: components["schemas"]["PlanPreview"] | null;
      at: number;
      elapsed_ms?: number | null;
      error?: string | null;
      log: string[];
      notices: ({ [key: string]: unknown })[];
      plans: components["schemas"]["PlanPreview"][];
      script_id: string;
    };
    ScriptItem: {
      enabled: boolean;
      error?: string | null;
      id: string;
      script?: components["schemas"]["Script"] | null;
    };
    ScriptSource: {
      source: string;
    };
    Scripts: {
      items: components["schemas"]["ScriptItem"][];
    };
    Series: "batt_v" | "pv_v" | "charge_a" | "temp_batt_c";
    SettingsEvent: {
      data: components["schemas"]["SettingsEventData"];
      event: "settings";
      id: number;
    };
    SettingsEventData: {
      source: string;
    };
    SettingsHistory: {
      items: components["schemas"]["SettingsHistoryItem"][];
      next_before?: number | null;
    };
    SettingsHistoryItem: {
      decoded: { [key: string]: unknown };
      source: string;
      ts: number;
    };
    SettingsValues: {
      age_s?: number | null;
      values: { [key: string]: unknown };
    };
    /** Corpo del piano `site`: `{"set": {campo: valore, …}, "reset": ["campo", …]}`. */
    SiteChange: {
      reset?: string[];
      set?: { [key: string]: unknown };
    };
    /** Un campo delle impostazioni di sito che cambia valore o origine. */
    SiteDiff: {
      after: { [key: string]: unknown };
      before: { [key: string]: unknown };
      field: string;
      source: string;
    };
    /** `GET /site` (be-81): i valori in vigore (campi di `SiteValues`), più `sources` e i parametri del modulo. */
    SiteSettings: {
      allow_load_control: boolean;
      charge_range: components["schemas"]["CvRange"];
      cutoff_range: components["schemas"]["CvRange"];
      float_range: components["schemas"]["CvRange"];
      link_power: components["schemas"]["LinkPower"];
      max_block_charge_s: number;
      max_load_off_s: number;
      module: components["schemas"]["SiteValues"];
      poll_idle_s: number;
      poll_live_s: number;
      sim_monthly_cap_mb: number;
      sources: {
        [key: string]: string;
      };
    };
    /** Valori effettivi, con gli stessi nomi in `GET /site` e nel piano. */
    SiteValues: {
      allow_load_control: boolean;
      charge_range: components["schemas"]["CvRange"];
      cutoff_range: components["schemas"]["CvRange"];
      float_range: components["schemas"]["CvRange"];
      link_power: components["schemas"]["LinkPower"];
      max_block_charge_s: number;
      max_load_off_s: number;
      poll_idle_s: number;
      poll_live_s: number;
      sim_monthly_cap_mb: number;
    };
    State: {
      alerts: components["schemas"]["Alert"][];
      derived?: components["schemas"]["Derived"] | null;
      last_error?: string | null;
      link: components["schemas"]["StateLink"];
      sample?: components["schemas"]["Sample"] | null;
      settings?: components["schemas"]["SettingsValues"] | null;
      timed: components["schemas"]["Timed"][];
    };
    StateLink: {
      identity_ok: boolean;
      status: string;
    };
    /** Byte di stato di `B3`. */
    StatusByte: "alarms" | "charge" | "outputs";
    StepBody: {
      duration_s?: number | null;
      key: string;
      type: "command";
    } | {
      key: string;
      type: "write";
      value: number;
    } | {
      type: "clock";
    };
    /** Un evento di `GET /api/v1/stream`. Il discriminante è il nome SSE (`event:`). */
    StreamEvent: components["schemas"]["SampleEvent"] | components["schemas"]["LinkEvent"] | components["schemas"]["SettingsEvent"] | components["schemas"]["ActionEvent"] | components["schemas"]["AlertEvent"] | components["schemas"]["RuleEvent"] | components["schemas"]["HeartbeatEvent"] | components["schemas"]["ResyncEvent"];
    /** Azione a tempo (be-77): `C0 02`/`C0 04` con durata e il comando di ritorno automatico alla scadenza `due`. */
    Timed: {
      actor: string;
      attempts: number;
      detail: string;
      due: number;
      id: number;
      key: string;
      last_try?: number | null;
      plan_id: string;
      revert_key: string;
      started: number;
      state: components["schemas"]["TimedState"];
    };
    TimedList: {
      items: components["schemas"]["Timed"][];
    };
    TimedState: "armed" | "returned" | "return_failed";
    TokenBody: {
      name: string;
      role: string;
      ttl_days?: number | null;
    };
    /** Il token in chiaro compare solo qui. */
    TokenCreated: {
      expires_at: number;
      id: number;
      name: string;
      role: string;
      token: string;
    };
    TokenInfo: {
      created_at: number;
      created_by?: string | null;
      expires_at?: number | null;
      id: number;
      last_used?: number | null;
      name: string;
      role: string;
    };
    Tokens: {
      tokens: components["schemas"]["TokenInfo"][];
    };
    Trigger: {
      for_s?: number;
      op: components["schemas"]["Op"];
      reset?: number | null;
      series: components["schemas"]["Series"];
      type: "threshold";
      value: number;
    } | {
      bit: number;
      byte: components["schemas"]["StatusByte"];
      for_s?: number;
      set?: boolean;
      type: "bit";
    } | {
      from?: components["schemas"]["Phase"] | null;
      to?: components["schemas"]["Phase"] | null;
      type: "phase";
    } | {
      for_s: number;
      type: "no_data";
    } | {
      cron: string;
      type: "cron";
    } | {
      name: string;
      type: "event";
    };
    UnmappedByte: {
      hex: string;
      offset: number;
    };
  };
}

export type Schemas = components["schemas"];
