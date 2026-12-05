const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

process.env.ADMIN_PASSWORD = 'fuelwise-test-password';
const app = require('../server');

test('admin APIs validate data and support station and vehicle edits', async t => {
  const dataDirectory = path.join(__dirname, '..', 'data');
  const stationsFile = path.join(dataDirectory, 'stations.json');
  const vehiclesFile = path.join(dataDirectory, 'vehicles.json');
  const originalStations = fs.readFileSync(stationsFile);
  const originalVehicles = fs.readFileSync(vehiclesFile);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => {
    fs.writeFileSync(stationsFile, originalStations);
    fs.writeFileSync(vehiclesFile, originalVehicles);
  });
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });

  const base = `http://127.0.0.1:${server.address().port}`;
  const pageResponse = await fetch(base + '/');
  assert.equal(pageResponse.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  const request = (path, method, body, token) => fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? {'x-token': token} : {})
    },
    body: JSON.stringify(body)
  });

  const login = await request('/api/login', 'POST', {password: 'fuelwise-test-password'});
  assert.equal(login.status, 200);
  const {token} = await login.json();

  const stationBody = {
    name: 'FuelWise Validation Probe',
    brand: 'FuelWise Test',
    area: 'Cebu City',
    lat: 10.4,
    lng: 124.1,
    gas: 63.5,
    diesel: 86.8
  };
  const invalidStation = await request('/api/stations', 'POST', {...stationBody, gas: 0.99}, token);
  assert.equal(invalidStation.status, 400);
  const createdStation = await request('/api/stations', 'POST', stationBody, token);
  assert.equal(createdStation.status, 200);
  const station = await createdStation.json();

  const updatedStation = await request(`/api/stations/${station.id}`, 'PUT', {
    ...stationBody,
    name: 'FuelWise Updated Probe',
    gas: 64
  }, token);
  assert.equal(updatedStation.status, 200);
  assert.equal((await updatedStation.json()).gas, 64);
  const deletedStation = await request(`/api/stations/${station.id}`, 'DELETE', undefined, token);
  assert.equal(deletedStation.status, 200);

  const invalidVehicle = await request('/api/vehicles', 'POST', {
    name: 'Validation Probe',
    category: 'Test',
    fuel: 'gas',
    kmL: 0.09
  }, token);
  assert.equal(invalidVehicle.status, 400);
  const createdVehicle = await request('/api/vehicles', 'POST', {
    name: 'Validation Probe',
    category: 'Test',
    fuel: 'gas',
    kmL: 0.1
  }, token);
  assert.equal(createdVehicle.status, 200);
  const vehicle = await createdVehicle.json();
  const updatedVehicle = await request(`/api/vehicles/${vehicle.id}`, 'PUT', {
    name: 'Updated Validation Probe',
    category: 'Test',
    fuel: 'gas',
    kmL: 0.2
  }, token);
  assert.equal(updatedVehicle.status, 200);
  assert.equal((await updatedVehicle.json()).kmL, 0.2);
  const deletedVehicle = await request(`/api/vehicles/${vehicle.id}`, 'DELETE', undefined, token);
  assert.equal(deletedVehicle.status, 200);
});

