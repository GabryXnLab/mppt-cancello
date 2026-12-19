// Contratto lato client con Hestia (docs/contratto-hestia-2026-12-13.md, §Prevenzione): percorre contro un Hestia usa
// e getta (`contratto-hestia.sh` lo avvia con ~/repos/hestia/scripts/banco-client.sh) i flussi della PWA chiamando le
// funzioni vere di src/core/api/hestia.ts e src/core/auth/jwt.ts, e verifica che ogni campo letto dal client esista
// con tipo e formato giusti. Con --registra salva le risposte (ripulite) in src/sections/access/hestia-registrate.json,
// da cui la demo genera le sue simulazioni (scripts/demo-conforme.test.mjs le confronta).
// Modello: backend/mpptd/tests/it/openapi_conforme.rs.
// uso: HESTIA_URL=… HESTIA_ANON_KEY=… HESTIA_SERVICE_KEY=… node scripts/contratto-hestia.mjs [--registra]
import { createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import {
  HestiaError,
  hestiaAdminCreateUser,
  hestiaAdminListUsers,
  hestiaAdminSetBanned,
  hestiaChallengeFactor,
  hestiaEnrollTotp,
  hestiaEnrollTotpFresh,
  hestiaGetUser,
  hestiaRefresh,
  hestiaSignIn,
  hestiaUpdatePassword,
  hestiaVerifyFactor,
  isHestiaUserBanned,
  setHestiaEndpoint,
  setHestiaTokenRenewer,
} from '../src/core/api/hestia.ts';
import { decodeJwtClaims, freshAuthAt, isProjectAdminClaim } from '../src/core/auth/jwt.ts';

const { HESTIA_URL, HESTIA_ANON_KEY, HESTIA_SERVICE_KEY } = process.env;
if (!HESTIA_URL || !HESTIA_ANON_KEY || !HESTIA_SERVICE_KEY) {
  console.error('servono HESTIA_URL, HESTIA_ANON_KEY e HESTIA_SERVICE_KEY (li dà scripts/contratto-hestia.sh)');
  process.exit(2);
}
setHestiaEndpoint(`${HESTIA_URL}/auth/v1`, HESTIA_ANON_KEY);

/**
 * Scostamenti di Hestia da GoTrue già noti e aggirati dal client: la verifica li segnala e passa. Quando uno sparisce
 * la verifica fallisce, perché l'elenco, l'aggiramento nella PWA e le registrazioni della demo vanno aggiornati.
 */
const KNOWN = {
  factors_missing: 'utente senza `factors` (richiesta hestia 2026-12-13-cancello-factors-in-user)',
  banned_infinity: '`banned_until` = "infinity", non RFC 3339 (richiesta hestia 2026-12-13-cancello-parita-auth-gotrue)',
};
const seen = new Set();
let fails = 0;
const ok = (m) => console.log(`✓ ${m}`);
const ko = (m) => {
  fails++;
  console.log(`✗ ${m}`);
};
const check = (cond, m) => (cond ? ok(m) : ko(m));
const known = (id, present, m) => {
  if (present) {
    seen.add(id);
    console.log(`≈ ${m}: scostamento noto, ${KNOWN[id]}`);
  }
  return present;
};

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const dateOrNull = (v) => v == null || RFC3339.test(v);

/** Campi dell'utente che la PWA legge (HestiaUser in hestia.ts). */
function checkUser(u, where, { factorsExpected = false } = {}) {
  check(isObj(u) && UUID.test(u.id), `${where}: id uuid`);
  check(typeof u.email === 'string' && u.email.includes('@'), `${where}: email`);
  check(isObj(u.app_metadata) && isObj(u.user_metadata), `${where}: app_metadata e user_metadata oggetti`);
  check(RFC3339.test(u.created_at) && dateOrNull(u.last_sign_in_at), `${where}: created_at e last_sign_in_at RFC 3339`);
  if (!known('banned_infinity', u.banned_until === 'infinity', `${where}: banned_until`))
    check(dateOrNull(u.banned_until), `${where}: banned_until assente, null o RFC 3339 (${JSON.stringify(u.banned_until)})`);
  if (u.factors === undefined) {
    if (factorsExpected) known('factors_missing', true, `${where}: factors`);
  } else {
    check(
      Array.isArray(u.factors) &&
        u.factors.every(
          (f) => UUID.test(f.id) && f.factor_type === 'totp' && ['verified', 'unverified'].includes(f.status),
        ),
      `${where}: factors [{id, factor_type, status}]`,
    );
  }
}

function checkSession(s, where) {
  check(typeof s.access_token === 'string' && typeof s.refresh_token === 'string', `${where}: access e refresh token`);
  check(Number.isInteger(s.expires_in) && s.token_type === 'bearer', `${where}: expires_in, token_type`);
  const c = decodeJwtClaims(s.access_token);
  check(c && UUID.test(c.sub) && Number.isInteger(c.iat), `${where}: JWT con sub e iat`);
  check(['aal1', 'aal2'].includes(c?.aal), `${where}: JWT aal`);
  check(
    Array.isArray(c?.amr) && c.amr.length > 0 && c.amr.every((m) => typeof m.method === 'string' && Number.isInteger(m.timestamp)),
    `${where}: JWT amr [{method, timestamp}]`,
  );
  check(isObj(c?.app_metadata), `${where}: JWT app_metadata`);
  return c;
}

/** Errore atteso: stato e `error_code` come li legge describeHestiaError. */
async function expectError(p, status, code, m) {
  try {
    await p;
    ko(`${m}: riuscita invece di ${status} ${code}`);
  } catch (e) {
    check(e instanceof HestiaError && e.status === status && e.code === code, `${m}: ${status} ${code} (${e.status} ${e.code})`);
  }
}

function totp(secret, t = Date.now()) {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secret.replace(/=+$/, '').toUpperCase()) bits += alpha.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const ctr = Buffer.alloc(8);
  ctr.writeBigUInt64BE(BigInt(Math.floor(t / 30000)));
  const h = createHmac('sha1', key).update(ctr).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** API admin di GoTrue con la chiave di servizio: solo per preparare lo scenario, la PWA non la usa. */
async function admin(method, path, body) {
  const res = await fetch(`${HESTIA_URL}/auth/v1/admin/${path}`, {
    method,
    headers: { apikey: HESTIA_SERVICE_KEY, Authorization: `Bearer ${HESTIA_SERVICE_KEY}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`admin ${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

const rec = {};
const PW = 'contratto-pass-1';
const email = `admin-${Date.now()}@banco.local`;

// 1. Accesso con password: sessione, utente, JWT (aal, amr, app_metadata).
const adminUser = await admin('POST', 'users', { email, password: PW, email_confirm: true });
let s = await hestiaSignIn(email, PW);
const c1 = checkSession(s, 'POST /token password');
check(c1.amr?.some((m) => m.method === 'password'), 'JWT amr: password');
checkUser(s.user, 'utente in /token');
checkUser(await hestiaGetUser(s.access_token), 'GET /user');

// 2. Refresh: iat nuovo, amr dell'accesso (caso 3: «accesso recente» da amr, non da iat).
await new Promise((r) => setTimeout(r, 1100));
const before = freshAuthAt(c1);
s = await hestiaRefresh(s.refresh_token);
const c2 = checkSession(s, 'POST /token refresh');
check(c2.iat > c1.iat && freshAuthAt(c2) === before, `refresh: iat rinnovato, accesso (amr) invariato (${before})`);

// 3. 401 con un token non valido: rinnovo col refresh token e una sola ripetizione (caso 5).
let refresh = s.refresh_token;
let renewals = 0;
setHestiaTokenRenewer(async () => {
  renewals++;
  const n = await hestiaRefresh(refresh);
  refresh = n.refresh_token;
  s = n;
  return n.access_token;
});
const viaRenewal = await hestiaGetUser(`${s.access_token.slice(0, -4)}AAAA`);
check(viaRenewal.id === adminUser.id && renewals === 1, `GET /user con firma sbagliata: rinnovo e ripetizione (rinnovi ${renewals})`);
setHestiaTokenRenewer(null);
try {
  await hestiaGetUser(`${s.access_token.slice(0, -4)}AAAA`);
  ko('GET /user con firma sbagliata, senza rinnovo: riuscita');
} catch (e) {
  // hestiaFetch rinnova su 401 (Hestia) o `bad_jwt` (GoTrue, 403): una delle due deve valere.
  check(e.status === 401 || e.code === 'bad_jwt', `GET /user con firma sbagliata: ${e.status} ${e.code} riconosciuto come token scaduto`);
}

// 4. Iscrizione TOTP abbandonata e ripresa con lo stesso nome (caso 4), poi verifica: aal2 e amr totp.
const enroll1 = await hestiaEnrollTotp(s.access_token, 'Telefono');
check(UUID.test(enroll1.id) && enroll1.type === 'totp', 'POST /factors: id, type');
check(
  typeof enroll1.totp?.secret === 'string' && enroll1.totp.uri.startsWith('otpauth://') && typeof enroll1.totp.qr_code === 'string',
  'POST /factors: totp {secret, uri, qr_code}',
);
await expectError(hestiaEnrollTotp(s.access_token, 'Telefono'), 422, 'mfa_factor_name_conflict', 'stesso nome con un non verificato');
const pending = (await hestiaGetUser(s.access_token)).factors ?? [];
const enroll = await hestiaEnrollTotpFresh(s.access_token, 'Telefono', pending);
check(UUID.test(enroll.id), `iscrizione ripresa con hestiaEnrollTotpFresh («${enroll.id.slice(0, 8)}…»)`);
const ch = await hestiaChallengeFactor(s.access_token, enroll.id);
check(UUID.test(ch.id) && Number.isInteger(ch.expires_at), 'POST /factors/{id}/challenge: id, expires_at');
s = await hestiaVerifyFactor(s.access_token, enroll.id, ch.id, totp(enroll.totp.secret));
const c3 = checkSession(s, 'POST /factors/{id}/verify');
check(c3.aal === 'aal2' && c3.amr.some((m) => m.method === 'totp'), 'verify: aal2 e amr totp');
const withFactor = await hestiaGetUser(s.access_token);
checkUser(withFactor, 'GET /user dopo il TOTP', { factorsExpected: true });
if (withFactor.factors) check(withFactor.factors.some((f) => f.id === enroll.id && f.status === 'verified'), 'factors: TOTP verificato');

// 5. Admin del progetto dato dopo l'accesso: il JWT non lo ha finché non si rinnova (caso 6).
await admin('PUT', `users/${adminUser.id}`, { app_metadata: { role: 'admin' } });
check(isProjectAdminClaim(decodeJwtClaims(s.access_token)) === false, 'JWT di prima: app_metadata.role assente');
await expectError(hestiaAdminListUsers(s.access_token), 403, 'not_admin', 'GET /project-admin/users col JWT di prima');
s = await hestiaRefresh(s.refresh_token);
check(isProjectAdminClaim(decodeJwtClaims(s.access_token)), 'JWT rinnovato: app_metadata.role = admin');

// 6. Utenti del progetto: creazione con password provvisoria, elenco, blocco e sblocco (caso 2).
const temp = 'provvisoria-pass-1';
const created = await hestiaAdminCreateUser(s.access_token, `nuovo-${Date.now()}@banco.local`, temp);
checkUser(created, 'POST /project-admin/users');
check(created.user_metadata.temporary_password === true, 'utente creato: user_metadata.temporary_password = true');
const banned = await hestiaAdminSetBanned(s.access_token, created.id, true);
checkUser(banned, 'PUT /project-admin/users/{id} banned');
check(isHestiaUserBanned(banned), `isHestiaUserBanned sul bloccato (${JSON.stringify(banned.banned_until)})`);
const list = await hestiaAdminListUsers(s.access_token);
check(Array.isArray(list.users) && list.users.length >= 2, 'GET /project-admin/users: users[]');
list.users.forEach((u, i) => checkUser(u, `users[${i}]`));
check(isHestiaUserBanned(list.users.find((u) => u.id === created.id)), 'elenco: il bloccato risulta bloccato');
await expectError(hestiaSignIn(created.email, temp), 400, 'user_banned', 'accesso del bloccato');
const unbanned = await hestiaAdminSetBanned(s.access_token, created.id, false);
check(!isHestiaUserBanned(unbanned), 'sbloccato: attivo');
await expectError(hestiaAdminSetBanned(s.access_token, adminUser.id, true), 403, 'cannot_modify_self', 'blocco di sé');

// 7. Primo accesso con la password provvisoria e cambio che la toglie.
const ts = await hestiaSignIn(created.email, temp);
check(ts.user.user_metadata.temporary_password === true, 'primo accesso: temporary_password = true');
const changed = await hestiaUpdatePassword(ts.access_token, 'personale-pass-2', true);
checkUser(changed, 'PUT /user');
check(changed.user_metadata.temporary_password == null, 'dopo il cambio: temporary_password tolta');

for (const id of Object.keys(KNOWN)) {
  if (!seen.has(id)) ko(`scostamento risolto: ${KNOWN[id]}; togli «${id}» da KNOWN, l'aggiramento nella PWA e rigenera le registrazioni`);
}

if (process.argv.includes('--registra')) {
  const clean = (u) => JSON.parse(JSON.stringify(u).replace(/-\d{13}@/g, '@'));
  rec.utente = clean(list.users.find((u) => u.id === adminUser.id));
  rec.utente_provvisorio = clean(created);
  rec.utente_bloccato = clean(banned);
  rec.iscrizione_totp = { ...enroll, totp: { qr_code: '<svg>', secret: '<segreto>', uri: 'otpauth://<uri>' } };
  const out = new URL('../src/sections/access/hestia-registrate.json', import.meta.url);
  const origine = `scripts/contratto-hestia.mjs --registra, Hestia usa e getta (${process.env.HESTIA_REVISION || 'revisione ignota'})`;
  writeFileSync(out, `${JSON.stringify({ _origine: origine, ...rec }, null, 2)}\n`);
  console.log(`registrate: ${out.pathname}`);
}
console.log(fails ? `✗ contratto Hestia: ${fails} ko` : '✓ contratto Hestia: ok');
process.exit(fails ? 1 : 0);
