// Funzioni pure del client Hestia (src/core/api/hestia.ts), sui formati che Hestia scrive davvero.
// uso: pnpm test   (Node ≥ 23.6 esegue il TypeScript senza passi di build)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  hestiaEnrollTotpFresh,
  hestiaGetUser,
  isHestiaUserBanned,
  setHestiaEndpoint,
  setHestiaTokenRenewer,
} from '../src/core/api/hestia.ts';

setHestiaEndpoint('http://hestia.finto/auth/v1', 'anon-finta');

/** `fetch` finto: `handler(method, path, body)` → [stato, corpo]; registra le chiamate. */
function fakeFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace('/auth/v1', '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method || 'GET', path, body, auth: init.headers?.get?.('Authorization') });
    const [status, json] = handler(init.method || 'GET', path, body);
    return new Response(status === 204 ? null : JSON.stringify(json), { status });
  };
  return calls;
}

const NOW = Date.parse('2026-12-13T12:00:00Z');
const banned = (v) => isHestiaUserBanned({ id: 'u', banned_until: v }, NOW);

test('banned_until: assente, vuoto o nel passato = attivo', () => {
  for (const v of [null, undefined, '', '2026-01-01T00:00:00Z', '-infinity']) assert.equal(banned(v), false, String(v));
});

test("banned_until: 'infinity' di Postgres, date lontane o illeggibili = bloccato", () => {
  for (const v of ['infinity', 'Infinity', '2099-01-01T00:00:00Z', '2126-12-13T12:00:00.123456Z', '294276-12-31 23:59:59+00'])
    assert.equal(banned(v), true, v);
});

test('iscrizione TOTP: toglie i non verificati e, se il nome è preso, riprova con data e ora', async () => {
  const names = new Set(['Telefono']); // fattore abbandonato che l'utente non elenca (Hestia senza `factors`)
  const calls = fakeFetch((method, path, body) => {
    if (method === 'DELETE') return [204];
    if (names.has(body.friendly_name))
      return [422, { code: 422, error_code: 'mfa_factor_name_conflict', msg: 'esiste già un fattore con questo nome' }];
    names.add(body.friendly_name);
    return [200, { id: 'f-nuovo', type: 'totp', totp: { qr_code: '', secret: 's', uri: 'otpauth://' } }];
  });
  const known = [
    { id: 'f-vecchio', factor_type: 'totp', status: 'unverified' },
    { id: 'f-buono', factor_type: 'totp', status: 'verified' },
  ];
  const r = await hestiaEnrollTotpFresh('tok', 'Telefono', known, new Date(2026, 11, 13, 9, 5, 7));
  assert.equal(r.id, 'f-nuovo');
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), [
    'DELETE /factors/f-vecchio',
    'POST /factors',
    'POST /factors',
  ]);
  assert.equal(calls[2].body.friendly_name, 'Telefono · 2026-12-13 09:05:07');
});

test('iscrizione TOTP: gli altri errori arrivano al chiamante', async () => {
  fakeFetch(() => [422, { error_code: 'too_many_enrolled_mfa_factors', msg: 'troppi fattori registrati' }]);
  await assert.rejects(hestiaEnrollTotpFresh('tok', 'Telefono', []), { code: 'too_many_enrolled_mfa_factors' });
});

test('401 di Hestia (bad_jwt): rinnova la sessione e riprova una volta', async () => {
  const calls = fakeFetch((_m, _p, _b) =>
    calls.at(-1).auth === 'Bearer nuovo' ? [200, { id: 'u' }] : [401, { error_code: 'bad_jwt', msg: 'invalid JWT' }],
  );
  const renewed = [];
  setHestiaTokenRenewer(async (stale) => (renewed.push(stale), 'nuovo'));
  assert.deepEqual(await hestiaGetUser('vecchio'), { id: 'u' });
  assert.deepEqual(renewed, ['vecchio']);
  assert.deepEqual(calls.map((c) => c.auth), ['Bearer vecchio', 'Bearer nuovo']);

  // Rinnovo impossibile o token nuovo ancora rifiutato: l'errore arriva al chiamante, senza giri infiniti.
  setHestiaTokenRenewer(async () => null);
  await assert.rejects(hestiaGetUser('vecchio'), { status: 401, code: 'bad_jwt' });
  const again = fakeFetch(() => [401, { error_code: 'bad_jwt' }]);
  setHestiaTokenRenewer(async () => 'nuovo');
  await assert.rejects(hestiaGetUser('vecchio'), { status: 401 });
  assert.equal(again.length, 2);

  // GoTrue: 403 `bad_jwt`.
  const gotrue = fakeFetch(() => (gotrue.at(-1).auth === 'Bearer nuovo' ? [200, { id: 'u' }] : [403, { error_code: 'bad_jwt' }]));
  assert.deepEqual(await hestiaGetUser('vecchio'), { id: 'u' });
  setHestiaTokenRenewer(null);
});
