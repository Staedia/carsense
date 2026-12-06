// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
// UI wiring. All the car logic lives in ./core; this file just connects
// buttons to it and draws the results.

import { Elm327, ObdError } from './core/elm327.js';
import { BleTransport, bluetoothAvailable } from './core/transport-ble.js';
import { NativeTransport, nativeAvailable, requestAccess, scanDevices, stopScan, rankDevices, shareText, TYPE_LABEL } from './core/transport-native.js';
import { SimulatedElm, SCENARIOS } from './core/simulator.js';
import { PIDS, vinModelYear } from './core/pids.js';
import { collectLive, runHealthCheck } from './core/scan.js';
import { FuelTracker, formatEconomy } from './core/fuel.js';
import { runBatteryTest, assessBattery } from './core/battery.js';
import { analyze, DEFAULT_SETTINGS } from './core/analyze.js';
import { misfireOutlier } from './core/rules.js';
import { explainDtc } from './core/dtc-library.js';
import { describeFreezeFrame } from './core/freeze-frame.js';
import { TripRecorder, tripCost, tripTotals, tripsCsv } from './core/trip.js';
import { runCapabilityReport, capabilityText } from './core/capability.js';
import { VERSION, latestVersion, updateNow } from './version.js';
import { runGlance, assessGlance } from './core/glance.js';
import { testDetailText } from './core/selftests.js';
import { runModuleScan, rememberModules, moduleLabel, moduleScanText, STATE_TEXT } from './core/modules.js';
import { snapshotFromGlance, addSnapshot, trends } from './core/history.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- settings (saved in this browser only) ----------
const STORE_KEY = 'carsense.settings.v1';
const defaults = {
  ...DEFAULT_SETTINGS,
  openaiKey: '',
  fuelUnit: 'l100km',
  fuelPrice: null,
  currency: '$',
  duration: 60,
  vehicle: { make: 'MG', model: 'ZS', year: 2019, fuel: 'petrol', engineL: 1.5 },
};
function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    return { ...defaults, ...saved, vehicle: { ...defaults.vehicle, ...(saved.vehicle || {}) } };
  } catch {
    return structuredClone(defaults);
  }
}
function saveSettings() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch { /* private mode etc. */ }
}
let settings = loadSettings();

// ---------- state ----------
let elm = null;
let transport = null;
const IS_APP = nativeAvailable();
let mode = null; // 'ble' | 'demo'
let liveAbort = null;
let livePromise = null;
let checkAbort = null;
let batteryAbort = null;
let batteryResult = null; // last battery test this session, added to the health check
let vin = null;
let trip = null; // TripRecorder while a trip is being logged
let tripTimer = null;
let wakeLock = null;
let capAbort = null;
let statusRunning = false;
let modulesAbort = null;
let lastModuleScan = null; // codes from other modules, added to the next health check
let demoModules = null; // demo mode: remembered for this session only
let capReportText = '';

// ---------- gauges ----------
// Each gauge shows one reading key (or a derived value). `pids` are what it
// needs polled; a gauge whose PIDs the car doesn't support is hidden.
const signed = (v) => (v > 0 ? '+' : '') + v.toFixed(1);
const trimLevel = (v) => (Math.abs(v) > 20 ? 'bad' : Math.abs(v) > 10 ? 'warn' : '');
const batteryLevel = (v) => (v < 12.0 || v > 15 ? 'bad' : v < 12.4 ? 'warn' : '');

const G = (pid, extra = {}) => ({
  id: PIDS[pid].key, keys: [PIDS[pid].key], pids: [pid], label: PIDS[pid].label, unit: PIDS[pid].unit,
  fmt: (v) => Math.round(v), ...extra,
});

// Everyday view: what a driver cares about.
const SIMPLE_GAUGES = [
  G(0x0d, { label: 'Speed' }),
  G(0x0c),
  G(0x05, { level: (v) => (v >= 110 ? 'bad' : v >= 105 ? 'warn' : ''), sub: () => 'normal 85-100' }),
  {
    // Always available: if the car doesn't report 0x42, the dongle's own voltmeter is used.
    id: 'battery', keys: ['module_voltage_v', 'adapter_voltage_v'], pids: [], poll: [0x42], label: 'Battery', unit: 'V',
    fmt: (v) => v.toFixed(1),
    // Engine off, about 12.4-12.7 V is healthy; running, 13.5-14.7 V means it's charging.
    level: (v) => (engineOn() ? (v < 13.0 || v > 15 ? 'bad' : v < 13.4 ? 'warn' : '') : batteryLevel(v)),
    sub: () => (engineOn() == null ? '' : engineOn() ? 'charging' : 'engine off'),
  },
  { id: 'fuel_economy', keys: [], pids: [], label: 'Fuel use', unit: '', derived: true },
  G(0x2f, { label: 'Fuel tank' }),
  G(0x04),
  G(0x5c, { level: (v) => (v >= 140 ? 'bad' : v >= 130 ? 'warn' : '') }),
];

// Extra sensors for the curious (and for mechanics).
const DETAIL_GAUGES = [
  G(0x06, { fmt: signed, level: trimLevel, sub: () => 'normal ±10' }),
  G(0x07, { fmt: signed, level: trimLevel, sub: () => 'normal ±10' }),
  G(0x14, { fmt: (v) => v.toFixed(2), sub: () => 'should flicker' }),
  G(0x15, { fmt: (v) => v.toFixed(2), sub: () => 'should be steady' }),
  G(0x44, { label: 'Target mix (λ)', fmt: (v) => v.toFixed(2), sub: () => '1.00 = normal' }),
  G(0x10, { fmt: (v) => v.toFixed(1) }),
  G(0x0b),
  G(0x11),
  G(0x0e, { fmt: (v) => v.toFixed(1) }),
  G(0x0f),
  G(0x3c),
  G(0x46),
];

// Extra PIDs fuel economy needs: air flow, speed, target mix, fuel rate.
// Air flow (or intake pressure + rpm + intake temp when there's no air flow sensor), speed, target mix, fuel rate.
const FUEL_PIDS = [0x10, 0x0b, 0x0c, 0x0f, 0x0d, 0x44, 0x5e];

let fuel = new FuelTracker();
let lastValues = {};
const engineOn = () => (lastValues.rpm == null ? null : lastValues.rpm > 300);

// Where fuel use comes from on this car: 'rate' (car reports it), 'maf'
// (air flow sensor), 'map' (estimated from intake pressure), or null.
function fuelSource() {
  if (!elm) return null;
  if (elm.supports(0x5e)) return 'rate';
  if (settings.vehicle.fuel === 'diesel') return null;
  if (elm.supports(0x10)) return 'maf';
  if (elm.supports(0x0b) && elm.supports(0x0c) && Number(settings.vehicle.engineL) > 0) return 'map';
  return null;
}
const engineL = () => (Number(settings.vehicle.engineL) > 0 ? Number(settings.vehicle.engineL) : null);

function visibleGauges() {
  const list = $('liveAll').checked ? [...SIMPLE_GAUGES, ...DETAIL_GAUGES] : SIMPLE_GAUGES;
  return list.filter(gaugeAvailable);
}
function gaugeAvailable(g) {
  if (!elm) return true;
  if (g.id === 'fuel_economy') return fuelSource() != null;
  return g.pids.every((p) => elm.supports(p));
}
function livePids() {
  const pids = new Set(visibleGauges().flatMap((g) => [...g.pids, ...(g.poll || [])]));
  if (visibleGauges().some((g) => g.id === 'fuel_economy')) FUEL_PIDS.forEach((p) => pids.add(p));
  pids.add(0x0c); // RPM tells us if the engine is running (battery gauge)
  if (trip) [0x0d, ...FUEL_PIDS].forEach((p) => pids.add(p));
  return [...pids];
}

