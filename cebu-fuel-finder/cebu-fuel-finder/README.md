# Cebu Fuel Finder

## Run it
1. Install Node.js (nodejs.org, LTS version).
2. In this folder, open a terminal and run:
   npm install
   npm start
3. Open http://localhost:3000   (admin page: http://localhost:3000/admin.html)

Admin password: admin123 (change it: set ADMIN_PASSWORD before npm start).
You need internet for the map tiles (OpenStreetMap) and road routing (OSRM).
Station details and prices live in data/stations.json. Vehicle choices and their
fuel economy live in data/vehicles.json; both are editable from the admin page.
The map and station coordinates are restricted to the Cebu area. Users can
prioritize nearest stations, the lowest pump price, or best estimated total cost,
and filter results by station brand.

## Files
- server.js          Express back end + admin login + price editing API
- data/stations.json Stations and prices (sample data, update with real prices)
- public/index.html  User page: map, location, ranking, route
- public/admin.html  Admin page
- public/style.css   Shared styles
