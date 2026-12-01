// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
// "Car status at a glance": a few seconds after connecting, a traffic-light
// view of what matters: warning light and codes (every computer), battery,
// engine warm-up, the car's self-tests, and early warnings from the car's
// own test results. No AI, no internet, no waiting for a full health check.

import { explainDtc } from './dtc-library.js';
import { assessBattery } from './battery.js';
import { summarizeTestResults } from './selftests.js';

/** Read everything the glance needs. Takes a few seconds on a real car. */
export async function runGlance(elm, { onStage = () => {} } = {}) {
  onStage('Checking warning light and codes');
  const monitor = await elm.readMonitorStatus().catch(() => null);
  const stored = await elm.readDtcsByComputer('03').catch(() => []);
  const pending = (await elm.readDtcsByComputer('07').catch(() => [])).filter((p) => !stored.some((s) => s.code === p.code));

  onStage('Checking battery and engine');
  const read = async (pid) => (elm.supports(pid) ? elm.readPid(pid).catch(() => null) : null);
  const rpm = await read(0x0c);
  let voltage = await read(0x42);
  let source = 'car';
  if (voltage == null) {
    voltage = await elm.readAdapterVoltage().catch(() => null);
    source = 'dongle';
  }
  const coolant = await read(0x05);
  const fuel = await elm.readFuelSystemStatus().catch(() => null);
  const cleared = {
    km: await read(0x31),
    minutes: await read(0x4e),
    warmups: await read(0x30),
  };

  onStage("Reading the car's own test results");
  const records = await elm.readTestResults().catch(() => []);

  return {
    at: Date.now(),
    mil: monitor ? monitor.milOn : null,
    monitors: monitor?.monitors || [],
    codes: { stored, pending },
    battery: { v: voltage, source },
    engine: { running: rpm == null ? null : rpm > 300, ignitionOn: rpm != null, rpm, coolant, fuel },
    cleared,
    parts: summarizeTestResults(records),
    testRecords: records.length,
  };
}

const RANK = { good: 0, info: 0, watch: 1, bad: 2 };
const fmtV = (v) => `${v.toFixed(1)} V`;

/**
 * Turn glance data into display rows: [{ key, level, label, value, note }],
 * plus an overall { status, headline }. Levels: good / watch / bad / info.
 */
