/**
 * Compatibility bridge between the Avercast UI and the Weather Avenger
 * Consensus API (weather-avenger-API, default https://mvdvps.duckdns.org/weather).
 *
 * The UI was originally built around a daily forecast engine and its own
 * /api/* endpoints. This module turns the hourly consensus API response into
 * that existing daily shape, and exposes the same /api/* contract for both the
 * web server and the Android WebView build.
 */
import { aggregateForecast } from './aggregate.js';
import { reversePlace, searchPlaces } from './geocode.js';
import { max as maxNumber, mean, min as minNumber, round } from './numbers.js';
import { dateKeyInZone, todayInZone } from './time.js';
import { resolveTimezone } from './timezone.js';
import { cardinal, meanDirection, normalizeDegrees } from './wind.js';

export const WEATHER_API_PATH = '/v1/consensus';
export const DEFAULT_WEATHER_API_URL = 'https://mvdvps.duckdns.org/weather';
export const LOCAL_DEV_WEATHER_API_URL = 'http://localhost:3000';
export const ANDROID_WEATHER_API_URL = 'http://10.0.2.2:3000';

export const WEATHER_UNITS = Object.freeze(['metric', 'imperial']);

const UNIT_FIELDS = Object.freeze({
  metric: Object.freeze({
    temperature: 'temperature_c',
    precipitation: 'precipitation_mm',
    wind: 'wind_ms',
    windFactor: 3.6,
    gust: 'wind_gust_ms',
    gustFactor: 3.6,
    pressure: 'pressure_hpa',
    visibility: 'visibility_m',
    visibilityScale: 0.001,
    waveHeight: 'wave_height_m',
    seaSurfaceTemperature: 'sea_surface_temperature_c',
    currentSpeed: 'current_speed_ms',
    currentSpeedFactor: 3.6,
  }),
  imperial: Object.freeze({
    temperature: 'temperature_f',
    precipitation: 'precipitation_in',
    wind: 'wind_mph',
    windFactor: 1,
    gust: 'wind_gust_mph',
    gustFactor: 1,
    pressure: 'pressure_inhg',
    visibility: 'visibility_mi',
    visibilityScale: 1,
    waveHeight: 'wave_height_ft',
    seaSurfaceTemperature: 'sea_surface_temperature_f',
    currentSpeed: 'current_speed_mph',
    currentSpeedFactor: 1,
  }),
});

function normalizeUnits(value) {
  return WEATHER_UNITS.includes(value) ? value : 'metric';
}

function unitsFields(units) {
  return UNIT_FIELDS[normalizeUnits(units)];
}

const API_SOURCES_STORAGE_KEY = 'avercast-api-sources-v2';

export const API_SOURCES = Object.freeze([
  {
    id: 'metno',
    name: 'MET Norway',
    adapter: 'metno',
    variantLabel: 'Locationforecast',
    description:
      'The Norwegian Meteorological Institute’s global forecast, with hourly detail for the first days.',
    homepage: 'https://www.met.no/en',
    docs: 'https://api.met.no/weatherapi/locationforecast/2.0/documentation',
    auth: 'None',
    license: 'CC BY 4.0',
    licenseUrl: 'https://www.met.no/en/free-meteorological-data/Licensing-and-crediting',
    coverage: 'Global · 10 days',
    color: '#f97316',
  },
  {
    id: 'nws',
    name: 'National Weather Service',
    adapter: 'nws',
    variantLabel: 'NWS',
    description:
      'US National Weather Service hourly forecast, with detailed wind, humidity and precipitation probability.',
    homepage: 'https://www.weather.gov/documentation/services-web-api',
    docs: 'https://www.weather.gov/documentation/services-web-api',
    auth: 'None',
    license: 'Public domain (US Government work)',
    licenseUrl: 'https://www.weather.gov/disclaimer',
    coverage: 'United States · hourly',
    color: '#2563eb',
  },
  {
    id: 'dwd',
    name: 'DWD ICON',
    adapter: 'dwd',
    variantLabel: 'ICON',
    description:
      'Germany’s DWD ICON global model, decoded directly from the open GRIB2 forecast files.',
    homepage: 'https://www.dwd.de/',
    docs: 'https://www.dwd.de/EN/ourservices/nwp_forecast_data/nwp_forecast_data.html',
    auth: 'None',
    license: 'CC BY 4.0',
    licenseUrl: 'https://www.dwd.de/EN/service/copyright/copyright_node.html',
    coverage: 'Global · 5 days',
    color: '#0e9f8a',
  },
  {
    id: 'ecmwf',
    name: 'ECMWF IFS',
    adapter: 'ecmwf',
    variantLabel: 'IFS 0.25°',
    description:
      'The ECMWF IFS global model from open data, including wind, precipitation and marine wave fields.',
    homepage: 'https://www.ecmwf.int/en/forecasts/datasets/open-data',
    docs: 'https://www.ecmwf.int/en/forecasts/datasets/open-data',
    auth: 'None',
    license: 'CC BY 4.0',
    licenseUrl: 'https://www.ecmwf.int/en/legal-notices',
    coverage: 'Global · 15 days',
    color: '#635bff',
  },
]);

