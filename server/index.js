import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR, PORT, PUBLIC_DIR, WEATHER_API_KEY, WEATHER_API_URL } from './config.js';
import {
  createWeatherApiBridge,
  createWeatherApiClient,
} from '../public/lib/weather-api-bridge.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

const API_SOURCES_FILE = path.join(DATA_DIR, 'api-sources.json');

const fileStorage = {
  getItem() {
    try {
      return fs.readFileSync(API_SOURCES_FILE, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.warn(`[sources] Could not read ${API_SOURCES_FILE}:`, error.message);
      }
      return null;
    }
  },
  setItem(_key, value) {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tempFile = `${API_SOURCES_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tempFile, value, 'utf8');
      fs.renameSync(tempFile, API_SOURCES_FILE);
    } catch (error) {
      console.warn(`[sources] Could not write ${API_SOURCES_FILE}:`, error.message);
    }
  },
};

const weatherApi = createWeatherApiClient({
  baseUrl: WEATHER_API_URL,
  apiKey: WEATHER_API_KEY,
});
const bridge = createWeatherApiBridge({ client: weatherApi, storage: fileStorage });

function bridgeRoute(method, { status = 200 } = {}) {
  return asyncRoute(async (req, res) => {
    const data = await bridge.handle(req.originalUrl, {
      method,
      body: req.body,
    });
    res.status(status).json(data);
  });
}

app.get('/api/health', bridgeRoute('GET'));
app.get('/api/sources', bridgeRoute('GET'));
app.post('/api/sources', bridgeRoute('POST', { status: 201 }));
app.patch('/api/sources/:id', bridgeRoute('PATCH'));
app.delete('/api/sources/:id', bridgeRoute('DELETE'));
app.get('/api/catalog', bridgeRoute('GET'));
app.post('/api/catalog/refresh', bridgeRoute('POST'));
app.get('/api/forecast', bridgeRoute('GET'));
app.get('/api/geocode', bridgeRoute('GET'));
app.get('/api/reverse', bridgeRoute('GET'));

app.get('/weather-config.js', (req, res) => {
  // Android builds overwrite this asset locally with the key during cap sync.
  // The web build keeps credentials server-side, so this stays empty.
  res.type('application/javascript').send('/* web builds use the server-side API bridge */\n');
});

app.use(
  '/data',
  express.static(path.join(PUBLIC_DIR, 'data'), {
    maxAge: '7d',
    immutable: true,
    fallthrough: true,
  }),
);

app.use(
  express.static(PUBLIC_DIR, {
    maxAge: '1h',
    index: false,
    setHeaders(res, filePath) {
      if (filePath.endsWith('index.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }),
);

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) {
    next(Object.assign(new Error('Not found'), { status: 404 }));
    return;
  }
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const status = Number.isInteger(error?.status) ? error.status : 500;
  if (status >= 500) {
    console.error('[server]', error);
  }
  res.status(status).json({
    error: error instanceof Error ? error.message : 'Something went wrong',
  });
});

export async function start() {
  const server = app.listen(PORT, () => {
    console.log(`Avercast is running at http://localhost:${PORT}`);
    console.log(`Weather Avenger API: ${WEATHER_API_URL}`);
  });
  return server;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  start().catch((error) => {
    console.error('[startup]', error);
    process.exitCode = 1;
  });
}

export default app;
