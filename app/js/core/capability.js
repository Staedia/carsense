// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
// Car capability report: asks the car and the dongle what they support and
// writes it up in plain English (for the driver) and in detail (for an AI or
// a developer). Read-only: it only sends requests that read information.
//
// Optional "other modules" scan (CAN 11-bit cars only): sends the standard
// "are you there?" (UDS TesterPresent, 3E 00) and "what's your name?"
// (ReadDataByIdentifier F197) requests to each diagnostic address. A module
// that answers is reachable through the OBD port. Nothing is ever written,
// unlocked or switched on.

import { PIDS, decodeSupportedBitmap, hex2, vinModelYear } from './pids.js';
import { cleanLines, findError, parseResponses, parseHeaderedResponses } from './elm327.js';
import { decodeDtc } from './dtc.js';

// Names for standard Mode 01 PIDs CarSense doesn't decode yet.
const PID_NAMES = {
  0x01: 'Warning light and self-test status', 0x03: 'Fuel system status', 0x0a: 'Fuel pressure',
  0x12: 'Secondary air status', 0x13: 'O2 sensors present', 0x1c: 'OBD standard', 0x1d: 'O2 sensors present (4 banks)',
  0x1e: 'Auxiliary input status', 0x22: 'Fuel rail pressure (relative)', 0x23: 'Fuel rail pressure (direct injection)',
  0x24: 'Wideband O2 sensor 1', 0x25: 'Wideband O2 sensor 2', 0x26: 'Wideband O2 sensor 3', 0x27: 'Wideband O2 sensor 4',
  0x28: 'Wideband O2 sensor 5', 0x29: 'Wideband O2 sensor 6', 0x2a: 'Wideband O2 sensor 7', 0x2b: 'Wideband O2 sensor 8',
  0x2c: 'Commanded EGR', 0x2d: 'EGR error', 0x2e: 'Commanded evaporative purge', 0x32: 'Evap system vapour pressure',
  0x33: 'Barometric pressure', 0x34: 'Wideband O2 sensor 1 (current)', 0x35: 'Wideband O2 sensor 2 (current)',
  0x3d: 'Catalyst temp (bank 2, sensor 1)', 0x3e: 'Catalyst temp (bank 1, sensor 2)', 0x3f: 'Catalyst temp (bank 2, sensor 2)',
  0x41: 'Self-test status this drive', 0x43: 'Absolute engine load', 0x45: 'Relative throttle position',
  0x47: 'Throttle position B', 0x48: 'Throttle position C', 0x49: 'Accelerator pedal D', 0x4a: 'Accelerator pedal E',
  0x4b: 'Accelerator pedal F', 0x4c: 'Commanded throttle actuator', 0x4d: 'Time run with warning light on',
  0x4e: 'Time since codes cleared', 0x4f: 'Maximum values (sensors)', 0x50: 'Maximum air flow', 0x51: 'Fuel type',
  0x52: 'Ethanol fuel %', 0x53: 'Evap vapour pressure (absolute)', 0x55: 'Short-term secondary O2 trim (bank 1)',
  0x56: 'Long-term secondary O2 trim (bank 1)', 0x59: 'Fuel rail absolute pressure', 0x5a: 'Relative accelerator pedal',
  0x5b: 'Hybrid battery remaining', 0x5d: 'Fuel injection timing', 0x5f: 'Emission requirements', 0x61: "Driver's demand torque",
  0x62: 'Actual engine torque', 0x63: 'Engine reference torque', 0x64: 'Engine torque data', 0x65: 'Auxiliary inputs/outputs',
  0x66: 'Air flow sensor', 0x67: 'Coolant temperature (sensors)', 0x68: 'Intake air temperature (sensors)',
  0x6b: 'EGR temperature', 0x70: 'Boost pressure control', 0x73: 'Exhaust pressure', 0x7c: 'Diesel particulate filter temp',
  0x7f: 'Engine run time', 0x8e: 'Engine friction torque', 0x9d: 'Engine fuel rate', 0x9e: 'Exhaust flow rate',
  0xa2: 'Cylinder fuel rate', 0xa4: 'Transmission actual gear', 0xa6: 'Odometer',
};
export const pidName = (pid) => PIDS[pid]?.label || PID_NAMES[pid] || `PID ${hex2(pid)}`;

