const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');


// Load private environment settings from .env without an extra package.
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
    }
  }
}

const app = express();
const DATA_DIR = path.join(__dirname, 'data');
const FILE = path.join(DATA_DIR, 'stations.json');
const VEHICLES_FILE = path.join(DATA_DIR, 'vehicles.json');
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const DEFAULT_PASSWORD = !process.env.ADMIN_PASSWORD;
const PASS = process.env.ADMIN_PASSWORD || 'admin123';
const TOKEN_TTL_MS = 8 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 5;
const CHAT_WINDOW_MS = 10 * 60 * 1000;
const CHAT_MAX_REQUESTS = 8;
const FORECAST_CACHE_MS = 30 * 60 * 1000;
const MAX_PRICE = 500;
const MAX_NAME = 80;
const MAX_AREA = 80;
const MAX_BRAND = 60;
const tokens = new Map();          // token -> expiry timestamp
const loginAttempts = new Map();   // IP -> { count, resetAt }
const chatRequests = new Map();
const CEBU = { minLat: 9.4, maxLat: 11.4, minLng: 123.2, maxLng: 124.2 };
let forecastCache = null;
let forecastPromise = null;

if (IS_PRODUCTION && DEFAULT_PASSWORD) {
  throw new Error('Set ADMIN_PASSWORD before starting in production.');
}

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin'
  });
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

function readJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    const error = new Error(`Could not read ${label}: ${err.message}`);
    error.status = 500;
    throw error;
  }
}
function writeJson(file, data) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2));
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) {
      try { fs.unlinkSync(temp); } catch (_) { /* ignore cleanup failure */ }
    }
  }
}
const load = () => readJson(FILE, 'station data');
const save = data => writeJson(FILE, data);
const loadVehicles = () => readJson(VEHICLES_FILE, 'vehicle data');
const saveVehicles = data => writeJson(VEHICLES_FILE, data);

function cleanupTokens() {
  const now = Date.now();
  for (const [token, expiry] of tokens) {
    if (expiry <= now) tokens.delete(token);
  }
  for (const [ip, record] of loginAttempts) {
    if (record.resetAt <= now) loginAttempts.delete(ip);
  }
  for (const [ip, record] of chatRequests) {
    if (record.resetAt <= now) chatRequests.delete(ip);
  }
}
const cleanupTimer = setInterval(cleanupTokens, 60 * 60 * 1000);
cleanupTimer.unref();

function tokenIsValid(token) {
  if (typeof token !== 'string' || !token) return false;
  const expiry = tokens.get(token);
  if (!expiry) return false;
  if (expiry <= Date.now()) {
    tokens.delete(token);
    return false;
  }
  return true;
}
const auth = (req, res, next) => {
  if (tokenIsValid(req.headers['x-token'])) return next();
  res.status(401).json({ error: 'Please log in again' });
};

function passwordMatches(input) {
  const hash = value => crypto.createHash('sha256').update(String(value ?? '')).digest();
  return crypto.timingSafeEqual(hash(input), hash(PASS));
}
function loginIsBlocked(ip) {
  const record = loginAttempts.get(ip);
  if (!record) return false;
  if (record.resetAt <= Date.now()) {
    loginAttempts.delete(ip);
    return false;
  }
  return record.count >= LOGIN_MAX_ATTEMPTS;
}
function recordLoginFailure(ip) {
  const now = Date.now();
  const record = loginAttempts.get(ip);
  if (!record || record.resetAt <= now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return;
  }
  record.count += 1;
}
function rateLimitChat(ip) {
  const now = Date.now();
  const record = chatRequests.get(ip);
  if (!record || record.resetAt <= now) {
    chatRequests.set(ip, {count: 1, resetAt: now + CHAT_WINDOW_MS});
    return false;
  }
  if (record.count >= CHAT_MAX_REQUESTS) return true;
  record.count += 1;
  return false;
}

const isText = (value, max) =>
  typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
