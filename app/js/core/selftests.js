// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
// Early warnings from the car's own self-tests (OBD Mode 06).
//
// For each emissions-related part (catalyst, O2 sensors, valve timing...)
// the engine computer runs a test and reports the measured value together
// with its own pass/fail limits. We don't need to know what the number
// means: how close the value sits to its limit tells us whether the part is
// healthy, getting close to failing, or failing. That's an early warning
// that usually comes long before a check-engine light.

// Mode 06 test groups (OBDMIDs), the common ones.
/** Plain name for a Mode 06 test group (OBDMID). */
export function midName(mid) {
  if (mid >= 0x01 && mid <= 0x10) return `O2 sensor test (bank ${Math.ceil(mid / 4)}, sensor ${((mid - 1) % 4) + 1})`;
  if (mid >= 0x41 && mid <= 0x50) return `O2 sensor heater test (bank ${Math.ceil((mid - 0x40) / 4)}, sensor ${((mid - 0x41) % 4) + 1})`;
  const named = {
    0x21: 'Catalyst test (bank 1)', 0x22: 'Catalyst test (bank 2)', 0x31: 'EGR test', 0x32: 'EGR test 2',
    0x35: 'Variable valve timing test (bank 1)', 0x36: 'Variable valve timing test (bank 2)',
    0x39: 'Evap leak test (0.150")', 0x3a: 'Evap leak test (0.090")', 0x3b: 'Evap leak test (0.040")',
    0x3c: 'Evap leak test (0.020")', 0x3d: 'Evap purge flow test', 0x61: 'Heated catalyst test (bank 1)',
    0x71: 'Secondary air test', 0x81: 'Fuel system test (bank 1)', 0x82: 'Fuel system test (bank 2)',
    0x85: 'Boost pressure test', 0x98: 'NOx sensor test', 0xb0: 'Particulate filter test', 0xa1: 'Misfire counters (all cylinders)',
  };
  if (named[mid]) return named[mid];
  if (mid >= 0xa2 && mid <= 0xad) return `Misfire counter, cylinder ${mid - 0xa1}`;
  return `Test group ${mid.toString(16).toUpperCase().padStart(2, '0')}`;
}

/** What part a Mode 06 test group (MID) belongs to. */
export function partOfMid(mid) {
  if (mid >= 0x01 && mid <= 0x10) return 'o2';
  if (mid >= 0x21 && mid <= 0x24) return 'catalyst';
  if (mid >= 0x31 && mid <= 0x34) return 'egr';
  if (mid >= 0x35 && mid <= 0x38) return 'vvt';
  if (mid >= 0x39 && mid <= 0x3d) return 'evap';
  if (mid >= 0x41 && mid <= 0x50) return 'o2heater';
  if (mid >= 0x61 && mid <= 0x64) return 'catalyst';
  if (mid === 0x71 || mid === 0x72) return 'secondaryAir';
  if (mid === 0x81 || mid === 0x82) return 'fuel';
  if (mid >= 0xa1 && mid <= 0xad) return 'misfire';
  return 'other';
}

export const PARTS = {
  catalyst: {
    name: 'Catalytic converter',
    watch: 'Passing, but close to its limit. It may set a P0420 code before long. Misfires, rich running or oil burning wear it out.',
    bad: "Failing the car's own test. Expect a P0420 code. Rule out a faulty rear O2 sensor or exhaust leak before replacing it.",
  },
  o2: {
    name: 'Oxygen sensors',
    watch: 'Passing, but responding more slowly than they should. Sensors age; fuel economy can suffer.',
    bad: "Failing the car's own test. A worn O2 sensor hurts fuel economy and can damage the catalytic converter.",
  },
  o2heater: {
    name: 'O2 sensor heaters',
    watch: 'Passing, but close to the limit. The heater inside an O2 sensor may be wearing out.',
    bad: 'A sensor heater is failing. It usually means replacing that O2 sensor.',
  },
  vvt: {
    name: 'Valve timing (VVT)',
    watch: 'Passing, but close to the limit. Check the oil level and when it was last changed. If it gets worse, have the timing chain checked.',
    bad: "Failing the car's own test. Check the oil first; a stretched timing chain or sticking oil control valve are common causes.",
  },
  egr: { name: 'EGR system', watch: 'Passing, but close to the limit. Carbon build-up is the usual cause.', bad: 'Failing. The EGR valve or passages may be blocked with carbon.' },
  evap: { name: 'Fuel vapour system', watch: 'Passing, but close to the limit. Check the fuel cap seals properly.', bad: 'Failing. Often a loose fuel cap or a cracked vapour hose.' },
  secondaryAir: { name: 'Secondary air system', watch: 'Passing, but close to the limit.', bad: 'Failing. The air pump or its valve may be faulty.' },
  fuel: { name: 'Fuel system', watch: 'Passing, but close to the limit.', bad: 'Failing. A fuel mixture problem, see the health check.' },
  misfire: { name: 'Misfire tests', watch: 'Passing, but close to the limit.', bad: 'Failing. See the misfire counter in the health check.' },
  other: { name: 'Other self-tests', watch: 'Passing, but close to the limit.', bad: "Failing the car's own test." },
};