// Mode 06 test groups (OBDMIDs), the common ones.
function midName(mid) {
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
  return `Test group ${hex2(mid)}`;
}

const INFO_NAMES = {
  0x02: 'VIN', 0x04: 'Calibration ID (software version)', 0x06: 'Calibration verification number',
  0x08: 'In-use performance counters', 0x0a: 'Computer name', 0x0b: 'In-use performance counters (diesel)',
};

// Well-known diagnostic addresses (CAN 11-bit). Varies by maker; a guide only.
const KNOWN_ADDRESSES = { 0x7e0: 'Engine computer', 0x7e1: 'Gearbox computer', 0x7e2: 'Hybrid / other powertrain' };

const ascii = (bytes) => String.fromCharCode(...bytes.filter((b) => b >= 0x20 && b < 0x7f)).trim();

/**
 * Turn an identification record (part number, supplier...) into text.
 * Some makers send text; others (e.g. SAIC/MG) send packed digits, two per
 * byte (10 42 50 27 01 -> "1042502701"). Filler bytes (AA, FF, 00) at the
 * end are dropped; a record that is all filler means "not set".
 */
export function idText(bytes) {
  let end = bytes.length;
  while (end > 0 && [0xaa, 0xff, 0x00].includes(bytes[end - 1])) end--;
  const b = bytes.slice(0, end);
  if (!b.length) return null;
  const printable = b.every((x) => x >= 0x20 && x < 0x7f);
  if (printable && b.length >= 2 && /[A-Za-z0-9]{2}/.test(String.fromCharCode(...b))) return ascii(b);
  return b.map((x) => x.toString(16).toUpperCase().padStart(2, '0')).join('');
}