function buildGauges() {
  const shown = visibleGauges();
  $('gauges').innerHTML = shown.map((g) => `
    <div class="gauge" id="g-${g.id}">
      <div class="g-label">${esc(g.label)}</div>
      <div class="g-value">–<span class="g-unit">${esc(g.unit)}</span></div>
      <div class="g-sub"></div>
    </div>`).join('');
  const missing = [...SIMPLE_GAUGES, ...($('liveAll').checked ? DETAIL_GAUGES : [])]
    .filter((g) => !gaugeAvailable(g)).map((g) => g.label.toLowerCase());
  const notes = [];
  if (missing.length) notes.push(`Your car doesn't report: ${missing.join(', ')}.`);
  if (shown.some((g) => g.id === 'fuel_economy')) {
    if (fuelSource() === 'maf') notes.push('Fuel use is estimated from the air flow sensor, so treat it as a guide (within about 10%).');
    if (fuelSource() === 'map') notes.push(`Your car has no air flow sensor, so fuel use is estimated from intake pressure and your ${engineL()} L engine size (Settings). Treat it as a guide (within about 15%).`);
  }
  $('liveNote').textContent = notes.join(' ');
  $('liveNote').hidden = !notes.length;
  for (const [key, v] of Object.entries(lastValues)) updateGauge(key, v, null, false);
  renderFuelGauge();
}

function setGauge(id, valueHtml, sub, lvl) {
  const el = $(`g-${id}`);
  if (!el) return;
  el.querySelector('.g-value').innerHTML = valueHtml;
  el.querySelector('.g-sub').textContent = sub || '';
  el.classList.remove('warn', 'bad');
  if (lvl) el.classList.add(lvl);
}

function updateGauge(key, value, _pid, track = true) {
  if (track) {
    lastValues[key] = value;
    const t = performance.now() / 1000;
    fuel.update(key, value, t);
    trip?.update(key, value, t);
  }
  for (const g of [...SIMPLE_GAUGES, ...DETAIL_GAUGES]) {
    if (!g.keys.includes(key)) continue;
    // Battery: prefer the car's own reading over the dongle's.
    if (g.id === 'battery' && key === 'adapter_voltage_v' && lastValues.module_voltage_v != null) continue;
    setGauge(g.id, `${esc(g.fmt(value))}<span class="g-unit">${esc(g.unit)}</span>`, g.sub?.(value), g.level?.(value));
  }
  if (track && (key === 'maf_gps' || key === 'fuel_rate_lph' || key === 'intake_map_kpa')) renderFuelGauge();
}

function renderFuelGauge() {
  const now = fuel.current();
  if (!now) return;
  const trip = fuel.tripSummary();
  const tripTxt = formatEconomy(trip.l100km, settings.fuelUnit);
  const sub = tripTxt ? `trip avg ${tripTxt.value} ${tripTxt.unit}` : now.moving ? '' : 'idling';
  const eco = now.moving ? formatEconomy(now.l100km, settings.fuelUnit) : null;
  const html = eco
    ? `${esc(eco.value)}<span class="g-unit">${esc(eco.unit)}</span>`
    : `${esc(now.lph.toFixed(1))}<span class="g-unit">L/h</span>`;
  setGauge('fuel_economy', html, sub, '');
}

// ---------- status helpers ----------
function setStatus(text, state = '') {
  $('statusText').textContent = text;
  $('statusDot').className = `dot ${state}`;
  // Short version in the header, visible on every tab.
  $('pillText').textContent = state === 'on' ? (mode === 'demo' ? 'Demo' : 'Connected') : state === 'busy' ? 'Connecting…' : 'Not connected';
  $('pillDot').className = `dot ${state}`;
}

// ---------- tabs ----------
const VIEWS = ['home', 'live', 'trips', 'tools'];
function showTab(name) {
  for (const v of VIEWS) {
    $(`view-${v}`).hidden = v !== name;
    const btn = $(`tab-${v}`);
    btn.classList.toggle('on', v === name);
    btn.setAttribute('aria-selected', String(v === name));
  }
  window.scrollTo({ top: 0 });
}
function showError(msg) {
  const box = $('errorBox');
  box.textContent = msg || '';
  box.hidden = !msg;
}
function setConnectedUI(connected) {
  document.body.classList.toggle('connected', connected);
  $('introCard').hidden = connected;
  $('advancedCard').hidden = !connected;
  if (!connected) resetLiveView();
  $('connectButtons').hidden = connected;
  $('showAllWrap').hidden = connected || mode === 'demo' || IS_APP;
  $('connectHint').hidden = connected;
  $('disconnectBtn').hidden = !connected;
  $('liveCard').hidden = !connected;
  $('batteryCard').hidden = !connected;
  $('statusCard').hidden = !connected;
  $('modulesCard').hidden = !connected;
  if (connected) renderModulesIntro();
  $('capCard').hidden = !connected;
  renderTrips();
  $('checkCard').hidden = !connected;
  $('demoRow').hidden = !(connected && mode === 'demo');
}

function renderVehicle() {
  const v = settings.vehicle;
  let line = `${v.year} ${v.make} ${v.model} · ${v.fuel}`;
  // The VIN itself is in the capability report; only flag a year mismatch here.
  const y = vin ? vinModelYear(vin) : null;
  if (y && v.year && y !== Number(v.year)) line += ` · VIN says ${y}, check Settings`;
  $('vehicleLine').textContent = line;
}

// ---------- connecting ----------
async function startSession(newTransport, label) {
  transport = newTransport;
  elm = new Elm327(transport);
  setStatus(`${label}: setting up…`, 'busy');
  const info = await elm.init();
  const proto = info.isCan ? 'CAN' : `protocol ${info.protocol}`;
  setStatus(`${label} · ${proto} · ${info.supported.length} sensors`, 'on');
  lastValues = {};
  fuel = new FuelTracker({ fuel: settings.vehicle.fuel, displacementL: engineL() });
  batteryResult = null;
  lastModuleScan = null;
  $('battResult').innerHTML = '';
  $('modulesResult').innerHTML = '';
  setConnectedUI(true);
  buildGauges();
  resetLiveView();
  vin = await elm.readVin().catch(() => null);
  renderVehicle();
  await runStatus();
}

async function connectDongle() {
  showError('');
  if (IS_APP) return connectNative();
  if (!bluetoothAvailable()) {
    showError("This browser can't use Bluetooth. Use Chrome on Android or on a laptop. On iPhone, open this page in the free Bluefy browser.");
    return;
  }
  if (!window.isSecureContext) {
    showError('Bluetooth only works on https:// pages or localhost. See the README for hosting it on GitHub Pages.');
    return;
  }
  try {
    mode = 'ble';
    const ble = new BleTransport({ onDisconnect: handleDisconnect });
    setStatus('Choose your dongle…', 'busy');
    const name = await ble.connect({ showAll: $('showAll').checked });
    await startSession(ble, name);
  } catch (e) {
    mode = null;
    await transport?.close?.();
    transport = null;
    elm = null;
    setStatus('Not connected');
    if (e.name === 'NotFoundError') return; // user closed the picker
    showError(e instanceof ObdError ? e.message : `Couldn't connect: ${e.message}`);
  }
}