const GOOD_TEXT = 'Passing comfortably.';

/**
 * Judge one test record { value, min, max, uasid }.
 * ratio: 0 = far from the limit, 1 = right at it (above 1 = failing).
 * Returns null for records without limits, or tests that haven't run yet.
 */
export function evaluateTest({ value, min, max, uasid }) {
  const signed = uasid >= 0x80;
  const s = (x) => (signed && x >= 0x8000 ? x - 0x10000 : x);
  const v = s(value);
  const lo = s(min);
  const hi = s(max);
  if (value === 0 && min === 0 && max === 0) return null; // not run yet
  const noLo = signed ? lo === -32768 : lo === 0;
  const noHi = signed ? hi === 32767 : hi === 0xffff;
  if (noLo && noHi) return null; // informational, no limits
  const pass = v >= lo && v <= hi;
  let ratio;
  if (noLo) ratio = hi > 0 ? v / hi : (v <= hi ? 0 : 2); // upper limit only
  else if (noHi) ratio = v > 0 ? lo / v : 2; // lower limit only
  else {
    const mid = (lo + hi) / 2;
    const half = (hi - lo) / 2;
    ratio = half > 0 ? Math.abs(v - mid) / half : (v === mid ? 0 : 2);
  }
  ratio = Math.max(0, Math.round(ratio * 100) / 100);
  const level = !pass ? 'bad' : ratio >= 0.85 ? 'watch' : 'good';
  return { pass, ratio, level, v, lo, hi, limits: noLo ? 'upper' : noHi ? 'lower' : 'both' };
}

const RANK = { good: 0, watch: 1, bad: 2 };

/**
 * Group raw Mode 06 records into parts, each with its worst test.
 * Returns [{ part, name, level, ratio, tests, text }], worst first.
 */
export function summarizeTestResults(records) {
  const byPart = new Map();
  for (const r of records) {
    const e = evaluateTest(r);
    if (!e) continue;
    const part = partOfMid(r.mid);
    const cur = byPart.get(part) || { part, level: 'good', ratio: 0, tests: 0, details: [] };
    cur.tests++;
    cur.details.push({
      mid: r.mid, tid: r.tid, uasid: r.uasid, name: midName(r.mid),
      value: e.v, min: e.lo, max: e.hi, limits: e.limits, ratio: e.ratio, level: e.level,
    });
    if (RANK[e.level] > RANK[cur.level] || (e.level === cur.level && e.ratio > cur.ratio)) {
      cur.level = e.level;
      cur.ratio = e.ratio;
    }
    byPart.set(part, cur);
  }
  return [...byPart.values()]
    .map((p) => ({
      ...p,
      details: p.details.sort((a, b) => b.ratio - a.ratio),
      name: PARTS[p.part].name,
      text: p.level === 'good' ? GOOD_TEXT : PARTS[p.part][p.level],
    }))
    .sort((a, b) => RANK[b.level] - RANK[a.level] || b.ratio - a.ratio);
}

const hex = (n) => n.toString(16).toUpperCase().padStart(2, '0');

/** One test as readable text: name, raw value, limits and position. */
export function testDetailText(d) {
  const lim = d.limits === 'upper' ? `must stay at or below ${d.max}`
    : d.limits === 'lower' ? `must stay at or above ${d.min}`
      : `must stay between ${d.min} and ${d.max}`;
  return `${d.name}, test ${hex(d.tid)} (unit ${hex(d.uasid)}): value ${d.value}, ${lim}. ${Math.round(d.ratio * 100)}% of the way to the limit${d.level === 'bad' ? ' (failing)' : d.level === 'watch' ? ' (near the limit)' : ''}.`;
}
