// Motore «piano → conferma → esito» con `fetch` finto: la risposta di un piano chiuso, arrivata dopo che se n'è
// aperto un altro, non deve toccare il foglio nuovo. Il motore si carica con Vite (alias e import senza estensione).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const server = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  configFile: false,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  appType: 'custom',
});
after(() => server.close());

/** Richieste in attesa: la prova decide quando e in che ordine rispondere. */
const pending = [];
globalThis.fetch = (url) =>
  new Promise((resolve) => {
    pending.push({
      url: String(url),
      reply: (body) => resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })),
    });
  });

/** Toglie dalla coda la richiesta il cui indirizzo finisce con `suffix`, appena parte. */
async function take(suffix) {
  for (let i = 0; i < 100; i++) {
    const at = pending.findIndex((r) => r.url.endsWith(suffix));
    if (at >= 0) return pending.splice(at, 1)[0];
    await new Promise((r) => setImmediate(r));
  }
  throw new Error(`nessuna richiesta ${suffix}`);
}

const engine = await server.ssrLoadModule('/src/core/plan/engine.ts');

const auth = await server.ssrLoadModule('/src/core/auth/store.ts');
auth.authMe.value = { kind: 'user', sub: 'u', role: 'admin' };

const plan = (id) => ({
  id,
  expires: 4_000_000_000,
  requires: { role: 'viewer', confirm: false, phrase: false, recent: false, aal2: false },
  steps: [],
  warnings: [],
});

test('il piano chiuso che risponde in ritardo non sostituisce quello nuovo', async () => {
  const a = engine.openPlanFromSteps([]);
  const first = await take('/actions/plan');
  engine.closePlanSheet();
  const b = engine.openPlanFromSteps([]);
  const second = await take('/actions/plan');
  second.reply(plan('B'));
  await b;
  first.reply(plan('A'));
  await a;
  assert.equal(engine.currentPlan.value.id, 'B');
  assert.equal(engine.planLifecycle.value, 'reviewing');
});

test("l'esito di un apply non finisce nel foglio aperto dopo", async () => {
  const done = [];
  const a = engine.openPlanFromSteps([], { onDone: () => done.push('A') });
  (await take('/actions/plan')).reply(plan('A'));
  await a;
  const applying = engine.submitCurrentPlan();
  const apply = await take('/actions/A/apply');
  engine.closePlanSheet();
  const b = engine.openPlanFromSteps([], { onDone: () => done.push('B') });
  (await take('/actions/plan')).reply(plan('B'));
  await b;
  apply.reply({ plan_id: 'A', state: 'applied', steps: [], timed: [] });
  await applying;
  assert.equal(engine.planLifecycle.value, 'reviewing');
  assert.equal(engine.appliedResult.value, null);
  assert.deepEqual(done, ['A']);
});
