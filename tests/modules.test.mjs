// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
// Scan all modules: find modules, read their codes (UDS 19 02), read-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Elm327 } from '../app/js/core/elm327.js';
import { SimulatedElm } from '../app/js/core/simulator.js';
import {
  runModuleScan, rememberModules, parseUdsDtcs, dtcState, failureType, moduleLabel, moduleScanText,
} from '../app/js/core/modules.js';
import { explainDtc } from '../app/js/core/dtc-library.js';
import { runHealthCheck } from '../app/js/core/scan.js';
import { ruleBasedReport } from '../app/js/core/rules.js';

async function connect(scenario = 'healthy', opts = {}) {
  const sim = new SimulatedElm({ scenario, virtualTime: true, gearboxEcu: true, ...opts });
  const elm = new Elm327(sim);
  await elm.init();
  return { sim, elm };
}

test('UDS trouble code replies decode with failure type and state', () => {
  // 59 02 FF | C0035-31 status 89 | B1325-16 status 08 | B1A01-13 status 20
  const codes = parseUdsDtcs([0x59, 0x02, 0xff, 0x40, 0x35, 0x31, 0x89, 0x93, 0x25, 0x16, 0x08, 0x9a, 0x01, 0x13, 0x20]);
  assert.deepEqual(codes.map((c) => [c.code, c.failure, c.state, c.warningLight]), [
    ['C0035', 'no signal', 'active', true],
    ['B1325', 'circuit voltage below threshold', 'stored', false],
    ['B1A01', 'circuit open', 'history', false],
  ]);
  assert.equal(dtcState(0x04), 'pending');
  assert.equal(failureType(0x00), null);
  assert.match(failureType(0xee), /failure type EE/);
  assert.deepEqual(parseUdsDtcs([0x59, 0x02, 0xff]), []);
  assert.deepEqual(parseUdsDtcs([0x7f, 0x19, 0x11]), []);
});

test('first scan finds modules and reads their codes; later scans are quick', async () => {
  const { sim, elm } = await connect('modulefaults');
  let t0 = sim.vt;
  const first = await runModuleScan(elm, { now: () => sim.now() });
  const firstRequests = (sim.vt - t0) / sim.virtualStepSec;
  assert.equal(first.discovered, true);
  const abs = first.modules.find((m) => m.name === 'ABS');
  assert.deepEqual(abs.codes.map((c) => [c.code, c.state]), [['C0035', 'active']]);
  const body = first.modules.find((m) => m.address === '740');
  assert.equal(moduleLabel(body), 'Module 740 (part 1033701001)');
  assert.deepEqual(body.codes.map((c) => c.state), ['stored', 'history']);
  const airbag = first.modules.find((m) => m.name === 'AIRBAG');
  assert.equal(airbag.codes, null);
  assert.equal(airbag.note, 'only answers in workshop mode');
  assert.ok(first.modules.some((m) => m.address === '7E1'), 'gearbox found too');

  t0 = sim.vt;
  const again = await runModuleScan(elm, { known: rememberModules(first), now: () => sim.now() });
  const againRequests = (sim.vt - t0) / sim.virtualStepSec;
  assert.equal(again.discovered, false);
  assert.ok(againRequests < 20 && firstRequests > 200, `${firstRequests} then ${againRequests} requests`);
  assert.deepEqual(again.modules.find((m) => m.name === 'ABS').codes.map((c) => c.code), ['C0035']);
});

test('module scan is read-only and leaves the dongle as it found it', async () => {
  const { sim, elm } = await connect('modulefaults');
  const scan = await runModuleScan(elm, { now: () => sim.now() });
  const cmds = scan.log.map((e) => e.cmd);
  const notReads = cmds.filter((c) => !c.startsWith('AT') && !/^(3E00|22F1[0-9A-F]{2}|1902FF)$/.test(c));
  assert.deepEqual(notReads, []);
  assert.ok(!cmds.some((c) => /^(14|04|10|27|2E|2F|31)/.test(c)), 'never clears, unlocks, writes or controls');
  assert.equal(sim.headers, false);
  assert.equal(sim.header, 0x7df);
  assert.ok((await elm.readPid(0x0c)) > 700);
});