// Lines with headers on (ATH1): "7E8 06 41 00 BE 3E B8 13" -> { id, data }
export function parseHeaderLine(line, is29bit = false) {
  const hex = line.replace(/\s+/g, '').toUpperCase();
  const idLen = is29bit ? 8 : 3;
  if (!/^[0-9A-F]+$/.test(hex) || hex.length < idLen + 2) return null;
  const id = hex.slice(0, idLen);
  const bytes = hex.slice(idLen).match(/../g)?.map((h) => parseInt(h, 16)) || [];
  const pci = bytes[0];
  // Single frame: first byte is the length. (Multi-frame isn't needed here.)
  if (pci == null || pci > 0x07) return { id, data: bytes.slice(1), frameType: pci >> 4 };
  return { id, data: bytes.slice(1, 1 + pci), frameType: 0 };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const abortError = () => Object.assign(new Error('Report cancelled'), { name: 'AbortError' });

/**
 * Run the report. Returns a plain object; see capabilityText() for the write-up.
 * scanModules: also look for other modules (body, ABS, airbags...) on CAN 11-bit cars.
 */
export async function runCapabilityReport(elm, opts = {}) {
  const state = { headers: false, header: false, timeout: false };
  try {
    return await run(elm, opts, state);
  } finally {
    // Always leave the dongle the way the rest of the app expects it,
    // even if the report was cancelled or failed half way.
    const raw = (cmd) => elm.transport.send(cmd, 2000).catch(() => {});
    if (state.headers) await raw('ATH0');
    if (state.header) await raw('ATSH7DF');
    if (state.timeout) await raw('ATST32');
  }
}

async function run(elm, {
  onStage = () => {}, onProgress = () => {}, scanModules = false, signal, now = () => Date.now(), vehicle = null, fuelSource = null,
} = {}, state) {
  const log = [];
  const check = () => { if (signal?.aborted) throw abortError(); };
  const send = async (cmd, timeout = 3000) => {
    check();
    const t0 = now();
    let raw;
    try {
      raw = await elm.transport.send(cmd, timeout);
    } catch (e) {
      raw = `ERROR: ${e.message}`;
    }
    const lines = cleanLines(raw, cmd);
    if (/^ATH1$/.test(cmd)) state.headers = true;
    if (/^ATH0$/.test(cmd)) state.headers = false;
    if (/^ATSH/.test(cmd)) state.header = cmd !== 'ATSH7DF';
    if (/^ATST/.test(cmd)) state.timeout = cmd !== 'ATST32';
    log.push({ cmd, reply: lines.join(' | ') || '(no reply)', ms: Math.round(now() - t0) });
    return lines;
  };
  const r = { generatedAt: new Date().toISOString(), vehicle, dongle: {}, car: {}, modules: null, log };
  const is29 = ['7', '9'].includes(String(elm.protocol));
  const nameOf = (id) => ({ '7E8': 'engine', '7E9': 'gearbox' }[id] || id || 'computer');
  // Every computer's reply, labelled, so interleaved multi-frame replies
  // from the engine and gearbox can't get mixed up.
  const sendAll = async (cmd, timeout = 5000) => {
    if (!elm.isCan) return parseResponses(await send(cmd, timeout)).map((bytes) => ({ id: null, bytes }));
    await send('ATH1');
    const lines = await send(cmd, timeout);
    await send('ATH0');
    return findError(lines) ? [] : parseHeaderedResponses(lines, is29);
  };

  // ---- Dongle ----
  onStage('Asking the dongle about itself');
  r.dongle.version = elm.version || (await send('ATI')).join(' ');
  r.dongle.description = (await send('AT@1')).join(' ');
  r.dongle.protocol = (await send('ATDP')).join(' ');
  r.dongle.protocolNumber = elm.protocol;
  r.dongle.isCan = elm.isCan;
  const is11bit = ['6', '8'].includes(String(elm.protocol));
  const volt = await send('ATRV');
  r.dongle.batteryVoltage = volt.join(' ');

  // ---- Which computers answer standard OBD requests ----
  onStage('Finding the car\'s computers');
  await send('ATH1');
  const headLines = await send('0100', 5000);
  await send('ATH0');
  r.car.obdComputers = [];
  for (const line of headLines) {
    const p = parseHeaderLine(line, !is11bit && elm.isCan);
    if (!p || p.data[0] !== 0x41 || p.data[1] !== 0x00) continue;
    const reqId = is11bit ? (parseInt(p.id, 16) - 8) : null;
    r.car.obdComputers.push({
      replyId: p.id,
      name: (reqId && KNOWN_ADDRESSES[reqId]) || 'Computer',
      pids: decodeSupportedBitmap(0x00, p.data.slice(2, 6)).filter((x) => x % 0x20 !== 0),
    });
  }

  // ---- Mode 01: every standard reading the car supports ----
  onStage('Listing live data the car supports');
  const supported = new Set();
  for (let base = 0x00; base <= 0xc0; base += 0x20) {
    if (base && !supported.has(base)) break;
    const lines = await send(`01${hex2(base)}`);
    if (findError(lines)) break;
    for (const b of parseResponses(lines)) {
      if (b[0] === 0x41 && b[1] === base && b.length >= 6) decodeSupportedBitmap(base, b.slice(2, 6)).forEach((x) => supported.add(x));
    }
  }
  const pids = [...supported].filter((x) => x % 0x20 !== 0).sort((a, b) => a - b);
  r.car.mode01 = pids.map((pid) => ({ pid: hex2(pid), name: pidName(pid), decoded: Boolean(PIDS[pid]) || pid === 0x01 }));
  r.car.batteryFromCar = supported.has(0x42);
  onProgress(0.25);

  // ---- Reading speed (matters for the battery test and smooth gauges) ----
  onStage('Measuring how fast the dongle answers');
  const time = async (cmd, n = 8) => {
    const t0 = now();
    for (let i = 0; i < n; i++) await send(cmd);
    return Math.round((now() - t0) / n);
  };
  r.dongle.msPerReading = supported.has(0x0c) ? await time('010C') : null;
  r.dongle.msPerVoltage = await time('ATRV');

  // ---- Codes ----
  onStage('Checking trouble code support');
  const codeModes = {};
  for (const [mode, label] of [['03', 'stored'], ['07', 'pending'], ['0A', 'permanent']]) {
    const replies = (await sendAll(mode)).filter((x) => x.bytes[0] === parseInt(mode, 16) + 0x40);
    codeModes[label] = replies.length
      ? `supported by ${replies.map((x) => nameOf(x.id)).join(' and ')}`
      : 'no reply (not supported, or nothing to report)';
  }
  r.car.codes = codeModes;

  // ---- Mode 02 freeze frame ----
  onStage('Checking freeze frame support');
  const ffMaps = (await sendAll('020000')).filter((x) => x.bytes[0] === 0x42 && x.bytes[1] === 0x00);
  const ffStored = (await sendAll('020200'))
    .filter((x) => x.bytes[0] === 0x42 && x.bytes[1] === 0x02)
    .map((x) => ({ id: x.id, d: x.bytes.slice(x.bytes.length >= 5 ? 3 : 2) }))
    .filter((x) => x.d.length >= 2 && (x.d[0] || x.d[1]));
  r.car.freezeFrame = ffMaps.length
    ? ffMaps.map((x) => ({
      computer: nameOf(x.id),
      // PID 02 is "which code triggered it", not a value.
      values: decodeSupportedBitmap(0x00, x.bytes.slice(x.bytes.length >= 7 ? 3 : 2)).filter((p) => p % 0x20 !== 0 && p !== 0x02).map(pidName),
    }))
    : null;
  r.car.freezeFrameStored = ffStored.map((x) => ({ computer: nameOf(x.id), code: decodeDtc(x.d[0], x.d[1]) }));
  onProgress(0.4);

  // ---- Mode 06: the car's own test results ----
  onStage("Listing the car's self-test results");
  const mids = new Set();
  if (elm.isCan) {
    for (let base = 0x00; base <= 0xe0; base += 0x20) {
      if (base && !mids.has(base)) break;
      const lines = await send(`06${hex2(base)}`);
      if (findError(lines)) break;
      for (const b of parseResponses(lines)) {
        if (b[0] === 0x46 && b[1] === base && b.length >= 6) decodeSupportedBitmap(base, b.slice(2, 6)).forEach((x) => mids.add(x));
      }
    }
  }
  r.car.mode06 = elm.isCan ? [...mids].filter((x) => x % 0x20 !== 0).sort((a, b) => a - b).map((m) => ({ mid: hex2(m), name: midName(m) })) : null;
  onProgress(0.55);

  // ---- Mode 09: vehicle information ----
  onStage('Reading vehicle information');
  const infoSet = new Set();
  for (const x of (await sendAll('0900')).filter((m) => m.bytes[0] === 0x49 && m.bytes[1] === 0x00)) {
    decodeSupportedBitmap(0x00, x.bytes.slice(x.bytes.length >= 7 ? 3 : 2)).filter((p) => p % 0x20 !== 0).forEach((p) => infoSet.add(p));
  }
  const infos = [...infoSet].sort((a, b) => a - b);
  r.car.mode09 = infos.map((x) => ({ info: hex2(x), name: INFO_NAMES[x] || `Info ${hex2(x)}` }));
  const vin = await elm.readVin().catch(() => null);
  r.car.vinPrefix = vin ? vin.slice(0, 11) : null; // no serial number in shared reports
  r.car.modelYearFromVin = vin ? vinModelYear(vin) : null;
  // One value per computer, e.g. engine and gearbox each have a name.
  const readAscii = async (info) => {
    if (!infos.includes(info)) return [];
    return (await sendAll(`09${hex2(info)}`))
      .filter((m) => m.bytes[0] === 0x49 && m.bytes[1] === info)
      .map((m) => ({ computer: nameOf(m.id), value: ascii(m.bytes.slice(3)) }))
      .filter((m) => m.value);
  };
  r.car.calibrationIds = await readAscii(0x04);
  r.car.computerNames = await readAscii(0x0a);
  onProgress(0.65);

  // ---- Other modules (optional) ----
  if (scanModules) {
    if (!is11bit) {
      r.modules = { checked: false, reason: 'Only available on cars using 11-bit CAN (most cars from about 2008).' };
    } else {
      onStage('Looking for other modules (about 30 seconds)');
      const found = [];
      const ids = [];
      for (let id = 0x700; id <= 0x7f7; id++) if ((id & 0x0f) < 8 && id !== 0x7df) ids.push(id);
      await send('ATH1');
      await send('ATST19'); // answer within ~100 ms or move on
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        await send(`ATSH${id.toString(16).toUpperCase()}`);
        const lines = await send('3E00', 1500);
        for (const line of lines) {
          const p = parseHeaderLine(line);
          if (!p) continue;
          const positive = p.data[0] === 0x7e;
          const negative = p.data[0] === 0x7f && p.data[1] === 0x3e;
          if ((positive || negative) && !found.some((f) => f.requestId === id)) {
            found.push({ requestId: id, replyId: p.id, name: KNOWN_ADDRESSES[id] || null });
          }
        }
        onProgress(0.65 + (0.25 * (i + 1)) / ids.length);
        if (i % 16 === 15) await sleep(0);
      }
      // Ask each module its name (headers off so multi-frame replies are reassembled).
      await send('ATH0');
      await send('ATST32');
      // Standard identification records, most descriptive first. Many
      // modules only answer some of them in their default (read-only) session.
      const IDS = [[0x97, 'name'], [0x87, 'part number'], [0x8a, 'supplier'], [0x91, 'hardware number'], [0x95, 'software version']];
      for (const m of found) {
        await send(`ATSH${m.requestId.toString(16).toUpperCase()}`);
        m.ids = {};
        for (const [did, label] of IDS) {
          const lines = await send(`22F1${hex2(did)}`, 3000);
          const msg = parseResponses(lines).find((b) => b[0] === 0x62 && b[1] === 0xf1 && b[2] === did);
          const text = msg ? idText(msg.slice(3)) : null;
          if (text) m.ids[label] = text;
          if (m.ids.name || Object.keys(m.ids).length >= 2) break;
        }
      }
      await send('ATSH7DF'); // back to the standard OBD address
      r.modules = {
        checked: true,
        addressesTried: ids.length,
        found: found.map((m) => ({
          address: m.requestId.toString(16).toUpperCase(), replyAddress: m.replyId,
          name: m.ids.name || m.name || 'Unknown module',
          ids: m.ids,
        })),
      };
    }
  }
  onProgress(1);
  r.summary = summarize(r, { fuelSource });
  return r;
}

