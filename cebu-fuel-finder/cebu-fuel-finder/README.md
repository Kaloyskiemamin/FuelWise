# Cebu Fuel Finder

## Run it
1. Install Node.js (nodejs.org, LTS version).
2. In this folder, open a terminal and run:
   npm install
   npm start
3. Open http://localhost:3000   (admin page: http://localhost:3000/admin.html)

Admin password: admin123 (change it: set ADMIN_PASSWORD before npm start).
You need internet for the map tiles (OpenStreetMap) and road routing (OSRM).
For live traffic tiles and traffic-aware route alternatives, create a `.env`
file beside `server.js`, set `TOMTOM_API_KEY` to your TomTom key, and ensure the
key has Traffic Flow and Routing API access. Restart the server after changing
the key. Keep `.env` private.
For the fuel-price chatbot and forecast, also set `GEMINI_API_KEY` and
`EIA_API_KEY` in that private `.env` file. FuelWise uses
Google Gemini (`gemini-3.5-flash-lite` by default) with the free-tier quota;
Frankfurter supplies USD/PHP rates without a key. Review Google's current
[pricing and data-use terms](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite)
before using it, and do not send private information to the chatbot.

The chatbot only discusses whether gasoline and diesel may rise, fall or stay
stable next week. Forecasts are read-only and never change saved station prices.
They are estimates, not verified pump prices or official announcements.
Station details and prices live in data/stations.json. The seed gasoline and
diesel prices use Philippine national averages reported for 23-Nov-2026
(PHP 63.50/L and PHP 86.80/L, respectively), sourced by
[GlobalPetrolPrices gasoline](https://www.globalpetrolprices.com/Philippines/gasoline_prices/)
and [diesel](https://www.globalpetrolprices.com/Philippines/diesel_prices/)
pages from the Department of Energy. These are national estimates, not verified
Cebu outlet prices or live pump quotes; replace them with station-specific
prices when verified. The Cebu City and Lapu-Lapu locations added from
OpenStreetMap include their OSM IDs in the data; this curated list is not
exhaustive and map data may be out of date. OpenStreetMap contributors' data is
available under the Open Database License (ODbL).
The map uses TomTom live traffic tiles. With Routing API access, selecting a
station requests up to three traffic-aware routes through that stop and shows
TomTom's estimated travel time and traffic delay. If Routing API access is not
enabled, road-route alternatives are shown with the live traffic tiles and the
app labels their ETAs as road estimates. Fuel estimates use route distance and
the selected vehicle's listed efficiency; congestion is not used to invent
extra fuel consumption.
The selected route also requests TomTom Flow Segment Data at up to six points
along the road and draws those segments in green, amber, or red according to
current speed versus free-flow speed. This requires Traffic Flow API access;
if unavailable, the map's traffic tiles remain visible and the route panel
reports that route-specific segment details could not be loaded.
Along-route searches also show a separate direct origin-to-destination route,
without a fuel stop, with its own live traffic segments and a separate map
style. Direct-route times are labeled as road estimates unless TomTom Routing
API access is enabled.
Station marker colors compare estimated total costs with the lowest result shown:
green is within 5%, amber is 5–15% above it, and red is over 15% above it.
Vehicle choices and their fuel economy live in data/vehicles.json; both are
editable from the admin page.
The map and station coordinates are restricted to the Cebu area. Nearby search
defaults to the closest station; along-route search defaults to the smallest
route detour. Users can instead sort by estimated total fuel cost or pump price,
filter results by station brand, and open directions to a selected stop in
Google Maps. Price and cost estimates are clearly identified as references
because the included prices are national averages, not live station quotes.

## Files
- server.js          Express back end + admin login + price editing API
- data/stations.json Stations and prices (sample data, update with real prices)
- data/price-update-settings.json Admin's AI auto-update toggle and last-run status (created when saved)
- public/index.html  User page: map, location, ranking, route
- public/admin.html  Admin page
- public/style.css   Shared styles