// Android app: our own picker (Bluetooth LE, classic Bluetooth and Wi-Fi).
async function connectNative() {
  const device = await pickDevice();
  if (!device) return;
  const link = new NativeTransport({ onDisconnect: handleDisconnect });
  try {
    mode = 'native';
    setStatus(`Connecting to ${device.name || TYPE_LABEL[device.type]}…`, 'busy');
    const name = await link.connect(device);
    saveLastDongle(device);
    await startSession(link, name);
  } catch (e) {
    mode = null;
    await link.close();
    transport = null;
    elm = null;
    setStatus('Not connected');
    showError(e.message); // the app's own messages already say what to try
  }
}

const LAST_DONGLE_KEY = 'carsense.lastDongle';
function lastDongle() {
  try { return JSON.parse(localStorage.getItem(LAST_DONGLE_KEY)) || null; } catch { return null; }
}
function saveLastDongle(d) {
  const keep = d.type === 'wifi' ? { type: 'wifi', host: d.host, port: d.port, name: d.name } : { type: d.type, id: d.id, name: d.name };
  try { localStorage.setItem(LAST_DONGLE_KEY, JSON.stringify(keep)); } catch { /* storage blocked */ }
}

let pickerResolve = null;
let pickerDevices = [];
let pickerSearching = false;
let pickerList = []; // what's on screen: last-used dongle first, then scan results

/** Show the dongle picker; resolves the chosen device, or null if cancelled. */
function pickDevice() {
  if (pickerResolve) pickerResolve(null);
  const last = lastDongle();
  $('wifiHost').value = (last?.type === 'wifi' && last.host) || '192.168.0.10';
  $('wifiPort').value = String((last?.type === 'wifi' && last.port) || 35000);
  return new Promise((resolve) => {
    pickerResolve = resolve;
    $('picker').showModal();
    searchDongles();
  });
}

function choosePicked(device) {
  const resolve = pickerResolve;
  pickerResolve = null;
  stopScan();
  $('picker').close();
  resolve?.(device);
}

function renderPicker() {
  const last = lastDongle();
  const sameAs = (a, b) => a && b && a.type === b.type && (a.type === 'wifi' ? a.host === b.host : a.id === b.id);
  const scanned = rankDevices(pickerDevices).filter((d) => !sameAs(d, last));
  const list = [...(last ? [{ ...last, last: true }] : []), ...scanned];
  pickerList = list;
  $('deviceList').innerHTML = list.map((d, i) => {
    const sub = [TYPE_LABEL[d.type], d.type === 'wifi' ? `${d.host}:${d.port}` : null, d.paired ? 'paired' : null, d.last ? 'last used' : null].filter(Boolean).join(' · ');
    return `<li><button class="device" type="button" data-i="${i}"><span class="d-name">${esc(d.name || 'Unnamed device')}</span><span class="d-sub">${esc(sub)}</span></button></li>`;
  }).join('');
}

async function searchDongles() {
  if (pickerSearching) return;
  const hint = $('pickerHint');
  pickerDevices = [];
  renderPicker();
  const access = await requestAccess().catch(() => ({ granted: false, hasBluetooth: true, bluetoothOn: true }));
  if (!access.hasBluetooth) { hint.textContent = "This phone has no Bluetooth. You can still use a Wi-Fi dongle below."; return; }
  if (!access.granted) { hint.textContent = 'CarSense needs permission to find nearby Bluetooth devices. Tap "Search again" to allow it, or use a Wi-Fi dongle below.'; return; }
  if (!access.bluetoothOn) { hint.textContent = 'Bluetooth is off. Turn it on, then tap "Search again".'; return; }
  pickerSearching = true;
  $('pickerRescan').disabled = true;
  hint.textContent = 'Searching for dongles… Tap yours when it appears.';
  try {
    await scanDevices({ seconds: 10, onDevice: (d) => { pickerDevices.push(d); renderPicker(); } });
    hint.textContent = pickerList.length
      ? 'Tap your dongle. Not listed? Check it\'s plugged in with the ignition on, then search again.'
      : 'No devices found. Check the dongle is plugged in with the ignition on, then search again.';
  } catch (e) {
    hint.textContent = `Couldn't search: ${e?.message || 'unknown error'}`;
  } finally {
    pickerSearching = false;
    $('pickerRescan').disabled = false;
  }
}

async function startDemo(scenarioKey = $('scenario').value || 'healthy') {
  showError('');
  mode = 'demo';
  await stopLive();
  await transport?.close?.();
  try {
    await startSession(new SimulatedElm({ scenario: scenarioKey, latencyMs: 40, seed: Date.now() & 0xffff }), 'Demo car');
  } catch (e) {
    showError(e.message);
  }
}

function handleDisconnect() {
  if (trip) finishTrip();
  liveAbort?.abort();
  checkAbort?.abort();
  batteryAbort?.abort();
  vin = null;
  renderVehicle();
  elm = null;
  transport = null;
  mode = null;
  setStatus('Dongle disconnected');
  setConnectedUI(false);
}

async function disconnect() {
  await stopLive();
  checkAbort?.abort();
  await transport?.close?.();
  handleDisconnect();
  setStatus('Not connected');
}

// ---------- live view ----------
async function stopLive() {
  if (trip) finishTrip();
  if (!liveAbort) return;
  liveAbort.abort();
  try { await livePromise; } catch { /* aborted */ }
  liveAbort = null;
  livePromise = null;
  $('liveBtn').textContent = 'Start live view';
}

async function toggleLive() {
  if (liveAbort) return stopLive();
  const mine = new AbortController();
  liveAbort = mine;
  $('liveBtn').textContent = 'Stop live view';
  $('gauges').hidden = false;
  $('liveAllWrap').hidden = false;
  $('liveIdle').hidden = true;
  fuel.reset();
  livePromise = collectLive(elm, {
    pids: livePids(), durationSec: Infinity, signal: mine.signal, onSample: updateGauge, minCycleMs: 400,
  }).catch((e) => {
    if (e.name === 'AbortError') return;
    showError(e.message);
    if (trip) finishTrip(); // polling failed (e.g. dongle lost): save what we have
  });
  await livePromise;
  // Only tidy up if a newer live view hasn't already replaced this one.
  if (liveAbort === mine) {
    liveAbort = null;
    $('liveBtn').textContent = 'Start live view';
  }
}

// ---------- trips ----------
const TRIPS_KEY = 'carsense.trips.v1';
function loadTrips() {
  try { return JSON.parse(localStorage.getItem(TRIPS_KEY) || '[]'); } catch { return []; }
}
function saveTrips(list) {
  try { localStorage.setItem(TRIPS_KEY, JSON.stringify(list.slice(0, 300))); } catch { /* storage full or blocked */ }
}

const useMiles = () => String(settings.fuelUnit).startsWith('mpg');
function fmtDist(km) {
  return useMiles() ? `${(km / 1.609344).toFixed(1)} mi` : `${km.toFixed(1)} km`;
}
function fmtDuration(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
const fmtMoney = (v) => (v == null ? '–' : `${settings.currency || ''}${v.toFixed(2)}`);
const price = () => (Number(settings.fuelPrice) > 0 ? Number(settings.fuelPrice) : null);

async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen');
    if (!on) { await wakeLock?.release(); wakeLock = null; }
  } catch { /* not supported or refused: the hint tells the driver to keep the screen on */ }
}

