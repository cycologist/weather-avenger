#!/usr/bin/env node
/**
 * Writes a build-local Capacitor asset with the Weather Avenger API URL/key.
 * Run after `cap sync android`. The output lives under gitignored Android
 * assets, so the live key never enters the public web bundle or source tree.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = path.join(ROOT, '.env');
const OUTPUT_FILE = path.join(
  ROOT,
  'android',
  'app',
  'src',
  'main',
  'assets',
  'public',
  'weather-config.js',
);
const DEFAULT_API_URL = 'https://mvdvps.duckdns.org/weather';

function loadEnvFile(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn(`[android-config] Could not read ${filePath}:`, error.message);
    }
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!match) continue;
    const [, key, raw] = match;
    let value = raw.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile(ENV_FILE);

const apiUrl = process.env.WEATHER_API_URL || DEFAULT_API_URL;
const apiKey = process.env.WEATHER_API_KEY || '';
const content = [
  '// Generated locally by scripts/write-android-config.mjs. Do not commit.',
  `globalThis.AVERCAST_API_URL = ${JSON.stringify(apiUrl)};`,
  `globalThis.AVERCAST_API_KEY = ${JSON.stringify(apiKey)};`,
  '',
].join('\n');

fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
fs.writeFileSync(OUTPUT_FILE, content, { mode: 0o600 });
console.log(
  `[android-config] Wrote ${path.relative(ROOT, OUTPUT_FILE)} (${apiKey ? 'with API key' : 'anonymous, no API key'}).`,
);