const API_SOURCE_BY_ID = new Map(API_SOURCES.map((source) => [source.id, source]));

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

const roundOrNull = (value, digits = 1) => (isFiniteNumber(value) ? round(value, digits) : null);

function httpError(message, status = 400, extra = {}) {
  const error = new Error(message);
  error.status = status;
  Object.assign(error, extra);
  return error;
}

export function normalizeApiBaseUrl(value) {
  if (typeof value !== 'string') return null;
  let trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) trimmed = `http://${trimmed}`;
  try {
    const url = new URL(trimmed);
    url.hash = '';
    url.search = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

function parseApiError(payload, status) {
  const envelope = payload?.error;
  const message =
    typeof envelope === 'string'
      ? envelope
      : envelope?.message || `Weather Avenger API request failed (${status})`;
  const error = new Error(message);
  error.status = status;
  if (envelope && typeof envelope === 'object') {
    error.code = envelope.code ?? null;
    error.requestId = envelope.request_id ?? null;
  }
  return error;
}

/**
 * Tiny client for the Weather Avenger Consensus API.
 */
export function createWeatherApiClient(options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const apiKey = options.apiKey || null;
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 15_000;
  const configured =
    Array.isArray(options.baseUrls) && options.baseUrls.length
      ? options.baseUrls
      : [options.baseUrl ?? DEFAULT_WEATHER_API_URL];
  const baseUrls = configured.map(normalizeApiBaseUrl).filter(Boolean);
  if (!baseUrls.length) baseUrls.push(DEFAULT_WEATHER_API_URL);
  let activeBase = 0;

  async function request(path, { query, signal } = {}) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === undefined || value === null || value === '') continue;
      search.set(key, Array.isArray(value) ? value.join(',') : String(value));
    }
    const queryString = search.toString();
    let lastError = null;

    for (let attempt = 0; attempt < baseUrls.length; attempt += 1) {
      const baseIndex = (activeBase + attempt) % baseUrls.length;
      const baseUrl = baseUrls[baseIndex];
      const url = `${baseUrl}${path}${queryString ? `?${queryString}` : ''}`;
      const timeoutSignal =
        !signal && typeof AbortSignal?.timeout === 'function'
          ? AbortSignal.timeout(timeoutMs)
          : undefined;
      try {
        const response = await fetchImpl(url, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            ...(apiKey ? { 'X-API-Key': apiKey } : {}),
          },
          ...(signal ? { signal } : timeoutSignal ? { signal: timeoutSignal } : {}),
        });
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        if (!response.ok) throw parseApiError(payload, response.status);
        activeBase = baseIndex;
        return payload ?? {};
      } catch (error) {
        // HTTP/API errors are authoritative; only retry transport failures.
        if (Number.isInteger(error?.status)) throw error;
        lastError = error;
      }
    }

    const message = lastError instanceof Error ? lastError.message : String(lastError ?? 'unknown error');
    throw httpError(
      `Could not reach the Weather Avenger API (${baseUrls.join(', ')}): ${message}`,
      502,
    );
  }

  return {
    baseUrls,
    get baseUrl() {
      return baseUrls[activeBase];
    },
    health() {
      return request('/health');
    },
    consensus({ lat, lon, hours = 168, units = 'metric', sources = null, includeRaw = true } = {}) {
      return request(WEATHER_API_PATH, {
        query: {
          lat,
          lon,
          hours,
          units,
          sources: Array.isArray(sources) && sources.length ? sources : undefined,
          include_raw: includeRaw ? 'true' : undefined,
        },
      });
    },
    sources({ lat, lon, hours = 168, units = 'metric', sources = null } = {}) {
      return request('/v1/consensus/sources', {
        query: {
          lat,
          lon,
          hours,
          units,
          sources: Array.isArray(sources) && sources.length ? sources : undefined,
        },
      });
    },
  };
}