async function startTrip() {
  showError('');
  trip = new TripRecorder({ fuel: settings.vehicle.fuel, displacementL: engineL() });
  $('tripBtn').textContent = 'End trip';
  $('tripBtn').classList.add('primary');
  $('tripStrip').hidden = false;
  $('tripHint').hidden = false;
  $('checkBtn').disabled = true;
  $('battBtn').disabled = true;
  $('capBtn').disabled = true;
  keepAwake(true);
  tripTimer = setInterval(renderTripStrip, 1000);
  renderTripStrip();
  if (liveAbort) {
    // Restart polling so speed and fuel sensors are included.
    await stopLiveOnly();
  }
  toggleLive();
}

// Stop polling without ending the trip (used when restarting the live view).
async function stopLiveOnly() {
  const t = trip;
  trip = null;
  await stopLive();
  trip = t;
}

function renderTripStrip() {
  if (!trip) return;
  const s = trip.summary();
  $('tripDist').textContent = fmtDist(s.distanceKm);
  $('tripTime').textContent = fmtDuration(s.durationSec);
  $('tripFuel').textContent = s.litres == null ? '–' : `${s.litres.toFixed(2)} L`;
  $('tripCost').textContent = fmtMoney(tripCost(s.litres, price()));
}

function finishTrip() {
  const t = trip;
  trip = null;
  clearInterval(tripTimer);
  keepAwake(false);
  $('tripBtn').textContent = 'Start trip';
  $('tripBtn').classList.remove('primary');
  $('tripStrip').hidden = true;
  $('tripHint').hidden = true;
  $('checkBtn').disabled = false;
  $('battBtn').disabled = false;
  $('capBtn').disabled = false;
  const s = t.summary();
  if (s.durationSec < 10) return; // tapped by mistake
  const saved = { ...s, pricePerLitre: price(), cost: tripCost(s.litres, price()), fuelType: settings.vehicle.fuel };
  saveTrips([saved, ...loadTrips()]);
  renderTrips();
  $('tripHint').textContent = 'Trip saved. See the Trips tab.';
  $('tripHint').hidden = false;
  setTimeout(() => {
    $('tripHint').hidden = true;
    $('tripHint').textContent = "Keep this screen open while you drive (phones pause web apps in the background). Don't touch the phone while driving.";
  }, 5000);
}

async function toggleTrip() {
  if (trip) {
    finishTrip();
    await stopLive();
  } else {
    await startTrip();
  }
}

// Before live view starts, show a one-line hint instead of empty gauges.
function resetLiveView() {
  $('gauges').hidden = true;
  $('liveAllWrap').hidden = true;
  $('liveNote').hidden = true;
  $('liveIdle').hidden = false;
}

function renderTrips() {
  const list = loadTrips();
  const tot = tripTotals(list);
  const eco = formatEconomy(tot.l100km, settings.fuelUnit);
  $('tripsTotals').textContent = list.length
    ? `${tot.count} trip${tot.count > 1 ? 's' : ''} · ${fmtDist(tot.distanceKm)} · ${fmtDuration(tot.durationSec)}`
      + (eco ? ` · average ${eco.value} ${eco.unit}` : '') + (tot.cost ? ` · ${fmtMoney(tot.cost)} of fuel` : '')
    : 'No trips yet. Tap "Start trip" in the live data card when you set off.';
  $('tripsList').innerHTML = list.slice(0, 30).map((t, i) => {
    const e = formatEconomy(t.l100km, settings.fuelUnit);
    const when = new Date(t.startedAt).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const bits = [fmtDuration(t.durationSec), e ? `${e.value} ${e.unit}` : null, t.litres != null ? `${t.litres.toFixed(2)} L` : null, t.cost != null ? fmtMoney(t.cost) : null,
      t.idleSec >= 60 ? `${Math.round(t.idleSec / 60)} min idling` : null].filter(Boolean);
    return `<li>
      <span class="tr-main">${esc(when)} · ${esc(fmtDist(t.distanceKm))}</span>
      <span class="tr-sub">${esc(bits.join(' · '))}</span>
      <button class="tr-del" data-i="${i}" aria-label="Delete trip">×</button>
    </li>`;
  }).join('');
  $('tripsExport').hidden = !list.length;
  $('tripsClear').hidden = !list.length;
}

function exportTrips() {
  downloadText(tripsCsv(loadTrips()), `carsense-trips-${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv');
}

// ---------- car status at a glance ----------
const HISTORY_KEY = 'carsense.history.v1';
// History is per car (first 11 VIN characters), and never saved in demo mode.
const historyKey = () => (vin ? vin.slice(0, 11) : 'car');
function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '{}'); } catch { return {}; }
}
function saveHistory(all) {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(all)); } catch { /* storage full or blocked */ }
}

async function runStatus() {
  if (!elm || statusRunning) return;
  statusRunning = true;
  await stopLive();
  setBusy(true);
  $('statusBody').innerHTML = '<p class="hint" id="statusStage">Checking your car…</p>';
  try {
    const g = await runGlance(elm, { onStage: (t) => { const el = $('statusStage'); if (el) el.textContent = `${t}…`; } });
    let list = [];
    if (mode === 'ble') {
      const all = loadHistory();
      list = addSnapshot(all[historyKey()] || [], snapshotFromGlance(g));
      all[historyKey()] = list;
      saveHistory(all);
    }
    renderStatus(assessGlance(g), g, list);
  } catch (e) {
    $('statusBody').innerHTML = `<p class="note">Couldn't check the car: ${esc(e.message)}</p>`;
  } finally {
    statusRunning = false;
    setBusy(false);
  }
}

function renderStatus(a, g, history) {
  const icon = { Good: '●', Watch: '▲', 'Needs attention': '■' }[a.status];
  // Always show the essentials and anything that needs attention; fold the rest.
  const ESSENTIAL = ['codes', 'battery', 'engine'];
  const attention = (r) => r.level === 'watch' || r.level === 'bad';
  const shown = a.rows.filter((r) => ESSENTIAL.includes(r.key) || attention(r));
  const folded = a.rows.filter((r) => !shown.includes(r));
  const foldedNames = folded.map((r) => r.label.toLowerCase());
  const t = trends(history);
  const trendHtml = t.length
    ? `<h3 class="sub">Trends</h3>${resultList(t.map((x) => ({ level: x.level, label: 'Trend', value: '', note: x.text })))}`
    : `<p class="note">${mode === 'demo'
      ? 'Trends: shown for your real car (history isn\'t saved in demo mode).'
      : `Trends: nothing worrying${history.length > 1 ? ` (${history.length} checks saved)` : '. They build up as you connect over the next week or two'}.`}</p>`;
  const codesRow = a.rows.find((r) => r.codes);
  const details = g.parts.length ? `<details class="info"><summary>Show the self-test values</summary>
      <ul class="plain small">${g.parts.flatMap((p) => p.details.map((d) => `<li>${esc(testDetailText(d))}</li>`)).join('')}</ul>
      <p class="note">These are the engine computer's own test results, with the limits it uses itself. Outside its limits means failing. "Near the limit" is only shown when it's clear which side is the problem (a single limit, or a standard test with a known meaning) and 85% or more of the room to that limit is used. Values sitting exactly on a limit are thresholds or defaults the car reports, not measurements, so they aren't judged.</p>
    </details>` : '';
  $('statusBody').innerHTML = `
    <div class="report-head flush">
      <span class="badge ${esc(a.status.split(' ')[0])}">${icon} ${esc(a.status)}</span>
      <div class="headline">${esc(a.headline)}</div>
    </div>
    ${resultList(shown)}
    ${folded.length ? `<details class="more-rows">
      <summary><span class="lvl-inline"></span>${folded.length} more check${folded.length > 1 ? 's' : ''} OK: ${esc(foldedNames.slice(0, 3).join(', '))}${foldedNames.length > 3 ? '…' : ''}</summary>
      ${resultList(folded)}
      ${details}
    </details>` : details}
    ${codesRow ? `<h3 class="sub">Codes <span class="muted">(tap for details)</span></h3>${codesRow.codes.map((c) => codeDetails(c.code, { pending: g.codes.pending.includes(c) })).join('')}` : ''}
    ${trendHtml}
    <p class="note">Checked ${new Date(g.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.</p>`;
}