const toNumber = value => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return NaN;
};

function summarizeMarket(rows, dateField, valueField, unit) {
  const observations = rows.map(row => ({
    date: row[dateField],
    value: toNumber(row[valueField])
  })).filter(item =>
    typeof item.date === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(item.date) &&
    Number.isFinite(item.value) && item.value > 0
  ).sort((a, b) => a.date.localeCompare(b.date));
  if (observations.length < 10) throw new Error('Not enough recent market observations for a weekly estimate.');
  const previous = observations.slice(-10, -5);
  const recent = observations.slice(-5);
  const average = values => values.reduce((total, item) => total + item.value, 0) / values.length;
  const previousAverage = average(previous);
  const recentAverage = average(recent);
  const percentChange = (recentAverage - previousAverage) / previousAverage * 100;
  return {
    latest: observations[observations.length - 1].value,
    latestDate: observations[observations.length - 1].date,
    previousWeekAverage: Number(previousAverage.toFixed(4)),
    recentWeekAverage: Number(recentAverage.toFixed(4)),
    percentChange: Number(percentChange.toFixed(2)),
    direction: Math.abs(percentChange) < 0.3 ? 'stable' : percentChange > 0 ? 'up' : 'down',
    unit
  };
}

async function fetchMarketJson(url, label) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, {signal: controller.signal});
    if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}.`);
    return await response.json();
  } catch (error) {
    if (error.name === 'AbortError') throw new Error(`${label} request timed out.`);
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchMarketIndicators() {
  if (!process.env.EIA_API_KEY) throw new Error('Set EIA_API_KEY to enable automatic fuel-price forecasts.');
  const brentUrl = new URL('https://api.eia.gov/v2/petroleum/pri/spt/data/');
  brentUrl.searchParams.set('api_key', process.env.EIA_API_KEY);
  brentUrl.searchParams.set('frequency', 'daily');
  brentUrl.searchParams.set('data[0]', 'value');
  brentUrl.searchParams.append('facets[series][]', 'RBRTE');
  brentUrl.searchParams.set('sort[0][column]', 'period');
  brentUrl.searchParams.set('sort[0][direction]', 'desc');
  brentUrl.searchParams.set('offset', '0');
  brentUrl.searchParams.set('length', '30');

  const end = new Date();
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 45);
  const forexUrl = new URL('https://api.frankfurter.dev/v2/rates');
  forexUrl.searchParams.set('from', start.toISOString().slice(0, 10));
  forexUrl.searchParams.set('to', end.toISOString().slice(0, 10));
  forexUrl.searchParams.set('base', 'USD');
  forexUrl.searchParams.set('quotes', 'PHP');

  const [brentData, forexRows] = await Promise.all([
    fetchMarketJson(brentUrl, 'EIA Brent feed'),
    fetchMarketJson(forexUrl, 'USD/PHP feed')
  ]);
  return {
    brent: summarizeMarket(brentData.response && brentData.response.data || [], 'period', 'value', 'USD/barrel'),
    usdPhp: summarizeMarket(forexRows, 'date', 'rate', 'PHP/USD')
  };
}

async function requestFuelForecast(market, averagePrices) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('Set GEMINI_API_KEY to enable the fuel-price chatbot and automatic updates.');
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const schema = {
    type: 'object',
    properties: {
      summary: {type: 'string'},
      gasoline: {
        type: 'object',
        properties: {
          direction: {type: 'string', enum: ['up', 'down', 'stable', 'uncertain']},
          changePerLiter: {type: 'number'},
          confidence: {type: 'string', enum: ['low', 'medium', 'high']},
          reason: {type: 'string'}
        },
        required: ['direction', 'changePerLiter', 'confidence', 'reason']
      },
      diesel: {
        type: 'object',
        properties: {
          direction: {type: 'string', enum: ['up', 'down', 'stable', 'uncertain']},
          changePerLiter: {type: 'number'},
          confidence: {type: 'string', enum: ['low', 'medium', 'high']},
          reason: {type: 'string'}
        },
        required: ['direction', 'changePerLiter', 'confidence', 'reason']
      }
    },
    required: ['summary', 'gasoline', 'diesel']
  };
  const prompt = {
    asOf: new Date().toISOString(),
    market,
    currentStationPriceAverages: averagePrices
  };
  const systemText = `You are a cautious Philippines fuel-price forecasting assistant. Use only the supplied Brent crude, USD/PHP, and current station price averages. Forecast next week's change per liter separately for gasoline and diesel. Never invent DOE announcements, facts, or data. If market inputs are missing, conflicting, or do not support a direction, return "uncertain", changePerLiter 0, and low confidence. For up/down, the change sign must match the direction. Keep each estimate within PHP 5/L. Stable changes must be within PHP 0.30/L. Explain briefly that this is a model estimate, not a confirmed pump-price adjustment. Always call the required function.`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'x-goog-api-key': apiKey},
      body: JSON.stringify({
        systemInstruction: {parts: [{text: systemText}]},
        tools: [{functionDeclarations: [{
          name: 'forecast_next_week_fuel_prices',
          description: 'Predict whether gasoline and diesel prices may rise, fall or stay stable next week.',
          parameters: schema
        }]}],
        toolConfig: {functionCallingConfig: {mode: 'ANY', allowedFunctionNames: ['forecast_next_week_fuel_prices']}},
        generationConfig: {maxOutputTokens: 700},
        contents: [{role: 'user', parts: [{text: JSON.stringify(prompt)}]}]
      }),
      signal: controller.signal
    });
    if (!response.ok) {
      const error = new Error(`Gemini returned HTTP ${response.status}.`);
      error.status = response.status;
      throw error;
    }
    const responseData = await response.json();
    const parts = responseData.candidates && responseData.candidates[0] &&
      responseData.candidates[0].content && responseData.candidates[0].content.parts;
    const call = Array.isArray(parts)
      ? parts.find(part => part.functionCall && part.functionCall.name === 'forecast_next_week_fuel_prices')
      : null;
    const result = call && call.functionCall.args;
    if (!result || typeof result !== 'object' || !isText(result.summary, 500)) {
      throw new Error('Gemini returned an incomplete fuel-price forecast.');
    }
    return result;
  } finally {
    clearTimeout(timeout);
  }
}

