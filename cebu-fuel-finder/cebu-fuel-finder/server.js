const express = require('express'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const app = express();
const FILE = path.join(__dirname, 'data', 'stations.json');
const VEHICLES_FILE = path.join(__dirname, 'data', 'vehicles.json');
const PASS = process.env.ADMIN_PASSWORD || 'admin123';   // change this!
const tokens = new Set();
const CEBU = { minLat: 9.4, maxLat: 11.4, minLng: 123.2, maxLng: 124.2 };

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const load = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
const save = d => fs.writeFileSync(FILE, JSON.stringify(d, null, 2));
const loadVehicles = () => JSON.parse(fs.readFileSync(VEHICLES_FILE, 'utf8'));
const saveVehicles = d => fs.writeFileSync(VEHICLES_FILE, JSON.stringify(d, null, 2));
const auth = (req, res, next) =>
  tokens.has(req.headers['x-token']) ? next() : res.status(401).json({ error: 'Please log in again' });
const validPrices = b => +b.gas > 0 && +b.diesel > 0;
const validLocation = (lat, lng) => Number.isFinite(+lat) && Number.isFinite(+lng) &&
  +lat >= CEBU.minLat && +lat <= CEBU.maxLat && +lng >= CEBU.minLng && +lng <= CEBU.maxLng;
const validVehicle = b => typeof b.name === 'string' && b.name.trim() &&
  typeof b.category === 'string' && b.category.trim() && ['gas', 'diesel'].includes(b.fuel) &&
  Number.isFinite(+b.kmL) && +b.kmL > 0 && +b.kmL <= 100;
const vehicleFields = b => ({ name: String(b.name).trim(), category: String(b.category).trim(),
  fuel: b.fuel, kmL: +b.kmL });

app.get('/api/stations', (req, res) => res.json(load()));
app.get('/api/vehicles', (req, res) => res.json(loadVehicles()));

app.post('/api/login', (req, res) => {
  if (req.body.password !== PASS) return res.status(401).json({ error: 'Wrong password' });
  const t = crypto.randomBytes(16).toString('hex');
  tokens.add(t);
  res.json({ token: t });
});

app.put('/api/stations/:id', auth, (req, res) => {
  const d = load(), s = d.find(x => x.id == req.params.id);
  if (!s) return res.status(404).json({ error: 'Station not found' });
  const b = req.body;
  if (typeof b.name !== 'string' || !b.name.trim() || typeof b.area !== 'string' ||
      !b.area.trim() || !validLocation(b.lat, b.lng) || !validPrices(b))
    return res.status(400).json({ error: 'Fill in station name, area, Cebu coordinates and valid prices' });
  s.name = String(b.name).trim(); s.brand = String(b.brand || '').trim();
  s.area = String(b.area).trim(); s.lat = +b.lat; s.lng = +b.lng;
  s.gas = +b.gas; s.diesel = +b.diesel; s.updated = new Date().toISOString();
  save(d); res.json(s);
});

app.post('/api/stations', auth, (req, res) => {
  const b = req.body, d = load();
  if (typeof b.name !== 'string' || !b.name.trim() || typeof b.area !== 'string' ||
      !b.area.trim() || !validLocation(b.lat, b.lng) || !validPrices(b))
    return res.status(400).json({ error: 'Fill in station name, area, Cebu coordinates and valid prices' });
  const s = { id: Math.max(0, ...d.map(x => x.id)) + 1, name: String(b.name).trim(),
    brand: String(b.brand || '').trim(), area: String(b.area).trim(),
    lat: +b.lat, lng: +b.lng, gas: +b.gas, diesel: +b.diesel, updated: new Date().toISOString() };
  d.push(s); save(d); res.json(s);
});

app.delete('/api/stations/:id', auth, (req, res) => {
  save(load().filter(x => x.id != req.params.id)); res.json({ ok: true });
});

app.post('/api/vehicles', auth, (req, res) => {
  const b = req.body, d = loadVehicles();
  if (!validVehicle(b)) return res.status(400).json({ error: 'Fill in vehicle name, category, fuel and km/L (up to 100)' });
  const vehicle = { id: Math.max(0, ...d.map(x => x.id)) + 1, ...vehicleFields(b) };
  d.push(vehicle); saveVehicles(d); res.json(vehicle);
});

app.put('/api/vehicles/:id', auth, (req, res) => {
  const d = loadVehicles(), vehicle = d.find(x => x.id == req.params.id);
  if (!vehicle) return res.status(404).json({ error: 'Vehicle type not found' });
  if (!validVehicle(req.body)) return res.status(400).json({ error: 'Fill in vehicle name, category, fuel and km/L (up to 100)' });
  Object.assign(vehicle, vehicleFields(req.body)); saveVehicles(d); res.json(vehicle);
});

app.delete('/api/vehicles/:id', auth, (req, res) => {
  const d = loadVehicles(), remaining = d.filter(x => x.id != req.params.id);
  if (remaining.length === d.length) return res.status(404).json({ error: 'Vehicle type not found' });
  saveVehicles(remaining); res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Open http://localhost:${PORT}  (admin: /admin.html)`));