// ---------- scan all modules ----------
const MODULES_KEY = 'carsense.modules.v1';
function knownModules() {
  if (mode === 'demo') return demoModules;
  try { return JSON.parse(localStorage.getItem(MODULES_KEY) || '{}')[historyKey()] || null; } catch { return null; }
}
function saveKnownModules(list) {
  if (mode === 'demo') { demoModules = list; return; }
  try {
    const all = JSON.parse(localStorage.getItem(MODULES_KEY) || '{}');
    all[historyKey()] = list;
    localStorage.setItem(MODULES_KEY, JSON.stringify(all));
  } catch { /* storage blocked */ }
}
function renderModulesIntro() {
  const known = knownModules();
  $('modulesRediscoverWrap').hidden = !known?.length;
  $('modulesBtn').textContent = 'Check for fault codes';
}

async function runModules() {
  showError('');
  await stopLive();
  modulesAbort = new AbortController();
  setBusy(true);
  $('modulesResult').innerHTML = '';
  $('modulesProgress').hidden = false;
  $('modulesBar').style.width = '0%';
  try {
    const known = $('modulesRediscover').checked ? null : knownModules();
    const scan = await runModuleScan(elm, {
      known, signal: modulesAbort.signal,
      onStage: (t) => { $('modulesStage').textContent = t; },
      onProgress: (p) => { $('modulesBar').style.width = `${Math.round(p * 100)}%`; },
    });
    if (scan.unsupported) {
      $('modulesResult').innerHTML = `<p class="note">${esc(scan.unsupported)}</p>`;
      return;
    }
    if (scan.discovered) saveKnownModules(rememberModules(scan));
    $('modulesRediscover').checked = false;
    lastModuleScan = scan;
    renderModules(scan);
  } catch (e) {
    if (e.name !== 'AbortError') showError(`Module scan failed: ${e.message}`);
  } finally {
    modulesAbort = null;
    $('modulesProgress').hidden = true;
    setBusy(false);
    renderModulesIntro();
  }
}

const STATE_CLASS = { active: 'high', stored: 'medium', pending: 'low', history: '' };

function moduleCodeHtml(c) {
  const info = explainDtc(c.code);
  const f = info?.family?.severity ? info.family : null;
  return `<details class="code-item">
    <summary><span class="code">${esc(c.code)}</span><span class="c-title">${esc(c.failure ? `${capitalise(c.failure)}` : info?.title || 'Trouble code')}</span><span class="sev ${esc(STATE_CLASS[c.state])}">${esc(STATE_TEXT[c.state])}</span></summary>
    <div class="code-body">
      <p>${esc(info?.title || '')}${c.warningLight ? ' <strong>This fault asks for a warning light on the dashboard.</strong>' : ''}</p>
      ${f ? `<p><strong>${esc(f.name)}.</strong> ${esc(f.meaning)}</p><ol class="checks">${f.checks.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>`
    : `<p class="muted">${esc(info?.family?.meaning || 'This code is specific to your car maker.')} The failure type above says what kind of fault the module saw. A garage with a scanner for your make can tell you exactly which part it means.</p>`}
    </div>
  </details>`;
}
const capitalise = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function renderModules(scan, tab = 'current') {
  const isCurrent = (c) => c.state !== 'history';
  const nowOf = (m) => (m.codes || []).filter(isCurrent);
  const pastOf = (m) => (m.codes || []).filter((c) => !isCurrent(c));
  const current = scan.modules.flatMap(nowOf);
  const past = scan.modules.flatMap(pastOf);
  const withCurrent = scan.modules.filter((m) => nowOf(m).length);
  const withPast = scan.modules.filter((m) => pastOf(m).length);
  const noCurrent = scan.modules.filter((m) => m.codes && !nowOf(m).length);
  const declined = scan.modules.filter((m) => !m.codes);

  // Status and headline are about current codes only.
  const status = current.some((c) => c.state === 'active' || c.warningLight) ? 'Needs attention' : current.length ? 'Watch' : 'Good';
  const icon = { Good: '●', Watch: '▲', 'Needs attention': '■' }[status];
  const headline = current.length
    ? `${current.length} current code${current.length > 1 ? 's' : ''} in ${withCurrent.length} system${withCurrent.length > 1 ? 's' : ''}.`
    : 'No current fault codes in any system.';

  const tabBtn = (id, label) => `<button class="tab${tab === id ? ' on' : ''}" type="button" role="tab" aria-selected="${tab === id}" data-tab="${id}">${label}</button>`;
  const currentHtml = `
    ${withCurrent.map((m) => `<h3 class="sub">${esc(moduleLabel(m))}</h3>${nowOf(m).map(moduleCodeHtml).join('')}`).join('')}
    ${noCurrent.length ? `<p class="note"><strong>No current codes:</strong> ${noCurrent.map((m) => esc(moduleLabel(m))).join(', ')}.</p>` : ''}
    ${declined.length ? `<p class="note"><strong>Didn't share codes:</strong> ${declined.map((m) => `${esc(moduleLabel(m))} (${esc(m.note)})`).join(', ')}.</p>` : ''}`;
  const pastHtml = past.length ? `
    <p class="note">Past codes are faults a module noticed at some point but that aren't happening now. They're common: modules log brief glitches during a software update, a flat battery or a jump start. They matter if the same fault keeps coming back, or if you notice a symptom.</p>
    ${withPast.map((m) => `<details class="past-faults"><summary>${esc(moduleLabel(m))}: ${pastOf(m).length} past code${pastOf(m).length > 1 ? 's' : ''}</summary>${pastOf(m).map(moduleCodeHtml).join('')}</details>`).join('')}`
    : '<p class="note">No past codes stored.</p>';

  $('modulesResult').innerHTML = `
    <div class="report-head flush">
      <span class="badge ${esc(status.split(' ')[0])}">${icon} ${esc(status)}</span>
      <div class="headline">${esc(headline)}</div>
    </div>
    <div class="tabs" role="tablist">${tabBtn('current', `Current (${current.length})`)}${tabBtn('past', `Past codes (${past.length})`)}</div>
    ${tab === 'current' ? currentHtml : pastHtml}
    <div class="btn-row">
      <button class="btn" type="button" id="modulesCopy">Copy full list</button>
      <button class="btn" type="button" id="modulesSave">Download</button>
    </div>
    <p class="note">${scan.modules.length} systems checked${scan.discovered ? ' (found this time and remembered for next time)' : ''}. Current codes are included in your next health check. CarSense only reads codes; it can't clear them.</p>`;
  $('modulesResult').querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => renderModules(scan, b.dataset.tab)));
  const text = moduleScanText(scan);
  $('modulesCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(text); $('modulesCopy').textContent = 'Copied ✓'; } catch { downloadText(text, 'carsense-modules.txt'); }
  });
  $('modulesSave').addEventListener('click', () => downloadText(text, `carsense-modules-${new Date().toISOString().slice(0, 10)}.txt`));
}

