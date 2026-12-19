// Attestazioni del JWT di Hestia lette dalla PWA (src/core/auth/jwt.ts): accesso recente e admin del progetto.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeJwtClaims, freshAuthAt, isProjectAdminClaim } from '../src/core/auth/jwt.ts';

const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (claims) => `${b64url({ alg: 'ES256', kid: 'k' })}.${b64url(claims)}.firma`;
const NOW = 1_800_000_000;

test('token rinnovato col refresh: iat nuovo, accesso vecchio (amr) = non recente', () => {
  const c = decodeJwtClaims(jwt({ iat: NOW, amr: [{ method: 'password', timestamp: NOW - 3600 }] }));
  assert.equal(freshAuthAt(c), NOW - 3600);
});

test('accesso recente: il più nuovo fra password, TOTP e passkey; otp/oauth non contano', () => {
  const amr = [
    { method: 'otp', timestamp: NOW },
    { method: 'totp', timestamp: NOW - 20 },
    { method: 'password', timestamp: NOW - 900 },
  ];
  assert.equal(freshAuthAt(decodeJwtClaims(jwt({ iat: NOW, amr }))), NOW - 20);
  assert.equal(freshAuthAt(decodeJwtClaims(jwt({ iat: NOW }))), null);
  assert.equal(freshAuthAt(null), null);
});

test('admin del progetto dal claim app_metadata.role, con caratteri non ASCII nel payload', () => {
  assert.equal(isProjectAdminClaim(decodeJwtClaims(jwt({ app_metadata: { role: 'admin' }, email: 'è@x' }))), true);
  assert.equal(isProjectAdminClaim(decodeJwtClaims(jwt({ app_metadata: { provider: 'email' } }))), false);
  assert.equal(decodeJwtClaims('non-un-jwt'), null);
});
