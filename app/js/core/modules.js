// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
// Scan all modules: find every computer reachable through the OBD port
// (engine, gearbox, and on many cars body, ABS, airbags, instrument
// cluster...) and read each one's trouble codes with the standard UDS
// "report trouble codes" request (service 19, sub-function 02).
//
// Read-only: the only requests sent are TesterPresent (3E 00, "are you
// there?"), ReadDataByIdentifier (22 F1xx, "who are you?") and
// ReadDTCInformation (19 02, "what are your codes?"). Nothing is cleared,
// unlocked, switched or written. Works on CAN 11-bit cars.

import { cleanLines, parseResponses, findError } from './elm327.js';
import { decodeDtc } from './dtc.js';
import { explainDtc } from './dtc-library.js';
import { hex2 } from './pids.js';

export const KNOWN_ADDRESSES = { 0x7e0: 'Engine computer', 0x7e1: 'Gearbox computer', 0x7e2: 'Hybrid / other powertrain' };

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
  if (pci == null || pci > 0x07) return { id, data: bytes.slice(1), frameType: pci >> 4 };
  return { id, data: bytes.slice(1, 1 + pci), frameType: 0 };
}

const abortError = () => Object.assign(new Error('Scan cancelled'), { name: 'AbortError' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run `fn(send)` with a logging send() that remembers which dongle settings
 * were changed, and always puts them back afterwards (even when cancelled),
 * so the rest of the app keeps working.
 */
export async function withDongleSession(elm, fn, { signal, now = () => Date.now(), log = [] } = {}) {
  const state = { headers: false, header: false, timeout: false };
  const send = async (cmd, timeout = 3000) => {
    if (signal?.aborted) throw abortError();
    const t0 = now();
    let raw;
    try {
      raw = await elm.transport.send(cmd, timeout);
    } catch (e) {
      raw = `ERROR: ${e.message}`;
    }
    const lines = cleanLines(raw, cmd);
    if (cmd === 'ATH1') state.headers = true;
    if (cmd === 'ATH0') state.headers = false;
    if (cmd.startsWith('ATSH')) state.header = cmd !== 'ATSH7DF';
    if (cmd.startsWith('ATST')) state.timeout = cmd !== 'ATST32';
    log.push({ cmd, reply: lines.join(' | ') || '(no reply)', ms: Math.round(now() - t0) });
    return lines;
  };
  try {
    return await fn(send);
  } finally {
    const raw = (cmd) => elm.transport.send(cmd, 2000).catch(() => {});
    if (state.headers) await raw('ATH0');
    if (state.header) await raw('ATSH7DF');
    if (state.timeout) await raw('ATST32');
  }
}

export const isCan11bit = (elm) => ['6', '8'].includes(String(elm.protocol));

/** Every diagnostic request address worth trying: 0x700-0x7F7, request half of each pair. */
export function candidateAddresses() {
  const ids = [];
  for (let id = 0x700; id <= 0x7f7; id++) if ((id & 0x0f) < 8 && id !== 0x7df) ids.push(id);
  return ids;
}

/**
 * Find modules that answer "are you there?", then ask each who it is.
 * Returns [{ requestId, address, replyAddress, name, ids }].
 */
export async function discoverModules(send, { onProgress = () => {} } = {}) {
  const ids = candidateAddresses();
  const found = [];
  await send('ATH1');
  await send('ATST19'); // answer within ~100 ms or move on
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    await send(`ATSH${id.toString(16).toUpperCase()}`);
    for (const line of await send('3E00', 1500)) {
      const p = parseHeaderLine(line);
      if (!p) continue;
      const answered = p.data[0] === 0x7e || (p.data[0] === 0x7f && p.data[1] === 0x3e);
      if (answered && !found.some((f) => f.requestId === id)) found.push({ requestId: id, replyAddress: p.id });
    }
    onProgress((i + 1) / ids.length);
    if (i % 16 === 15) await sleep(0);
  }
  await send('ATH0');
  await send('ATST32');
  // Standard identification records, most descriptive first. Many modules
  // only answer some of them in their default (read-only) session.
  const RECORDS = [[0x97, 'name'], [0x87, 'part number'], [0x8a, 'supplier'], [0x91, 'hardware number'], [0x95, 'software version']];
  for (const m of found) {
    await send(`ATSH${m.requestId.toString(16).toUpperCase()}`);
    m.ids = {};
    for (const [did, label] of RECORDS) {
      const lines = await send(`22F1${hex2(did)}`, 3000);
      const msg = parseResponses(lines).find((b) => b[0] === 0x62 && b[1] === 0xf1 && b[2] === did);
      const text = msg ? idText(msg.slice(3)) : null;
      if (text) m.ids[label] = text;
      if (m.ids.name || Object.keys(m.ids).length >= 2) break;
    }
  }
  await send('ATSH7DF');
  return found.map((m) => ({
    requestId: m.requestId,
    address: m.requestId.toString(16).toUpperCase(),
    replyAddress: m.replyAddress,
    name: m.ids.name || KNOWN_ADDRESSES[m.requestId] || null,
    ids: m.ids,
  }));
}

// ---- Trouble codes from any module (UDS 19 02) ----

// Failure type byte (SAE J2012-DA): what kind of fault, e.g. "circuit open".
const FAILURE_TYPES = {
  0x01: 'general electrical failure', 0x02: 'general signal failure', 0x11: 'circuit short to ground',
  0x12: 'circuit short to battery', 0x13: 'circuit open', 0x14: 'circuit short to ground or open',
  0x15: 'circuit short to battery or open', 0x16: 'circuit voltage below threshold', 0x17: 'circuit voltage above threshold',
  0x19: 'circuit current above threshold', 0x1c: 'circuit voltage out of range', 0x21: 'signal amplitude too low',
  0x22: 'signal amplitude too high', 0x29: 'signal invalid', 0x2f: 'signal erratic', 0x31: 'no signal',
  0x41: 'checksum failure', 0x42: 'memory failure', 0x44: 'data memory failure', 0x45: 'program memory failure',
  0x46: 'calibration memory failure', 0x47: 'watchdog / safety processor failure', 0x49: 'internal electronic failure',
  0x4b: 'over temperature', 0x51: 'not programmed', 0x52: 'not activated', 0x54: 'missing calibration',
  0x55: 'not configured', 0x56: 'invalid or incompatible configuration', 0x62: 'signal compare failure',
  0x64: 'signal plausibility failure', 0x71: 'actuator stuck', 0x72: 'actuator stuck open', 0x73: 'actuator stuck closed',
  0x81: 'invalid data received', 0x82: 'message counter incorrect', 0x83: 'message protection incorrect',
  0x86: 'signal invalid', 0x87: 'missing message', 0x88: 'bus off', 0x92: 'performance or incorrect operation',
  0x93: 'no operation', 0x96: 'component internal failure', 0x98: 'component over temperature',
};
export const failureType = (ftb) => (ftb ? FAILURE_TYPES[ftb] || `failure type ${hex2(ftb)}` : null);

/**
 * Status byte (ISO 14229): which state the fault is in.
 *   active  - failing right now (bit 0)
 *   stored  - confirmed fault, not failing at this moment (bit 3)
 *   pending - seen, not yet confirmed (bit 2)
 *   history - failed at some point since codes were last cleared (bit 5)
 */
export function dtcState(status) {
  if (status & 0x01) return 'active';
  if (status & 0x08) return 'stored';
  if (status & 0x04) return 'pending';
  return 'history';
}

/** Parse a 59 02 reply: [{ code, ftb, failure, status, state, warningLight }]. */
export function parseUdsDtcs(bytes) {
  if (bytes[0] !== 0x59 || bytes[1] !== 0x02) return [];
  const out = [];
  for (let i = 3; i + 4 <= bytes.length; i += 4) {
    const [b1, b2, ftb, status] = bytes.slice(i, i + 4);
    if (!b1 && !b2 && !ftb) continue;
    out.push({
      code: decodeDtc(b1, b2), ftb, failure: failureType(ftb), status, state: dtcState(status),
      warningLight: Boolean(status & 0x80),
    });
  }
  return out;
}

const NRC = { 0x11: 'does not support this request', 0x12: 'does not support this request', 0x31: 'does not support this request', 0x7e: 'only answers in workshop mode', 0x7f: 'only answers in workshop mode', 0x22: 'is busy (conditions not correct)', 0x33: 'requires a security unlock' };

/** Ask one module for its codes. Returns { codes, note } */
export async function readModuleCodes(send, requestId) {
  await send(`ATSH${requestId.toString(16).toUpperCase()}`);
  const lines = await send('1902FF', 5000);
  if (findError(lines) === 'NO DATA') return { codes: null, note: 'did not answer' };
  const replies = parseResponses(lines);
  const ok = replies.find((b) => b[0] === 0x59 && b[1] === 0x02);
  if (ok) return { codes: parseUdsDtcs(ok), note: null };
  const neg = replies.find((b) => b[0] === 0x7f && b[1] === 0x19 && b[2] !== 0x78);
  return { codes: null, note: neg ? NRC[neg[2]] || `declined (code ${hex2(neg[2])})` : 'did not answer' };
}

/**
 * Scan every module. Pass `known` (from a previous scan of this car) to skip
 * the 30-second discovery; otherwise it discovers first.
 * Returns { modules: [{ address, name, ids, codes, note }], discovered, log }.
 */
export async function runModuleScan(elm, {
  known = null, onStage = () => {}, onProgress = () => {}, signal, now,
} = {}) {
  if (!elm.isCan || !isCan11bit(elm)) {
    return { modules: [], discovered: false, unsupported: 'Scanning all modules works on cars using 11-bit CAN (most cars from about 2008).', log: [] };
  }
  const log = [];
  return withDongleSession(elm, async (send) => {
    let modules = known;
    const discovered = !modules?.length;
    if (discovered) {
      onStage('Finding the modules in your car (about 30 seconds, first time only)');
      modules = await discoverModules(send, { onProgress: (p) => onProgress(p * 0.8) });
    }
    onStage('Reading trouble codes from each module');
    const out = [];
    for (let i = 0; i < modules.length; i++) {
      const m = modules[i];
      const { codes, note } = await readModuleCodes(send, m.requestId);
      out.push({ ...m, codes, note });
      onProgress((discovered ? 0.8 : 0) + ((discovered ? 0.2 : 1) * (i + 1)) / modules.length);
    }
    await send('ATSH7DF');
    return { modules: out, discovered, log };
  }, { signal, now, log });
}

/** The list to remember for next time (no codes). */
export const rememberModules = (scan) => scan.modules.map(({ requestId, address, replyAddress, name, ids }) => ({ requestId, address, replyAddress, name, ids }));

export const STATE_TEXT = {
  active: 'active now', stored: 'stored, not failing right now', pending: 'pending (seen once)', history: 'past fault',
};

/** The whole scan as plain text, to copy to a mechanic, an AI or a forum. */
export function moduleScanText(scan, { when = new Date() } = {}) {
  const L = [`CarSense module scan, ${when.toISOString().slice(0, 16).replace('T', ' ')} UTC`, ''];
  const order = { active: 0, stored: 1, pending: 2, history: 3 };
  for (const m of scan.modules) {
    const ids = Object.entries(m.ids || {}).filter(([k]) => k !== 'name').map(([k, v]) => `${k} ${v}`).join(', ');
    L.push(`${moduleLabel(m)} [address ${m.address}${m.replyAddress ? `, replies ${m.replyAddress}` : ''}${ids ? `, ${ids}` : ''}]`);
    if (!m.codes) L.push(`  didn't share codes: ${m.note}`);
    else if (!m.codes.length) L.push('  no codes');
    for (const c of [...(m.codes || [])].sort((a, b) => order[a.state] - order[b.state])) {
      const title = explainDtc(c.code)?.title;
      L.push(`  ${c.code}${c.ftb ? `-${c.ftb.toString(16).toUpperCase().padStart(2, '0')}` : ''}  ${STATE_TEXT[c.state]}${c.warningLight ? ', warning light' : ''}${c.failure ? `  | ${c.failure}` : ''}${title ? `  | ${title}` : ''}`);
    }
    L.push('');
  }
  const all = scan.modules.flatMap((m) => m.codes || []);
  L.push(`Totals: ${all.filter((c) => c.state === 'active').length} active, ${all.filter((c) => c.state === 'stored').length} stored, ${all.filter((c) => c.state === 'pending').length} pending, ${all.filter((c) => c.state === 'history').length} past faults, across ${scan.modules.length} modules.`);
  return `${L.join('\n')}\n`;
}

/** A readable module label: name, else part number, else address. */
export function moduleLabel(m) {
  if (m.name) return m.name;
  if (m.ids?.['part number']) return `Module ${m.address} (part ${m.ids['part number']})`;
  return `Module ${m.address}`;
}