function moduleCodesForCheck() {
  if (!lastModuleScan) return null;
  return lastModuleScan.modules.flatMap((m) => (m.codes || [])
    .filter((c) => c.state !== 'history')
    .map((c) => ({ module: moduleLabel(m), code: c.code, failure: c.failure, state: c.state, warning_light: c.warningLight })))
    .slice(0, 12);
}

// ---------- capability report ----------
async function runCapability() {
  showError('');
  await stopLive();
  capAbort = new AbortController();
  setBusy(true);
  $('capResult').innerHTML = '';
  $('capProgress').hidden = false;
  $('capBar').style.width = '0%';
  try {
    const report = await runCapabilityReport(elm, {
      scanModules: $('capModules').checked,
      signal: capAbort.signal,
      vehicle: settings.vehicle,
      fuelSource: fuelSource(),
      onStage: (t) => { $('capStage').textContent = t; },
      onProgress: (p) => { $('capBar').style.width = `${Math.round(p * 100)}%`; },
    });
    capReportText = capabilityText(report);
    $('capResult').innerHTML = `
      ${resultList(report.summary)}
      <div class="btn-row">
        <button class="btn" type="button" id="capCopy">Copy full report</button>
        <button class="btn" type="button" id="capSave">Download</button>
      </div>
      <p class="note">The full report lists every reading, test and reply. Paste it to an AI assistant or a developer to see exactly what your car can and can't do. It contains no location, and only the first 11 characters of the VIN.</p>
      <details class="raw"><summary>Show full report</summary><pre>${esc(capReportText)}</pre></details>`;
    $('capCopy').addEventListener('click', copyCapability);
    $('capSave').addEventListener('click', () => downloadText(capReportText, `carsense-capability-${new Date().toISOString().slice(0, 10)}.txt`));
  } catch (e) {
    if (e.name !== 'AbortError') showError(`Capability report failed: ${e.message}`);
  } finally {
    capAbort = null;
    $('capProgress').hidden = true;
    setBusy(false);
  }
}

async function copyCapability() {
  try {
    await navigator.clipboard.writeText(capReportText);
    $('capCopy').textContent = 'Copied ✓';
  } catch {
    // Clipboard blocked: fall back to selecting the text for a manual copy.
    const pre = $('capResult').querySelector('pre');
    pre.closest('details').open = true;
    const range = document.createRange();
    range.selectNodeContents(pre);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    $('capCopy').textContent = 'Selected: tap Copy';
  }
}

function downloadText(text, filename, type = 'text/plain') {
  if (IS_APP) {
    shareText(text, filename, type).catch((e) => showError(e?.message || "Couldn't save the file"));
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- app updates ----------
// GitHub Pages lets browsers reuse files for ~10 minutes, so a phone can keep
// running an old version after a release. Compare with the server's
// version.json (fetched with no cache) and offer a one-tap update.
async function checkForUpdate({ manual = false } = {}) {
  if (IS_APP) return; // the Android app updates by installing a new version
  const latest = await latestVersion();
  const newer = latest && latest !== VERSION;
  $('updateBar').hidden = !newer;
  if (newer) $('updateText').textContent = `A newer version of CarSense is available (${latest}; you have ${VERSION}).`;
  if (manual || newer) {
    $('checkUpdateBtn').textContent = latest == null ? "Couldn't check (offline?)" : newer ? 'Update available ↑' : 'You have the latest version ✓';
  }
}

// ---------- trouble code explanations (offline) ----------
const DRIVE_TEXT = { yes: 'Yes, but get it looked at.', 'with caution': 'With caution. Get it checked soon.', no: 'No. Stop as soon as it is safe.' };

function codeDetails(code, { pending = false, open = false } = {}) {
  const info = explainDtc(code) || { code, title: 'Unknown code', family: null };
  const f = info.family;
  const sev = f?.severity ? `<span class="sev ${esc(f.severity)}">${esc(info.severityLabel)}</span>` : '';
  const body = f ? `
      <p><strong>${esc(f.name)}.</strong> ${esc(f.meaning)}</p>
      ${f.causes.length ? `<p class="muted">Common causes: ${esc(f.causes.join('; '))}.</p>` : ''}
      ${f.checks.length ? `<p>What to check:</p><ol class="checks">${f.checks.map((c) => `<li>${esc(c)}</li>`).join('')}</ol>` : ''}
      ${f.drive ? `<p><strong>Safe to drive?</strong> ${esc(DRIVE_TEXT[f.drive])}</p>` : ''}
      ${f.note ? `<p class="muted">${esc(f.note)}</p>` : ''}`
    : `<p class="muted">This code isn't in the offline library. It's a ${esc(info.kind || '')} code; look it up for your exact make and model.</p>`;
  return `<details class="code-item"${open ? ' open' : ''}>
    <summary><span class="code${pending ? ' pending' : ''}">${esc(code)}${pending ? ' · pending' : ''}</span><span class="c-title">${esc(info.title)}</span>${sev}</summary>
    <div class="code-body">${pending ? '<p class="muted">Pending: the car has seen this once but not confirmed it yet.</p>' : ''}${body}</div>
  </details>`;
}

function lookupCode(e) {
  e.preventDefault();
  const info = explainDtc($('lookupInput').value);
  $('lookupResult').innerHTML = info
    ? codeDetails(info.code, { open: true })
    : '<p class="note">Enter a code like P0420: a letter (P, C, B or U) and four digits.</p>';
}

// ---------- health check ----------
async function runCheck() {
  showError('');
  await stopLive();
  checkAbort = new AbortController();
  const durationSec = Number($('duration').value);
  settings.duration = durationSec;
  saveSettings();

  setBusy(true);
  $('progressWrap').hidden = false;
  $('progressBar').style.width = '0%';
  $('reportCard').hidden = true;

  try {
    const summary = await runHealthCheck(elm, {
      vehicle: settings.vehicle,
      userNote: $('note').value,
      durationSec,
      batteryTest: batteryResult,
      moduleCodes: moduleCodesForCheck(),
      signal: checkAbort.signal,
      onSample: updateGauge,
      onStage: (s) => { $('stageText').textContent = s; },
      onProgress: (p) => { $('progressBar').style.width = `${Math.round(p * 100)}%`; },
    });
    $('rawJson').textContent = JSON.stringify(summary, null, 2);
    $('rawWrap').hidden = false;

    const useAi = settings.provider !== 'offline';
    $('stageText').textContent = useAi ? 'Asking the AI…' : 'Analysing…';
    $('progressBar').style.width = '100%';
    const report = await analyze(summary, {
      ...settings,
      apiKey: settings.provider === 'openai' ? settings.openaiKey : settings.apiKey,
    });
    renderReport(report, summary);
  } catch (e) {
    if (e.name !== 'AbortError') showError(e.message);
  } finally {
    checkAbort = null;
    setBusy(false);
    $('progressWrap').hidden = true;
  }
}

function setBusy(busy) {
  for (const id of ['checkBtn', 'liveBtn', 'battBtn', 'capBtn', 'tripBtn', 'statusRefresh', 'modulesBtn']) $(id).disabled = busy;
}

// ---------- battery test ----------
function batteryPrompt(text, { button = null } = {}) {
  $('battPrompt').hidden = !text;
  $('battPromptText').textContent = text || '';
  $('battContinue').hidden = !button;
  if (!button) return Promise.resolve();
  $('battContinue').textContent = button;
  return new Promise((resolve, reject) => {
    const done = () => { cleanup(); resolve(); };
    const abort = () => { cleanup(); reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })); };
    const cleanup = () => {
      $('battContinue').removeEventListener('click', done);
      batteryAbort?.signal.removeEventListener('abort', abort);
    };
    $('battContinue').addEventListener('click', done);
    batteryAbort?.signal.addEventListener('abort', abort);
  });
}