function validateFuelPrediction(prediction, label) {
  const directions = ['up', 'down', 'stable', 'uncertain'];
  const confidences = ['low', 'medium', 'high'];
  const direction = prediction && prediction.direction;
  const change = toNumber(prediction && prediction.changePerLiter);
  const confidence = prediction && prediction.confidence;
  if (!directions.includes(direction) || !confidences.includes(confidence) ||
      !Number.isFinite(change) || Math.abs(change) > 5) {
    throw new Error(`Gemini returned an invalid ${label} prediction.`);
  }
  if ((direction === 'up' && change <= 0) ||
      (direction === 'down' && change >= 0) ||
      (direction === 'stable' && Math.abs(change) > 0.3) ||
      (direction === 'uncertain' && change !== 0)) {
    throw new Error(`Gemini returned an inconsistent ${label} prediction.`);
  }
  return {
    direction,
    changePerLiter: Number(change.toFixed(2)),
    confidence,
    reason: isText(prediction.reason, 240) ? prediction.reason.trim() : 'No explanation provided.'
  };
}

async function generateFuelForecast(force = false) {
  if (!force && forecastCache && forecastCache.expiresAt > Date.now()) return forecastCache.data;
  if (forecastPromise) return forecastPromise;
  const task = (async () => {
    const [market, stations] = await Promise.all([fetchMarketIndicators(), Promise.resolve(load())]);
    if (!stations.length) throw new Error('Cannot forecast fuel prices because no station prices are configured.');
    const averagePrices = ['gas', 'diesel'].reduce((result, fuel) => {
      const prices = stations.map(station => toNumber(station[fuel])).filter(price => Number.isFinite(price) && price > 0);
      if (!prices.length) throw new Error(`No valid ${fuel} prices are available for forecasting.`);
      result[fuel] = Number((prices.reduce((sum, price) => sum + price, 0) / prices.length).toFixed(2));
      return result;
    }, {});
    const generated = await requestFuelForecast(market, averagePrices);
    const forecast = {
      summary: generated.summary.trim(),
      gasoline: validateFuelPrediction(generated.gasoline, 'gasoline'),
      diesel: validateFuelPrediction(generated.diesel, 'diesel'),
      market,
      averagePrices,
      generatedAt: new Date().toISOString()
    };
    forecastCache = {expiresAt: Date.now() + FORECAST_CACHE_MS, data: forecast};
    return forecast;
  })();
  forecastPromise = task;
  try {
    return await task;
  } finally {
    if (forecastPromise === task) forecastPromise = null;
  }
}

