import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import vm from 'node:vm';
import { handleControl } from '../server/control.mjs';
import { createDistanceSkip, nextBoundary } from '../server/distance-skip.mjs';
import { tvPlug } from '../server/hue.mjs';

// extension/lib/titles.js is a classic script for the service worker.
const titles = vm.createContext({});
vm.runInContext(await readFile(new URL('../extension/lib/titles.js', import.meta.url), 'utf8'), titles);
const { normalizeTitle, matchTitles } = titles;

test('titles: lower case, no accents or punctuation, thousands without separator', () => {
  assert.equal(normalizeTitle('Burn 1,000 Calories – Cross-Trainer!'), 'burn 1000 calories cross trainer');
  assert.equal(normalizeTitle('1.000 kcal Workout'), '1000 kcal workout');
  assert.equal(normalizeTitle('Über den Wolken'), 'uber den wolken');
  assert.equal(normalizeTitle('1,5 km'), '1 5 km');
});

test('titles: a spoken fragment finds the video', () => {
  const list = ['Party Mix Nr. 74 (2024)', 'Partymix 7', 'Burn 1,000 Calories', 'Wingfoiling Basics', 'Mix 1740'];
  assert.deepEqual([...matchTitles(list, 'partymix 74')], [0]);
  assert.deepEqual([...matchTitles(list, '1000 calories')], [2]);
  assert.deepEqual([...matchTitles(list, 'wingfoil')], [3]);
  assert.deepEqual([...matchTitles(list, '74')], [0], 'a whole number before a part of one');
  assert.deepEqual([...matchTitles(list, 'mix')], [0, 4], 'whole words before parts of words (Partymix)');
  assert.deepEqual([...matchTitles(list, 'Kochen')], []);
  assert.deepEqual([...matchTitles(list, ' ,')], []);
});

test('distance skip: the next boundary is the next full step, not before from', () => {
  assert.equal(nextBoundary(0, 0.5), 0.5);
  assert.equal(nextBoundary(1.5, 0.5), 2);
  assert.equal(nextBoundary(1.49, 0.5), 1.5);
  assert.equal(nextBoundary(0.2, 0.5, 2), 2);
  assert.equal(nextBoundary(2.7, 0.5, 2), 3);
  assert.equal(nextBoundary(0.3, 0.1), 0.4);
});

test('distance skip: next at every crossed step, once, and off stops it', async () => {
  let skips = 0;
  const skip = createDistanceSkip(async () => { skips += 1; return { ok: true }; });
  assert.deepEqual(skip.set({ action: 'on', step: 0.5 }, 0.2), { on: true, step: 0.5, from: 0, nextAt: 0.5, skips: 0 });
  for (const d of [0.3, 0.49, 0.5, 0.52, 0.9]) await skip.update(d);
  assert.equal(skips, 1);
  await skip.update(1.6); // two steps at once (the values came late): one skip
  assert.equal(skips, 2);
  assert.equal(skip.status().nextAt, 2);
  skip.set({ action: 'off' });
  await skip.update(2.5);
  assert.equal(skips, 2);
});

test('distance skip: turned on without a distance, the first value sets the boundary', async () => {
  let skips = 0;
  const skip = createDistanceSkip(async () => { skips += 1; return { ok: true }; });
  assert.equal(skip.set({ action: 'on' }, undefined).nextAt, null);
  await skip.update(3.2); // the bridge connects: no skip for the distance already done
  assert.equal(skips, 0);
  assert.equal(skip.status().nextAt, 3.5);
  await skip.update(3.5);
  assert.equal(skips, 1);
});

test('distance skip: an answer after off does not land on the new state', async () => {
  let answer;
  const skip = createDistanceSkip(() => new Promise((r) => { answer = r; }));
  skip.set({ action: 'on' }, 0);
  const pending = skip.update(0.6);
  skip.set({ action: 'off' });
  answer({ ok: false, error: 'late' });
  await pending;
  assert.deepEqual(skip.status(), { on: false });
});

