# Data sources

Everything the app displays that it did not capture itself comes from the
sources below. The page's About panel shows the same credits.

## Fetched while the app runs

| Source | Used for | When it is contacted | Terms |
| --- | --- | --- | --- |
| [CARTO](https://carto.com/attributions) basemaps (Dark Matter, Positron) | 2D map tiles, styles and fonts in every theme except Earth; fonts in Earth too | While the 2D map is open | CARTO attribution |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors | The map data inside the CARTO tiles | Through CARTO | ODbL |
| [Esri World Imagery](https://www.esri.com/) | Satellite tiles for the Earth theme's 2D map | While the 2D map is open in the Earth theme | Esri attribution (Esri, Maxar, Earthstar Geographics) |
| `ipapi.co`, then `api.ipify.org` | One lookup of your public IP to place the home airport | At startup and after each interface switch, unless `NETPORT_HOME_LAT` and `NETPORT_HOME_LNG` are set | Each provider's terms |

The browser requests the map tiles, so the tile hosts see your IP address and
the areas you view. The server makes the public-IP lookup. [What leaves the machine](security-design.md#what-leaves-the-machine) has the
full list of what the app sends, including reverse DNS lookups and traceroute.

## Shipped with the app

| Source | Used for | Terms |
| --- | --- | --- |
| [MaxMind GeoLite2](https://www.maxmind.com), through [geoip-lite](https://github.com/geoip-lite/node-geoip) | Country and city for each remote IP, looked up on your machine | GeoLite2 licence: this product includes GeoLite2 data created by MaxMind |
| NASA Visible Earth imagery, through [three-globe](https://github.com/vasturiano/three-globe) | Globe textures in `public/textures/`, including the city-lights globe | NASA imagery, public domain |
| [Natural Earth](https://www.naturalearthdata.com/) | Country shapes in `public/geo/countries-110m.geojson` | Public domain |
| Barlow Condensed | The board and wordmark font in `public/fonts/` | SIL Open Font Licence (`public/fonts/OFL.txt`) |

## Optional

Set `NETPORT_MMDB_CITY` and `NETPORT_MMDB_ASN` to your own MaxMind GeoLite2
City and ASN database files for city-level pins and network names. They are
read from disk and never downloaded by the app.