const validPrice = value => {
  const price = toNumber(value);
  return Number.isFinite(price) && price >= 1 && price <= MAX_PRICE;
};
const validPrices = body => validPrice(body.gas) && validPrice(body.diesel);
const validLocation = (lat, lng) => {
  const latitude = toNumber(lat), longitude = toNumber(lng);
  return Number.isFinite(latitude) && Number.isFinite(longitude) &&
    latitude >= CEBU.minLat && latitude <= CEBU.maxLat &&
    longitude >= CEBU.minLng && longitude <= CEBU.maxLng;
};
const validBrand = brand => brand == null || (typeof brand === 'string' && brand.trim().length <= MAX_BRAND);
const validStation = body => isText(body.name, MAX_NAME) && isText(body.area, MAX_AREA) &&
  validBrand(body.brand) && validLocation(body.lat, body.lng) && validPrices(body);
const stationFields = body => ({
  name: body.name.trim(),
  brand: typeof body.brand === 'string' ? body.brand.trim() : '',
  area: body.area.trim(),
  lat: toNumber(body.lat),
  lng: toNumber(body.lng),
  gas: toNumber(body.gas),
  diesel: toNumber(body.diesel)
});
const validVehicle = body => isText(body.name, MAX_NAME) && isText(body.category, MAX_NAME) &&
  typeof body.fuel === 'string' && ['gas', 'diesel'].includes(body.fuel) &&
  Number.isFinite(toNumber(body.kmL)) && toNumber(body.kmL) >= 0.1 && toNumber(body.kmL) <= 100;
const vehicleFields = body => ({
  name: body.name.trim(),
  category: body.category.trim(),
  fuel: body.fuel,
  kmL: toNumber(body.kmL)
});
const nextId = rows => rows.reduce((max, row) => {
  const id = Number(row.id);
  return Number.isInteger(id) && id > max ? id : max;
}, 0) + 1;

app.get('/api/fuel-price-outlook', async (req, res) => {
  try {
    const forecast = await generateFuelForecast();
    res.json({forecast});
  } catch (error) {
    console.error('Fuel-price outlook failed:', error.message);
    const status = error.status === 429 ? 429 : /GEMINI_API_KEY|EIA_API_KEY/.test(error.message) ? 503 : 502;
    res.status(status).json({error: error.message});
  }
});

