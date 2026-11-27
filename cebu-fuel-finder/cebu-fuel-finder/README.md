# Cebu Fuel Finder

## Run it
1. Install Node.js (nodejs.org, LTS version).
2. In this folder, open a terminal and run:
   npm install
   npm start
3. Open http://localhost:3000   (admin page: http://localhost:3000/admin.html)

Admin password: admin123 (change it: set ADMIN_PASSWORD before npm start).
You need internet for the map tiles (OpenStreetMap) and road routing (OSRM).
Prices live in data/stations.json, and the admin page edits that file.

## Files
- server.js          Express back end + admin login + price editing API
- data/stations.json Stations and prices (sample data, update with real prices)
- public/index.html  User page: map, location, ranking, route
- public/admin.html  Admin page
- public/style.css   Shared styles