test('fuel outlook and chatbot forecast prices without changing saved station prices', async t => {
  const dataDirectory = path.join(__dirname, '..', 'data');
  const stationsFile = path.join(dataDirectory, 'stations.json');
  const originalStations = fs.readFileSync(stationsFile);
  const originalStationData = JSON.parse(originalStations.toString());
  const originalFetch = global.fetch;
  const originalGeminiKey = process.env.GEMINI_API_KEY;
  const originalEiaKey = process.env.EIA_API_KEY;
  const originalModel = process.env.GEMINI_MODEL;
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.EIA_API_KEY = 'test-eia-key';
  delete process.env.GEMINI_MODEL;
  let forecastCalls = 0;
  let chatCalls = 0;
  const dates = Array.from({length: 12}, (_, index) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() - (11 - index));
    return date.toISOString().slice(0, 10);
  });
  global.fetch = async (input, options) => {
    const url = new URL(input);
    if (url.hostname === 'api.eia.gov') {
      return new Response(JSON.stringify({
        response: {data: dates.map((period, index) => ({period, value: index < 6 ? 70 : 72}))}
      }), {status: 200, headers: {'Content-Type': 'application/json'}});
    }
    if (url.hostname === 'api.frankfurter.dev') {
      return new Response(JSON.stringify(dates.map((date, index) => ({
        date,
        rate: index < 6 ? 58 : 59
      }))), {status: 200, headers: {'Content-Type': 'application/json'}});
    }
    if (url.hostname === 'generativelanguage.googleapis.com') {
      assert.equal(url.pathname, '/v1beta/models/gemini-3.5-flash-lite:generateContent');
      assert.equal(options.headers['x-goog-api-key'], 'test-gemini-key');
      const requestBody = JSON.parse(options.body);
      assert.equal(requestBody.toolConfig.functionCallingConfig.mode, 'ANY');
      const functionName = requestBody.tools[0].functionDeclarations[0].name;
      if (functionName === 'forecast_next_week_fuel_prices') {
        forecastCalls++;
        return new Response(JSON.stringify({
          candidates: [{
            content: {
              parts: [{
                functionCall: {
                  name: functionName,
                  args: {
                    summary: 'Gasoline may rise and diesel may fall next week.',
                    gasoline: {direction: 'up', changePerLiter: 0.5, confidence: 'low', reason: 'Brent and the peso moved upward.'},
                    diesel: {direction: 'down', changePerLiter: -0.25, confidence: 'low', reason: 'Estimate based on the market inputs.'}
                  }
                }
              }]
            }
          }]
        }), {status: 200, headers: {'Content-Type': 'application/json'}});
      }
      assert.equal(functionName, 'answer_fuel_price_question');
      chatCalls++;
      assert.match(requestBody.systemInstruction.parts[0].text, /Your only topic is whether Cebu gasoline or diesel/);
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              functionCall: {
                name: functionName,
                args: {reply: 'Gasoline may rise slightly next week, but the AI estimate is uncertain.'}
              }
            }]
          }
        }]
      }), {status: 200, headers: {'Content-Type': 'application/json'}});
    }
    return originalFetch(input, options);
  };
  t.after(() => {
    fs.writeFileSync(stationsFile, originalStations);
    global.fetch = originalFetch;
    if (originalGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGeminiKey;
    if (originalEiaKey === undefined) delete process.env.EIA_API_KEY;
    else process.env.EIA_API_KEY = originalEiaKey;
    if (originalModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = originalModel;
  });

  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (url, method = 'GET', body, token) => fetch(base + url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? {'x-token': token} : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  const removedAutomationEndpoint = await request('/api/admin/auto-price-update');
  assert.equal(removedAutomationEndpoint.status, 404);
  const stationsBeforeForecast = await (await request('/api/stations')).json();
  assert.deepEqual(stationsBeforeForecast, originalStationData);
  assert.equal(forecastCalls, 0);

  const outlook = await (await request('/api/fuel-price-outlook')).json();
  assert.equal(outlook.forecast.gasoline.direction, 'up');
  assert.equal(Object.hasOwn(outlook, 'autoUpdateEnabled'), false);
  assert.equal(forecastCalls, 1);
  const chat = await request('/api/assistant/fuel-prices', 'POST', {
    message: 'Will gasoline rise next week?',
    history: []
  });
  assert.equal(chat.status, 200);
  assert.match((await chat.json()).reply, /Gasoline may rise/);
  assert.equal(chatCalls, 1);
  const stationsAfterChat = await (await request('/api/stations')).json();
  assert.deepEqual(stationsAfterChat, originalStationData);
});

test('TomTom route API validates points and returns traffic-aware route alternatives', async t => {
  const originalFetch = global.fetch;
  const originalKey = process.env.TOMTOM_API_KEY;
  process.env.TOMTOM_API_KEY = 'test-route-key';
  let upstreamCalls = 0;
  let upstreamStatus = 200;
  global.fetch = async (input, options) => {
    const url = new URL(input);
    if (url.hostname !== 'api.tomtom.com') return originalFetch(input, options);
    upstreamCalls++;
    assert.match(url.pathname, /\/routing\/1\/calculateRoute\/10\.3,123\.8:10\.4,123\.9\/json$/);
    assert.equal(url.searchParams.get('key'), 'test-route-key');
    assert.equal(url.searchParams.get('traffic'), 'true');
    assert.equal(url.searchParams.get('routeType'), 'fastest');
    assert.equal(url.searchParams.get('maxAlternatives'), '2');
    assert.equal(url.searchParams.get('computeTravelTimeFor'), 'all');
    if (upstreamStatus !== 200) {
      return new Response('Access denied', {status: upstreamStatus});
    }
    return new Response(JSON.stringify({
      routes: [
        {
          summary: {lengthInMeters: 20000, travelTimeInSeconds: 1800, trafficDelayInSeconds: 300},
          legs: [{points: [{latitude: 10.3, longitude: 123.8}, {latitude: 10.4, longitude: 123.9}]}]
        },
        {
          summary: {lengthInMeters: 21000, travelTimeInSeconds: 2100, trafficDelayInSeconds: 420},
          legs: [{points: [{latitude: 10.3, longitude: 123.8}, {latitude: 10.35, longitude: 123.85}]}]
        }
      ]
    }), {status: 200, headers: {'Content-Type': 'application/json'}});
  };
  t.after(() => {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.TOMTOM_API_KEY;
    else process.env.TOMTOM_API_KEY = originalKey;
  });

  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });

  const base = `http://127.0.0.1:${server.address().port}`;
  const call = points => originalFetch(base + '/api/traffic/routes', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({points})
  });

  const invalid = await call([[0, 0], [10.4, 123.9]]);
  assert.equal(invalid.status, 400);
  assert.equal(upstreamCalls, 0);

  const response = await call([[10.3, 123.8], [10.4, 123.9]]);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.routes.length, 2);
  assert.equal(result.routes[0].travelTimeSeconds, 1800);
  assert.equal(result.routes[0].trafficDelaySeconds, 300);
  assert.deepEqual(result.routes[0].geometry.coordinates, [[123.8, 10.3], [123.9, 10.4]]);
  assert.equal(upstreamCalls, 1);

  upstreamStatus = 403;
  const denied = await call([[10.3, 123.8], [10.4, 123.9]]);
  assert.equal(denied.status, 502);
  assert.match((await denied.json()).error, /Routing API access/);
  assert.equal(upstreamCalls, 2);

  delete process.env.TOMTOM_API_KEY;
  const missingKey = await call([[10.3, 123.8], [10.4, 123.9]]);
  assert.equal(missingKey.status, 503);
  assert.equal(upstreamCalls, 2);
});

