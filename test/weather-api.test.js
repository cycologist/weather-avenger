import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWeatherApiBridge,
  createWeatherApiClient,
  transformConsensusResponse,
} from '../public/lib/weather-api-bridge.js';
import { addDays, todayInZone } from '../public/lib/time.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, value);
    },
  };
}

function sample(time, values) {
  return {
    time,
    temperature_c: null,
    precipitation_mm: null,
    wind_ms: null,
    wind_direction_deg: null,
    relative_humidity_percent: null,
    ...values,
  };
}

test('weather API client calls port 3000 consensus endpoint with raw sources', async () => {
  let requestedUrl = null;
  let requestedHeaders = null;
  const client = createWeatherApiClient({
    baseUrl: 'http://localhost:3000',
    apiKey: 'wv_test_example',
    fetchImpl: async (url, init) => {
      requestedUrl = url;
      requestedHeaders = init.headers;
      return new Response(
        JSON.stringify({
          request: { generated_at: '2026-12-20T09:00:00Z' },
          consensus: { hourly: [] },
          sources: [],
          raw_sources: {},
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    },
  });

  await client.consensus({
    lat: 52.52,
    lon: 13.405,
    hours: 168,
    sources: ['metno', 'ecmwf'],
    includeRaw: true,
  });

  const url = new URL(requestedUrl);
  assert.equal(url.origin, 'http://localhost:3000');
  assert.equal(url.pathname, '/v1/consensus');
  assert.equal(url.searchParams.get('lat'), '52.52');
  assert.equal(url.searchParams.get('lon'), '13.405');
  assert.equal(url.searchParams.get('hours'), '168');
  assert.equal(url.searchParams.get('sources'), 'metno,ecmwf');
  assert.equal(url.searchParams.get('include_raw'), 'true');
  assert.equal(requestedHeaders['X-API-Key'], 'wv_test_example');
});

test('converts hourly raw consensus samples into the daily UI forecast shape', () => {
  const today = todayInZone('UTC');
  const tomorrow = addDays(today, 1);
  const offsets = { UTC: 0 };
  const payload = {
    request: { lat: 52.52, lon: 13.405, generated_at: '2026-12-20T09:00:00+00:00' },
    sources: [
      {
        id: 'metno',
        name: 'MET Norway',
        url: 'https://www.met.no/',
        license: 'CC BY 4.0',
        status: 'ok',
        weight: 1,
        fetched_at: '2026-12-20T08:00:00Z',
        age_minutes: 12,
      },
      {
        id: 'ecmwf',
        name: 'ECMWF IFS',
        url: 'https://www.ecmwf.int/',
        license: 'CC BY 4.0',
        status: 'stale',
        weight: 1,
        fetched_at: '2026-12-20T06:00:00Z',
        age_minutes: 90,
      },
      {
        id: 'nws',
        name: 'NWS',
        url: 'https://weather.gov/',
        license: 'Public domain',
        status: 'failed',
        weight: 1,
        fetched_at: null,
        age_minutes: null,
      },
    ],
    raw_sources: {
      metno: [
        sample(`${today}T06:00:00Z`, {
          temperature_c: 10,
          precipitation_mm: 0,
          wind_ms: 2,
          wind_direction_deg: 350,
          relative_humidity_percent: 80,
        }),
        sample(`${today}T18:00:00Z`, {
          temperature_c: 14,
          precipitation_mm: 2,
          wind_ms: 4,
          wind_direction_deg: 10,
          relative_humidity_percent: 60,
        }),
        sample(`${tomorrow}T12:00:00Z`, {
          temperature_c: 8,
          precipitation_mm: 0,
          wind_ms: 5,
          wind_direction_deg: 270,
          relative_humidity_percent: 70,
        }),
      ],
      ecmwf: [
        sample(`${today}T06:00:00Z`, {
          temperature_c: 12,
          precipitation_mm: 1,
          wind_ms: 3,
          wind_direction_deg: 10,
          relative_humidity_percent: 90,
        }),
        sample(`${today}T18:00:00Z`, {
          temperature_c: 16,
          precipitation_mm: 3,
          wind_ms: 5,
          wind_direction_deg: 30,
          relative_humidity_percent: 70,
        }),
      ],
      nws: [],
    },
    meta: { cached: false, cache_age_seconds: 0, request_id: 'req_test' },
  };

  const forecast = transformConsensusResponse(payload, {
    lat: 52.52,
    lon: 13.405,
    days: 7,
    timezoneInfo: { timezone: 'UTC', abbreviation: 'UTC', approximated: false, ...offsets },
  });

  assert.equal(forecast.location.timezone, 'UTC');
  assert.equal(forecast.today, today);
  assert.equal(forecast.daily.length, 2);

  const first = forecast.daily[0];
  // Daily mean temps: metno 12 C, ecmwf 14 C -> median avg 13 C; median daily low 11..16.
  assert.equal(first.temp.avg, 13);
  assert.equal(first.temp.min, 11);
  assert.equal(first.temp.max, 15);
  assert.equal(first.temp.disagreement, 2);
  // Precipitation totals: metno 2 mm, ecmwf 4 mm -> avg 3, min 2, max 4.
  assert.equal(first.precip.avg, 3);
  assert.equal(first.precip.min, 2);
  assert.equal(first.precip.max, 4);
  // Wind speeds converted from m/s to km/h: metno 10.8, ecmwf 14.4.
  assert.equal(first.wind.avg, 12.6);

  assert.equal(forecast.sources[0].ok, true);
  assert.equal(forecast.sources[0].dayCount, 2);
  assert.equal(forecast.sources[1].stale, true);
  assert.equal(forecast.sources[2].ok, false);
  assert.equal(forecast.sources[2].error, 'Source failed or returned no usable forecast data');
});

test('bridge discovers API sources, catalog and persisted enable/delete state', async () => {
  const storage = memoryStorage();
  const healthSources = [
    { id: 'metno', name: 'MET Norway', url: 'https://www.met.no/' },
    { id: 'brightsky', name: 'DWD MOSMIX via Bright Sky', url: 'https://brightsky.dev/' },
    { id: 'gfs', name: 'NOAA GFS', url: 'https://www.ncep.noaa.gov/' },
  ];
  const client = {
    baseUrl: 'http://localhost:3000',
    health: async () => ({ status: 'ok', sources: healthSources }),
  };
  const bridge = createWeatherApiBridge({ client, storage });

  const initial = await bridge.handle('/api/sources');
  assert.deepEqual(
    initial.sources.map((source) => source.id),
    ['metno', 'brightsky', 'gfs'],
  );
  assert.ok(initial.sources.every((source) => source.enabled));
  assert.equal(initial.sources[0].name, 'MET Norway');

  const patched = await bridge.handle('/api/sources/metno', {
    method: 'PATCH',
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(patched.source.enabled, false);
  assert.deepEqual(bridge.enabledSourceIds().includes('metno'), false);

  const catalog = await bridge.handle('/api/catalog');
  assert.equal(catalog.meta.matched, healthSources.length);
  assert.equal(catalog.meta.scanned, healthSources.length);
  assert.equal(catalog.entries[0].id, 'metno');

  const removed = await bridge.handle('/api/sources/gfs', { method: 'DELETE' });
  assert.equal(removed.source.id, 'gfs');
  assert.equal((await bridge.handle('/api/sources')).sources.some((s) => s.id === 'gfs'), false);
  assert.ok((await bridge.handle('/api/catalog')).entries.some((entry) => entry.id === 'gfs'));

  const added = await bridge.handle('/api/sources', {
    method: 'POST',
    body: JSON.stringify({ catalogId: 'gfs' }),
  });
  assert.equal(added.source.id, 'gfs');
  assert.equal(added.source.enabled, true);
});

test('bridge follows runtime API provider changes and uses all defaults by default', async () => {
  const storage = memoryStorage();
  let clock = new Date('2026-12-20T09:00:00Z').getTime();
  let healthSources = [
    { id: 'metno', name: 'MET Norway', url: 'https://www.met.no/' },
    { id: 'gfs', name: 'NOAA GFS', url: 'https://www.ncep.noaa.gov/' },
  ];
  let consensusSources = null;
  const client = {
    baseUrl: 'http://localhost:3000',
    health: async () => ({ status: 'ok', sources: healthSources }),
    consensus: async ({ sources }) => {
      consensusSources = sources;
      return {
        request: { generated_at: '2026-12-20T09:00:00Z' },
        consensus: { hourly: [] },
        sources: [],
        raw_sources: {},
      };
    },
  };
  const bridge = createWeatherApiBridge({
    client,
    storage,
    now: () => new Date(clock),
  });

  await bridge.handle('/api/sources');
  await bridge.handle('/api/forecast?lat=52.52&lon=13.405');
  assert.equal(consensusSources, null);

  // The API enables a new provider, removes one, and reports richer metadata
  // for another. A forced refresh should follow it without an app update.
  healthSources = [
    { id: 'gfs', name: 'NOAA GFS', url: 'https://www.ncep.noaa.gov/' },
    { id: 'visualcrossing', name: 'Visual Crossing', url: 'https://www.visualcrossing.com/' },
    { id: 'newmodel', name: 'New Model', url: 'https://example.test/newmodel' },
  ];
  clock += 31_000;
  const catalog = await bridge.handle('/api/catalog/refresh', {
    method: 'POST',
    body: '{}',
  });
  assert.deepEqual(
    catalog.entries.map((entry) => entry.id),
    ['gfs', 'visualcrossing', 'newmodel'],
  );
  assert.equal(catalog.entries[2].description.includes('Weather Avenger Consensus API'), true);
  assert.match(catalog.entries[2].color, /^#[0-9a-f]{6}$/);

  // Excluding a source switches back to an explicit source list.
  await bridge.handle('/api/sources/gfs', {
    method: 'PATCH',
    body: JSON.stringify({ enabled: false }),
  });
  clock += 31_000;
  await bridge.handle('/api/forecast?lat=52.52&lon=13.405');
  assert.deepEqual(consensusSources, ['visualcrossing', 'newmodel']);

  // Persisted prefs survive a new bridge process; removed sources stay hidden.
  const reloaded = createWeatherApiBridge({
    client,
    storage,
    now: () => new Date(clock),
  });
  const sources = await reloaded.handle('/api/sources');
  assert.deepEqual(
    sources.sources.map((source) => [source.id, source.enabled]),
    [
      ['gfs', false],
      ['visualcrossing', true],
      ['newmodel', true],
    ],
  );
});

test('bridge falls back to cached discovered sources if health is temporarily unavailable', async () => {
  const storage = memoryStorage();
  let fail = false;
  const client = {
    baseUrl: 'http://localhost:3000',
    health: async () => {
      if (fail) throw new Error('network down');
      return {
        status: 'ok',
        sources: [{ id: 'gfs', name: 'NOAA GFS', url: 'https://www.ncep.noaa.gov/' }],
      };
    },
  };
  const bridge = createWeatherApiBridge({ client, storage });
  assert.equal((await bridge.handle('/api/sources')).sources[0].id, 'gfs');

  fail = true;
  const reloaded = createWeatherApiBridge({ client, storage });
  const recovered = await reloaded.handle('/api/sources');
  assert.equal(recovered.sources[0].id, 'gfs');
  const catalog = await reloaded.handle('/api/catalog');
  assert.equal(catalog.meta.stale, true);
  assert.match(catalog.meta.error, /network down/);
});

test('defaults to the hosted Weather Avenger API URL', async () => {
  let requestedUrl = null;
  const client = createWeatherApiClient({
    fetchImpl: async (url) => {
      requestedUrl = url;
      return new Response(JSON.stringify({ consensus: { hourly: [] }, sources: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  await client.consensus({ lat: 59.91, lon: 10.75, hours: 24, units: 'imperial' });

  const url = new URL(requestedUrl);
  assert.equal(url.origin, 'https://mvdvps.duckdns.org');
  assert.equal(url.pathname, '/weather/v1/consensus');
  assert.equal(url.searchParams.get('units'), 'imperial');
  assert.equal(url.searchParams.get('include_raw'), 'true');
  assert.equal(url.searchParams.get('sources'), null);
});

test('transforms imperial hourly consensus fields including wind and extras', () => {
  const today = todayInZone('UTC');
  const offsets = { UTC: 0 };
  const payload = {
    request: { lat: 40.7128, lon: -74.006, generated_at: '2026-12-20T09:00:00+00:00' },
    sources: [
      {
        id: 'nws',
        name: 'National Weather Service',
        url: 'https://www.weather.gov/',
        license: 'Public domain',
        status: 'ok',
        weight: 1,
        fetched_at: '2026-12-20T08:00:00Z',
        age_minutes: 5,
      },
    ],
    consensus: {
      hourly: [
        {
          time: `${today}T12:00:00Z`,
          temperature_f: {
            median: 50,
            mean: 50,
            min: 48,
            max: 52,
            spread: 4,
            confidence: 0.7,
            sources_ok: 2,
          },
          precipitation_in: {
            median: 0.1,
            mean: 0.1,
            min: 0,
            max: 0.2,
            spread: 0.2,
            sources_ok: 2,
          },
          wind_mph: {
            median: 10,
            mean: 10,
            min: 8,
            max: 12,
            spread: 4,
            sources_ok: 2,
          },
          wind_direction_deg: { mean: 270, spread: 10, sources_ok: 2 },
          wind_gust_mph: {
            median: 20,
            mean: 20,
            min: 18,
            max: 22,
            spread: 4,
            sources_ok: 2,
          },
          relative_humidity_percent: {
            mean: 60,
            min: 55,
            max: 65,
            sources_ok: 2,
          },
          pressure_inhg: {
            mean: 29.92,
            min: 29.9,
            max: 29.94,
            sources_ok: 2,
          },
          cloud_cover_percent: {
            mean: 45,
            min: 40,
            max: 50,
            sources_ok: 2,
          },
          visibility_mi: {
            mean: 10,
            min: 8,
            max: 12,
            sources_ok: 2,
          },
          precipitation_probability_percent: {
            mean: 30,
            min: 20,
            max: 40,
            sources_ok: 2,
          },
          wave_height_ft: {
            mean: 3.5,
            min: 3,
            max: 4,
            sources_ok: 2,
          },
          wave_period_s: {
            mean: 8,
            min: 7,
            max: 9,
            sources_ok: 2,
          },
          wave_direction_deg: { mean: 180, spread: 5, sources_ok: 2 },
          sea_surface_temperature_f: {
            mean: 59,
            min: 58,
            max: 60,
            sources_ok: 2,
          },
          current_speed_mph: {
            mean: 1.2,
            min: 1,
            max: 1.4,
            sources_ok: 2,
          },
          current_direction_deg: { mean: 90, spread: 5, sources_ok: 2 },
        },
      ],
    },
    raw_sources: {},
    provenance: {
      sources_requested: 1,
      sources_ok: 1,
      sources_failed: 0,
      consensus_method: 'single_source',
      engine_version: '1.0.0',
    },
  };

  const forecast = transformConsensusResponse(payload, {
    lat: 40.7128,
    lon: -74.006,
    days: 7,
    units: 'imperial',
    timezoneInfo: { timezone: 'UTC', abbreviation: 'UTC', approximated: false, ...offsets },
  });

  assert.equal(forecast.units, 'imperial');
  assert.equal(forecast.attribution[0].license, 'Public domain');
  assert.equal(forecast.provenance.consensus_method, 'single_source');
  const day = forecast.daily[0];
  assert.equal(day.temp.avg, 50);
  assert.equal(day.wind.avg, 10);
  assert.equal(day.wind.directionText, 'W');
  assert.equal(day.precip.avg, 0.1);
  assert.equal(day.humidity.avg, 60);
  assert.equal(day.extras.gust.max, 22);
  assert.equal(day.extras.precipProbability.max, 40);
  assert.equal(day.extras.pressure.avg, 29.92);
  assert.equal(day.extras.cloudCover.mean, undefined);
  assert.equal(day.extras.cloudCover.avg, 45);
  assert.equal(day.extras.visibility.avg, 10);
  assert.equal(day.extras.waveHeight.avg, 3.5);
  assert.equal(day.extras.wavePeriod.avg, 8);
  assert.equal(day.extras.waveDirection.text, 'S');
  assert.equal(day.extras.seaSurfaceTemp.avg, 59);
  assert.equal(day.extras.currentSpeed.avg, 1.2);
  assert.equal(day.extras.currentDirection.text, 'E');
});

test('bridge forwards selected units to the API and rejects invalid units', async () => {
  let requestedUnits = null;
  const storage = memoryStorage();
  const client = {
    baseUrl: 'https://mvdvps.duckdns.org/weather',
    health: async () => ({
      status: 'ok',
      sources: [{ id: 'metno', name: 'MET Norway', url: 'https://www.met.no/' }],
    }),
    consensus: async ({ units }) => {
      requestedUnits = units;
      return {
        request: { generated_at: '2026-12-20T09:00:00Z' },
        consensus: { hourly: [] },
        sources: [],
        raw_sources: {},
      };
    },
  };
  const bridge = createWeatherApiBridge({ client, storage });

  const forecast = await bridge.handle('/api/forecast?lat=40.7&lon=-74&units=imperial');
  assert.equal(requestedUnits, 'imperial');
  assert.equal(forecast.units, 'imperial');

  await assert.rejects(
    () => bridge.handle('/api/forecast?lat=40.7&lon=-74&units=kelvin'),
    (error) => error.status === 400 && /metric or imperial/.test(error.message),
  );
});
