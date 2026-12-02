// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
// Tests the Android app's transport against a fake Capacitor bridge whose
// "ObdLink" plugin answers like a real dongle: replies arrive as "data"
// events in small pieces, ending with the '>' prompt.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { NativeTransport, nativeAvailable, rankDevices, scanDevices } from '../app/js/core/transport-native.js';
import { SimulatedElm } from '../app/js/core/simulator.js';
import { Elm327 } from '../app/js/core/elm327.js';
import { runHealthCheck } from '../app/js/core/scan.js';

function fakeBridge({ scenario = 'lean', devices = [], failConnect = null } = {}) {
  const sim = new SimulatedElm({ scenario, virtualTime: true });
  const listeners = new Map(); // eventName -> Set(callback)
  const calls = [];
  const emit = (event, data) => { for (const cb of listeners.get(event) || []) cb(data); };
  let connected = false;
  const methods = {
    async requestAccess() { return { granted: true, bluetoothOn: true, hasBluetooth: true }; },
    async scan() {
      for (const d of devices) emit('device', d);
      return { devices };
    },
    async stopScanning() {},
    async connect(opts) {
      if (failConnect) throw new Error(failConnect);
      connected = true;
      return { name: opts.type === 'wifi' ? 'Wi-Fi dongle' : 'OBDII' };
    },
    async write({ text }) {
      if (!connected) throw new Error('Dongle not connected');
      if (text.trim() === 'HANG') return; // a command the dongle never answers
      const reply = await sim.send(text.trim());
      const full = `${reply}\r\r>`;
      // Deliver in 7-byte pieces, asynchronously, like real notifications.
      for (let i = 0; i < full.length; i += 7) {
        const piece = full.slice(i, i + 7);
        setTimeout(() => emit('data', { text: piece }), 0);
      }
    },
    async disconnect() { connected = false; },
  };
  globalThis.Capacitor = {
    isNativePlatform: () => true,
    PluginHeaders: [{ name: 'ObdLink', methods: [] }],
    nativePromise(plugin, method, options) {
      assert.equal(plugin, 'ObdLink');
      calls.push(method);
      return methods[method](options);
    },
    addListener(plugin, event, cb) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(cb);
      return { remove: async () => listeners.get(event).delete(cb) };
    },
  };
  return { sim, emit, calls, listeners, drop: () => { connected = false; emit('disconnected', { reason: 'Dongle disconnected' }); } };
}

afterEach(() => { delete globalThis.Capacitor; });

test('native: only detected inside the Android app', () => {
  assert.equal(nativeAvailable(), false);
  globalThis.Capacitor = { isNativePlatform: () => false, PluginHeaders: [{ name: 'ObdLink' }] };
  assert.equal(nativeAvailable(), false);
  fakeBridge();
  assert.equal(nativeAvailable(), true);
});

test('native: full health check through the plugin, replies split into pieces', async () => {
  fakeBridge({ scenario: 'lean' });
  const t = new NativeTransport();
  const name = await t.connect({ type: 'classic', id: '00:11:22:33:44:55' });
  assert.equal(name, 'OBDII');
  const elm = new Elm327(t);
  const info = await elm.init();
  assert.ok(info.isCan);
  const summary = await runHealthCheck(elm, { durationSec: 5, sampleEveryMs: 1000 });
  assert.deepEqual(summary.trouble_codes.stored.map((c) => c.code), ['P0171']);
  await t.close();
});

test('native: commands go one at a time, in order', async () => {
  fakeBridge();
  const t = new NativeTransport();
  await t.connect({ type: 'ble', id: 'AA:BB:CC:DD:EE:FF' });
  await t.send('ATZ');
  await t.send('ATE0');
  const [a, b] = await Promise.all([t.send('ATRV'), t.send('0100')]);
  assert.match(a, /\d+\.\d+V/);
  assert.match(b, /41 ?00/);
});

test('native: a dropped connection rejects the waiting command and tells the app', async () => {
  const bridge = fakeBridge();
  let told = 0;
  const t = new NativeTransport({ onDisconnect: () => { told += 1; } });
  await t.connect({ type: 'wifi', host: '192.168.0.10', port: 35000 });
  const p = t.send('HANG', 60000);
  await new Promise((r) => setTimeout(r, 5));
  bridge.drop();
  await assert.rejects(p, /disconnected/);
  assert.equal(told, 1);
  await assert.rejects(t.send('0100'), /not connected/);
  assert.equal(bridge.listeners.get('data').size, 0, 'listeners removed');
});

test('native: a failed connection cleans up and explains', async () => {
  const bridge = fakeBridge({ failConnect: "Couldn't reach the dongle at 192.168.0.10:35000." });
  const t = new NativeTransport();
  await assert.rejects(t.connect({ type: 'wifi', host: '192.168.0.10', port: 35000 }), /Couldn't reach the dongle/);
  assert.equal(bridge.listeners.get('data').size, 0);
});

test('native: scan reports devices as they are found, likely dongles first', async () => {
  const devices = [
    { id: '1', name: 'Galaxy Buds', type: 'ble', paired: true, rssi: -40 },
    { id: '2', name: '', type: 'ble', paired: false, rssi: -30 },
    { id: '3', name: 'OBDII', type: 'classic', paired: true },
    { id: '4', name: 'IOS-Vlink', type: 'ble', paired: false, rssi: -60 },
  ];
  fakeBridge({ devices });
  const seen = [];
  const list = await scanDevices({ onDevice: (d) => seen.push(d.id) });
  assert.deepEqual(seen, ['1', '2', '3', '4']);
  assert.deepEqual(rankDevices(list).map((d) => d.id), ['3', '4', '1', '2']);
});
