// La demo (sezione Accessi) simula gli utenti Hestia dalle risposte registrate dal contratto
// (scripts/contratto-hestia.mjs --registra): ogni chiave, tipo e formato degli utenti simulati deve comparire in
// quelle risposte. Fallisce se la demo mostra qualcosa che Hestia non manda (es. `factors` o date in un formato
// diverso), come le simulazioni scritte a mano che nascosero i casi di docs/contratto-hestia-2026-12-13.md.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isHestiaUserBanned } from '../src/core/api/hestia.ts';
import { buildSimulatedHestiaUsers, simulateBan, simulateHestiaUser } from '../src/sections/access/simulatedHestia.ts';

const rec = JSON.parse(readFileSync(new URL('../src/sections/access/hestia-registrate.json', import.meta.url)));
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** Coppie «percorso: forma» di un valore JSON; la forma di una stringa ne dice il formato. */
function shapes(v, path = '', out = new Set()) {
  if (Array.isArray(v)) {
    out.add(`${path}: array`);
    v.forEach((x) => shapes(x, `${path}[]`, out));
  } else if (v !== null && typeof v === 'object') {
    out.add(`${path}: object`);
    for (const [k, x] of Object.entries(v)) shapes(x, path ? `${path}.${k}` : k, out);
  } else if (typeof v === 'string') {
    out.add(`${path}: ${RFC3339.test(v) ? 'date-time' : v === 'infinity' ? 'infinity' : 'string'}`);
  } else {
    out.add(`${path}: ${v === null ? 'null' : typeof v}`);
  }
  return out;
}

const recorded = new Set();
for (const k of ['utente', 'utente_provvisorio', 'utente_bloccato']) shapes(rec[k], '', recorded);

const NOW = 1_800_000_000;
const demo = buildSimulatedHestiaUsers(rec, NOW, 'demo-admin');
demo.push(simulateHestiaUser(rec, { id: 'x', email: 'nuovo@example.com', createdAt: NOW, lastSignInAt: null, temporaryPassword: true }));
demo.push(simulateBan(rec, demo[0], true), simulateBan(rec, demo[2], false));

test('utenti simulati: solo chiavi, tipi e formati delle risposte registrate', () => {
  for (const u of demo) {
    const extra = [...shapes(u)].filter((s) => !recorded.has(s));
    assert.deepEqual(extra, [], `${u.email}: non nelle registrazioni`);
  }
});

test('stati simulati letti come dal vivo: bloccato, provvisorio, admin', () => {
  const [admin, temp, blocked] = demo;
  assert.equal(isHestiaUserBanned(blocked, NOW * 1000), true);
  assert.equal(isHestiaUserBanned(admin, NOW * 1000), false);
  assert.equal(temp.user_metadata.temporary_password, true);
  assert.equal(admin.app_metadata.role, 'admin');
  assert.equal(temp.app_metadata.role, undefined);
});