test('distance skip: waits for from, starts over after a reset, reports a failed next', async () => {
  const answers = [{ ok: false, error: 'the extension is not connected' }, { ok: true }];
  const skip = createDistanceSkip(async () => answers.shift());
  skip.set({ action: 'on', step: 0.5, from: 1 }, 0);
  await skip.update(0.5);
  assert.equal(skip.status().skips, 0);
  await skip.update(1);
  assert.equal(skip.status().error, 'the extension is not connected');
  await skip.update(0); // a new workout
  await skip.update(1.01);
  assert.equal(skip.status().skips, 2);
  assert.equal(skip.status().error, undefined);
  assert.throws(() => skip.set({ action: 'on', step: 0 }), /step/);
});

// A fake Hue bridge: records the requests, answers GET /lights with lights.
function bridge(lights, putAnswer = [{ success: {} }]) {
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url, method: options.method ?? 'GET', body: options.body });
    return { ok: true, status: 200, json: async () => (options.method === 'PUT' ? putAnswer : lights) };
  };
  return { requests, fetchImpl };
}
const config = { bridge_ip: '192.0.2.10', api_key: 'SECRETKEY123', plugs: { 'elyx-tv': 'Sonoff 02', printer: 'Prusa' } };
const lights = {
  1: { name: 'Sonoff 01', state: { on: true } },
  2: { name: 'Sonoff 02 ', state: { on: false } },
  3: { name: 'Sonoff 02', state: { on: false } },
  4: { name: 'Prusa', state: { on: true } },
};

test('TV plug: switches only the plug with the exact name', async () => {
  const { requests, fetchImpl } = bridge(lights);
  assert.deepEqual(await tvPlug('on', { fetchImpl, config }), { on: true });
  assert.deepEqual(requests.map((r) => [r.method, r.url, r.body]), [
    ['GET', 'http://192.0.2.10/api/SECRETKEY123/lights', undefined],
    ['PUT', 'http://192.0.2.10/api/SECRETKEY123/lights/3/state', '{"on":true}'],
  ]);
  assert.deepEqual(await tvPlug('status', { fetchImpl: bridge(lights).fetchImpl, config }), { on: false });
});

test('TV plug: clear errors that never carry the key or the bridge address', async () => {
  const errors = [];
  const attempt = async (action, options) => {
    try {
      await tvPlug(action, options);
      assert.fail('no error');
    } catch (error) {
      errors.push(error.message);
    }
  };
  await attempt('on', { fetchImpl: bridge({ 1: { name: 'Sonoff 01' } }).fetchImpl, config });
  await attempt('on', { fetchImpl: bridge({ 1: { name: 'Sonoff 02' }, 2: { name: 'Sonoff 02' } }).fetchImpl, config });
  await attempt('on', { fetchImpl: bridge([{ error: { description: 'unauthorized user SECRETKEY123' } }]).fetchImpl, config });
  await attempt('off', { fetchImpl: bridge(lights, [{ error: { description: 'device is off' } }]).fetchImpl, config });
  await attempt('on', { fetchImpl: async () => { throw new Error('connect EHOSTUNREACH 192.0.2.10:80'); }, config });
  await attempt('on', { fetchImpl: bridge(lights).fetchImpl, config: { ...config, plugs: {} } });
  await attempt('on', { fetchImpl: bridge(lights).fetchImpl, config: { ...config, bridge_ip: 'evil/path?' } });
  await attempt('dim', { fetchImpl: bridge(lights).fetchImpl, config });
  assert.deepEqual(errors, [
    'no Hue device named "Sonoff 02"',
    '2 Hue devices are named "Sonoff 02"',
    'Hue bridge: unauthorized user …',
    'Hue bridge: device is off',
    'the Hue bridge is not reachable',
    'no plug for "elyx-tv" in the Hue config (plugs)',
    'bridge_ip in the Hue config is not a host name or address',
    'unknown action "dim"',
  ]);
  for (const message of errors) assert.doesNotMatch(message, /SECRETKEY123|192\.0\.2\.10/);
});

test('control: local commands run on the server and answer like extension commands', async () => {
  const server = createServer((req, res) => {
    handleControl(new URL(req.url, 'http://x').pathname, req, res, {
      tv_plug: async ({ action }) => ({ on: action === 'on' }),
      broken: async () => { throw new Error('no config'); },
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const post = async (command, args) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-StrideCast-Control': '1' },
      body: JSON.stringify({ command, args }),
    });
    return res.json();
  };
  try {
    assert.deepEqual(await post('tv_plug', { action: 'on' }), { ok: true, result: { on: true } });
    assert.deepEqual(await post('broken', {}), { ok: false, error: 'no config' });
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