function summarizeSourceDays(samples, timezone, units = 'metric') {
  const fields = unitsFields(units);
  const groups = new Map();

  for (const sample of samples ?? []) {
    if (!sample || typeof sample !== 'object' || !sample.time) continue;
    const date = dateKeyInZone(sample.time, timezone);
    if (!date) continue;
    let group = groups.get(date);
    if (!group) {
      group = { temps: [], winds: [], directions: [], humidity: [], precip: [] };
      groups.set(date, group);
    }
    if (isFiniteNumber(sample[fields.temperature])) group.temps.push(sample[fields.temperature]);
    if (isFiniteNumber(sample[fields.wind])) {
      group.winds.push(sample[fields.wind] * fields.windFactor);
    }
    if (isFiniteNumber(sample.wind_direction_deg)) {
      group.directions.push(sample.wind_direction_deg);
    }
    if (isFiniteNumber(sample.relative_humidity_percent)) {
      group.humidity.push(sample.relative_humidity_percent);
    }
    if (isFiniteNumber(sample[fields.precipitation])) {
      group.precip.push(sample[fields.precipitation]);
    }
  }

  const days = [];
  for (const [date, group] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (
      !group.temps.length &&
      !group.winds.length &&
      !group.humidity.length &&
      !group.precip.length
    ) {
      continue;
    }
    const windDirection = meanDirection(group.directions);
    days.push({
      date,
      tMin: roundOrNull(minNumber(group.temps), 1),
      tMax: roundOrNull(maxNumber(group.temps), 1),
      tMean: roundOrNull(mean(group.temps), 1),
      windMean: roundOrNull(mean(group.winds), 1),
      windMax: roundOrNull(maxNumber(group.winds), 1),
      windDir:
        windDirection === null ? null : roundOrNull(normalizeDegrees(windDirection), 0),
      humidity: roundOrNull(mean(group.humidity), 0),
      precip: group.precip.length
        ? round(
            group.precip.reduce((total, value) => total + value, 0),
            units === 'imperial' ? 2 : 1,
          )
        : null,
    });
  }
  return days;
}

function buildSourceResults(payload, timezone, units = 'metric') {
  const attribution = Array.isArray(payload?.sources) ? payload.sources : [];
  const rawSources =
    payload?.raw_sources && typeof payload.raw_sources === 'object' ? payload.raw_sources : {};

  return attribution.map((source) => {
    const id = source.id ?? 'unknown';
    const samples = Array.isArray(rawSources[id]) ? rawSources[id] : [];
    const days = summarizeSourceDays(samples, timezone, units);
    const failed = source.status === 'failed';
    const stale = source.status === 'stale';
    return {
      id,
      name: source.name ?? id,
      adapter: id,
      model: null,
      ok: !failed && days.length > 0,
      error: failed
        ? 'Source failed or returned no usable forecast data'
        : days.length === 0
          ? 'No usable forecast samples for this window'
          : null,
      stale,
      note: stale
        ? 'Served from stale cache'
        : isFiniteNumber(source.age_minutes)
          ? `Data ${Math.round(source.age_minutes)} min old`
          : null,
      fetchedAt: source.fetched_at ?? null,
      days,
      dayCount: days.length,
      url: source.url ?? null,
      license: source.license ?? null,
      weight: source.weight ?? 1,
    };
  });
}

function extraBlock(means, mins, maxs, digits) {
  if (!means.length && !mins.length && !maxs.length) return null;
  return {
    avg: means.length ? roundOrNull(mean(means), digits) : null,
    min: mins.length ? roundOrNull(minNumber(mins), digits) : null,
    max: maxs.length ? roundOrNull(maxNumber(maxs), digits) : null,
  };
}

function extraDirection(directions) {
  const direction = meanDirection(directions);
  if (direction === null) return null;
  return {
    mean: roundOrNull(normalizeDegrees(direction), 0),
    text: cardinal(direction),
  };
}