async function runBattery() {
  showError('');
  await stopLive();
  batteryAbort = new AbortController();
  setBusy(true);
  $('battResult').innerHTML = '';
  $('battStageRow').hidden = false;
  $('battVolt').hidden = false;
  $('battVoltValue').textContent = '–';
  const demo = mode === 'demo';
  try {
    const result = await runBatteryTest(elm, {
      signal: batteryAbort.signal,
      pauseMs: 1500,
      onStage: (t) => { $('battStage').textContent = t; },
      onVoltage: (v) => {
        $('battVoltValue').textContent = v.toFixed(2);
        updateGauge('adapter_voltage_v', v);
      },
      waitForEngineOff: async () => {
        await batteryPrompt(demo
          ? 'The demo car is running. Tap Continue to switch it off.'
          : 'Switch the engine off and leave the dongle plugged in. Then tap Continue.', { button: 'Engine is off' });
        if (demo) transport.setEngine(false);
        batteryPrompt(null);
      },
      onReadyToCrank: () => {
        batteryPrompt(demo ? 'Starting the demo car…' : 'Now start the engine.');
        if (demo) setTimeout(() => transport?.crank?.(), 1500);
      },
    });
    batteryResult = result;
    renderBatteryResult(assessBattery(result));
  } catch (e) {
    if (e.name !== 'AbortError') showError(e.message);
  } finally {
    batteryAbort = null;
    batteryPrompt(null);
    $('battStageRow').hidden = true;
    $('battVolt').hidden = true;
    setBusy(false);
  }
}

function resultList(items) {
  return `<ul class="result-list">${items.map((i) => `
    <li>
      <span class="lvl ${esc(i.level)}"></span>
      <span class="r-label">${esc(i.label)}</span>
      <span class="r-value">${i.value == null ? '–' : esc(i.value)}</span>
      <span class="r-note">${esc(i.note)}</span>
    </li>`).join('')}</ul>`;
}

function renderBatteryResult(a) {
  const icon = { Good: '●', Watch: '▲', 'Needs attention': '■' }[a.status];
  $('battResult').innerHTML = `
    <div class="report-head flush">
      <span class="badge ${esc(a.status.split(' ')[0])}">${icon} ${esc(a.status)}</span>
      <div class="headline">${esc(a.headline)}</div>
    </div>
    ${resultList(a.items.map((i) => ({ ...i, value: i.value == null ? null : `${i.value.toFixed(2)} V` })))}
    ${a.advice.length ? `<ol class="checks">${a.advice.map((t) => `<li>${esc(t)}</li>`).join('')}</ol>` : ''}
    <p class="note">Dongle readings are approximate (about ±0.2 V). This result will be included in your next health check.</p>`;
}

