const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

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
const MAX_PRICE = 500;
const MAX_NAME = 80;
const MAX_AREA = 80;
const MAX_BRAND = 60;
const tokens = new Map();          // token -> expiry timestamp
const loginAttempts = new Map();   // IP -> { count, resetAt }
const CEBU = { minLat: 9.4, maxLat: 11.4, minLng: 123.2, maxLng: 124.2 };

if (IS_PRODUCTION && DEFAULT_PASSWORD) {
  throw new Error('Set ADMIN_PASSWORD before starting in production.');
}

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer'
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

const isText = (value, max) =>
  typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
const toNumber = value => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return NaN;
};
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
  Number.isFinite(toNumber(body.kmL)) && toNumber(body.kmL) > 0 && toNumber(body.kmL) <= 100;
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
  Object.assign(station, stationFields(req.body), { updated: new Date().toISOString() });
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
  res.json(station);
});

app.delete('/api/stations/:id', auth, (req, res) => {
  const data = load();
  const id = Number(req.params.id);
  const index = data.findIndex(item => Number(item.id) === id);
  if (index === -1) return res.status(404).json({ error: 'Station not found' });
  data.splice(index, 1);
  save(data);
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