function createExtraGroup() {
  return {
    gustMeans: [],
    gustMins: [],
    gustMaxs: [],
    precipProbabilityMeans: [],
    precipProbabilityMins: [],
    precipProbabilityMaxs: [],
    pressureMeans: [],
    pressureMins: [],
    pressureMaxs: [],
    cloudCoverMeans: [],
    cloudCoverMins: [],
    cloudCoverMaxs: [],
    visibilityMeans: [],
    visibilityMins: [],
    visibilityMaxs: [],
    waveHeightMeans: [],
    waveHeightMins: [],
    waveHeightMaxs: [],
    wavePeriodMeans: [],
    wavePeriodMins: [],
    wavePeriodMaxs: [],
    waveDirections: [],
    seaSurfaceTemperatureMeans: [],
    seaSurfaceTemperatureMins: [],
    seaSurfaceTemperatureMaxs: [],
    currentSpeedMeans: [],
    currentSpeedMins: [],
    currentSpeedMaxs: [],
    currentDirections: [],
  };
}

function pushFiniteScaled(list, value, scale = 1) {
  if (isFiniteNumber(value)) list.push(value * scale);
}

function readExtraBlock(group, point, key, prefix, scale = 1) {
  const block = point?.[key];
  if (!block || typeof block !== 'object') return;
  pushFiniteScaled(group[`${prefix}Means`], block.mean, scale);
  pushFiniteScaled(group[`${prefix}Mins`], block.min, scale);
  pushFiniteScaled(group[`${prefix}Maxs`], block.max, scale);
}

function extrasFromHourly(payload, { units = 'metric', timezone = 'UTC' } = {}) {
  const normalizedUnits = normalizeUnits(units);
  const fields = unitsFields(normalizedUnits);
  const groups = new Map();

  for (const point of payload?.consensus?.hourly ?? []) {
    if (!point?.time) continue;
    const date = dateKeyInZone(point.time, timezone);
    if (!date) continue;
    let group = groups.get(date);
    if (!group) {
      group = createExtraGroup();
      groups.set(date, group);
    }

    readExtraBlock(group, point, fields.gust, 'gust', fields.gustFactor);
    readExtraBlock(group, point, 'precipitation_probability_percent', 'precipProbability');
    readExtraBlock(group, point, fields.pressure, 'pressure');
    readExtraBlock(group, point, 'cloud_cover_percent', 'cloudCover');
    readExtraBlock(
      group,
      point,
      fields.visibility,
      'visibility',
      fields.visibilityScale,
    );
    readExtraBlock(group, point, fields.waveHeight, 'waveHeight');
    readExtraBlock(group, point, 'wave_period_s', 'wavePeriod');
    const waveDirection = point.wave_direction_deg;
    if (isFiniteNumber(waveDirection?.mean)) group.waveDirections.push(waveDirection.mean);
    readExtraBlock(group, point, fields.seaSurfaceTemperature, 'seaSurfaceTemperature');
    readExtraBlock(
      group,
      point,
      fields.currentSpeed,
      'currentSpeed',
      fields.currentSpeedFactor,
    );
    const currentDirection = point.current_direction_deg;
    if (isFiniteNumber(currentDirection?.mean)) group.currentDirections.push(currentDirection.mean);
  }

  const byDate = new Map();
  for (const [date, group] of groups) {
    const pressureDigits = normalizedUnits === 'imperial' ? 2 : 0;
    const waveHeightDigits = normalizedUnits === 'imperial' ? 1 : 2;
    byDate.set(date, {
      gust: extraBlock(group.gustMeans, group.gustMins, group.gustMaxs, 1),
      precipProbability: extraBlock(
        group.precipProbabilityMeans,
        group.precipProbabilityMins,
        group.precipProbabilityMaxs,
        0,
      ),
      pressure: extraBlock(
        group.pressureMeans,
        group.pressureMins,
        group.pressureMaxs,
        pressureDigits,
      ),
      cloudCover: extraBlock(
        group.cloudCoverMeans,
        group.cloudCoverMins,
        group.cloudCoverMaxs,
        0,
      ),
      visibility: extraBlock(
        group.visibilityMeans,
        group.visibilityMins,
        group.visibilityMaxs,
        1,
      ),
      waveHeight: extraBlock(
        group.waveHeightMeans,
        group.waveHeightMins,
        group.waveHeightMaxs,
        waveHeightDigits,
      ),
      wavePeriod: extraBlock(
        group.wavePeriodMeans,
        group.wavePeriodMins,
        group.wavePeriodMaxs,
        1,
      ),
      waveDirection: extraDirection(group.waveDirections),
      seaSurfaceTemp: extraBlock(
        group.seaSurfaceTemperatureMeans,
        group.seaSurfaceTemperatureMins,
        group.seaSurfaceTemperatureMaxs,
        1,
      ),
      currentSpeed: extraBlock(
        group.currentSpeedMeans,
        group.currentSpeedMins,
        group.currentSpeedMaxs,
        1,
      ),
      currentDirection: extraDirection(group.currentDirections),
    });
  }
  return byDate;
}

