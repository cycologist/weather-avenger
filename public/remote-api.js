/**
 * Android/native-compatible /api bridge. The WebView has no Node/Express server,
 * so fetch calls to /api/* are handled here and forwarded to the hosted Weather
 * Avenger Consensus API (default https://mvdvps.duckdns.org/weather).
 */
import {
  ANDROID_WEATHER_API_URL,
  DEFAULT_WEATHER_API_URL,
  LOCAL_DEV_WEATHER_API_URL,
  createWeatherApiBridge,
  createWeatherApiClient,
  normalizeApiBaseUrl,
} from './lib/weather-api-bridge.js';

const API_URL_STORAGE_KEY = 'avercast-api-url';
const API_KEY_STORAGE_KEY = 'avercast-api-key';
const API_ENV_URL_KEY = 'avercast-api-url';

function readStorage(key) {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function readQueryValue(keys) {
  try {
    const params = new URLSearchParams(globalThis.location?.search ?? '');
    for (const key of keys) {
      const value = params.get(key);
      if (value) return value;
    }
  } catch {
    // Ignore missing/malformed location in non-browser tests.
  }
  return null;
}

export function resolveWeatherApiBaseUrls() {
  const explicit =
    readQueryValue(['api', 'apiBase', 'apiUrl']) ||
    readStorage(API_URL_STORAGE_KEY) ||
    readStorage(API_ENV_URL_KEY) ||
    globalThis.AVERCAST_API_URL ||
    null;
  if (explicit) {
    const normalized = normalizeApiBaseUrl(explicit);
    if (normalized) return [normalized];
  }

  const capacitor = globalThis.Capacitor;
  const isNative = Boolean(capacitor?.isNativePlatform?.());
  if (isNative) {
    // The hosted API is the default. The local aliases remain as development
    // fallbacks: 10.0.2.2 is the Android emulator's host machine, and
    // localhost works with `adb reverse tcp:3000 tcp:3000`.
    return [DEFAULT_WEATHER_API_URL, ANDROID_WEATHER_API_URL, LOCAL_DEV_WEATHER_API_URL];
  }

  return [DEFAULT_WEATHER_API_URL];
}

export function resolveWeatherApiKey() {
  return (
    readQueryValue(['apiKey', 'key']) ||
    readStorage(API_KEY_STORAGE_KEY) ||
    globalThis.AVERCAST_API_KEY ||
    null
  );
}

export function installRemoteApi() {
  if (globalThis.__avercastRemoteApiInstalled) return;
  globalThis.__avercastRemoteApiInstalled = true;

  const nativeFetch = globalThis.fetch.bind(globalThis);
  const client = createWeatherApiClient({
    baseUrls: resolveWeatherApiBaseUrls(),
    apiKey: resolveWeatherApiKey(),
    fetchImpl: nativeFetch,
  });
  const bridge = createWeatherApiBridge({
    client,
    storage: globalThis.localStorage,
  });

  globalThis.fetch = async (input, init) => {
    const requestUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input?.url;
    const currentOrigin = globalThis.location?.origin ?? 'http://localhost';
    let url = null;
    try {
      url = new URL(requestUrl, currentOrigin);
    } catch {
      url = null;
    }

    if (!url || url.origin !== currentOrigin || !url.pathname.startsWith('/api/')) {
      return nativeFetch(input, init);
    }

    const method = (
      init?.method ??
      (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    let body = init?.body;
    if (
      body === undefined &&
      typeof Request !== 'undefined' &&
      input instanceof Request &&
      method !== 'GET' &&
      method !== 'HEAD'
    ) {
      try {
        body = await input.clone().text();
      } catch {
        body = undefined;
      }
    }

    try {
      const data = await bridge.handle(`${url.pathname}${url.search}`, { method, body });
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      return new Response(
        JSON.stringify({ error: error instanceof Error ? error.message : 'Something went wrong' }),
        {
          status,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }
  };
}
