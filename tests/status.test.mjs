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

test('self-test margins: upper, lower and two-sided limits, signed values', () => {
  // Upper limit only: 0x80 of 0x200 = 25% of the way
  const e = evaluateTest({ value: 0x80, min: 0, max: 0x200, uasid: 0x01 });
  assert.deepEqual({ pass: e.pass, ratio: e.ratio, level: e.level, limits: e.limits }, { pass: true, ratio: 0.25, level: 'good', limits: 'upper' });
  // Near the upper limit
  assert.equal(evaluateTest({ value: 0x1d0, min: 0, max: 0x200, uasid: 0x01 }).level, 'watch');
  // Over the limit
  assert.deepEqual(evaluateTest({ value: 0x230, min: 0, max: 0x200, uasid: 0x01 }).level, 'bad');
  // Lower limit only: must stay above 500
  assert.equal(evaluateTest({ value: 800, min: 500, max: 0xffff, uasid: 0x0a }).level, 'good');
  assert.equal(evaluateTest({ value: 450, min: 500, max: 0xffff, uasid: 0x0a }).level, 'bad');
  // Two-sided window, centred value
  assert.equal(evaluateTest({ value: 11500, min: 3000, max: 20000, uasid: 0x14 }).ratio, 0);
  // Signed: -32 within ±256
  assert.equal(evaluateTest({ value: 0xffe0, min: 0xff00, max: 0x0100, uasid: 0x9c }).level, 'good');
  assert.equal(evaluateTest({ value: 0xfef0, min: 0xff00, max: 0x0100, uasid: 0x9c }).level, 'bad');
  // No limits, or a test that hasn't run: ignored
  assert.equal(evaluateTest({ value: 5, min: 0, max: 0xffff, uasid: 0x24 }), null);
  assert.equal(evaluateTest({ value: 0, min: 0, max: 0, uasid: 0x01 }), null);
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
  assert.match(row(a, 'selftests').note, /25 minutes ago/);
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
  assert.equal(testDetailText(part.details[0]), 'Catalyst test (bank 1), test 80 (unit 01): value 464, must stay at or below 512. 91% of the way to the limit (near the limit).');
  const signed = summarizeTestResults([{ mid: 0x35, tid: 0x80, uasid: 0x9c, value: 0xffe0, min: 0xff00, max: 0x0100 }])[0];
  assert.match(testDetailText(signed.details[0]), /value -32, must stay between -256 and 256/);
});
