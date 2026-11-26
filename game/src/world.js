// The world of Kestrel Isles as data: two airstrips, three villages, a lighthouse, and the
// three sorties (ring courses, weather, wind and fuel) the player flies.
//
// Headings are radians clockwise from north: 0 faces -z, pi/2 faces +x, and a heading's
// forward vector is (sin h, -cos h) on the ground plane. Ring altitudes are metres above
// the sea. A sortie's rings are flown in order; its `landAt` strip is where the sortie ends.

export const STRIP_HOME = 0;
export const STRIP_GULL = 1;

export const STRIPS = [
  {
    name: 'Kestrel Field',
    island: 'Kestrel Island',
    cx: 0, cz: 0,
    heading: Math.PI / 2, // the strip runs west-east; take off toward the east
    length: 720, width: 34,
    elev: 0, // carved by the Terrain at build time
  },
  {
    name: 'Gull Rock Strip',
    island: 'Gull Rock',
    cx: -2350, cz: 1450,
    heading: 0, // the strip runs south-north; land toward the north
    length: 640, width: 30,
    elev: 0,
  },
];

/** A point on a strip from its centre: `along` metres forward, `across` metres right. */
export function stripPoint(strip, along, across) {
  const sin = Math.sin(strip.heading);
  const cos = Math.cos(strip.heading);
  return {
    x: strip.cx + sin * along + cos * across,
    z: strip.cz - cos * along + sin * across,
  };
}

/** The local frame of a point against a strip: forward distance and sideways offset. */
export function stripLocal(strip, x, z) {
  const sin = Math.sin(strip.heading);
  const cos = Math.cos(strip.heading);
  const dx = x - strip.cx;
  const dz = z - strip.cz;
  return { along: dx * sin - dz * cos, across: dx * cos + dz * sin };
}

export const VILLAGES = [
  { name: 'Port Saffron', cx: 300, cz: 380, houses: 15, seed: 11 },
  { name: 'Little Anse', cx: -2030, cz: 1780, houses: 11, seed: 29 },
  { name: 'Cape Alba', cx: 1230, cz: 1420, houses: 7, seed: 47 },
];

export const LIGHTHOUSES = [
  { name: 'Gull Rock Light', cx: -2720, cz: 1180 },
  { name: 'Kestrel Point Light', cx: 860, cz: -260 },
];

/** Sky, light and sea for one time of day; the renderer and cockpit both read these. */
export const PALETTES = {
  morning: {
    skyTop: [0.16, 0.38, 0.66], skyHorizon: [0.83, 0.92, 0.94], fog: [0.78, 0.88, 0.91],
    fogNear: 700, fogFar: 3600, sunAzimuth: 1.75, sunElevation: 0.30, sunColour: [1.0, 0.83, 0.60],
    seaDeep: [0.06, 0.30, 0.42], seaShallow: [0.16, 0.55, 0.64], light: 1.0, stars: 0,
  },
  midday: {
    skyTop: [0.13, 0.40, 0.78], skyHorizon: [0.78, 0.91, 0.97], fog: [0.83, 0.92, 0.96],
    fogNear: 900, fogFar: 4200, sunAzimuth: 2.9, sunElevation: 0.95, sunColour: [1.0, 0.95, 0.84],
    seaDeep: [0.05, 0.33, 0.48], seaShallow: [0.15, 0.58, 0.68], light: 1.06, stars: 0,
  },
  dusk: {
    skyTop: [0.13, 0.17, 0.34], skyHorizon: [1.0, 0.58, 0.33], fog: [0.82, 0.55, 0.40],
    fogNear: 600, fogFar: 3200, sunAzimuth: 4.55, sunElevation: 0.10, sunColour: [1.0, 0.55, 0.26],
    seaDeep: [0.13, 0.18, 0.34], seaShallow: [0.45, 0.28, 0.36], light: 0.85, stars: 0.8,
  },
};

/** The sun's world-space direction (pointing from the scene toward the sun). */
export function sunVector(palette) {
  const el = palette.sunElevation;
  const az = palette.sunAzimuth;
  return {
    x: Math.sin(az) * Math.cos(el),
    y: Math.sin(el),
    z: -Math.cos(az) * Math.cos(el),
  };
}

/** The wind at a moment in a sortie: the steady vector plus its gusting, in m/s. */
export function windAt(sortie, t) {
  const w = sortie.wind;
  return {
    x: w.x + Math.sin(t * 0.9 + 1.7) * w.gust,
    z: w.z + Math.cos(t * 0.7 + 0.4) * w.gust,
    gustX: Math.sin(t * 2.3) * w.gust * 0.8,
    gustZ: Math.sin(t * 1.9 + 2.0) * w.gust * 0.8,
  };
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** A pilot's wind label, e.g. "WIND NW 17 KT": the direction it blows from, and its speed. */
export function windLabel(sortie) {
  const speed = Math.hypot(sortie.wind.x, sortie.wind.z);
  const from = Math.atan2(-sortie.wind.x, sortie.wind.z); // the bearing it arrives on
  const idx = ((Math.round(from / (Math.PI / 4)) % 8) + 8) % 8;
  return `WIND ${COMPASS[idx]} ${Math.round(speed * 1.944)} KT`;
}

function ring(x, z, alt) { return { x, z, alt, r: 30 }; }

export const SORTIES = [
  {
    name: 'First Post',
    sub: 'Sortie 1 · a calm morning round of the home island',
    brief: 'Take off from Kestrel Field, carry the mail through all six rings, then land back at Kestrel Field. Full tanks, gentle air: learn the aeroplane.',
    palette: 'morning',
    wind: { x: 1.5, z: 0.5, gust: 0.4 },
    fuel: 1.0,
    startStrip: STRIP_HOME,
    landAt: STRIP_HOME,
    rings: [
      ring(720, -520, 305), ring(1520, -320, 335), ring(1250, 1450, 185),
      ring(280, 1950, 265), ring(-820, 920, 300), ring(-520, -820, 295),
    ],
  },
  {
    name: 'The Crosswind Run',
    sub: 'Sortie 2 · a working wind, and a new field to land at',
    brief: 'Seven rings across the strait to Gull Rock, with a stiff north-westerly pushing you sideways the whole way. Land at Gull Rock Strip — mind the drift on final.',
    palette: 'midday',
    wind: { x: 6.5, z: 6.0, gust: 1.2 },
    fuel: 0.85,
    startStrip: STRIP_HOME,
    landAt: STRIP_GULL,
    rings: [
      ring(900, -1450, 320), ring(1950, -620, 385), ring(820, 620, 300),
      ring(-620, 1320, 285), ring(-1520, 1980, 265), ring(-2080, 2050, 235),
      ring(-2330, 2080, 225),
    ],
  },
  {
    name: 'Ember Dusk',
    sub: 'Sortie 3 · around the volcano at last light',
    brief: 'Six rings around Ember Peak as the sun goes down, on gusty air and the smallest fuel load of the day. Land home at Kestrel Field by the strip lights.',
    palette: 'dusk',
    wind: { x: -5.0, z: 2.0, gust: 2.6 },
    fuel: 0.8,
    startStrip: STRIP_HOME,
    landAt: STRIP_HOME,
    rings: [
      ring(1450, -1250, 430), ring(2050, -2550, 575), ring(3050, -2550, 610),
      ring(3350, -1650, 520), ring(2650, -880, 460), ring(1500, -420, 330),
    ],
  },
];
