import { useEffect, useState } from 'preact/hooks';
import { ApiError, putProfile } from '@/core/api/client';
import type { DeviceLimits, DeviceParamSchema, Schemas } from '@/core/api/types';
import { fmtHhmm, riskColorVar, riskLabel } from '@/core/format';
import {
  BASELINE_ID,
  computeProfileParamBounds,
  descriptorFromSchemaParam,
  evaluateRelevanceInValues,
  FALLBACK_PARAMS,
  formatBoundsLabel,
  formatCodeHex,
  formatDescriptorValue,
  isValidHhmm,
  PARAM_GROUPS,
  parseScaledInput,
  resolveParamDescriptor,
  slugifyProfileName,
  VALID_SLUG_RE,
  type ParamDescriptor,
} from './profileMeta';
import styles from './ProfilesSection.module.css';

interface ProfileEditorProps {
  mode: 'create' | 'edit';
  sourceProfile: Schemas['Profile'] | null;
  initialSourceKind: 'b2' | 'duplicate' | 'edit';
  allProfiles: Schemas['Profile'][];
  baselineProfile: Schemas['Profile'] | null;
  schemaParams: DeviceParamSchema[] | null;
  limits?: DeviceLimits;
  onCancel: () => void;
  onSaved: (profile: Schemas['Profile']) => void;
}

function clamp(n: number, lo: number, hi: number): number {
  if (hi < lo) return lo;
  return Math.max(lo, Math.min(hi, n));
}

function extractNumericValues(raw: Record<string, unknown> | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = Math.round(v);
    }
  }
  return out;
}

function captureFromB2(descriptors: ParamDescriptor[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of descriptors) {
    if (typeof d.current === 'number' && Number.isFinite(d.current)) {
      out[d.key] = Math.round(d.current);
    }
  }
  return out;
}

function buildDefaultDraftValues(
  descriptors: ParamDescriptor[],
  baselineProfile: Schemas['Profile'] | null,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of descriptors) {
    if (typeof d.current === 'number') {
      out[d.key] = Math.round(d.current);
    } else if (typeof baselineProfile?.values?.[d.key] === 'number') {
      out[d.key] = Math.round(baselineProfile.values[d.key] as number);
    } else {
      out[d.key] = clamp(d.effectiveMin, d.min, d.max);
    }
  }
  return out;
}

