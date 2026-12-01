// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
// Car status at a glance: self-test margins, warm-up, codes per computer,
// history and trends.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Elm327 } from '../app/js/core/elm327.js';
import { SimulatedElm } from '../app/js/core/simulator.js';
import { decodeFuelSystemStatus } from '../app/js/core/pids.js';
import { evaluateTest, summarizeTestResults, partOfMid } from '../app/js/core/selftests.js';
import { runGlance, assessGlance } from '../app/js/core/glance.js';
import { snapshotFromGlance, addSnapshot, trends } from '../app/js/core/history.js';
import { runHealthCheck } from '../app/js/core/scan.js';
import { ruleBasedReport } from '../app/js/core/rules.js';

async function glance(scenario, opts = {}) {
  const sim = new SimulatedElm({ scenario, virtualTime: true, gearboxEcu: true, ...opts });
  const elm = new Elm327(sim);
  await elm.init();
  const g = await runGlance(elm);
  return { sim, elm, g, a: assessGlance(g) };
}
const row = (a, key) => a.rows.find((r) => r.key === key);

test('fuel system status decodes to plain states', () => {
  assert.equal(decodeFuelSystemStatus([0x01]).state, 'warming');
  assert.equal(decodeFuelSystemStatus([0x02]).state, 'ready');
  assert.equal(decodeFuelSystemStatus([0x04]).state, 'ready');
  assert.equal(decodeFuelSystemStatus([0x08]).state, 'fault');
  assert.equal(decodeFuelSystemStatus([0x00]).state, 'off');
});

test('self-test judgement: pass/fail is exact, "near" only when the danger side is known', () => {
  const j = (r) => { const e = evaluateTest(r); return e && { level: e.level, ratio: e.ratio, judged: e.judged }; };
  // One limit (upper): danger is above it. 0x80 of 0x200 = 25% of the room used.
  assert.deepEqual(j({ mid: 0x21, tid: 0x80, value: 0x80, min: 0, max: 0x200, uasid: 0x01 }), { level: 'good', ratio: 0.25, judged: 'margin' });
  assert.equal(j({ mid: 0x21, tid: 0x80, value: 0x1d0, min: 0, max: 0x200, uasid: 0x01 }).level, 'watch');
  assert.equal(j({ mid: 0x21, tid: 0x80, value: 0x230, min: 0, max: 0x200, uasid: 0x01 }).level, 'bad');
  // One limit (lower): danger is below it.
  assert.deepEqual(j({ mid: 0x21, tid: 0x86, value: 30208, min: 6656, max: 0xffff, uasid: 0x05 }), { level: 'good', ratio: 0.22, judged: 'margin' });
  assert.equal(j({ mid: 0x02, tid: 0x07, value: 450, min: 500, max: 0xffff, uasid: 0x0a }).level, 'bad');
  // Two limits, manufacturer test: pass/fail only, never "near"
  assert.deepEqual(j({ mid: 0x35, tid: 0x80, value: 3460, min: 1667, max: 3467, uasid: 0x9c }), { level: 'good', ratio: null, judged: 'passfail' });
  assert.equal(j({ mid: 0x35, tid: 0x80, value: 3500, min: 1667, max: 3467, uasid: 0x9c }).level, 'bad');
  // Signed two-sided, inside and outside
  assert.equal(j({ mid: 0x35, tid: 0x80, value: 0xffe0, min: 0xff00, max: 0x0100, uasid: 0x9c }).level, 'good');
  assert.equal(j({ mid: 0x35, tid: 0x80, value: 0xfef0, min: 0xff00, max: 0x0100, uasid: 0x9c }).level, 'bad');
  // Two limits, standard O2 test with a defined direction (07 minimum voltage: higher is worse)
  assert.deepEqual(j({ mid: 0x01, tid: 0x07, value: 500, min: 484, max: 3684, uasid: 0x0a }), { level: 'good', ratio: 0.01, judged: 'margin' });
  assert.equal(j({ mid: 0x01, tid: 0x07, value: 3500, min: 484, max: 3684, uasid: 0x0a }).level, 'watch');
  // Exactly on a limit, or min == max: a threshold/default, not judged
  assert.deepEqual(j({ mid: 0x01, tid: 0x07, value: 484, min: 484, max: 3684, uasid: 0x0a }), { level: 'info', ratio: null, judged: 'none' });
  assert.equal(j({ mid: 0x02, tid: 0x89, value: 6056, min: 0, max: 6056, uasid: 0x0a }).judged, 'none');
  assert.equal(j({ mid: 0x01, tid: 0x01, value: 3687, min: 3687, max: 3687, uasid: 0x0a }).judged, 'none');
  // No limits, or not run: ignored
  assert.equal(evaluateTest({ mid: 0xa2, tid: 0x0b, value: 5, min: 0, max: 0xffff, uasid: 0x24 }), null);
  assert.equal(evaluateTest({ mid: 0x21, tid: 0x80, value: 0, min: 0, max: 0, uasid: 0x01 }), null);
});