test('module scan restores the dongle even when cancelled', async () => {
  const { sim, elm } = await connect();
  const ac = new AbortController();
  const p = runModuleScan(elm, { signal: ac.signal, now: () => sim.now(), onProgress: (x) => { if (x > 0.3) ac.abort(); } });
  await assert.rejects(p, (e) => e.name === 'AbortError');
  assert.equal(sim.headers, false);
  assert.equal(sim.header, 0x7df);
});

test('a car with a gateway: only engine and gearbox answer', async () => {
  const { sim, elm } = await connect('healthy', { gateway: true });
  const scan = await runModuleScan(elm, { now: () => sim.now() });
  assert.deepEqual(scan.modules.map((m) => m.address).sort(), ['7E0', '7E1']);
});

test('non-CAN cars are told it is not available', async () => {
  const scan = await runModuleScan({ isCan: false, protocol: '3' });
  assert.match(scan.unsupported, /11-bit CAN/);
});

test('codes from other modules reach the health check and the rules', async () => {
  const { sim, elm } = await connect('modulefaults');
  const moduleCodes = [{ module: 'ABS', code: 'C0035', failure: 'no signal', state: 'active', warning_light: true }];
  const summary = await runHealthCheck(elm, {
    vehicle: { make: 'MG', model: 'ZS', year: 2019, fuel: 'petrol' }, durationSec: 20, now: () => sim.now(), moduleCodes,
  });
  assert.deepEqual(summary.other_module_codes, moduleCodes);
  const r = ruleBasedReport(summary);
  assert.equal(r.status, 'Needs attention');
  assert.match(r.likely_causes[0].cause, /other modules \(ABS\)/);
  assert.match(r.likely_causes[0].reason, /C0035 \(no signal\) in ABS, active/);
});

test('the full list as text: every code, state, failure type and title, current first', async () => {
  const { sim, elm } = await connect('modulefaults');
  const scan = await runModuleScan(elm, { now: () => sim.now() });
  const text = moduleScanText(scan, { when: new Date('2026-12-01T08:00:00Z') });
  assert.match(text, /^CarSense module scan, 2026-12-01 08:00 UTC/);
  assert.match(text, /ABS \[address 726, replies 72E\]\n {2}C0035-31 {2}active now, warning light {2}\| no signal/);
  const body = text.slice(text.indexOf('Module 740'));
  assert.ok(body.indexOf('B1325') < body.indexOf('B1A01'), 'stored before past');
  assert.match(text, /AIRBAG \[address 752.*\n {2}didn't share codes: only answers in workshop mode/);
  assert.match(text, /Totals: 1 active, 1 stored, 0 pending, 2 past faults, across 6 modules\./);
});

test('gearbox and camshaft codes seen on the real MG ZS are in the library', () => {
  const expect = {
    P0741: 'Torque converter clutch circuit performance or stuck off', P0742: 'Torque converter clutch circuit stuck on',
    P0751: 'Shift solenoid A performance or stuck off', P0761: 'Shift solenoid C performance or stuck off',
    P0766: 'Shift solenoid D performance or stuck off', P0867: 'Transmission fluid pressure',
    P2707: 'Shift solenoid F performance or stuck off', P000B: 'Camshaft B position slow response (bank 1)',
    U0146: 'Lost communication with gateway A',
  };
  for (const [code, title] of Object.entries(expect)) assert.equal(explainDtc(code).title, title, code);
  assert.equal(explainDtc('P0755').title, 'Shift solenoid B');
  assert.equal(explainDtc('P0773').title, 'Shift solenoid E electrical');
  assert.equal(explainDtc('P1731').family.id, 'makerSpecific');
});
