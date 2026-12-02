// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
// The app's version, and every file it loads. On each release, bump VERSION
// here AND in app/version.json (npm test checks they match). The app compares
// this with version.json on the server to spot that a newer version exists.

export const VERSION = '2026-12-02.2';

// Files to refresh when updating, so no stale copy is left in the browser cache.
export const APP_FILES = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest', 'version.json',
  'js/main.js', 'js/version.js',
  'js/core/analyze.js', 'js/core/battery.js', 'js/core/capability.js', 'js/core/dtc-library.js', 'js/core/dtc.js',
  'js/core/elm327.js', 'js/core/freeze-frame.js', 'js/core/fuel.js', 'js/core/glance.js', 'js/core/history.js',
  'js/core/modules.js', 'js/core/pids.js', 'js/core/rules.js', 'js/core/scan.js', 'js/core/selftests.js', 'js/core/simulator.js',
  'js/core/transport-ble.js', 'js/core/transport-native.js', 'js/core/trip.js',
];

/**
 * Ask the server for the latest version, skipping every cache.
 * Returns the latest version string, or null if it can't tell (offline etc.).
 */
export async function latestVersion(fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const { version } = await res.json();
    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  }
}

/** Re-download every app file into the browser cache, then reload. */
export async function updateNow(fetchImpl = fetch) {
  await Promise.all(APP_FILES.map((f) => fetchImpl(f, { cache: 'reload' }).catch(() => null)));
  location.reload();
}
