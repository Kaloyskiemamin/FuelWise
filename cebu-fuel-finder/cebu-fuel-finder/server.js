const express = require('express'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const app = express();
const FILE = path.join(__dirname, 'data', 'stations.json');
const PASS = process.env.ADMIN_PASSWORD || 'admin123';   // change this!
const tokens = new Set();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const load = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
const save = d => fs.writeFileSync(FILE, JSON.stringify(d, null, 2));
const auth = (req, res, next) =>
  tokens.has(req.headers['x-token']) ? next() : res.status(401).json({ error: 'Please log in again' });
const validPrices = b => +b.gas > 0 && +b.diesel > 0;

app.get('/api/stations', (req, res) => res.json(load()));

app.post('/api/login', (req, res) => {
  if (req.body.password !== PASS) return res.status(401).json({ error: 'Wrong password' });
  const t = crypto.randomBytes(16).toString('hex');
  tokens.add(t);
  res.json({ token: t });
});

app.put('/api/stations/:id', auth, (req, res) => {
  const d = load(), s = d.find(x => x.id == req.params.id);
  if (!s) return res.status(404).json({ error: 'Station not found' });
  if (!validPrices(req.body)) return res.status(400).json({ error: 'Invalid price' });
  s.gas = +req.body.gas; s.diesel = +req.body.diesel; s.updated = new Date().toISOString();
  save(d); res.json(s);
});

app.post('/api/stations', auth, (req, res) => {
  const b = req.body, d = load();
  if (!b.name || isNaN(+b.lat) || isNaN(+b.lng) || !validPrices(b))
    return res.status(400).json({ error: 'Fill in name, lat, lng and prices' });
  const s = { id: Math.max(0, ...d.map(x => x.id)) + 1, name: b.name, area: b.area || '',
    lat: +b.lat, lng: +b.lng, gas: +b.gas, diesel: +b.diesel, updated: new Date().toISOString() };
  d.push(s); save(d); res.json(s);
});

app.delete('/api/stations/:id', auth, (req, res) => {
  save(load().filter(x => x.id != req.params.id)); res.json({ ok: true });
});

app.listen(3000, () => console.log('Open http://localhost:3000  (admin: /admin.html)'));
