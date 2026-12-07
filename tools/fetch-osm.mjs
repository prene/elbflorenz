// Fetches the raw OpenStreetMap data for the playable Dresden area from the
// Overpass API and stores one JSON file per layer in data/raw/.
// Run: NODE_USE_ENV_PROXY=1 node tools/fetch-osm.mjs [layer ...]
// Data © OpenStreetMap contributors, ODbL 1.0.
import { writeFile, mkdir, access } from 'node:fs/promises';
import { BBOX } from './bbox.mjs';

const ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const B = `${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east}`;

export const LAYERS = {
  buildings: `[out:json][timeout:300];(way["building"](${B});relation["building"](${B}););out geom(${B});`,
  parts: `[out:json][timeout:300];(way["building:part"](${B});relation["building:part"](${B}););out geom(${B});`,
  highways: `[out:json][timeout:300];way["highway"](${B});out geom(${B});`,
  railways: `[out:json][timeout:300];way["railway"~"^(tram|rail|light_rail|narrow_gauge|funicular)$"](${B});out geom(${B});`,
  water: `[out:json][timeout:300];(way["natural"="water"](${B});relation["natural"="water"](${B});way["waterway"~"^(riverbank|dock|river|canal|stream)$"](${B});relation["waterway"="riverbank"](${B}););out geom(${B});`,
  areas: `[out:json][timeout:300];(way["landuse"](${B});relation["landuse"](${B});way["leisure"](${B});relation["leisure"](${B});way["natural"~"^(wood|scrub|grassland|heath|sand|beach|bare_rock)$"](${B});relation["natural"~"^(wood|scrub|grassland)$"](${B});way["amenity"~"^(parking|school|university|college|hospital|grave_yard|kindergarten|marketplace)$"](${B});way["highway"~"^(pedestrian|footway|service|living_street)$"]["area"="yes"](${B});relation["highway"="pedestrian"](${B});way["place"="square"](${B});way["man_made"~"^(bridge|pier)$"](${B});relation["man_made"="bridge"](${B});way["area:highway"](${B}););out geom(${B});`,
  trees: `[out:json][timeout:300];(node["natural"="tree"](${B});way["natural"="tree_row"](${B}););out geom(${B});`,
  pois: `[out:json][timeout:300];(node["amenity"~"^(police|hospital|fire_station|fuel|place_of_worship|theatre|bank|cafe|restaurant|bar|pub|biergarten|nightclub|cinema|townhall|marketplace|car_wash|post_office|pharmacy|fast_food|ice_cream|parking)$"](${B});way["amenity"~"^(police|hospital|fire_station|fuel|place_of_worship|theatre|townhall|cinema|car_wash|parking)$"](${B});node["tourism"](${B});way["tourism"](${B});relation["tourism"](${B});node["historic"](${B});way["historic"](${B});node["place"](${B});node["shop"~"^(car_repair|car|supermarket|mall|department_store)$"](${B});way["shop"~"^(car_repair|mall|department_store)$"](${B});way["building"]["name"](${B});relation["building"]["name"](${B}););out center tags;`,
  districts: `[out:json][timeout:300];relation["boundary"="administrative"]["admin_level"~"^(9|10)$"](${B});out geom(${B});`,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function query(q) {
  let attempt = 0;
  for (;;) {
    const ep = ENDPOINTS[attempt % ENDPOINTS.length];
    try {
      const res = await fetch(ep, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'elbflorenz-map-builder/1.0' },
        body: 'data=' + encodeURIComponent(q),
        signal: AbortSignal.timeout(330_000),
      });
      const text = await res.text();
      if (!res.ok || !text.trimStart().startsWith('{')) throw new Error(`HTTP ${res.status}: ${text.slice(0, 120).replace(/\s+/g, ' ')}`);
      const json = JSON.parse(text);
      if (json.remark && /error|timed out/i.test(json.remark)) throw new Error('remark: ' + json.remark);
      return json;
    } catch (err) {
      attempt++;
      if (attempt > 12) throw err;
      const wait = Math.min(60_000, 4_000 * attempt);
      console.warn(`  ${ep.split('/')[2]} failed (${err.message}); retry ${attempt} in ${wait / 1000}s`);
      await sleep(wait);
    }
  }
}

const wanted = process.argv.slice(2);
const force = wanted.includes('--force');
const names = wanted.filter((w) => !w.startsWith('--'));
await mkdir('data/raw', { recursive: true });
for (const [name, q] of Object.entries(LAYERS)) {
  if (names.length && !names.includes(name)) continue;
  const file = `data/raw/${name}.json`;
  if (!force) {
    try { await access(file); console.log(`skip ${name} (exists)`); continue; } catch {}
  }
  console.log(`fetching ${name} ...`);
  const t = Date.now();
  const json = await query(q);
  await writeFile(file, JSON.stringify(json));
  console.log(`  ${name}: ${json.elements.length} elements in ${((Date.now() - t) / 1000).toFixed(1)}s`);
  await sleep(3000);
}
console.log('done');