app.post('/api/assistant/fuel-prices', async (req, res) => {
  const body = req.body || {};
  const history = body.history === undefined ? [] : body.history;
  if (!isText(body.message, 1000)) {
    return res.status(400).json({error: 'Enter a fuel-price question of 1,000 characters or fewer.'});
  }
  if (!Array.isArray(history) || history.length > 8 ||
      history.some(turn => !turn || !['user', 'assistant'].includes(turn.role) || !isText(turn.content, 1000))) {
    return res.status(400).json({error: 'Conversation history must contain up to eight short text messages.'});
  }
  if (rateLimitChat(req.ip || 'unknown')) {
    return res.status(429).json({error: 'Chat request limit reached. Try again in a few minutes.'});
  }
  try {
    const forecast = forecastCache && forecastCache.expiresAt > Date.now()
      ? forecastCache.data
      : await generateFuelForecast();
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error('Set GEMINI_API_KEY to enable the fuel-price chatbot.');
    const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    const systemText = `You are FuelWise's fuel-price chatbot. Your only topic is whether Cebu gasoline or diesel prices may rise, fall or stay stable next week. Answer in the user's language, including English, Cebuano/Bisaya, or Tagalog. Use only this forecast: ${JSON.stringify(forecast)}. Explain the confidence and never claim the forecast is guaranteed or an official announcement. If asked something unrelated, politely say you only answer next-week fuel-price questions. Always call the required function.`;
    const request = {
      systemInstruction: {parts: [{text: systemText}]},
      tools: [{functionDeclarations: [{
        name: 'answer_fuel_price_question',
        description: 'Answer a user question using the next-week gasoline and diesel forecast.',
        parameters: {
          type: 'object',
          properties: {reply: {type: 'string'}},
          required: ['reply']
        }
      }]}],
      toolConfig: {functionCallingConfig: {mode: 'ANY', allowedFunctionNames: ['answer_fuel_price_question']}},
      generationConfig: {maxOutputTokens: 500},
      contents: [
        ...history.map(turn => ({
          role: turn.role === 'assistant' ? 'model' : 'user',
          parts: [{text: turn.content.trim()}]
        })),
        {role: 'user', parts: [{text: body.message.trim()}]}
      ]
    };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'x-goog-api-key': apiKey},
        body: JSON.stringify(request),
        signal: controller.signal
      });
      if (!upstream.ok) {
        const error = new Error(`Gemini returned HTTP ${upstream.status}.`);
        error.status = upstream.status;
        throw error;
      }
      const response = await upstream.json();
      const parts = response.candidates && response.candidates[0] &&
        response.candidates[0].content && response.candidates[0].content.parts;
      const call = Array.isArray(parts)
        ? parts.find(part => part.functionCall && part.functionCall.name === 'answer_fuel_price_question')
        : null;
      const answer = call && call.functionCall.args && call.functionCall.args.reply;
      if (!isText(answer, 1000)) {
        return res.status(502).json({error: 'Gemini returned an incomplete answer. Please try again.'});
      }
      return res.json({reply: answer.trim()});
    } finally {
      clearTimeout(timeout);
    }
  } catch (error) {
    console.error('Fuel-price chatbot failed:', error.message);
    const status = error.status === 429 ? 429 : error.name === 'AbortError' ? 504 :
      /GEMINI_API_KEY|EIA_API_KEY/.test(error.message) ? 503 : 502;
    return res.status(status).json({error: error.message});
  }
});

app.get('/api/stations', (req, res) => res.json(load()));
app.get('/api/vehicles', (req, res) => res.json(loadVehicles()));

app.post('/api/login', (req, res) => {
  const ip = req.ip || 'unknown';
  if (loginIsBlocked(ip)) {
    return res.status(429).json({ error: 'Too many login attempts. Try again in 15 minutes.' });
  }
  const submitted = req.body && req.body.password;
  if (!passwordMatches(submitted)) {
    recordLoginFailure(ip);
    return res.status(401).json({ error: 'Wrong password' });
  }
  loginAttempts.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  tokens.set(token, Date.now() + TOKEN_TTL_MS);
  res.json({ token, expiresIn: Math.floor(TOKEN_TTL_MS / 1000) });
});

app.post('/api/logout', (req, res) => {
  const token = req.headers['x-token'];
  if (typeof token === 'string') tokens.delete(token);
  res.json({ ok: true });
});