// Plain-English "can / can't" list.
function summarize(r, { fuelSource }) {
  const out = [];
  const add = (level, label, value, note) => out.push({ level, label, value, note });
  const n = r.car.mode01.length;
  add(n >= 10 ? 'good' : 'watch', 'Live engine data', `${n} readings`, 'Standard readings the engine computer will share. The live view shows the useful ones.');
  const fuel = { rate: 'From the car (most accurate)', maf: 'Estimated from the air flow sensor (~±10%)', map: 'Estimated from intake pressure (~±15%)' }[fuelSource];
  add(fuel ? 'good' : 'bad', 'Fuel use', fuel || 'Not available', fuel ? '' : 'The car reports neither fuel rate, air flow nor intake pressure with rpm (or engine size is missing in Settings).');
  const speed = r.dongle.msPerVoltage;
  add('good', 'Battery voltage', r.car.batteryFromCar ? 'From the car and the dongle' : 'From the dongle',
    speed ? `About ${Math.round(1000 / speed)} voltage readings a second${speed > 80 ? ': too slow to catch the very lowest point when starting, so the battery test uses the typical starting voltage' : ''}.` : '');
  const codeKinds = ['stored', 'pending', 'permanent'].filter((k) => r.car.codes[k].startsWith('supported'));
  add(codeKinds.includes('stored') ? 'good' : 'watch', 'Trouble codes', codeKinds.join(', ') || 'none confirmed',
    codeKinds.includes('permanent')
      ? 'Permanent codes survive a code clear until the car proves the fault is fixed.'
      : 'No permanent codes (Mode 0A): common outside the US.');
  const ffMain = r.car.freezeFrame && [...r.car.freezeFrame].sort((a, b) => b.values.length - a.values.length)[0];
  const stored = r.car.freezeFrameStored || [];
  add(ffMain ? 'good' : 'watch', 'Freeze frame',
    ffMain ? `${ffMain.values.length} values (${ffMain.computer})` : 'Not supported',
    stored.length
      ? `A snapshot is stored for ${stored.map((x) => `${x.code} (${x.computer})`).join(', ')}.`
      : 'Nothing stored right now, which is normal when there are no codes.');
  const misfire = r.car.mode06?.some((m) => m.name.startsWith('Misfire counter, cylinder'));
  add(r.car.mode06?.length ? 'good' : 'watch', "Car's own test results (Mode 06)", r.car.mode06 ? `${r.car.mode06.length} tests` : 'Not available',
    misfire ? 'Includes per-cylinder misfire counters.' : 'No per-cylinder misfire counters.');
  add(r.car.vinPrefix ? 'good' : 'watch', 'Vehicle info', [r.car.vinPrefix && 'VIN', r.car.calibrationIds.length && 'software versions', r.car.computerNames.length && 'computer names'].filter(Boolean).join(', ') || 'Not available',
    r.car.computerNames.map((n) => `${n.computer}: ${n.value}`).join('; '));
  if (!r.modules) {
    add('unknown', 'Other modules (body, ABS, airbags...)', 'Not checked', 'Tick "Also look for other modules" to find out whether they can be reached through the OBD port.');
  } else if (!r.modules.checked) {
    add('unknown', 'Other modules (body, ABS, airbags...)', 'Not checked', r.modules.reason);
  } else {
    const others = r.modules.found.filter((m) => !['7E0', '7E1', '7E2'].includes(m.address));
    add(others.length ? 'good' : 'watch', 'Other modules (body, ABS, airbags...)',
      others.length ? `${others.length} answered` : 'None answered',
      others.length
        ? 'These modules can be reached through the OBD port. Reading their data would need maker-specific commands.'
        : 'Likely behind a security gateway, or not on the OBD port. Only standard engine data is available.');
  }
  add('unknown', 'Controlling the car (windows, locks, lights...)', 'Not supported',
    "CarSense is read-only. Operating parts of the car needs maker-specific commands, often a security unlock, and can bypass safety features like window anti-pinch. CarSense won't do it.");
  return out;
}