function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}

function pushFinite(list, value) {
  if (isFiniteNumber(value)) list.push(value);
}

function forecastFromHourly(
  payload,
  { lat, lon, days, timezoneInfo, units = 'metric' },
) {
  const normalizedUnits = normalizeUnits(units);
  const fields = unitsFields(normalizedUnits);
  const timezone = timezoneInfo?.timezone || 'UTC';
  const hourly = Array.isArray(payload?.consensus?.hourly) ? payload.consensus.hourly : [];
  const extrasByDate = extrasFromHourly(payload, { units: normalizedUnits, timezone });
  const groups = new Map();

  for (const point of hourly) {
    if (!point?.time) continue;
    const date = dateKeyInZone(point.time, timezone);
    if (!date) continue;
    let group = groups.get(date);
    if (!group) {
      group = {
        tempMeans: [],
        tempMins: [],
        tempMaxs: [],
        tempSpreads: [],
        windMeans: [],
        windMins: [],
        windMaxs: [],
        windDirections: [],
        windDirectionSpreads: [],
        humidityMeans: [],
        humidityMins: [],
        humidityMaxs: [],
        precipMeans: [],
        precipMins: [],
        precipMaxs: [],
        sourceCounts: [],
      };
      groups.set(date, group);
    }

    const temp = point[fields.temperature];
    if (temp && typeof temp === 'object') {
      pushFinite(group.tempMeans, temp.mean);
      pushFinite(group.tempMins, temp.min);
      pushFinite(group.tempMaxs, temp.max);
      pushFinite(group.tempSpreads, temp.spread);
      if (isFiniteNumber(temp.sources_ok)) group.sourceCounts.push(temp.sources_ok);
    }
    const wind = point[fields.wind];
    if (wind && typeof wind === 'object') {
      pushFinite(group.windMeans, isFiniteNumber(wind.mean) ? wind.mean * fields.windFactor : null);
      pushFinite(group.windMins, isFiniteNumber(wind.min) ? wind.min * fields.windFactor : null);
      pushFinite(group.windMaxs, isFiniteNumber(wind.max) ? wind.max * fields.windFactor : null);
    }
    const windDir = point.wind_direction_deg;
    if (windDir && typeof windDir === 'object') {
      pushFinite(group.windDirections, windDir.mean);
      pushFinite(group.windDirectionSpreads, windDir.spread);
    }
    const humidity = point.relative_humidity_percent;
    if (humidity && typeof humidity === 'object') {
      pushFinite(group.humidityMeans, humidity.mean);
      pushFinite(group.humidityMins, humidity.min);
      pushFinite(group.humidityMaxs, humidity.max);
    }
    const precip = point[fields.precipitation];
    if (precip && typeof precip === 'object') {
      pushFinite(group.precipMeans, precip.mean);
      pushFinite(group.precipMins, precip.min);
      pushFinite(group.precipMaxs, precip.max);
    }
  }

  const today = todayInZone(timezone);
  const daily = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .filter(([date]) => date >= today)
    .slice(0, days)
    .map(([date, group]) => {
      const direction = meanDirection(group.windDirections);
      return {
        date,
        sourceCount: group.sourceCounts.length ? Math.max(...group.sourceCounts) : 0,
        temp: {
          avg: roundOrNull(mean(group.tempMeans), 1),
          min: roundOrNull(minNumber(group.tempMins), 1),
          max: roundOrNull(maxNumber(group.tempMaxs), 1),
          disagreement: group.tempSpreads.length
            ? round(maxNumber(group.tempSpreads), 1)
            : null,
        },
        wind: {
          avg: roundOrNull(mean(group.windMeans), 1),
          min: roundOrNull(minNumber(group.windMins), 1),
          max: roundOrNull(maxNumber(group.windMaxs), 1),
          direction:
            direction === null ? null : roundOrNull(normalizeDegrees(direction), 0),
          directionText: direction === null ? null : cardinal(direction),
          directionSpread: group.windDirectionSpreads.length
            ? round(maxNumber(group.windDirectionSpreads), 0)
            : null,
          directionCount: group.windDirections.length,
        },
        humidity: {
          avg: roundOrNull(mean(group.humidityMeans), 0),
          min: roundOrNull(minNumber(group.humidityMins), 0),
          max: roundOrNull(maxNumber(group.humidityMaxs), 0),
        },
        precip: {
          avg: group.precipMeans.length ? round(sum(group.precipMeans), 2) : null,
          min: group.precipMins.length ? round(sum(group.precipMins), 2) : null,
          max: group.precipMaxs.length ? round(sum(group.precipMaxs), 2) : null,
        },
        extras: extrasByDate.get(date) ?? null,
      };
    });

  const sources = (Array.isArray(payload?.sources) ? payload.sources : []).map((source) => ({
    id: source.id ?? 'unknown',
    name: source.name ?? source.id ?? 'Unknown source',
    adapter: source.id ?? 'unknown',
    model: null,
    ok: source.status !== 'failed',
    error: source.status === 'failed' ? 'Source failed or returned no usable forecast data' : null,
    stale: source.status === 'stale',
    note: 'Derived from hourly consensus (raw source data unavailable)',
    fetchedAt: source.fetched_at ?? null,
    days: [],
    dayCount: 0,
    url: source.url ?? null,
    license: source.license ?? null,
    weight: source.weight ?? 1,
  }));

  return {
    location: {
      lat,
      lon,
      timezone,
      timezoneAbbreviation: timezoneInfo?.abbreviation ?? null,
      approximatedTimezone: Boolean(timezoneInfo?.approximated),
    },
    generatedAt: payload?.request?.generated_at ?? new Date().toISOString(),
    today,
    days,
    units: normalizedUnits,
    daily,
    sources,
    stale: false,
    meta: payload?.meta ?? null,
    provenance: payload?.provenance ?? null,
    attribution: payload?.sources ?? [],
  };
}