app.put('/api/stations/:id', auth, (req, res) => {
  const data = load();
  const id = Number(req.params.id);
  const station = data.find(item => Number(item.id) === id);
  if (!station) return res.status(404).json({ error: 'Station not found' });
  if (!validStation(req.body)) {
    return res.status(400).json({
      error: `Fill in station name (max ${MAX_NAME}), area (max ${MAX_AREA}), Cebu coordinates and prices between 1 and ${MAX_PRICE}`
    });
  }
  const pricesChanged = Number(station.gas) !== toNumber(req.body.gas) ||
    Number(station.diesel) !== toNumber(req.body.diesel);
  Object.assign(station, stationFields(req.body), { updated: new Date().toISOString() });
  if (pricesChanged) {
    delete station.priceSource;
    delete station.aiPriceUpdatedAt;
    delete station.aiPriceChange;
    forecastCache = null;
  }
  save(data);
  res.json(station);
});

app.post('/api/stations', auth, (req, res) => {
  if (!validStation(req.body)) {
    return res.status(400).json({
      error: `Fill in station name (max ${MAX_NAME}), area (max ${MAX_AREA}), Cebu coordinates and prices between 1 and ${MAX_PRICE}`
    });
  }
  const data = load();
  const station = { id: nextId(data), ...stationFields(req.body), updated: new Date().toISOString() };
  data.push(station);
  save(data);
  forecastCache = null;
  res.json(station);
});

app.delete('/api/stations/:id', auth, (req, res) => {
  const data = load();
  const id = Number(req.params.id);
  const index = data.findIndex(item => Number(item.id) === id);
  if (index === -1) return res.status(404).json({ error: 'Station not found' });
  data.splice(index, 1);
  save(data);
  forecastCache = null;
  res.json({ ok: true });
});

app.post('/api/vehicles', auth, (req, res) => {
  if (!validVehicle(req.body)) {
    return res.status(400).json({ error: `Fill in vehicle name, category, fuel and km/L (0.1 to 100)` });
  }
  const data = loadVehicles();
  const vehicle = { id: nextId(data), ...vehicleFields(req.body) };
  data.push(vehicle);
  saveVehicles(data);
  res.json(vehicle);
});

app.put('/api/vehicles/:id', auth, (req, res) => {
  const data = loadVehicles();
  const id = Number(req.params.id);
  const vehicle = data.find(item => Number(item.id) === id);
  if (!vehicle) return res.status(404).json({ error: 'Vehicle type not found' });
  if (!validVehicle(req.body)) {
    return res.status(400).json({ error: `Fill in vehicle name, category, fuel and km/L (0.1 to 100)` });
  }
  Object.assign(vehicle, vehicleFields(req.body));
  saveVehicles(data);
  res.json(vehicle);
});

app.delete('/api/vehicles/:id', auth, (req, res) => {
  const data = loadVehicles();
  const id = Number(req.params.id);
  const remaining = data.filter(item => Number(item.id) !== id);
  if (remaining.length === data.length) return res.status(404).json({ error: 'Vehicle type not found' });
  saveVehicles(remaining);
  res.json({ ok: true });
});


// TomTom live traffic flow tile proxy.
// The API key stays on the Node.js server and is never sent to the browser.
app.get('/api/traffic/flow/:z/:x/:y.png', async (req, res) => {
  const { z, x, y } = req.params;
  const zoom = Number(z);
  const tileX = Number(x);
  const tileY = Number(y);

  if (
    !Number.isInteger(zoom) || zoom < 0 || zoom > 22 ||
    !Number.isInteger(tileX) || !Number.isInteger(tileY) ||
    tileX < 0 || tileY < 0 ||
    tileX >= 2 ** zoom || tileY >= 2 ** zoom
  ) {
    return res.status(400).json({ error: 'Invalid traffic tile coordinates.' });
  }

  const apiKey = process.env.TOMTOM_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: 'TomTom API key is not configured on the server.' });
  }

  try {
    const url = new URL(
      `https://api.tomtom.com/traffic/map/4/tile/flow/relative0/${zoom}/${tileX}/${tileY}.png`
    );
    url.searchParams.set('key', apiKey);

    const upstream = await fetch(url);
    if (!upstream.ok) {
      console.error('TomTom traffic request failed:', upstream.status);
      return res.status(502).json({
        error: 'TomTom could not provide this traffic tile. Check your API key and Traffic API access.'
      });
    }

    const image = Buffer.from(await upstream.arrayBuffer());
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'public, max-age=60');
    return res.send(image);
  } catch (error) {
    console.error('TomTom traffic error:', error.message);
    return res.status(502).json({ error: 'Unable to contact TomTom traffic service.' });
  }
});

