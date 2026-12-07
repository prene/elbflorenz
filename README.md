# Elbflorenz

A top-down open-world crime caper in the spirit of the late-90s overhead driving games, set in a
faithful model of central **Dresden**. Every street, building footprint, tram line, park, tree and
the river Elbe comes from OpenStreetMap, so you can drive from the Hauptbahnhof up Prager Straße,
over the Augustusbrücke into the Neustadt and out to the Blaues Wunder exactly as you would in
real life.

It is an original game: its own characters, vehicles, story and UI (in German), no assets from
any existing game.

## In one minute

- **Play area:** 8.1 × 5.0 km (≈ 40 km²) from Friedrichstadt to Loschwitz, Neustadt to
  Südvorstadt: 17 224 buildings, 51 000 road and path segments, 40 000 trees, 900 street names.
- **Mechanics:** steal any car, traffic AI that follows lanes and one-way streets, pedestrians,
  6 weapons, a 5-level wanted system with witnesses, police pursuits (cars that route to you,
  officers that chase you on foot through the street network), arrests, wrecks, respray shops.
- **Story:** three contacts (Der Kurfürst in the Altstadt, Mandy in the Neustadt, Onkel Lutz in
  Johannstadt) with nine missions: deliveries, a taxi job, a hillside rally along the Elbhang,
  an ambush at the Semperoper and a money-truck heist before the Blaues Wunder.
- **Look:** a perspective 2.5D camera: buildings rise from their real footprints with heights
  from OSM `building:levels`/`height`, roofs coloured by type, landmarks such as the Frauenkirche
  dome built from their OSM `building:part`s.
- **Sound:** fully procedural WebAudio: engines, skids, sirens, gunfire and four car-radio
  stations (Elbwelle 101,3, Neustadt Techno, Dixieland Dresden, Klassik Elbflorenz).
- **Runs anywhere:** a static web page (TypeScript + Canvas 2D, no engine, no runtime
  dependencies). Keyboard + mouse, gamepad and touch (phones and tablets).

## Run it

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:5173. `npm run build` writes a static site to `dist/` (≈ 9 MB, almost all
of it the map) that any web server can host.

Useful URL flags: `?autostart` skips the title screen, `?lat=51.0519&lon=13.7416` starts at a
coordinate, `?lowres` renders at 1× pixel density on slow machines, `?debug` exposes routing
helpers on `window.__dbg`.

## Controls

| Action | Keyboard / mouse | Gamepad |
| --- | --- | --- |
| Start the game | Enter, Space or click | A or Start |
| Walk / drive | WASD or arrow keys | left stick or d-pad; RT gas, LT brake |
| Shoot | Space, Ctrl or left mouse (mouse aims on foot) | A or RT (on foot) |
| Handbrake | Space (in a car) | A |
| Enter / leave vehicle | F, Enter or right mouse | Y |
| Change weapon | Q / E | LB / RB |
| Zoom in / out | mouse wheel or + / − | right stick up / down |
| Horn (siren in a police car) | H | B |
| Radio station | R | X |
| City map | M or Tab (drag / wheel to pan and zoom) | View / Back |
| Pause / resume | Esc or P | Start |
| Walk instead of run | Shift | |

On touch screens the left thumb drives a floating stick (up = gas, down = brake/reverse); fire,
handbrake, enter/exit, weapon and horn sit under the right thumb; the Zoom button at the top cycles
through near, normal and far views.

Purple "L" markers are respray shops: 500 € clears your wanted level.

## How it works

### Map pipeline (`tools/`)

1. `npm run fetch-osm` downloads the bounding box (`tools/bbox.mjs`) from the Overpass API into
   `data/raw/` (git-ignored).
2. `npm run build-map` compiles it into `public/map/dresden.json`:
   - projects WGS84 to a local equirectangular frame in metres (x east, y south), stored as
     integer decimetres;
   - builds the road graph: nodes at junctions, edges with type, lane count, width, one-way,
     bridge/tunnel and walk/drive flags, plus street names;
   - buildings and `building:part`s with heights (levels × 3.2 m, explicit `height`, or a
     per-type default), roof shape and a deterministic palette (Gründerzeit render, Plattenbau
     concrete, copper and slate for historic roofs);
   - land use areas, water polygons and river lines, rail and tram tracks, individual trees,
     POIs and district names.

### Runtime (`src/`)

| Module | Responsibility |
| --- | --- |
| `map/world.ts` | loads the map, spatial grids for edges/buildings/areas, collision against footprints, raycasts |
| `map/graph.ts` | A* routing over the road graph (car or walk flags, optional one-way relaxation for police) |
| `render/camera.ts` | perspective camera: `screen = centre + (p − c)·zoom·H/(H − h)`, with soft height compression so towers never swallow the screen; zooms out with speed |
| `render/ground.ts` | ground cached as 64 m chunk bitmaps (land use, water, roads with lane markings, tram tracks, pavements) |
| `render/buildings.ts` | extruded walls with window rows, roofs drawn at their projected height, back-to-front |
| `render/sprites.ts`, `game/fx.ts` | vehicles, pedestrians, particles (smoke, fire, explosions, blood, skid marks) |
| `game/game.ts` | fixed 60 Hz simulation: vehicle physics (tyre grip, handbrake slides, damage), spawning/despawning around the player, crimes |
| `game/traffic.ts` | lane-following drivers that slow for curves, brake for cars and pedestrians ahead, re-route when lost and back up out of hairpins |
| `game/peds.ts` | pedestrians on sidewalks, panic, cops on foot with path-finding over the walk graph |
| `game/police.ts` | heat → wanted level, witnesses, dispatch, pursuit routing, officers deploying on foot, arrest |
| `game/missions.ts` | missions as generator scripts (`yield* m.goto(...)`, `m.until(...)`), so each reads top-to-bottom like a screenplay |
| `ui/hud.ts`, `render/overview.ts` | HUD, rotating minimap and the full city map (rendered once into a 2.5 m/px atlas) |
| `audio/audio.ts` | procedural sound effects, engine model and the four radio stations |

Performance budget: the simulation is ~1–2 ms per step and the whole frame's JavaScript stays
around 3–5 ms on a laptop; the rest is canvas rasterisation. Ground chunks and the overview map
are rendered incrementally so the game never stalls.

### Testing

The game was play-tested in a real (headed) Chromium driven by Playwright: scripted keyboard,
mouse and touch input, screenshots at each step, and every mission run to completion. Debug hooks
used for that: `window.__game` (full game state), `window.__prof` (frame timings), `window.__fps`.

## Attribution

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under
the [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The
compiled `public/map/dresden.json` is a derived database and is likewise ODbL.

All characters, companies, vehicles and events in the game are fictional.