/**
 * Convert a /v1/consensus response (requested with include_raw=true) into the
 * daily forecast shape that the existing Avercast UI renders.
 */
export function transformConsensusResponse(
  payload,
  { lat, lon, days = 7, timezoneInfo, units = 'metric' } = {},
) {
  const normalizedUnits = normalizeUnits(units);
  const timezone = timezoneInfo?.timezone || 'UTC';
  const rawSources =
    payload?.raw_sources && typeof payload.raw_sources === 'object' ? payload.raw_sources : {};
  const hasRawSamples = Object.values(rawSources).some(
    (samples) => Array.isArray(samples) && samples.length > 0,
  );

  if (!hasRawSamples) {
    return forecastFromHourly(payload, {
      lat,
      lon,
      days,
      timezoneInfo,
      units: normalizedUnits,
    });
  }

  const sourceResults = buildSourceResults(payload, timezone, normalizedUnits);
  const aggregated = aggregateForecast(sourceResults, { timezone, days });
  const extrasByDate = extrasFromHourly(payload, { units: normalizedUnits, timezone });
  const attributionById = new Map(
    (Array.isArray(payload?.sources) ? payload.sources : []).map((source) => [source.id, source]),
  );

  return {
    location: {
      lat,
      lon,
      timezone,
      timezoneAbbreviation: timezoneInfo?.abbreviation ?? null,
      approximatedTimezone: Boolean(timezoneInfo?.approximated),
    },
    generatedAt: payload?.request?.generated_at ?? new Date().toISOString(),
    today: aggregated.today,
    days,
    units: normalizedUnits,
    daily: aggregated.daily.map((day) => ({
      ...day,
      extras: extrasByDate.get(day.date) ?? null,
    })),
    sources: aggregated.sources.map((source) => {
      const attribution = attributionById.get(source.id);
      return {
        ...source,
        url: attribution?.url ?? null,
        license: attribution?.license ?? null,
        weight: attribution?.weight ?? 1,
      };
    }),
    stale: false,
    meta: payload?.meta ?? null,
    provenance: payload?.provenance ?? null,
    attribution: payload?.sources ?? [],
  };
}