/** Full text report, for copying to an AI, a developer or a forum. */
export function capabilityText(r) {
  const L = [];
  const v = r.vehicle;
  L.push('CarSense capability report');
  L.push(`Generated: ${r.generatedAt}`);
  if (v) L.push(`Vehicle (from settings): ${[v.year, v.make, v.model, v.fuel, v.engineL ? `${v.engineL} L` : null].filter(Boolean).join(' ')}`);
  if (r.car.vinPrefix) L.push(`VIN (first 11 characters): ${r.car.vinPrefix}${r.car.modelYearFromVin ? `, model year ${r.car.modelYearFromVin}` : ''}`);
  L.push('');
  L.push('SUMMARY');
  for (const s of r.summary) L.push(`- ${s.label}: ${s.value}${s.note ? `. ${s.note}` : ''}`);
  L.push('');
  L.push('DONGLE');
  L.push(`- Chip/firmware: ${r.dongle.version || '?'}; description: ${r.dongle.description || '?'}`);
  L.push(`- Protocol: ${r.dongle.protocol || '?'} (number ${r.dongle.protocolNumber ?? '?'}, ${r.dongle.isCan ? 'CAN' : 'not CAN'})`);
  L.push(`- Battery at dongle: ${r.dongle.batteryVoltage || '?'}`);
  L.push(`- Speed: ${r.dongle.msPerReading ?? '?'} ms per engine reading, ${r.dongle.msPerVoltage ?? '?'} ms per voltage reading`);
  L.push('');
  L.push('COMPUTERS ANSWERING STANDARD OBD REQUESTS');
  if (!r.car.obdComputers.length) L.push('- (could not tell: replies had no headers)');
  for (const c of r.car.obdComputers) L.push(`- ${c.replyId}: ${c.name}, ${c.pids.length} readings in the first range`);
  L.push('');
  L.push(`LIVE DATA (MODE 01): ${r.car.mode01.length} readings`);
  for (const p of r.car.mode01) L.push(`- ${p.pid} ${p.name}${p.decoded ? '' : ' (not shown in CarSense yet)'}`);
  L.push('');
  L.push('TROUBLE CODES');
  for (const [k, val] of Object.entries(r.car.codes)) L.push(`- ${k}: ${val}`);
  L.push('');
  L.push('FREEZE FRAME (MODE 02)');
  if (!r.car.freezeFrame) L.push('- not supported');
  for (const f of r.car.freezeFrame || []) L.push(`- ${f.computer} can save: ${f.values.join(', ') || '(nothing)'}`);
  L.push(r.car.freezeFrameStored.length
    ? `- stored now: ${r.car.freezeFrameStored.map((x) => `${x.code} (${x.computer})`).join(', ')}`
    : '- stored now: nothing');
  L.push('');
  L.push(`CAR'S TEST RESULTS (MODE 06): ${r.car.mode06 ? `${r.car.mode06.length} tests` : 'not available'}`);
  for (const m of r.car.mode06 || []) L.push(`- ${m.mid} ${m.name}`);
  L.push('');
  L.push('VEHICLE INFO (MODE 09)');
  for (const i of r.car.mode09) L.push(`- ${i.info} ${i.name}`);
  for (const c of r.car.calibrationIds) L.push(`- Calibration ID (${c.computer}): ${c.value}`);
  for (const c of r.car.computerNames) L.push(`- Computer name (${c.computer}): ${c.value}`);
  L.push('');
  L.push('OTHER MODULES');
  if (!r.modules) L.push('- not checked');
  else if (!r.modules.checked) L.push(`- not checked: ${r.modules.reason}`);
  else {
    L.push(`- tried ${r.modules.addressesTried} diagnostic addresses with read-only "are you there?" requests`);
    if (!r.modules.found.length) L.push('- none answered');
    for (const m of r.modules.found) {
      const extra = Object.entries(m.ids || {}).filter(([k]) => k !== 'name').map(([k, v]) => `${k} ${v}`).join(', ');
      L.push(`- ${m.address} (replies from ${m.replyAddress}): ${m.name}${extra ? ` [${extra}]` : ''}`);
    }
  }
  L.push('');
  L.push('RAW LOG (command -> reply, time)');
  for (const e of r.log) L.push(`${e.cmd} -> ${e.reply} (${e.ms} ms)`);
  return `${L.join('\n')}\n`;
}
