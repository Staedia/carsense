// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
// Native transport for the Android app: Bluetooth LE, classic Bluetooth and
// Wi-Fi dongles, through the app's own "ObdLink" plugin
// (android/app/src/main/java/io/github/staedia/carsense/). Same send()
// interface as transport-ble.js, so everything else is unchanged.
//
// Uses the bridge the Android app injects (window.Capacitor) directly, so the
// web app still loads no third-party code.

const PLUGIN = 'ObdLink';
const cap = () => globalThis.Capacitor;

/** True inside the Android app (not in a browser). */
export const nativeAvailable = () => {
  const c = cap();
  return !!(c?.isNativePlatform?.() && c.PluginHeaders?.some((h) => h.name === PLUGIN));
};

const call = (method, options = {}) => cap().nativePromise(PLUGIN, method, options);

/** Ask for Bluetooth permission. Resolves { granted, bluetoothOn, hasBluetooth }. */
export const requestAccess = () => call('requestAccess');

/**
 * Look for dongles for a few seconds. onDevice is called for each one as it's
 * found; resolves with the full list: [{ id, name, type: 'ble'|'classic', paired, rssi }].
 */
export async function scanDevices({ seconds = 8, onDevice = () => {} } = {}) {
  const handle = cap().addListener(PLUGIN, 'device', (d) => onDevice(d));
  try {
    const { devices } = await call('scan', { seconds });
    return devices || [];
  } finally {
    handle.remove();
  }
}

export const stopScan = () => call('stopScanning').catch(() => {});

const OBD_NAME = /obd|elm|vgate|icar|vlink|v-link|veepeak|obdlink|konnwei|kw\d|scan|car/i;

/** Sort and label scan results: likely dongles first, unnamed devices last. */
export function rankDevices(devices) {
  const score = (d) => (OBD_NAME.test(d.name) ? 0 : d.name ? 1 : 2) * 10 + (d.paired ? 0 : 1);
  return [...devices].sort((a, b) => score(a) - score(b) || (b.rssi ?? -999) - (a.rssi ?? -999));
}

export const TYPE_LABEL = { ble: 'Bluetooth LE', classic: 'Bluetooth', wifi: 'Wi-Fi' };

export class NativeTransport {
  constructor({ onDisconnect } = {}) {
    this.onDisconnect = onDisconnect;
    this.buffer = '';
    this.pending = null;
    this.queue = Promise.resolve();
    this.connected = false;
    this.handles = [];
  }

  /** device: { type: 'ble'|'classic', id } or { type: 'wifi', host, port }. Resolves the dongle's name. */
  async connect(device) {
    this.handles.push(cap().addListener(PLUGIN, 'data', ({ text }) => this._onText(text)));
    this.handles.push(cap().addListener(PLUGIN, 'disconnected', () => this._lost()));
    try {
      const { name } = await call('connect', device);
      this.connected = true;
      return device.name || name || 'OBD dongle';
    } catch (e) {
      this._removeListeners();
      throw new Error(e?.message || "Couldn't connect to the dongle");
    }
  }

  _onText(text) {
    this.buffer += text;
    const idx = this.buffer.indexOf('>');
    if (idx !== -1 && this.pending) {
      const reply = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      const { resolve, timer } = this.pending;
      clearTimeout(timer);
      this.pending = null;
      resolve(reply);
    }
  }

  _lost() {
    if (!this.connected) return;
    this.connected = false;
    this._removeListeners();
    this.pending?.reject(new Error('Dongle disconnected'));
    this.pending = null;
    this.onDisconnect?.();
  }

  _removeListeners() {
    for (const h of this.handles.splice(0)) h.remove();
  }

  /** Send one command, resolve with the text before the '>' prompt. */
  send(cmd, timeoutMs = 5000) {
    const run = () => new Promise((resolve, reject) => {
      if (!this.connected) return reject(new Error('Dongle not connected'));
      this.buffer = '';
      const timer = setTimeout(() => {
        this.pending = null;
        // Return whatever arrived; the parser will treat it as no data.
        resolve(this.buffer || 'NO DATA');
      }, timeoutMs);
      this.pending = { resolve, reject, timer };
      call('write', { text: `${cmd}\r` }).catch((e) => {
        clearTimeout(timer);
        this.pending = null;
        reject(new Error(e?.message || "Couldn't send to the dongle"));
      });
    });
    // Commands must go one at a time.
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async close() {
    this.connected = false;
    this._removeListeners();
    await call('disconnect').catch(() => {});
  }
}

/** Android app: save or send a text export through the share sheet. */
export const shareText = (text, filename, type = 'text/plain') => call('shareText', { text, filename, type });