function makeSource(definition, { enabled = true, addedAt = new Date().toISOString() } = {}) {
  return {
    id: definition.id,
    catalogId: definition.id,
    name: definition.name,
    adapter: definition.adapter,
    model: null,
    enabled: Boolean(enabled),
    addedAt,
    origin: 'weather-api',
    description: definition.description,
    homepage: definition.homepage,
    color: definition.color,
    variantLabel: definition.variantLabel,
    coverage: definition.coverage,
    license: definition.license,
    licenseUrl: definition.licenseUrl,
  };
}

function parseCoordinate(raw, name, low, high) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < low || value > high) {
    throw httpError(`${name} must be a number between ${low} and ${high}`, 400);
  }
  return value;
}

function parseBody(init) {
  if (init && typeof init.body === 'string' && init.body.trim()) {
    try {
      return JSON.parse(init.body);
    } catch {
      return null;
    }
  }
  return init?.body && typeof init.body === 'object' ? init.body : null;
}

/**
 * Build the /api/* compatibility handler.
 *
 * @param {Object} options
 * @param {ReturnType<typeof createWeatherApiClient>} options.client
 * @param {{getItem: Function, setItem: Function}} options.storage
 * @param {() => Date} [options.now]
 */
export function createWeatherApiBridge({ client, storage, now = () => new Date() }) {
  function loadSources() {
    try {
      const raw = storage?.getItem?.(API_SOURCES_STORAGE_KEY);
      if (raw !== null && raw !== undefined) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed
            .map((item) => {
              const definition = API_SOURCE_BY_ID.get(item?.id ?? item?.catalogId);
              if (!definition) return null;
              return makeSource(definition, {
                enabled: item.enabled !== false,
                addedAt: item.addedAt ?? now().toISOString(),
              });
            })
            .filter(Boolean);
        }
      }
    } catch {
      // Corrupt or unavailable storage falls back to the default source list.
    }
    return API_SOURCES.map((definition) => makeSource(definition));
  }

  function saveSources(list) {
    try {
      storage?.setItem?.(
        API_SOURCES_STORAGE_KEY,
        JSON.stringify(
          list.map((source) => ({
            id: source.id,
            enabled: Boolean(source.enabled),
            addedAt: source.addedAt,
          })),
        ),
      );
    } catch {
      // The list still works for this process/session if storage is unavailable.
    }
  }

  function listSources() {
    return loadSources().map((source) => ({ ...source }));
  }

  function enabledSourceIds() {
    return listSources()
      .filter((source) => source.enabled)
      .map((source) => source.id);
  }

  function addSource(catalogId) {
    const definition = API_SOURCE_BY_ID.get(catalogId);
    if (!definition) throw httpError('That weather service is not in the catalog', 404);
    const list = loadSources();
    if (list.some((source) => source.id === catalogId)) {
      throw httpError('That weather service is already in your menu', 409);
    }
    const source = makeSource(definition, { enabled: true, addedAt: now().toISOString() });
    list.push(source);
    saveSources(list);
    return { ...source };
  }

  function patchSource(id, changes) {
    if (typeof changes?.enabled !== 'boolean') {
      throw httpError('enabled must be a boolean', 400);
    }
    const list = loadSources();
    const source = list.find((item) => item.id === id);
    if (!source) throw httpError('Weather service not found', 404);
    source.enabled = changes.enabled;
    saveSources(list);
    return { ...source };
  }

  function deleteSource(id) {
    const list = loadSources();
    const index = list.findIndex((item) => item.id === id);
    if (index === -1) throw httpError('Weather service not found', 404);
    const [removed] = list.splice(index, 1);
    saveSources(list);
    return { ...removed };
  }

  function catalog() {
    const entries = API_SOURCES.map((definition) => ({
      id: definition.id,
      name: definition.name,
      adapter: definition.adapter,
      model: null,
      variantLabel: definition.variantLabel,
      description: definition.description,
      homepage: definition.homepage,
      docs: definition.docs,
      auth: definition.auth,
      license: definition.license,
      licenseUrl: definition.licenseUrl,
      coverage: definition.coverage,
      color: definition.color,
      variant: false,
      discovered: false,
    }));
    const scanned = API_SOURCES.map((definition) => ({
      name: definition.name,
      url: definition.homepage,
      description: definition.description,
      auth: 'No',
      https: definition.homepage.startsWith('https:'),
      cors: 'Yes',
      catalogId: definition.id,
    }));
    return {
      meta: {
        ok: true,
        fallback: false,
        stale: false,
        sourceUrl: `${client.baseUrl}/docs`,
        fetchedAt: now().toISOString(),
        scanned: API_SOURCES.length,
        matched: API_SOURCES.length,
        error: null,
      },
      entries,
      scanned,
    };
  }

  async function handle(pathWithQuery, init = {}) {
    const method = (init.method ?? 'GET').toUpperCase();
    const url = new URL(pathWithQuery, 'http://avercast.local');
    const path = url.pathname;
    const body = parseBody(init);

    if (path === '/api/health') {
      const sources = listSources();
      let api = null;
      try {
        api = await client.health();
      } catch (error) {
        const wrapped = httpError(error.message, 502);
        wrapped.apiUnavailable = true;
        throw wrapped;
      }
      return {
        ok: api?.status !== 'degraded',
        status: api?.status ?? 'ok',
        sources: sources.length,
        enabled: sources.filter((source) => source.enabled).length,
        userAgent: 'weather-avenger-api',
        api,
      };
    }

    if (path === '/api/sources' && method === 'GET') {
      const sources = listSources();
      return {
        sources,
        meta: { total: sources.length, enabled: sources.filter((source) => source.enabled).length },
      };
    }

    if (path === '/api/sources' && method === 'POST') {
      const catalogId = typeof body?.catalogId === 'string' ? body.catalogId : '';
      if (!catalogId) throw httpError('catalogId is required', 400);
      return { source: addSource(catalogId) };
    }

    const sourceMatch = /^\/api\/sources\/([^/]+)$/.exec(path);
    if (sourceMatch) {
      const id = decodeURIComponent(sourceMatch[1]);
      if (method === 'PATCH') return { source: patchSource(id, body ?? {}) };
      if (method === 'DELETE') return { ok: true, source: deleteSource(id) };
    }

    if (path === '/api/catalog') return catalog();
    if (path === '/api/catalog/refresh' && (method === 'POST' || method === 'GET')) {
      return catalog();
    }

    if (path === '/api/forecast' && method === 'GET') {
      const lat = parseCoordinate(url.searchParams.get('lat'), 'lat', -90, 90);
      const lon = parseCoordinate(url.searchParams.get('lon'), 'lon', -180, 180);
      const requestedDays = Number(url.searchParams.get('days') ?? 7);
      const days = Number.isFinite(requestedDays)
        ? Math.max(1, Math.min(7, Math.round(requestedDays)))
        : 7;
      const requestedUnits = url.searchParams.get('units') ?? 'metric';
      if (!WEATHER_UNITS.includes(requestedUnits)) {
        throw httpError('units must be metric or imperial', 400);
      }
      const units = requestedUnits;
      const sourceIds = enabledSourceIds();
      if (!sourceIds.length) {
        throw httpError(
          'No weather services are enabled. Add one from the menu to build a forecast.',
          409,
        );
      }
      const timezoneInfo = await resolveTimezone(lat, lon);
      const hours = Math.min(168, Math.max(24, days * 24));
      const payload = await client.consensus({
        lat,
        lon,
        hours,
        units,
        sources: sourceIds,
        includeRaw: true,
      });
      return transformConsensusResponse(payload, { lat, lon, days, timezoneInfo, units });
    }

    if (path === '/api/geocode' && method === 'GET') {
      const query = url.searchParams.get('q') ?? '';
      if (query.trim().length < 2) return { results: [] };
      return { results: await searchPlaces(query) };
    }

    if (path === '/api/reverse' && method === 'GET') {
      const lat = parseCoordinate(url.searchParams.get('lat'), 'lat', -90, 90);
      const lon = parseCoordinate(url.searchParams.get('lon'), 'lon', -180, 180);
      return { place: await reversePlace(lat, lon) };
    }

    throw httpError('Not found', 404);
  }

  return { handle, listSources, enabledSourceIds, catalog };
}