test('TomTom traffic segment API validates points and normalizes live flow data', async t => {
  const originalFetch = global.fetch;
  const originalKey = process.env.TOMTOM_API_KEY;
  process.env.TOMTOM_API_KEY = 'test-traffic-key';
  let upstreamCalls = 0;
  let upstreamStatus = 200;
  global.fetch = async (input, options) => {
    const url = new URL(input);
    if (url.hostname !== 'api.tomtom.com') return originalFetch(input, options);
    upstreamCalls++;
    assert.match(url.pathname, /\/traffic\/services\/4\/flowSegmentData\/relative0\/12\/json$/);
    assert.equal(url.searchParams.get('key'), 'test-traffic-key');
    assert.equal(url.searchParams.get('unit'), 'kmph');
    assert.match(url.searchParams.get('point'), /^10\.\d+,123\.\d+$/);
    if (upstreamStatus !== 200) return new Response('Access denied', {status: upstreamStatus});
    return new Response(JSON.stringify({
      flowSegmentData: {
        coordinates: {coordinate: [
          {latitude: 10.31, longitude: 123.88},
          {latitude: 10.32, longitude: 123.89}
        ]},
        currentSpeed: 18,
        freeFlowSpeed: 40,
        confidence: 0.9,
        roadClosure: false
      }
    }), {status: 200, headers: {'Content-Type': 'application/json'}});
  };
  t.after(() => {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.TOMTOM_API_KEY;
    else process.env.TOMTOM_API_KEY = originalKey;
  });

  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });

  const base = `http://127.0.0.1:${server.address().port}`;
  const call = points => originalFetch(base + '/api/traffic/segments', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({points})
  });

  const invalid = await call([[0, 0]]);
  assert.equal(invalid.status, 400);
  assert.equal(upstreamCalls, 0);

  const response = await call([[10.31, 123.88], [10.32, 123.89]]);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.segments.length, 2);
  assert.deepEqual(result.segments[0].geometry.coordinates, [[123.88, 10.31], [123.89, 10.32]]);
  assert.equal(result.segments[0].currentSpeed, 18);
  assert.equal(result.segments[0].freeFlowSpeed, 40);
  assert.equal(result.segments[0].confidence, 0.9);
  assert.equal(result.segments[0].roadClosure, false);
  assert.equal(upstreamCalls, 2);

  upstreamStatus = 403;
  const denied = await call([[10.31, 123.88]]);
  assert.equal(denied.status, 502);
  assert.match((await denied.json()).error, /Traffic Flow API access/);
  assert.equal(upstreamCalls, 3);

  delete process.env.TOMTOM_API_KEY;
  const missingKey = await call([[10.31, 123.88]]);
  assert.equal(missingKey.status, 503);
  assert.equal(upstreamCalls, 3);
});