test('regression: the real MG ZS self-test values are all passing (the old maths wrongly said O2 near its limit)', () => {
  const u = (x) => (x < 0 ? x + 0x10000 : x);
  const R = (mid, tid, uasid, value, min, max) => ({ mid, tid, uasid, value: u(value), min: u(min), max: u(max) });
  const real = [
    R(1, 0x07, 0x0a, 484, 484, 3684), R(2, 0x07, 0x0a, 484, 484, 3684), R(2, 0x87, 0x0a, 6056, 6056, 10459), R(2, 0x89, 0x0a, 6056, 0, 6056),
    R(2, 0x08, 0x0a, 7964, 0, 9844), R(1, 0x08, 0x0a, 7684, 0, 9844), R(1, 0x09, 0x10, 680, 0, 1520), R(1, 0x0a, 0x10, 780, 0, 3000),
    R(1, 0x82, 0x90, 30, -700, 700), R(1, 0x01, 0x0a, 3687, 3687, 3687), R(1, 0x02, 0x0a, 3687, 3687, 3687),
    R(0x21, 0x86, 0x05, 30208, 6656, 0xffff), R(0x36, 0x80, 0x9c, 3595, 2672, 4277), R(0x35, 0x82, 0x9c, 4284, 3350, 5350),
    R(0x36, 0x82, 0x9c, -1936, -2950, -950), R(0x41, 0x81, 0x14, 128, 0, 2560), R(0x42, 0x81, 0x14, 136, 0, 5964),
  ];
  const parts = summarizeTestResults(real);
  assert.deepEqual(parts.map((p) => [p.part, p.level]).sort(), [['catalyst', 'good'], ['o2', 'good'], ['o2heater', 'good'], ['vvt', 'good']]);
  const o2 = parts.find((p) => p.part === 'o2');
  assert.equal(o2.details.filter((d) => d.judged === 'none').length, 6);
  assert.equal(o2.ratio, 0.81); // worst measured O2 test: max voltage 7964 of 9844
});

test('self-tests are grouped into parts, worst first', () => {
  assert.equal(partOfMid(0x21), 'catalyst');
  assert.equal(partOfMid(0x35), 'vvt');
  assert.equal(partOfMid(0x42), 'o2heater');
  const parts = summarizeTestResults([
    { mid: 0x01, value: 10, min: 0, max: 100, uasid: 1 },
    { mid: 0x02, value: 95, min: 0, max: 100, uasid: 1 },
    { mid: 0x21, value: 10, min: 0, max: 100, uasid: 1 },
  ]);
  assert.deepEqual(parts.map((p) => [p.part, p.level, p.tests]), [['o2', 'watch', 2], ['catalyst', 'good', 1]]);
});

test('glance: healthy car is all good, in a few dozen requests', async () => {
  const { sim, a, g } = await glance('healthy');
  assert.equal(a.status, 'Good');
  assert.equal(row(a, 'codes').value, 'All clear');
  assert.equal(row(a, 'battery').note, 'Charging normally.');
  assert.match(row(a, 'engine').value, /^Warmed up/);
  assert.equal(row(a, 'selftests').value, '7 of 7 done');
  assert.ok(g.parts.length >= 4);
  assert.ok(sim.vt / sim.virtualStepSec < 60, `took ${Math.round(sim.vt / sim.virtualStepSec)} requests`);
});

test('glance: cold engine says warming up, not a fault', async () => {
  const { a } = await glance('cold');
  assert.equal(row(a, 'engine').level, 'info');
  assert.match(row(a, 'engine').value, /^Warming up/);
  assert.equal(a.status, 'Good');
});

test('glance: early warning before any code', async () => {
  const { a } = await glance('ageing');
  assert.equal(a.status, 'Watch');
  assert.equal(row(a, 'codes').value, 'All clear');
  assert.equal(row(a, 'part-catalyst').level, 'watch');
  assert.match(a.headline, /catalytic converter/);
});

test('glance: codes say which computer reported them', async () => {
  const { a } = await glance('healthy', { gearboxCodes: ['P0700'] });
  assert.match(row(a, 'codes').note, /P0700 \(gearbox\)/);
  const cat = await glance('catalyst');
  assert.match(row(cat.a, 'codes').note, /P0420 \(engine\)/);
  assert.equal(row(cat.a, 'part-catalyst').level, 'bad');
});

