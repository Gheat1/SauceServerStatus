const test = require('node:test');
const assert = require('node:assert');
const { Monitor } = require('../src/monitor');

// A monitor driven by a script: each step is 'ok', 'fail' (Shredsauce down,
// we are online) or 'blind' (our own connection is down).
function rig(state) {
  let clock = 1_000_000;
  let step = 'ok';
  const m = new Monitor({
    probeTarget: async () => ({ ok: step === 'ok', ms: 5 }),
    probeControl: async () => step !== 'blind',
    now: () => clock,
    state,
  });
  const run = async (...steps) => {
    const said = [];
    for (step of steps) {
      clock += 60_000;
      await m.tick();
      const p = m.pending();
      if (p) { said.push(p); m.markAnnounced(); }
    }
    return said;
  };
  return { m, run };
}

test('healthy site says nothing', async () => {
  const { run } = rig();
  assert.deepStrictEqual(await run('ok', 'ok', 'ok', 'ok'), []);
});

test('a blip of one or two failures says nothing', async () => {
  const { m, run } = rig();
  assert.deepStrictEqual(await run('ok', 'fail', 'fail', 'ok', 'fail', 'ok'), []);
  assert.strictEqual(m.state.status, 'up');
});

test('three failures in a row announce down, then back up with the outage length', async () => {
  const { run } = rig();
  const said = await run('fail', 'fail', 'fail', 'fail', 'ok', 'ok');
  assert.deepStrictEqual(said.map((p) => p.status), ['down', 'up']);
  assert.strictEqual(said[1].outageMs, 5 * 60_000); // first failure -> confirmed up
});

test('our own outage never reports Shredsauce down, nor "back up" afterwards', async () => {
  const { m, run } = rig();
  const said = await run('ok', 'blind', 'blind', 'blind', 'blind', 'blind', 'ok', 'ok');
  assert.deepStrictEqual(said, []);
  assert.strictEqual(m.state.status, 'up');
});

test('blind checks do not count towards the down threshold', async () => {
  const { m, run } = rig();
  assert.deepStrictEqual(await run('fail', 'fail', 'blind', 'fail', 'fail'), []);
  assert.strictEqual(m.state.status, 'up');
});

test('restart while up: quiet', async () => {
  const { run } = rig({ status: 'up', announced: 'up', since: 1 });
  assert.deepStrictEqual(await run('ok', 'ok'), []);
});

test('restart while a reported outage is still going: quiet until it recovers', async () => {
  const { run } = rig({ status: 'down', announced: 'down', since: 500_000, downSince: 500_000 });
  assert.deepStrictEqual(await run('fail', 'fail'), []);
  const said = await run('ok', 'ok');
  assert.deepStrictEqual(said.map((p) => p.status), ['up']);
});

test('a down that could not be posted is still owed, and is dropped if it recovers first', async () => {
  let step = 'fail';
  const m = new Monitor({
    probeTarget: async () => ({ ok: step === 'ok', ms: 5 }),
    probeControl: async () => true,
  });
  for (let i = 0; i < 3; i++) await m.tick();
  assert.strictEqual(m.pending().status, 'down'); // Discord unreachable: never marked announced
  step = 'ok';
  await m.tick(); await m.tick();
  assert.strictEqual(m.pending(), null); // nobody was told it was down, so no "back up"
});
