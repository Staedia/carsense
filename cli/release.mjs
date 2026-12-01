#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
// Bump the app version everywhere it appears, so phones load fresh files:
//
//   npm run release            -> today's date, e.g. 2026-12-01.3
//   npm run release 2026-12-05.1
//
// Updates app/js/version.js, app/version.json, and in app/index.html the
// versioned file links (import map, stylesheet, main script) plus the
// Content Security Policy hash that allows the import map. Then run npm test.

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

const root = new URL('../app/', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');
const write = (f, s) => writeFileSync(new URL(f, root), s);

export function nextVersion(current, today = new Date().toISOString().slice(0, 10)) {
  const [date, n] = String(current).split('.');
  return date === today ? `${today}.${Number(n || 0) + 1}` : `${today}.1`;
}

/** The import map that points every module at a URL carrying the version. */
export function importMapJson(version, files) {
  const imports = Object.fromEntries(files.map((f) => [`./${f}`, `./${f}?v=${version}`]));
  return JSON.stringify({ imports }, null, 2);
}

export const sha256 = (text) => `sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}`;

export function moduleFiles() {
  const core = readdirSync(new URL('js/core/', root)).filter((f) => f.endsWith('.js')).sort().map((f) => `js/core/${f}`);
  return ['js/main.js', 'js/version.js', ...core];
}

/** Rewrite index.html for a version; returns the new HTML. */
export function applyVersionToHtml(html, version, files = moduleFiles()) {
  const map = importMapJson(version, files);
  const block = `<script type="importmap">${map}</script>`;
  let out = html.replace(/<script type="importmap">[\s\S]*?<\/script>/, block);
  if (!out.includes(block)) throw new Error('index.html has no <script type="importmap"> block');
  out = out
    .replace(/href="styles\.css(\?v=[^"]*)?"/, `href="styles.css?v=${version}"`)
    .replace(/src="js\/main\.js(\?v=[^"]*)?"/, `src="js/main.js?v=${version}"`)
    .replace(/script-src 'self'( 'sha256-[^']+')?/, `script-src 'self' '${sha256(map)}'`);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('release.mjs')) {
  const current = read('js/version.js').match(/VERSION = '([^']+)'/)[1];
  const version = process.argv[2] || nextVersion(current);
  write('js/version.js', read('js/version.js').replace(/VERSION = '[^']+'/, `VERSION = '${version}'`));
  write('version.json', `${JSON.stringify({ version })}\n`);
  write('index.html', applyVersionToHtml(read('index.html'), version));
  console.log(`Version ${current} -> ${version}. Now run: npm test`);
}