app.post('/api/traffic/routes', async (req, res) => {
  const points = req.body && req.body.points;
  if (
    !Array.isArray(points) || points.length < 2 || points.length > 3 ||
    points.some(point => !Array.isArray(point) || point.length !== 2 ||
      !validLocation(point[0], point[1]))
  ) {
    return res.status(400).json({ error: 'Provide two or three valid Cebu route points.' });
  }

  const apiKey = process.env.TOMTOM_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: 'TomTom API key is not configured on the server.' });
  }

  const locations = points.map(([lat, lng]) => `${lat},${lng}`).join(':');
  const url = new URL(`https://api.tomtom.com/routing/1/calculateRoute/${locations}/json`);
  url.searchParams.set('key', apiKey);
  url.searchParams.set('traffic', 'true');
  url.searchParams.set('routeType', 'fastest');
  url.searchParams.set('maxAlternatives', '2');
  url.searchParams.set('computeTravelTimeFor', 'all');
  url.searchParams.set('departAt', 'now');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const upstream = await fetch(url, {signal: controller.signal});
    if (!upstream.ok) {
      console.error('TomTom routing request failed:', upstream.status);
      if (upstream.status === 401 || upstream.status === 403) {
        return res.status(502).json({
          error: 'TomTom rejected the request. Check that Routing API access is enabled for this key.'
        });
      }
      if (upstream.status === 429) {
        return res.status(502).json({ error: 'TomTom routing quota exceeded. Try again later.' });
      }
      return res.status(502).json({
        error: `TomTom could not calculate a live-traffic route (HTTP ${upstream.status}).`
      });
    }

    const data = await upstream.json();
    const routes = (Array.isArray(data.routes) ? data.routes : []).map(route => {
      const summary = route.summary || {};
      const coordinates = [];
      for (const leg of Array.isArray(route.legs) ? route.legs : []) {
        for (const point of Array.isArray(leg.points) ? leg.points : []) {
          const longitude = Number(point.longitude);
          const latitude = Number(point.latitude);
          if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) continue;
          const previous = coordinates[coordinates.length - 1];
          if (!previous || previous[0] !== longitude || previous[1] !== latitude) {
            coordinates.push([longitude, latitude]);
          }
        }
      }
      const distanceMeters = Number(summary.lengthInMeters);
      const travelTimeSeconds = Number(summary.travelTimeInSeconds);
      const trafficDelaySeconds = Number(summary.trafficDelayInSeconds);
      if (
        coordinates.length < 2 ||
        !Number.isFinite(distanceMeters) ||
        !Number.isFinite(travelTimeSeconds)
      ) return null;
      return {
        geometry: {type: 'LineString', coordinates},
        distanceMeters,
        travelTimeSeconds,
        trafficDelaySeconds: Number.isFinite(trafficDelaySeconds) ? trafficDelaySeconds : null
      };
    }).filter(Boolean).sort((a, b) => a.travelTimeSeconds - b.travelTimeSeconds);

    if (!routes.length) {
      console.error('TomTom routing response contained no usable routes.');
      return res.status(502).json({ error: 'TomTom returned no usable route geometry.' });
    }
    return res.json({routes});
  } catch (error) {
    if (error.name === 'AbortError') {
      return res.status(504).json({ error: 'TomTom route request timed out. Try again.' });
    }
    console.error('TomTom routing error:', error.message);
    return res.status(502).json({ error: 'Unable to contact TomTom routing service.' });
  } finally {
    clearTimeout(timeout);
  }
});

