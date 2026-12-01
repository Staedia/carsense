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

const GOOD_TEXT = 'Passing.';
const NO_MEASUREMENT_TEXT = "The car didn't report a usable measurement for this part.";

// Standard O2 sensor test IDs (SAE J1979, Mode 06, MIDs 01-10) whose
// meaning is defined, and which direction is worse:
//   01-04 are fixed thresholds the computer uses (informational)
//   05/06 switch times, 07 minimum voltage, 09 transition time, 0A period: higher is worse
//   08 maximum voltage: lower is worse
const O2_DIRECTION = { 0x05: 'upper', 0x06: 'upper', 0x07: 'upper', 0x08: 'lower', 0x09: 'upper', 0x0a: 'upper' };
const O2_INFO_ONLY = new Set([0x01, 0x02, 0x03, 0x04]);

export const NEAR_LIMIT = 0.85; // "near its limit" once 85% of the room to the limit is used

/**
 * Judge one test record { mid, tid, value, min, max, uasid }.
 *
 * What the standard guarantees: a test passes when min <= value <= max.
 * That part is exact. "How close to failing" is only meaningful when we
 * know which side is the dangerous one:
 *   - one limit only: the dangerous side is the side with the limit
 *     (the computer reports 0000/FFFF, or 8000/7FFF when signed, for "no limit")
 *   - two limits: only for standard O2 tests whose meaning is defined;
 *     otherwise (e.g. manufacturer tests, TID 80+) pass/fail only
 * A value exactly on a limit, or min == max, is the computer reporting a
 * threshold or default rather than a measurement: not judged.
 *
 * Returns null for tests without limits or that haven't run, else
 * { pass, level, ratio, judged, v, lo, hi, limits }:
 *   judged: 'margin' (ratio = share of the room to the limit used, 0..1+),
 *           'passfail' (ratio null), or 'none' (not a measurement; level 'info')
 */
export function evaluateTest({ mid, tid, value, min, max, uasid }) {
  const signed = uasid >= 0x80;
  const s = (x) => (signed && x >= 0x8000 ? x - 0x10000 : x);
  const v = s(value);
  const lo = s(min);
  const hi = s(max);
  if (value === 0 && min === 0 && max === 0) return null; // not run yet
  const noLo = signed ? lo === -32768 : lo === 0;
  const noHi = signed ? hi === 32767 : hi === 0xffff;
  if (noLo && noHi) return null; // informational, no limits
  const limits = noLo ? 'upper' : noHi ? 'lower' : 'both';
  const base = { v, lo, hi, limits };

  if (O2_INFO_ONLY.has(tid) && mid >= 0x01 && mid <= 0x10) return { ...base, pass: true, level: 'info', ratio: null, judged: 'none' };
  if (lo === hi || (!noLo && v === lo) || (!noHi && v === hi)) {
    return { ...base, pass: v >= lo && v <= hi, level: 'info', ratio: null, judged: 'none' };
  }

  const pass = v >= lo && v <= hi;
  if (!pass) return { ...base, pass, level: 'bad', ratio: null, judged: 'passfail' };

  // Which side is dangerous?
  let danger = null;
  if (limits === 'upper') danger = 'upper';
  else if (limits === 'lower') danger = 'lower';
  else if (mid >= 0x01 && mid <= 0x10) danger = O2_DIRECTION[tid] || null;
  if (!danger) return { ...base, pass, level: 'good', ratio: null, judged: 'passfail' };

  // Share of the room to the dangerous limit that's used up.
  // Two limits: measured across the window. One limit: from zero, which
  // only makes sense for positive scales, so other cases are pass/fail.
  let ratio = null;
  if (limits === 'both') ratio = danger === 'upper' ? (v - lo) / (hi - lo) : (hi - v) / (hi - lo);
  else if (danger === 'upper' && hi > 0 && v >= 0) ratio = v / hi;
  else if (danger === 'lower' && lo > 0 && v > 0) ratio = lo / v;
  if (ratio == null) return { ...base, pass, level: 'good', ratio: null, judged: 'passfail' };
  ratio = Math.round(ratio * 100) / 100;
  return { ...base, pass, level: ratio >= NEAR_LIMIT ? 'watch' : 'good', ratio, judged: 'margin' };
}

const RANK = { info: -1, good: 0, watch: 1, bad: 2 };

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
    const cur = byPart.get(part) || { part, level: 'info', ratio: null, tests: 0, details: [] };
    cur.tests++;
    cur.details.push({
      mid: r.mid, tid: r.tid, uasid: r.uasid, name: midName(r.mid),
      value: e.v, min: e.lo, max: e.hi, limits: e.limits, ratio: e.ratio, level: e.level, judged: e.judged,
    });
    // The part takes its worst judged test; tests that aren't a measurement don't count.
    const worse = RANK[e.level] > RANK[cur.level]
      || (e.level === cur.level && (e.ratio ?? -1) > (cur.ratio ?? -1));
    if (worse) {
      cur.level = e.level;
      cur.ratio = e.ratio;
    }
    byPart.set(part, cur);
  }
  const order = (d) => RANK[d.level] * 10 + (d.ratio ?? 0);
  return [...byPart.values()]
    .map((p) => ({
      ...p,
      details: p.details.sort((a, b) => order(b) - order(a)),
      name: PARTS[p.part].name,
      text: p.level === 'info' ? NO_MEASUREMENT_TEXT : p.level === 'good' ? GOOD_TEXT : PARTS[p.part][p.level],
    }))
    .sort((a, b) => RANK[b.level] - RANK[a.level] || (b.ratio ?? 0) - (a.ratio ?? 0));
}

const hex = (n) => n.toString(16).toUpperCase().padStart(2, '0');

/** One test as readable text: name, raw value, limits and verdict. */
export function testDetailText(d) {
  const lim = d.limits === 'upper' ? `limit: at most ${d.max}`
    : d.limits === 'lower' ? `limit: at least ${d.min}`
      : `limits: ${d.min} to ${d.max}`;
  const head = `${d.name}, test ${hex(d.tid)} (unit ${hex(d.uasid)}): value ${d.value}, ${lim}.`;
  if (d.judged === 'none') return `${head} Not judged: the value sits exactly on a limit (or the limits are equal), which is a threshold or default, not a measurement.`;
  if (d.level === 'bad') return `${head} Outside its limits: failing.`;
  if (d.judged === 'passfail') return `${head} Within its limits: passing.`;
  return `${head} Passing; ${Math.round(d.ratio * 100)}% of the room to the limit used${d.level === 'watch' ? ' (near the limit)' : ''}.`;
}
