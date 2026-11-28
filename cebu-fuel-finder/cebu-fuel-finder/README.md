# Cebu Fuel Finder

## Run it
1. Install Node.js (nodejs.org, LTS version).
2. In this folder, open a terminal and run:
   npm install
   npm start
3. Open http://localhost:3000   (admin page: http://localhost:3000/admin.html)

Admin password: admin123 (change it: set ADMIN_PASSWORD before npm start).
You need internet for the map tiles (OpenStreetMap) and road routing (OSRM).
Station details and prices live in data/stations.json. Seed prices are demo
estimates, not current pump prices. The Cebu City and Lapu-Lapu locations added
from OpenStreetMap include their OSM IDs in the data; this curated list is not
exhaustive and map data may be out of date. OpenStreetMap contributors' data is
available under the Open Database License (ODbL).
Traffic is a user-selected static demo scenario: light uses a 1.00 fuel-economy
factor, moderate 0.87, and heavy 0.77; estimated travel time is adjusted by the
inverse of that factor. These are illustrative Cebu-wide assumptions, not live
or route-specific traffic data. Route overlays use illustrative colored segments
generated from the selected scenario; they do not represent observed congestion.
Station marker colors compare estimated total costs with the lowest result shown:
green is within 5%, amber is 5–15% above it, and red is over 15% above it.
Vehicle choices and their fuel economy live in data/vehicles.json; both are
editable from the admin page.
The map and station coordinates are restricted to the Cebu area. Users can
prioritize nearest stations, the lowest pump price, or best estimated total cost,
and filter results by station brand.

## Files
- server.js          Express back end + admin login + price editing API
- data/stations.json Stations and prices (sample data, update with real prices)
- public/index.html  User page: map, location, ranking, route
- public/admin.html  Admin page
- public/style.css   Shared styles