function ParamValueInput({
  desc,
  value,
  effMin,
  effMax,
  onChange,
}: {
  desc: ParamDescriptor;
  value: number;
  effMin: number;
  effMax: number;
  onChange: (next: number) => void;
}) {
  const [text, setText] = useState<string>(() =>
    desc.kind === 'cv' || desc.kind === 'ca' ? (value / 100).toFixed(2) : String(value),
  );

  useEffect(() => {
    setText(desc.kind === 'cv' || desc.kind === 'ca' ? (value / 100).toFixed(2) : String(value));
  }, [value, desc.kind]);

  if (desc.kind === 'enum') {
    return (
      <div class={styles.enumGroup} role="group" aria-label={desc.labelIt}>
        {desc.values.map((opt) => {
          const active = value === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              class={`${styles.enumBtn} ${active ? styles.enumBtnActive : ''}`}
              onClick={() => onChange(opt.value)}
            >
              {opt.label.it}
            </button>
          );
        })}
      </div>
    );
  }

  if (desc.kind === 'flags') {
    return (
      <div class={styles.enumGroup} role="group" aria-label={desc.labelIt}>
        {desc.values.map((opt) => {
          const checked = (value & opt.value) !== 0;
          return (
            <button
              key={opt.value}
              type="button"
              class={`${styles.enumBtn} ${checked ? styles.enumBtnActive : ''}`}
              aria-pressed={checked}
              onClick={() => onChange(value ^ opt.value)}
            >
              <span>{checked ? '✓ ' : ''}</span>
              <span>{opt.label.it}</span>
            </button>
          );
        })}
      </div>
    );
  }

  if (desc.kind === 'hhmm') {
    const safeVal = isValidHhmm(value) ? value : 0;
    const hour = Math.floor(safeVal / 100);
    const minute = safeVal % 100;
    const setHm = (h: number, m: number) => {
      const nh = ((h % 24) + 24) % 24;
      const nm = ((m % 60) + 60) % 60;
      const encoded = nh * 100 + nm;
      if (isValidHhmm(encoded)) onChange(encoded);
    };
    return (
      <div class={styles.stepperRow}>
        <input
          type="time"
          class={`${styles.timeInput} tnum`}
          value={fmtHhmm(safeVal)}
          aria-label={desc.labelIt}
          onChange={(e) => {
            const parts = (e.target as HTMLInputElement).value.split(':');
            if (parts.length !== 2) return;
            const h = Number(parts[0]);
            const m = Number(parts[1]);
            if (Number.isInteger(h) && Number.isInteger(m)) setHm(h, m);
          }}
        />
        <button type="button" class={styles.stepBtn} onClick={() => setHm(hour, minute - 15)}>
          −15m
        </button>
        <button type="button" class={styles.stepBtn} onClick={() => setHm(hour, minute + 15)}>
          +15m
        </button>
        <button type="button" class={styles.stepBtn} onClick={() => setHm(hour - 1, minute)}>
          −1h
        </button>
        <button type="button" class={styles.stepBtn} onClick={() => setHm(hour + 1, minute)}>
          +1h
        </button>
      </div>
    );
  }

  if (desc.kind === 'cv' || desc.kind === 'ca') {
    const isVolt = desc.kind === 'cv';
    const bigStep = isVolt ? 10 : 500;
    const smallStep = isVolt ? 1 : 100;
    const bigLabel = isVolt ? '0.10 V' : '5 A';
    const smallLabel = isVolt ? '0.01 V' : '1 A';

    const apply = (next: number) => {
      onChange(clamp(Math.round(next), effMin, effMax));
    };

    const commitText = () => {
      const parsed = parseScaledInput(text);
      if (parsed === null) {
        setText((value / 100).toFixed(2));
        return;
      }
      onChange(parsed);
    };

    return (
      <div class={styles.controlStack}>
        <div class={styles.stepperRow}>
          <button
            type="button"
            class={styles.stepBtn}
            disabled={value <= effMin}
            onClick={() => apply(value - bigStep)}
          >
            −{bigLabel}
          </button>
          <button
            type="button"
            class={styles.stepBtn}
            disabled={value <= effMin}
            onClick={() => apply(value - smallStep)}
          >
            −{smallLabel}
          </button>
          <div class={styles.unitInputWrap}>
            <input
              type="text"
              inputMode="decimal"
              class={`${styles.numInput} tnum`}
              value={text}
              aria-label={desc.labelIt}
              onInput={(e) => setText((e.target as HTMLInputElement).value)}
              onBlur={commitText}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitText();
                }
              }}
            />
            <span class={`${styles.inputUnit} mono`}>{desc.unit}</span>
          </div>
          <button
            type="button"
            class={styles.stepBtn}
            disabled={value >= effMax}
            onClick={() => apply(value + smallStep)}
          >
            +{smallLabel}
          </button>
          <button
            type="button"
            class={styles.stepBtn}
            disabled={value >= effMax}
            onClick={() => apply(value + bigStep)}
          >
            +{bigLabel}
          </button>
        </div>

        {effMax > effMin && (
          <input
            type="range"
            class={styles.rangeSlider}
            min={effMin}
            max={effMax}
            step={isVolt ? 1 : 10}
            value={clamp(value, effMin, effMax)}
            aria-label={`Cursore ${desc.labelIt}`}
            onInput={(e) => {
              const n = Number((e.target as HTMLInputElement).value);
              if (Number.isFinite(n)) apply(n);
            }}
          />
        )}
      </div>
    );
  }

  // int o raw
  const applyInt = (next: number) => {
    onChange(clamp(Math.round(next), effMin, effMax));
  };

  const commitInt = () => {
    const n = Number(text.trim());
    if (!Number.isFinite(n)) {
      setText(String(value));
      return;
    }
    onChange(Math.round(n));
  };

  return (
    <div class={styles.stepperRow}>
      <button
        type="button"
        class={styles.stepBtn}
        disabled={value <= effMin}
        onClick={() => applyInt(value - 5)}
      >
        −5
      </button>
      <button
        type="button"
        class={styles.stepBtn}
        disabled={value <= effMin}
        onClick={() => applyInt(value - 1)}
      >
        −1
      </button>
      <div class={styles.unitInputWrap}>
        <input
          type="number"
          step={desc.step || 1}
          min={effMin}
          max={effMax}
          class={`${styles.numInput} tnum`}
          value={text}
          aria-label={desc.labelIt}
          onInput={(e) => setText((e.target as HTMLInputElement).value)}
          onBlur={commitInt}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitInt();
            }
          }}
        />
        {desc.unit && <span class={`${styles.inputUnit} mono`}>{desc.unit}</span>}
      </div>
      <button
        type="button"
        class={styles.stepBtn}
        disabled={value >= effMax}
        onClick={() => applyInt(value + 1)}
      >
        +1
      </button>
      <button
        type="button"
        class={styles.stepBtn}
        disabled={value >= effMax}
        onClick={() => applyInt(value + 5)}
      >
        +5
      </button>
    </div>
  );
}