function renderReport(r, summary) {
  const badgeIcon = { Good: '●', Watch: '▲', 'Needs attention': '■' }[r.status];
  const storedCodes = summary.trouble_codes.stored.map((c) => c.code);
  const codes = [
    ...storedCodes.map((c) => codeDetails(c)),
    ...summary.trouble_codes.pending.map((c) => c.code).filter((c) => !storedCodes.includes(c)).map((c) => codeDetails(c, { pending: true })),
  ].join('');
  const drive = { yes: 'Yes', 'with caution': 'With caution', no: 'No' }[r.safe_to_drive];
  const source = r.source === 'ai'
    ? `AI analysis · ${esc(r.model)}${r.usage ? ` · ${(r.usage.input_tokens ?? r.usage.prompt_tokens ?? 0) + (r.usage.output_tokens ?? r.usage.completion_tokens ?? 0)} tokens` : ''}`
    : 'Basic offline check';

  $('reportCard').innerHTML = `
    <div class="card report">
      <div class="report-head">
        <span class="badge ${esc(r.status.split(' ')[0])}">${badgeIcon} ${esc(r.status)}</span>
        <div class="headline">${esc(r.headline)}</div>
        <div class="source">${source} · ${new Date().toLocaleString()}</div>
        ${r.safety_warning ? `<div class="safety">⚠ ${esc(r.safety_warning)}</div>` : ''}
      </div>
      <div class="report-body">
        ${codes ? `<h3>Trouble codes <span class="muted">(tap for details)</span></h3>${codes}` : ''}
        ${freezeFrameHtml(summary.freeze_frame)}
        ${r.likely_causes.length ? `<h3>Likely causes</h3>${r.likely_causes.map((c) => `
          <div class="cause">
            <div class="c-top"><span>${esc(c.cause)}</span><span class="conf ${esc(c.confidence)}">${esc(c.confidence)}</span></div>
            <p>${esc(c.reason)}</p>
          </div>`).join('')}` : ''}
        ${r.checks.length ? `<h3>Check first</h3><ol class="checks">${r.checks.map((c) => `<li>${esc(c)}</li>`).join('')}</ol>` : ''}
        <h3>Safe to drive?</h3>
        <div class="drive"><strong>${esc(drive)}</strong><span>${esc(r.safe_to_drive_note)}</span></div>
        ${r.summary ? `<h3>In plain English</h3><p>${esc(r.summary)}</p>` : ''}
        ${extraChecks(summary)}
        ${r.missing_data.length ? `<p class="note">${r.missing_data.map(esc).join(' ')}</p>` : ''}
        ${r.fallback_reason ? `<p class="note">${esc(r.fallback_reason)}</p>` : ''}
      </div>
    </div>`;
  $('reportCard').hidden = false;
  $('reportCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// The snapshot the car saved when the code was set.
function freezeFrameHtml(ff) {
  if (!ff?.code) return '';
  const rows = Object.entries(ff).filter(([k]) => k !== 'code').map(([k, v]) => {
    const d = Object.values(PIDS).find((x) => x.key === k);
    const unit = /^[°%]/.test(d?.unit || '') ? d.unit : ` ${d?.unit}`;
    return d ? `<div><span>${esc(d.label)}</span> ${esc(v)}${esc(unit)}</div>` : '';
  }).join('');
  return `<h3>When ${esc(ff.code)} was set</h3>
    <p>${esc(describeFreezeFrame(ff))}</p>
    <div class="ff-grid">${rows}</div>`;
}

// Facts straight from the car, shown whatever the AI says.
function extraChecks(summary) {
  const parts = [];
  const st = summary.emissions_self_tests;
  if (st) {
    const total = st.complete + st.incomplete.length;
    const dist = summary.snapshot?.distance_since_codes_cleared_km;
    parts.push(`<h3>Car's self-tests</h3>${resultList([{
      level: st.incomplete.length ? 'watch' : 'good',
      label: 'Emissions self-tests',
      value: `${st.complete} of ${total} done`,
      note: (st.incomplete.length
        ? `Not finished yet: ${st.incomplete.join(', ')}. They complete during normal driving.`
        : 'All finished. The car has checked its own emissions systems.')
        + (dist != null ? ` ${dist.toLocaleString()} km since codes were last cleared.` : ''),
    }])}`);
  }
  const mc = summary.misfire_counts;
  if (mc) {
    const counts = mc.last_drive?.some((v) => v != null) ? mc.last_drive : mc.avg_last_10_drives;
    const out = misfireOutlier(mc);
    parts.push(`<h3>Misfire counter <span class="muted">(${counts === mc.last_drive ? 'last drive' : '10-drive average'})</span></h3>
      <div class="cyls">${counts.map((v, i) => `<div class="cyl${out?.cylinder === i + 1 ? ' hot' : ''}">Cyl ${i + 1}<strong>${v ?? '–'}</strong></div>`).join('')}</div>
      <p class="note">${out ? 'One cylinder stands out. See the likely causes above.' : 'A few misfires now and then are normal.'}</p>`);
  }
  return parts.join('');
}

// ---------- settings dialog ----------
function openSettings() {
  $('provider').value = settings.provider;
  $('apiKey').value = settings.apiKey;
  $('model').value = settings.model;
  $('baseUrl').value = settings.baseUrl;
  $('openaiKey').value = settings.openaiKey;
  $('openaiModel').value = settings.openaiModel;
  $('vMake').value = settings.vehicle.make;
  $('vModel').value = settings.vehicle.model;
  $('vYear').value = settings.vehicle.year;
  $('vFuel').value = settings.vehicle.fuel;
  $('vEngine').value = settings.vehicle.engineL ?? '';
  $('fuelUnit').value = settings.fuelUnit;
  $('fuelPrice').value = settings.fuelPrice ?? '';
  $('currency').value = settings.currency ?? '';
  syncProviderFields();
  $('settings').showModal();
}
function syncProviderFields() {
  document.querySelectorAll('[data-for]').forEach((el) => { el.hidden = el.dataset.for !== $('provider').value; });
}
function applySettings() {
  settings = {
    ...settings,
    provider: $('provider').value,
    apiKey: $('apiKey').value.trim(),
    model: $('model').value.trim() || DEFAULT_SETTINGS.model,
    baseUrl: $('baseUrl').value.trim() || DEFAULT_SETTINGS.baseUrl,
    openaiKey: $('openaiKey').value.trim(),
    openaiModel: $('openaiModel').value.trim() || DEFAULT_SETTINGS.openaiModel,
    fuelUnit: $('fuelUnit').value,
    fuelPrice: Number($('fuelPrice').value) > 0 ? Number($('fuelPrice').value) : null,
    currency: $('currency').value.trim(),
    vehicle: {
      make: $('vMake').value.trim() || 'Unknown',
      model: $('vModel').value.trim() || 'Unknown',
      year: Number($('vYear').value) || null,
      fuel: $('vFuel').value,
      engineL: Number($('vEngine').value) > 0 ? Number($('vEngine').value) : null,
    },
  };
  saveSettings();
  renderVehicle();
  renderTrips();
  if (elm) {
    fuel.canEstimate = settings.vehicle.fuel !== 'diesel';
    fuel.displacementL = engineL();
    buildGauges();
  }
}

// ---------- boot ----------
function init() {
  $('scenario').innerHTML = Object.entries(SCENARIOS)
    .map(([k, s]) => `<option value="${k}">${esc(s.label)}</option>`).join('');
  const syncScenarioDesc = () => { $('scenarioDesc').textContent = SCENARIOS[$('scenario').value].description; };
  syncScenarioDesc();

  $('duration').value = String(settings.duration);
  if (![...$('duration').options].some((o) => o.value === String(settings.duration))) $('duration').value = '60';
  renderVehicle();
  setConnectedUI(false);

  $('connectBtn').addEventListener('click', connectDongle);
  if (IS_APP) {
    document.body.classList.add('app');
    $('updateLinkWrap').hidden = true;
    $('connectHint').textContent = 'Plug the dongle in under the dashboard, turn the ignition on, then connect. Bluetooth and Wi-Fi dongles both work.';
    $('deviceList').addEventListener('click', (e) => {
      const i = e.target.closest('.device')?.dataset.i;
      if (i != null) choosePicked(pickerList[Number(i)]);
    });
    $('pickerRescan').addEventListener('click', searchDongles);
    $('wifiConnect').addEventListener('click', () => {
      const host = $('wifiHost').value.trim() || '192.168.0.10';
      const port = Number($('wifiPort').value) || 35000;
      choosePicked({ type: 'wifi', host, port, name: 'Wi-Fi dongle' });
    });
    $('picker').addEventListener('close', () => {
      stopScan();
      if (pickerResolve) { const r = pickerResolve; pickerResolve = null; r(null); }
    });
  }
  $('demoBtn').addEventListener('click', () => startDemo());
  $('scenario').addEventListener('change', () => { syncScenarioDesc(); startDemo($('scenario').value); });
  $('disconnectBtn').addEventListener('click', disconnect);
  $('liveBtn').addEventListener('click', toggleLive);
  $('liveAll').addEventListener('change', async () => {
    const wasLive = Boolean(liveAbort);
    await stopLive();
    buildGauges();
    if (wasLive) toggleLive();
  });
  $('battBtn').addEventListener('click', runBattery);
  $('tripBtn').addEventListener('click', toggleTrip);
  $('tripsExport').addEventListener('click', exportTrips);
  $('tripsClear').addEventListener('click', () => {
    if (confirm('Delete all saved trips? This cannot be undone.')) { saveTrips([]); renderTrips(); }
  });
  $('tripsList').addEventListener('click', (e) => {
    const i = e.target.closest('.tr-del')?.dataset.i;
    if (i == null) return;
    const list = loadTrips();
    list.splice(Number(i), 1);
    saveTrips(list);
    renderTrips();
  });
  $('lookupForm').addEventListener('submit', lookupCode);
  for (const v of VIEWS) $(`tab-${v}`).addEventListener('click', () => showTab(v));
  document.querySelectorAll('.go-home').forEach((b) => b.addEventListener('click', () => showTab('home')));
  $('appVersion').textContent = VERSION;
  $('checkUpdateBtn').addEventListener('click', () => checkForUpdate({ manual: true }));
  $('updateBtn').addEventListener('click', async () => {
    $('updateBtn').disabled = true;
    $('updateBtn').textContent = 'Updating…';
    await stopLive();
    await updateNow();
  });
  checkForUpdate();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
  $('capBtn').addEventListener('click', runCapability);
  $('statusRefresh').addEventListener('click', runStatus);
  $('modulesBtn').addEventListener('click', runModules);
  $('modulesCancel').addEventListener('click', () => modulesAbort?.abort());
  $('capCancel').addEventListener('click', () => capAbort?.abort());
  $('aboutBtn').addEventListener('click', () => $('about').showModal());
  $('wipeData').addEventListener('click', () => {
    if (!confirm('Delete your settings, API key and saved trips from this device? This cannot be undone.')) return;
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith('carsense.')) localStorage.removeItem(k);
    } catch { /* storage blocked */ }
    settings = structuredClone(defaults);
    $('settings').close('cancel');
    renderVehicle();
    renderTrips();
    alert('All CarSense data on this device has been deleted.');
  });
  document.addEventListener('visibilitychange', () => { if (trip && document.visibilityState === 'visible') keepAwake(true); });
  $('battCancel').addEventListener('click', () => batteryAbort?.abort());
  $('checkBtn').addEventListener('click', runCheck);
  $('cancelBtn').addEventListener('click', () => checkAbort?.abort());
  $('settingsBtn').addEventListener('click', openSettings);
  $('provider').addEventListener('change', syncProviderFields);
  $('settings').addEventListener('close', () => {
    if ($('settings').returnValue === 'save') applySettings();
  });

}

init();
