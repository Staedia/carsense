// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
// The version shown in the app must match version.json, and the update
// list must cover every file the app loads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { VERSION, APP_FILES, latestVersion } from '../app/js/version.js';

test('version.js and version.json agree', () => {
  const json = JSON.parse(readFileSync(new URL('../app/version.json', import.meta.url), 'utf8'));
  assert.equal(json.version, VERSION, 'bump both app/js/version.js and app/version.json');
});

test('update list covers every module', () => {
  const core = readdirSync(new URL('../app/js/core/', import.meta.url)).filter((f) => f.endsWith('.js')).map((f) => `js/core/${f}`);
  for (const f of [...core, 'js/main.js', 'js/version.js', 'styles.css', 'index.html']) assert.ok(APP_FILES.includes(f), `${f} missing from APP_FILES`);
});

test('latest version check never throws', async () => {
  assert.equal(await latestVersion(async () => ({ ok: true, json: async () => ({ version: '9' }) })), '9');
  assert.equal(await latestVersion(async () => { throw new Error('offline'); }), null);
  assert.equal(await latestVersion(async () => ({ ok: false })), null);
});

test('index.html loads every file with the current version, and the CSP allows the import map', async () => {
  const { importMapJson, moduleFiles, sha256, applyVersionToHtml } = await import('../cli/release.mjs');
  const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
  const fix = 'Run "npm run release" to regenerate.';
  const map = html.match(/<script type="importmap">([\s\S]*?)<\/script>/)?.[1];
  assert.equal(map, importMapJson(VERSION, moduleFiles()), `import map out of date. ${fix}`);
  assert.ok(html.includes(`'${sha256(map)}'`), `CSP hash for the import map is wrong. ${fix}`);
  assert.ok(html.includes(`href="styles.css?v=${VERSION}"`), `stylesheet not versioned. ${fix}`);
  assert.ok(html.includes(`src="js/main.js?v=${VERSION}"`), `main script not versioned. ${fix}`);
  // Regenerating is a no-op when everything is current
  assert.equal(applyVersionToHtml(html, VERSION), html);
});

test('release version numbering', async () => {
  const { nextVersion } = await import('../cli/release.mjs');
  assert.equal(nextVersion('2026-12-01.3', '2026-12-01'), '2026-12-01.4');
  assert.equal(nextVersion('2026-12-01.3', '2026-12-02'), '2026-12-02.1');
});