test('glance: engine off shows resting battery and no warm-up row', async () => {
  const { a } = await glance('battery', { engineRunning: false });
  assert.equal(row(a, 'engine').value, 'Off');
  assert.match(row(a, 'battery').note, /^Engine off/);
  assert.equal(row(a, 'battery').level, 'bad'); // weak-battery demo car
});

test('glance: recently cleared codes', async () => {
  const { a } = await glance('cleared');
  assert.equal(row(a, 'selftests').level, 'watch');
  assert.match(row(a, 'selftests').note, /Since codes were last cleared: 14 km and 25 minutes of engine running\./);
});

test('history: snapshots replace each other within 20 minutes, and are capped', () => {
  let list = [];
  list = addSnapshot(list, { at: 0, v: 12.5 });
  list = addSnapshot(list, { at: 10 * 60000, v: 12.6 });
  assert.equal(list.length, 1);
  assert.equal(list[0].v, 12.6);
  list = addSnapshot(list, { at: 60 * 60000, v: 12.4 });
  assert.equal(list.length, 2);
  for (let i = 0; i < 500; i++) list = addSnapshot(list, { at: (i + 2) * 3600000, v: 12 });
  assert.equal(list.length, 400);
});

test('trends: a weakening battery and a self-test creeping towards its limit', () => {
  const DAY = 86400000;
  const now = 60 * DAY;
  const snaps = [];
  for (let d = 0; d < 42; d += 3) {
    snaps.push({ at: now - (42 - d) * DAY, v: 12.65 - d * 0.008, running: false, parts: { catalyst: 0.5 + d * 0.01, o2: 0.3 } });
  }
  const t = trends(snaps, { now });
  const battery = t.find((x) => /battery/i.test(x.text));
  assert.ok(battery, JSON.stringify(t));
  assert.match(battery.text, /over 6 weeks/);
  const cat = t.find((x) => x.part === 'catalyst');
  assert.ok(cat, 'catalyst trend');
  assert.ok(!t.some((x) => x.part === 'o2'), 'steady parts are not mentioned');
  // Too little history: nothing
  assert.deepEqual(trends(snaps.slice(0, 2), { now }), []);
});

test('glance snapshot is small and has what trends need', async () => {
  const { g } = await glance('healthy');
  const s = snapshotFromGlance(g);
  assert.equal(s.running, true);
  assert.ok(s.v > 13);
  assert.ok('catalyst' in s.parts);
  assert.ok(JSON.stringify(s).length < 300);
});

test('health check includes self-test results; rules warn early', async () => {
  const sim = new SimulatedElm({ scenario: 'ageing', virtualTime: true });
  const elm = new Elm327(sim);
  await elm.init();
  const summary = await runHealthCheck(elm, { vehicle: { make: 'MG', model: 'ZS', year: 2019, fuel: 'petrol' }, durationSec: 20, now: () => sim.now() });
  const cat = summary.self_test_results.find((t) => t.part === 'Catalytic converter');
  assert.equal(cat.result, 'passing, near its limit');
  const r = ruleBasedReport(summary);
  assert.equal(r.status, 'Watch');
  assert.match(r.likely_causes[0].cause, /Catalytic converter: early warning/);
  assert.ok(JSON.stringify(summary).length < 3600, `summary ${JSON.stringify(summary).length} chars`);
});

test('self-test details carry raw values and read clearly', async () => {
  const { testDetailText } = await import('../app/js/core/selftests.js');
  const [part] = summarizeTestResults([{ mid: 0x21, tid: 0x80, uasid: 0x01, value: 464, min: 0, max: 512 }]);
  assert.equal(part.details[0].value, 464);
  assert.equal(testDetailText(part.details[0]), 'Catalyst test (bank 1), test 80 (unit 01): value 464, limit: at most 512. Passing; 91% of the room to the limit used (near the limit).');
  const signed = summarizeTestResults([{ mid: 0x35, tid: 0x80, uasid: 0x9c, value: 0xffe0, min: 0xff00, max: 0x0100 }])[0];
  assert.equal(testDetailText(signed.details[0]), 'Variable valve timing test (bank 1), test 80 (unit 9C): value -32, limits: -256 to 256. Within its limits: passing.');
  const onLimit = summarizeTestResults([{ mid: 0x01, tid: 0x07, uasid: 0x0a, value: 484, min: 484, max: 3684 }])[0];
  assert.equal(onLimit.level, 'info');
  assert.match(testDetailText(onLimit.details[0]), /Not judged: the value sits exactly on a limit/);
});
