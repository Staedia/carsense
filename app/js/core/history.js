// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
// Health history: each quick status check saves a small snapshot on the
// phone. Over weeks, slow changes show up (a battery losing charge, a
// self-test result creeping towards its limit) before anything fails.

const DAY = 24 * 3600 * 1000;

/** Small record of one glance, for storing. */
export function snapshotFromGlance(g) {
  return {
    at: g.at,
    v: g.battery.v == null ? null : Math.round(g.battery.v * 100) / 100,
    running: g.engine.running,
    ignitionOn: g.engine.ignitionOn,
    coolant: g.engine.coolant == null ? null : Math.round(g.engine.coolant),
    codes: g.codes.stored.length + g.codes.pending.length,
    // Only measured positions (not pass/fail-only or unjudged tests) can trend.
    parts: Object.fromEntries(g.parts.filter((p) => p.ratio != null).map((p) => [p.part, p.ratio])),
  };
}

/** Add a snapshot; one taken within minGapMin of the last replaces it. Keeps the newest `max`. */
export function addSnapshot(list, snap, { minGapMin = 20, max = 400 } = {}) {
  const out = [...list];
  const last = out[out.length - 1];
  if (last && snap.at - last.at < minGapMin * 60000) out[out.length - 1] = snap;
  else out.push(snap);
  return out.slice(-max);
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

// Compare the oldest third with the newest third of a series {at, y}.
function drift(points, minPoints = 3, minDays = 7) {
  if (points.length < minPoints) return null;
  const span = (points[points.length - 1].at - points[0].at) / DAY;
  if (span < minDays) return null;
  const k = Math.max(1, Math.floor(points.length / 3));
  return { from: mean(points.slice(0, k).map((p) => p.y)), to: mean(points.slice(-k).map((p) => p.y)), days: span };
}

const spanText = (days) => (days < 14 ? `${Math.round(days)} days` : days < 70 ? `${Math.round(days / 7)} weeks` : `${Math.round(days / 30)} months`);

/**
 * Trends worth telling the driver about: [{ level, text }].
 * Only looks at the last `windowDays`.
 */
export function trends(list, { now = Date.now(), windowDays = 90 } = {}) {
  const recent = list.filter((s) => s.at >= now - windowDays * DAY).sort((a, b) => a.at - b.at);
  const out = [];

  // Resting battery voltage (engine off): the clearest sign of an ageing battery.
  const rest = drift(recent.filter((s) => s.running === false && s.v != null).map((s) => ({ at: s.at, y: s.v })));
  if (rest && rest.from - rest.to >= 0.15) {
    out.push({
      level: rest.to < 12.2 ? 'bad' : 'watch',
      text: `Resting battery voltage is dropping: ${rest.from.toFixed(2)} → ${rest.to.toFixed(2)} V over ${spanText(rest.days)}. The battery may be weakening; have it tested before it lets you down.`,
    });
  }

  // Charging voltage (engine running)
  const chg = drift(recent.filter((s) => s.running && s.v != null).map((s) => ({ at: s.at, y: s.v })));
  if (chg && chg.from - chg.to >= 0.3 && chg.to < 13.6) {
    out.push({ level: 'watch', text: `Charging voltage is falling: ${chg.from.toFixed(2)} → ${chg.to.toFixed(2)} V over ${spanText(chg.days)}. Have the alternator checked.` });
  }

  // Self-test results creeping towards their limits
  const parts = new Set(recent.flatMap((s) => Object.keys(s.parts || {})));
  for (const part of parts) {
    const d = drift(recent.filter((s) => s.parts?.[part] != null).map((s) => ({ at: s.at, y: s.parts[part] })));
    if (d && d.to - d.from >= 0.15) {
      out.push({
        level: d.to >= 0.85 ? 'watch' : 'info', part,
        text: `${PART_NAMES[part] || part} test result is getting closer to its limit: ${Math.round(d.from * 100)}% → ${Math.round(d.to * 100)}% of the way over ${spanText(d.days)}.`,
      });
    }
  }
  return out;
}

const PART_NAMES = {
  catalyst: 'Catalytic converter', o2: 'Oxygen sensor', o2heater: 'O2 sensor heater', vvt: 'Valve timing',
  egr: 'EGR', evap: 'Fuel vapour system', secondaryAir: 'Secondary air', fuel: 'Fuel system', misfire: 'Misfire', other: 'Self-test',
};