app.post('/api/traffic/segments', async (req, res) => {
  const points = req.body && req.body.points;
  if (
    !Array.isArray(points) || points.length < 1 || points.length > 6 ||
    points.some(point => !Array.isArray(point) || point.length !== 2 ||
      !validLocation(point[0], point[1]))
  ) {
    return res.status(400).json({ error: 'Provide one to six valid Cebu traffic sample points.' });
  }

  const apiKey = process.env.TOMTOM_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: 'TomTom API key is not configured on the server.' });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const segments = await Promise.all(points.map(async ([lat, lng]) => {
      const url = new URL('https://api.tomtom.com/traffic/services/4/flowSegmentData/relative0/12/json');
      url.searchParams.set('key', apiKey);
      url.searchParams.set('point', `${lat},${lng}`);
      url.searchParams.set('unit', 'kmph');
      const upstream = await fetch(url, {signal: controller.signal});
      if (!upstream.ok) {
        const error = new Error('TomTom traffic segment request failed.');
        error.upstreamStatus = upstream.status;
        throw error;
      }

      const data = await upstream.json();
      const flow = data.flowSegmentData;
      const rawCoordinates = flow && flow.coordinates && flow.coordinates.coordinate;
      const coordinates = (Array.isArray(rawCoordinates) ? rawCoordinates : [])
        .map(point => [Number(point.longitude), Number(point.latitude)])
        .filter(([longitude, latitude]) => Number.isFinite(longitude) && Number.isFinite(latitude));
      const currentSpeed = Number(flow && flow.currentSpeed);
      const freeFlowSpeed = Number(flow && flow.freeFlowSpeed);
      if (coordinates.length < 2 || !Number.isFinite(currentSpeed) || !Number.isFinite(freeFlowSpeed)) {
        throw new Error('TomTom returned incomplete traffic segment data.');
      }
      const confidence = Number(flow.confidence);
      return {
        geometry: {type: 'LineString', coordinates},
        currentSpeed,
        freeFlowSpeed,
        confidence: Number.isFinite(confidence) ? confidence : null,
        roadClosure: flow.roadClosure === true
      };
    }));
    return res.json({segments});
  } catch (error) {
    controller.abort();
    if (error.name === 'AbortError') {
      return res.status(504).json({ error: 'TomTom traffic segment request timed out. Try again.' });
    }
    if (error.upstreamStatus === 401 || error.upstreamStatus === 403) {
      console.error('TomTom traffic segment request failed:', error.upstreamStatus);
      return res.status(502).json({
        error: 'TomTom rejected the traffic segment request. Check Traffic Flow API access.'
      });
    }
    if (error.upstreamStatus === 429) {
      console.error('TomTom traffic segment request failed:', error.upstreamStatus);
      return res.status(502).json({ error: 'TomTom traffic quota exceeded. Try again later.' });
    }
    console.error('TomTom traffic segment error:', error.message);
    return res.status(502).json({ error: 'Unable to load TomTom traffic segments.' });
  } finally {
    clearTimeout(timeout);
  }
});

app.use('/api', (req, res) => res.status(404).json({ error: 'API route not found' }));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body is too large' });
  }
  console.error(err);
  const status = err.status || 500;
  res.status(status).json({ error: IS_PRODUCTION ? 'Server error' : (err.message || 'Server error') });
});

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`Open http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  (admin: /admin.html)`);
    if (DEFAULT_PASSWORD) {
      console.warn('WARNING: using the default admin password. Set ADMIN_PASSWORD before exposing this app.');
    }
  });
}

module.exports = app;