export function assessGlance(g) {
  const rows = [];

  // Warning light and codes
  const all = [...g.codes.stored, ...g.codes.pending];
  if (!all.length) {
    rows.push({
      key: 'codes', level: g.mil ? 'watch' : 'good', label: 'Warning light & codes',
      value: g.mil ? 'Light on' : 'All clear',
      note: g.mil ? 'The warning light is on but no fault codes were returned. Run a health check.' : 'No warning light and no fault codes.',
    });
  } else {
    const worst = all.map((c) => explainDtc(c.code)?.family?.severity).includes('stop');
    const level = worst || g.mil || g.codes.stored.length ? 'bad' : 'watch';
    rows.push({
      key: 'codes', level, label: 'Warning light & codes',
      value: `${all.length} code${all.length > 1 ? 's' : ''}`,
      note: all.map((c) => `${c.code} (${c.computer})${g.codes.pending.includes(c) ? ', pending' : ''}: ${explainDtc(c.code)?.title || 'fault code'}`).join('. ') + '.',
      codes: all,
    });
  }

  // Battery
  const b = g.battery;
  if (b.v != null) {
    if (g.engine.running) {
      const level = b.v < 13.0 || b.v > 15.0 ? 'bad' : b.v < 13.4 ? 'watch' : 'good';
      rows.push({
        key: 'battery', level, label: 'Battery', value: fmtV(b.v),
        note: { good: 'Charging normally.', watch: 'Charging a little low. Some cars do this on purpose to save fuel; run the battery test if unsure.', bad: b.v > 15 ? 'Charging voltage too high. Have the alternator checked.' : 'Not charging properly. Have the alternator and belt checked soon.' }[level],
      });
    } else {
      const item = assessBattery({ resting: b.v, ignitionOn: g.engine.ignitionOn }).items[0];
      rows.push({ key: 'battery', level: item.level, label: 'Battery', value: fmtV(b.v), note: `Engine off. ${item.note}` });
    }
  }

  // Engine warm-up
  const e = g.engine;
  if (e.running === false) {
    rows.push({ key: 'engine', level: 'info', label: 'Engine', value: 'Off', note: 'Start the engine to see warm-up status and live data.' });
  } else if (e.running) {
    const state = e.fuel?.state || (e.coolant != null ? (e.coolant < 70 ? 'warming' : 'ready') : null);
    const temp = e.coolant != null ? ` (${Math.round(e.coolant)}°C)` : '';
    if (state === 'fault') {
      rows.push({ key: 'engine', level: 'bad', label: 'Engine', value: 'Fuel control fault', note: `${e.fuel.label}. Run a health check.` });
    } else if (state === 'warming') {
      rows.push({ key: 'engine', level: 'info', label: 'Engine', value: `Warming up${temp}`, note: 'Drive gently until it warms up. Health checks are most accurate once warm.' });
    } else if (state) {
      rows.push({ key: 'engine', level: 'good', label: 'Engine', value: `Warmed up${temp}`, note: 'Running normally. A good time for a health check.' });
    }
  }

  // Self-tests (readiness monitors)
  if (g.monitors.length) {
    const done = g.monitors.filter((m) => m.complete).length;
    const notDone = g.monitors.filter((m) => !m.complete).map((m) => m.name);
    const recent = (g.cleared.km != null && g.cleared.km < 160) || (g.cleared.warmups != null && g.cleared.warmups < 10)
      || (g.cleared.minutes != null && g.cleared.minutes < 600);
    // PID 4E counts minutes of engine running since the clear, not calendar time.
    const since = [
      g.cleared.km != null ? `${Math.round(g.cleared.km).toLocaleString('en')} km` : null,
      g.cleared.minutes != null ? `${engineTime(g.cleared.minutes)} of engine running` : null,
    ].filter(Boolean).join(' and ');
    rows.push({
      key: 'selftests', level: notDone.length && recent ? 'watch' : notDone.length ? 'info' : 'good',
      label: "Car's self-tests", value: `${done} of ${g.monitors.length} done`,
      note: (notDone.length ? `Not finished: ${notDone.join(', ')}.` : 'All finished.')
        + (since ? ` Since codes were last cleared: ${since}.` : '')
        + (notDone.length && recent ? ' Codes were cleared recently, so an old fault may come back.' : ''),
    });
  }

  // Early warnings from the car's own test results
  if (g.parts.length) {
    for (const p of g.parts) {
      rows.push({
        key: `part-${p.part}`, level: p.level, label: p.name,
        value: { info: 'No measurement', good: 'OK', watch: 'Near its limit', bad: 'Failing' }[p.level],
        note: p.text, part: p.part, ratio: p.ratio,
      });
    }
  } else {
    rows.push({ key: 'parts', level: 'info', label: 'Early warnings', value: 'Not available', note: "This car doesn't share its self-test results (Mode 06), or the tests haven't run yet." });
  }

  const worst = rows.reduce((w, r) => (RANK[r.level] > RANK[w] ? r.level : w), 'good');
  const status = worst === 'bad' ? 'Needs attention' : worst === 'watch' ? 'Watch' : 'Good';
  const headline = {
    Good: 'All good. Nothing needs your attention.',
    Watch: `Keep an eye on: ${rows.filter((r) => r.level === 'watch').map((r) => r.label.toLowerCase()).join(', ')}.`,
    'Needs attention': `Needs attention: ${rows.filter((r) => r.level === 'bad').map((r) => r.label.toLowerCase()).join(', ')}.`,
  }[status];
  return { status, headline, rows };
}

function engineTime(min) {
  if (min < 90) return `${Math.round(min)} minute${Math.round(min) === 1 ? '' : 's'}`;
  const h = Math.round(min / 60);
  return `about ${h.toLocaleString('en')} hour${h === 1 ? '' : 's'}`;
}

/** Compact form for the health check summary and the AI. */
export function selfTestSummary(parts) {
  return parts.map((p) => ({
    part: p.name,
    result: { info: 'no usable measurement', good: 'passing', watch: 'passing, near its limit', bad: 'failing' }[p.level],
    position: p.ratio,
  }));
}