export function ProfileEditor({
  mode,
  sourceProfile,
  initialSourceKind,
  allProfiles,
  baselineProfile,
  schemaParams,
  limits,
  onCancel,
  onSaved,
}: ProfileEditorProps) {
  const schemaByKey = new Map((schemaParams || []).map((p) => [p.key, p]));

  // Costruisce lista descrittori ordinata (schema o fallback + chiavi extra di sourceProfile)
  const baseDescriptors: ParamDescriptor[] = schemaParams?.length
    ? schemaParams.map(descriptorFromSchemaParam)
    : FALLBACK_PARAMS.map((f) => resolveParamDescriptor(f.key, schemaByKey));

  const extraKeys = Object.keys(sourceProfile?.values || {}).filter(
    (k) => !baseDescriptors.some((d) => d.key === k),
  );
  const allDescriptors: ParamDescriptor[] = [
    ...baseDescriptors,
    ...extraKeys.sort().map((k) => resolveParamDescriptor(k, schemaByKey)),
  ];

  const b2Captured = captureFromB2(allDescriptors);
  const canCaptureB2 = Object.keys(b2Captured).length > 0;

  const [name, setName] = useState<string>(() => {
    if (mode === 'edit' && sourceProfile) return sourceProfile.name;
    if (initialSourceKind === 'duplicate' && sourceProfile) return `${sourceProfile.name} (copia)`;
    if (initialSourceKind === 'b2') return 'Istantanea B2 attuale';
    return '';
  });

  const [slug, setSlug] = useState<string>(() => {
    if (mode === 'edit' && sourceProfile) return sourceProfile.id;
    if (initialSourceKind === 'duplicate' && sourceProfile) {
      return slugifyProfileName(`${sourceProfile.id}-copia`);
    }
    if (initialSourceKind === 'b2') {
      return 'istantanea-b2';
    }
    return '';
  });

  const [slugTouched, setSlugTouched] = useState<boolean>(mode === 'edit' || initialSourceKind !== 'b2');

  const [draftValues, setDraftValues] = useState<Record<string, number>>(() => {
    const base = buildDefaultDraftValues(allDescriptors, baselineProfile);
    if (initialSourceKind === 'b2' && canCaptureB2) {
      return { ...base, ...b2Captured };
    }
    if (sourceProfile) {
      return { ...base, ...extractNumericValues(sourceProfile.values) };
    }
    return base;
  });

  const [includedKeys, setIncludedKeys] = useState<Set<string>>(() => {
    if ((mode === 'edit' || initialSourceKind === 'duplicate') && sourceProfile) {
      const keys = Object.keys(sourceProfile.values || {});
      return new Set(keys.length > 0 ? keys : allDescriptors.map((d) => d.key));
    }
    if (initialSourceKind === 'b2' && canCaptureB2) {
      return new Set(Object.keys(b2Captured));
    }
    return new Set(allDescriptors.map((d) => d.key));
  });

  const [dupTargetId, setDupTargetId] = useState<string>(
    sourceProfile?.id || allProfiles[0]?.id || BASELINE_ID,
  );
  const [filterHint, setFilterHint] = useState<string | null>(null);
  const [saveBusy, setSaveBusy] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const handleNameChange = (nextName: string) => {
    setName(nextName);
    if (mode === 'create' && !slugTouched) {
      setSlug(slugifyProfileName(nextName));
    }
  };

  const handleCaptureB2 = () => {
    setFilterHint(null);
    if (!canCaptureB2) return;
    setDraftValues((prev) => ({ ...prev, ...b2Captured }));
    setIncludedKeys(new Set(Object.keys(b2Captured)));
  };

  const handleDuplicateFrom = (profileId: string) => {
    setFilterHint(null);
    const target = allProfiles.find((p) => p.id === profileId);
    if (!target) return;
    const nums = extractNumericValues(target.values);
    setDraftValues((prev) => ({ ...prev, ...nums }));
    const keys = Object.keys(nums);
    if (keys.length > 0) {
      setIncludedKeys(new Set(keys));
    }
    if (mode === 'create' && !name.trim()) {
      const nextName = `${target.name} (copia)`;
      setName(nextName);
      if (!slugTouched) setSlug(slugifyProfileName(`${target.id}-copia`));
    }
  };

  const handleIncludeAll = () => {
    setFilterHint(null);
    setIncludedKeys(new Set(allDescriptors.map((d) => d.key)));
  };

  const handleIncludeOnlyB2Diffs = () => {
    if (!canCaptureB2) return;
    const changed = allDescriptors
      .filter((d) => typeof d.current === 'number' && draftValues[d.key] !== d.current)
      .map((d) => d.key);
    if (changed.length === 0) {
      setFilterHint(
        'Nessun valore in bozza differisce dall’attuale B2: modifica almeno un parametro oppure includi tutti.',
      );
      return;
    }
    setFilterHint(null);
    setIncludedKeys(new Set(changed));
  };

  const toggleIncludeKey = (key: string) => {
    setFilterHint(null);
    setIncludedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        if (next.size <= 1) {
          setFilterHint('Un profilo deve contenere almeno un parametro.');
          return prev;
        }
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const cleanSlug = slug.trim().toLowerCase();
  const cleanName = name.trim();
  const slugConflict =
    mode === 'create' &&
    cleanSlug !== BASELINE_ID &&
    allProfiles.some((p) => p.id === cleanSlug);

  // Validazione guidata su tutti i parametri inclusi
  const paramErrors = new Map<string, string>();
  const paramBoundsMap = new Map<string, { min: number; max: number; hint: string | null }>();

  for (const desc of allDescriptors) {
    const bounds = computeProfileParamBounds(desc, limits, schemaByKey, draftValues);
    paramBoundsMap.set(desc.key, bounds);

    if (!includedKeys.has(desc.key)) continue;

    const val = draftValues[desc.key];
    if (typeof val !== 'number' || !Number.isInteger(val)) {
      paramErrors.set(desc.key, 'Valore intero non valido');
      continue;
    }
    if (desc.kind === 'hhmm' && !isValidHhmm(val)) {
      paramErrors.set(desc.key, 'Orario non valido (hhmm)');
      continue;
    }
    if (desc.kind === 'enum' && desc.values.length > 0 && !desc.values.some((o) => o.value === val)) {
      paramErrors.set(desc.key, 'Valore non presente fra le opzioni consentite');
      continue;
    }
    if (bounds.max < bounds.min) {
      paramErrors.set(
        desc.key,
        `Intervallo effettivo incompatibile con i vincoli accoppiati (${formatBoundsLabel(bounds.min, desc)} .. ${formatBoundsLabel(bounds.max, desc)})`,
      );
      continue;
    }
    if (val < bounds.min || val > bounds.max) {
      paramErrors.set(
        desc.key,
        `Fuori dai limiti effettivi (${formatBoundsLabel(bounds.min, desc)} – ${formatBoundsLabel(bounds.max, desc)})`,
      );
      continue;
    }
    if (desc.step > 1 && (val - desc.min) % desc.step !== 0) {
      paramErrors.set(desc.key, `Deve rispettare il passo ${desc.step}`);
    }
  }

  let identityError: string | null = null;
  if (!cleanName || cleanName.length > 80) {
    identityError = 'Inserisci un nome profilo (1–80 caratteri).';
  } else if (mode === 'create') {
    if (!cleanSlug) {
      identityError = 'Inserisci un ID slug (es. inverno-conservativo).';
    } else if (cleanSlug === BASELINE_ID) {
      identityError = 'L’ID «baseline» è riservato alla pietra miliare di sistema.';
    } else if (!VALID_SLUG_RE.test(cleanSlug)) {
      identityError = 'ID slug non valido: usa solo minuscole a–z, cifre 0–9 e trattini (-), max 40.';
    }
  }

  const canSubmit =
    !saveBusy &&
    !identityError &&
    includedKeys.size > 0 &&
    paramErrors.size === 0;

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    if (!canSubmit) return;

    const payloadValues: Record<string, number> = {};
    for (const desc of allDescriptors) {
      if (includedKeys.has(desc.key)) {
        payloadValues[desc.key] = draftValues[desc.key];
      }
    }

    setSaveBusy(true);
    setSaveError(null);
    try {
      const targetId = mode === 'edit' && sourceProfile ? sourceProfile.id : cleanSlug;
      const saved = await putProfile(targetId, {
        name: cleanName,
        values: payloadValues,
      });
      onSaved(saved);
    } catch (err) {
      if (err instanceof ApiError) {
        setSaveError(`${err.title}: ${err.detail}`);
      } else {
        setSaveError(err instanceof Error ? err.message : 'Salvataggio non riuscito');
      }
    } finally {
      setSaveBusy(false);
    }
  };

  // Raggruppamento dei descrittori
  const assignedKeys = new Set<string>();
  const groupedSections: Array<{ id: string; title: string; items: ParamDescriptor[] }> = [];
  for (const grp of PARAM_GROUPS) {
    const items = allDescriptors.filter((d) => {
      if (grp.keys.has(d.key)) {
        assignedKeys.add(d.key);
        return true;
      }
      return false;
    });
    if (items.length > 0) groupedSections.push({ id: grp.id, title: grp.title, items });
  }
  const extraItems = allDescriptors.filter((d) => !assignedKeys.has(d.key));
  if (extraItems.length > 0) {
    groupedSections.push({ id: 'extra', title: 'Altri parametri del registro', items: extraItems });
  }

  const b2DiffCount = canCaptureB2
    ? allDescriptors.filter(
        (d) =>
          includedKeys.has(d.key) &&
          typeof d.current === 'number' &&
          draftValues[d.key] !== d.current,
      ).length
    : null;

  return (
    <form class={styles.editorShell} onSubmit={(e) => void handleSubmit(e)}>
      <div class={styles.editorHeader}>
        <div>
          <div class="label-tech">
            {mode === 'edit' ? `MODIFICA PROFILO · ${sourceProfile?.id}` : 'CREAZIONE NUOVO PROFILO'}
          </div>
          <h2 class={styles.editorTitle}>
            {mode === 'edit' ? `Rinomina o modifica «${sourceProfile?.name}»` : 'Configura un profilo'}
          </h2>
        </div>

        <button type="button" class={styles.secondaryBtn} onClick={onCancel}>
          Torna alla matrice
        </button>
      </div>

      {/* Barra rapida di pre-compilazione */}
      <div class={styles.editorPresetBar}>
        <button
          type="button"
          class={styles.presetBtn}
          disabled={!canCaptureB2}
          onClick={handleCaptureB2}
          title={
            canCaptureB2
              ? 'Carica tutte le impostazioni correnti B2 lette dal regolatore'
              : 'Disponibile solo dopo lettura B2 (device/schema)'
          }
        >
          Cattura dalle impostazioni attuali B2
        </button>

        <div class={styles.dupCluster}>
          <select
            class={styles.dupSelect}
            aria-label="Profilo da duplicare"
            value={dupTargetId}
            onChange={(e) => setDupTargetId((e.target as HTMLSelectElement).value)}
          >
            {allProfiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.id})
              </option>
            ))}
          </select>
          <button
            type="button"
            class={styles.presetBtn}
            onClick={() => handleDuplicateFrom(dupTargetId)}
          >
            Duplica profilo selezionato
          </button>
        </div>

        <div class={styles.presetRight}>
          <button type="button" class={styles.miniActionBtn} onClick={handleIncludeAll}>
            Includi tutti ({allDescriptors.length})
          </button>
          <button
            type="button"
            class={styles.miniActionBtn}
            disabled={!canCaptureB2}
            onClick={handleIncludeOnlyB2Diffs}
          >
            Solo differenti da B2
          </button>
        </div>
      </div>

      {filterHint && <div class={styles.noticeCautionStrip}>{filterHint}</div>}

      {/* Identità profilo */}
      <div class={styles.identityGrid}>
        <label class={styles.fieldGroup}>
          <span class="label-tech">NOME PROFILO (1–80 CAR.)</span>
          <input
            type="text"
            maxLength={80}
            class={styles.textInput}
            placeholder="es. Inverno conservativo"
            value={name}
            onInput={(e) => handleNameChange((e.target as HTMLInputElement).value)}
            required
          />
        </label>

        <label class={styles.fieldGroup}>
          <span class="label-tech">ID SLUG (MINUSCOLE, CIFRE, TRATTINI)</span>
          <input
            type="text"
            maxLength={40}
            class={`${styles.textInput} mono`}
            placeholder="es. inverno-conservativo"
            value={slug}
            disabled={mode === 'edit'}
            onInput={(e) => {
              setSlugTouched(true);
              setSlug((e.target as HTMLInputElement).value.toLowerCase());
            }}
            required
          />
          <span class={styles.fieldHint}>
            {mode === 'edit'
              ? 'L’ID non cambia in modifica; usa «Duplica» per creare un nuovo ID.'
              : slugConflict
                ? 'Esiste già un profilo utente con questo ID: salvando verrà aggiornato.'
                : 'Massimo 40 caratteri (`a-z`, `0-9`, `-`). `baseline` è riservato.'}
          </span>
        </label>
      </div>

      {identityError && <div class={styles.noticeErrorStrip}>{identityError}</div>}

      {/* Parametri guidati */}
      <div class={styles.editorGroups}>
        {groupedSections.map((grp) => (
          <div key={grp.id} class={styles.editorGroupBox}>
            <div class={styles.editorGroupHead}>
              <span class="label-tech">{grp.title}</span>
              <span class={`${styles.editorGroupCount} tnum`}>
                {grp.items.filter((d) => includedKeys.has(d.key)).length}/{grp.items.length} inclusi
              </span>
            </div>

            <div class={styles.editorParamList}>
              {grp.items.map((desc) => {
                const included = includedKeys.has(desc.key);
                const val = draftValues[desc.key] ?? desc.effectiveMin;
                const bounds = paramBoundsMap.get(desc.key) || {
                  min: desc.effectiveMin,
                  max: desc.effectiveMax,
                  hint: null,
                };
                const errText = paramErrors.get(desc.key);
                const codeHex = formatCodeHex(desc.code);
                const relevance = evaluateRelevanceInValues(desc, draftValues, schemaByKey);
                const baselineVal = baselineProfile?.values?.[desc.key];
                const differsFromCurrent =
                  typeof desc.current === 'number' && val !== desc.current;

                return (
                  <div
                    key={desc.key}
                    class={`${styles.editorParamRow} ${!included ? styles.editorParamExcluded : ''} ${
                      errText ? styles.editorParamInvalid : ''
                    }`}
                  >
                    <div class={styles.editorParamTop}>
                      <div class={styles.editorParamInfo}>
                        <div class={styles.rowTitleLine}>
                          <span class={styles.rowLabel}>{desc.labelIt}</span>
                          <span
                            class={styles.rowRiskChip}
                            style={{ color: riskColorVar(desc.riskClass), borderColor: 'var(--line-hair)' }}
                          >
                            {riskLabel(desc.riskClass)}
                          </span>
                          {included && differsFromCurrent && (
                            <span class={styles.modifiedPill}>Δ B2</span>
                          )}
                        </div>
                        <div class={styles.rowTechLine}>
                          <span class="mono">{desc.key}</span>
                          {codeHex && <span class="mono">· {codeHex}</span>}
                          {typeof desc.current === 'number' && (
                            <span class="tnum">
                              · B2 attuale: {formatDescriptorValue(desc.current, desc)}
                            </span>
                          )}
                          {baselineVal !== undefined && (
                            <span class="tnum">
                              · baseline: {formatDescriptorValue(baselineVal, desc)}
                            </span>
                          )}
                        </div>
                        {!relevance.relevant && relevance.reason && (
                          <div class={styles.rowNoteWarn}>{relevance.reason}</div>
                        )}
                        {desc.note && <div class={styles.editorParamNote}>{desc.note}</div>}
                      </div>

                      <button
                        type="button"
                        class={`${styles.includeToggle} ${included ? styles.includeToggleOn : ''}`}
                        aria-pressed={included}
                        onClick={() => toggleIncludeKey(desc.key)}
                      >
                        {included ? 'Incluso' : 'Escluso'}
                      </button>
                    </div>

                    {included && (
                      <div class={styles.editorParamControl}>
                        <ParamValueInput
                          desc={desc}
                          value={val}
                          effMin={bounds.min}
                          effMax={bounds.max}
                          onChange={(next) =>
                            setDraftValues((prev) => ({
                              ...prev,
                              [desc.key]: next,
                            }))
                          }
                        />

                        <div class={`${styles.boundsLine} tnum`}>
                          <span>
                            Min eff. {formatBoundsLabel(bounds.min, desc)} · Max eff.{' '}
                            {formatBoundsLabel(bounds.max, desc)}
                          </span>
                          {bounds.hint && <span class={styles.boundsHint}>{bounds.hint}</span>}
                        </div>

                        {errText && (
                          <div class={styles.paramErrorLine}>
                            <span>{errText}</span>
                            {bounds.max >= bounds.min && (
                              <button
                                type="button"
                                class={styles.clampFixBtn}
                                onClick={() =>
                                  setDraftValues((prev) => ({
                                    ...prev,
                                    [desc.key]: clamp(val, bounds.min, bounds.max),
                                  }))
                                }
                              >
                                Adatta a {formatBoundsLabel(clamp(val, bounds.min, bounds.max), desc)}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {saveError && <div class={styles.noticeErrorStrip}>{saveError}</div>}

      <footer class={styles.editorFooter}>
        <div class={`${styles.editorSummary} tnum`}>
          <span>
            <strong>{includedKeys.size}</strong> parametri inclusi
          </span>
          {b2DiffCount !== null && (
            <span>
              · <strong>{b2DiffCount}</strong> delta rispetto a B2
            </span>
          )}
          {paramErrors.size > 0 && (
            <span class={styles.editorErrCount}>
              · {paramErrors.size} valori fuori limite
            </span>
          )}
        </div>

        <div class={styles.editorFooterActions}>
          <button type="button" class={styles.secondaryBtn} onClick={onCancel} disabled={saveBusy}>
            Annulla
          </button>
          <button type="submit" class={styles.primaryBtn} disabled={!canSubmit}>
            {saveBusy
              ? 'Salvataggio…'
              : mode === 'edit'
                ? 'Salva modifiche'
                : 'Crea profilo'}
          </button>
        </div>
      </footer>
    </form>
  );
}
