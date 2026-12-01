// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
// Car capability report: what the car and dongle support, read-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Elm327 } from '../app/js/core/elm327.js';
import { SimulatedElm } from '../app/js/core/simulator.js';
import { runCapabilityReport, capabilityText, parseHeaderLine } from '../app/js/core/capability.js';

async function report(simOpts = {}, opts = {}) {
  const sim = new SimulatedElm({ scenario: 'healthy', virtualTime: true, ...simOpts });
  const elm = new Elm327(sim);
  await elm.init();
  const r = await runCapabilityReport(elm, { now: () => sim.now(), fuelSource: 'map', ...opts });
  return { sim, elm, r };
}

test('header lines parse into reply address and data', () => {
  assert.deepEqual(parseHeaderLine('7E8 06 41 00 BE 3E B8 13'), { id: '7E8', data: [0x41, 0x00, 0xbe, 0x3e, 0xb8, 0x13], frameType: 0 });
  assert.deepEqual(parseHeaderLine('748027E00'), { id: '748', data: [0x7e, 0x00], frameType: 0 });
  assert.equal(parseHeaderLine('NO DATA'), null);
});

test('report lists computers, readings, codes, tests and vehicle info', async () => {
  const { r } = await report({ gearboxEcu: true });
  assert.deepEqual(r.car.obdComputers.map((c) => c.replyId).sort(), ['7E8', '7E9']);
  assert.ok(r.car.mode01.length >= 20);
  assert.ok(r.car.mode01.some((p) => p.pid === '42' && p.decoded));
  assert.equal(r.car.codes.permanent, 'supported');
  assert.equal(r.car.freezeFrame, null);
  assert.ok(r.car.mode06.some((m) => m.name === 'Misfire counter, cylinder 4'));
  assert.ok(r.car.mode06.some((m) => m.name === 'Catalyst test (bank 1)'));
  assert.equal(r.car.calibrationId, 'SIMCAL-ZS15-0001');
  assert.equal(r.car.computerName, 'ECM-EngineControl');
  assert.equal(r.car.vinPrefix, 'LSJA24000KS');
  assert.equal(r.modules, null); // not asked for
  const text = capabilityText(r);
  assert.ok(!text.includes('LSJA24000KS000001'), 'full VIN must not appear in a shareable report');
  assert.match(text, /Controlling the car \(windows, locks, lights\.\.\.\): Not supported/);
  assert.match(text, /Fuel use: Estimated from intake pressure/);
});

test('module scan finds body modules, or reports a gateway', async () => {
  const open = await report({}, { scanModules: true });
  const names = open.r.modules.found.map((m) => m.name);
  assert.ok(names.includes('BODY CONTROL') && names.includes('ABS') && names.includes('AIRBAG'), names.join());
  assert.match(open.r.summary.find((s) => s.label.startsWith('Other modules')).value, /answered/);

  const gated = await report({ gateway: true }, { scanModules: true });
  assert.deepEqual(gated.r.modules.found.map((m) => m.address), ['7E0']);
  assert.equal(gated.r.summary.find((s) => s.label.startsWith('Other modules')).value, 'None answered');
});

test('dongle is left in its normal state, even after cancelling mid-scan', async () => {
  const { sim, elm } = await report({}, { scanModules: true });
  assert.equal(sim.headers, false);
  assert.equal(sim.header, 0x7df);
  assert.ok((await elm.readPid(0x0c)) > 700);

  const sim2 = new SimulatedElm({ virtualTime: true });
  const elm2 = new Elm327(sim2);
  await elm2.init();
  const ac = new AbortController();
  const p = runCapabilityReport(elm2, {
    scanModules: true, signal: ac.signal, now: () => sim2.now(),
    onStage: (s) => { if (s.startsWith('Looking for other modules')) setTimeout(() => ac.abort(), 0); },
  });
  await assert.rejects(p, (e) => e.name === 'AbortError');
  assert.equal(sim2.headers, false, 'headers switched back off');
  assert.equal(sim2.header, 0x7df, 'back to the standard OBD address');
  assert.ok((await elm2.readPid(0x0c)) > 700, 'normal readings still work');
});

test('report only sends read requests', async () => {
  const { r } = await report({}, { scanModules: true });
  const cmds = r.log.map((e) => e.cmd);
  // Anything not AT is a read: Mode 01/02/03/06/07/09/0A, UDS TesterPresent (3E) or ReadDataByIdentifier (22).
  const writes = cmds.filter((c) => !c.startsWith('AT') && !/^(01|02|03|06|07|09|0A|3E00|22F197)/.test(c));
  assert.deepEqual(writes, []);
  assert.ok(!cmds.includes('04'), 'never clears codes');
});
