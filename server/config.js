import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnvFile(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn(`[config] Could not read ${filePath}:`, error.message);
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

// Local, gitignored configuration (server-side only; never exposed to the browser).
loadEnvFile(path.join(ROOT, '.env'));

export const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const PORT = Number(process.env.PORT) || 4173;
export const WEATHER_API_URL =
  process.env.WEATHER_API_URL || 'https://mvdvps.duckdns.org/weather';
export const WEATHER_API_KEY = process.env.WEATHER_API_KEY || '';

export const CONTACT = process.env.CONTACT_EMAIL || '';
export const USER_AGENT = CONTACT
  ? `Avercast/1.0 (contact: ${CONTACT})`
  : 'Avercast/1.0 (local weather aggregator)';

export { DEFAULT_SOURCE_ORDER } from '../public/lib/catalog.js';
