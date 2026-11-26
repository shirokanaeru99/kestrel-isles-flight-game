// The Kestrel Isles heightfield: a volcanic archipelago baked into a grid.
//
// The land is a sum of smooth island hills and one big volcano cone over a sea floor, with
// rolling value noise for texture. Each airstrip in world.js is carved flat into the land at
// build time (its elevation is the raw height at its centre, written back onto the strip),
// so a strip always sits on a plateau with the island falling away around it. Vertex colours
// are baked from height, slope and noise — sand at the shore, grass and forest inland, rock
// on the steeps, ash near the crater — and the renderer shades whole quads from them.

export const WORLD_MIN = -3400; // metres; the grid spans WORLD_MIN..+3400 on both axes
export const WORLD_STEP = 25; // metres between grid vertices
export const WORLD_N = 273; // vertices per side: (6800 / 25) + 1

/** Deterministic 2D hash to 0..1, the seed of every noise field in the game. */
export function hash2(ix, iz) {
  let h = (ix * 374761393 + iz * 668265263) | 0;
  h = (h ^ (h >> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise at a point, from the hash lattice. */
export function valueNoise(x, z, cell) {
  const fx = x / cell;
  const fz = z / cell;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const sx = tx * tx * (3 - 2 * tx);
  const sz = tz * tz * (3 - 2 * tz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

function gauss(x, z, cx, cz, amplitude, sigma) {
  const dx = x - cx;
  const dz = z - cz;
  return amplitude * Math.exp(-(dx * dx + dz * dz) / (2 * sigma * sigma));
}

/** The volcano: a broad cone with a crater bitten out of the top. */
function volcano(x, z) {
  const cx = 2500;
  const cz = -1900;
  const dx = x - cx;
  const dz = z - cz;
  const d = Math.sqrt(dx * dx + dz * dz);
  const cone = Math.max(0, 1 - d / 1080);
  let h = 660 * Math.pow(cone, 1.35);
  if (d < 150) h -= (150 - d) * 0.55; // the crater bowl
  return h + gauss(x, z, cx, cz, 80, 760);
}

/** Raw land height before any strip is carved: islands and noise over a sea floor. */
export function rawHeight(x, z) {
  let h = -9;
  // Kestrel Island, the home island: a broad hill with a shoulder.
  h += gauss(x, z, 0, 0, 168, 640);
  h += gauss(x, z, 380, 300, 74, 310);
  h += gauss(x, z, -420, -260, 58, 340);
  // Gull Rock, the second island, north-west.
  h += gauss(x, z, -2250, 1550, 122, 540);
  h += gauss(x, z, -2520, 1330, 60, 270);
  // Ember Peak, the volcano, south-east.
  h += volcano(x, z);
  // Islets.
  h += gauss(x, z, 1250, 1450, 40, 215);
  h += gauss(x, z, -950, -2150, 33, 185);
  h += gauss(x, z, 2950, 950, 28, 175);
  h += gauss(x, z, -2950, -650, 36, 205);
  h += gauss(x, z, 650, -2950, 24, 155);
  // Rolling detail, kept off the deep sea floor so the coast stays clean.
  const land = Math.min(1, Math.max(0, (h + 4) / 26));
  h += (valueNoise(x, z, 210) - 0.5) * 15 * land;
  h += (valueNoise(x, z, 67) - 0.5) * 4.5 * land;
  return h;
}

function mix3(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

const SAND_WET = [0.72, 0.66, 0.49];
const SAND = [0.86, 0.78, 0.56];
const GRASS_LOW = [0.33, 0.53, 0.26];
const GRASS_HIGH = [0.55, 0.61, 0.32];
const FOREST = [0.17, 0.35, 0.19];
const ROCK = [0.46, 0.43, 0.40];
const ASH = [0.32, 0.28, 0.27];
const SEABED = [0.13, 0.30, 0.33];

/** The baked colour of one vertex from its height, slope and the forest-noise field. */
function vertexColour(h, slope, x, z) {
  if (h < 0.4) return mix3(SEABED, SAND_WET, Math.max(0, (h + 9) / 9.4));
  let c;
  if (h < 2.2) c = SAND_WET;
  else if (h < 5) c = mix3(SAND_WET, SAND, (h - 2.2) / 2.8);
  else if (h < 9) c = mix3(SAND, GRASS_LOW, (h - 5) / 4);
  else {
    c = mix3(GRASS_LOW, GRASS_HIGH, Math.min(1, (h - 9) / 190));
    const woods = valueNoise(x + 900, z - 400, 150);
    if (woods > 0.56 && h < 240) c = mix3(c, FOREST, Math.min(1, (woods - 0.56) * 3.2));
  }
  if (h > 300) c = mix3(c, ASH, Math.min(1, (h - 300) / 220));
  if (slope > 0.5) c = mix3(c, ROCK, Math.min(1, (slope - 0.5) * 1.9));
  if (slope > 1.05) c = ROCK;
  return c;
}

export class Terrain {
  /** Bake the grid; carve every strip flat and write its elevation back onto it. */
  constructor(strips) {
    this.heights = new Float32Array(WORLD_N * WORLD_N);
    this.red = new Uint8Array(WORLD_N * WORLD_N);
    this.green = new Uint8Array(WORLD_N * WORLD_N);
    this.blue = new Uint8Array(WORLD_N * WORLD_N);
    for (let iz = 0; iz < WORLD_N; iz += 1) {
      for (let ix = 0; ix < WORLD_N; ix += 1) {
        const x = WORLD_MIN + ix * WORLD_STEP;
        const z = WORLD_MIN + iz * WORLD_STEP;
        this.heights[iz * WORLD_N + ix] = rawHeight(x, z);
      }
    }
    for (const strip of strips) {
      strip.elev = Math.round(this.sampleRaw(strip.cx, strip.cz));
      this.carveStrip(strip);
    }
    for (let iz = 0; iz < WORLD_N; iz += 1) {
      for (let ix = 0; ix < WORLD_N; ix += 1) {
        const x = WORLD_MIN + ix * WORLD_STEP;
        const z = WORLD_MIN + iz * WORLD_STEP;
        const i = iz * WORLD_N + ix;
        const slope = Math.abs(this.heights[i] - this.heights[iz * WORLD_N + Math.min(WORLD_N - 1, ix + 1)]) / WORLD_STEP
          + Math.abs(this.heights[i] - this.heights[Math.min(WORLD_N - 1, iz + 1) * WORLD_N + ix]) / WORLD_STEP;
        const c = vertexColour(this.heights[i], slope, x, z);
        this.red[i] = Math.round(c[0] * 255);
        this.green[i] = Math.round(c[1] * 255);
        this.blue[i] = Math.round(c[2] * 255);
      }
    }
  }

  /** Grid height before carving (only used while building). */
  sampleRaw(x, z) {
    return this.heightAt(x, z);
  }

  /** Carve one strip's plateau: flat inside its rectangle, blended over a margin. */
  carveStrip(strip) {
    const cos = Math.cos(strip.heading);
    const sin = Math.sin(strip.heading);
    const reach = Math.max(strip.length, strip.width) / 2 + 130;
    const ix0 = Math.max(0, Math.floor((strip.cx - reach - WORLD_MIN) / WORLD_STEP));
    const ix1 = Math.min(WORLD_N - 1, Math.ceil((strip.cx + reach - WORLD_MIN) / WORLD_STEP));
    const iz0 = Math.max(0, Math.floor((strip.cz - reach - WORLD_MIN) / WORLD_STEP));
    const iz1 = Math.min(WORLD_N - 1, Math.ceil((strip.cz + reach - WORLD_MIN) / WORLD_STEP));
    for (let iz = iz0; iz <= iz1; iz += 1) {
      for (let ix = ix0; ix <= ix1; ix += 1) {
        const x = WORLD_MIN + ix * WORLD_STEP;
        const z = WORLD_MIN + iz * WORLD_STEP;
        const dx = x - strip.cx;
        const dz = z - strip.cz;
        const along = dx * sin + dz * -cos; // forward along the strip's heading
        const across = dx * cos + dz * sin; // sideways from its centreline
        const overLength = Math.abs(along) - strip.length / 2;
        const overWidth = Math.abs(across) - strip.width / 2;
        const outside = Math.max(overLength, overWidth);
        if (outside >= 110) continue;
        const t = outside <= 0 ? 1 : 1 - (outside / 110) * (outside / 110) * (3 - 2 * (outside / 110));
        const i = iz * WORLD_N + ix;
        this.heights[i] = this.heights[i] + (strip.elev - this.heights[i]) * t;
      }
    }
  }

  /** Ground height at any point, bilinear over the baked grid; open sea off the edge. */
  heightAt(x, z) {
    const fx = (x - WORLD_MIN) / WORLD_STEP;
    const fz = (z - WORLD_MIN) / WORLD_STEP;
    if (fx < 0 || fz < 0 || fx > WORLD_N - 1 || fz > WORLD_N - 1) return -9;
    const ix = Math.min(WORLD_N - 2, Math.floor(fx));
    const iz = Math.min(WORLD_N - 2, Math.floor(fz));
    const tx = fx - ix;
    const tz = fz - iz;
    const i = iz * WORLD_N + ix;
    const a = this.heights[i];
    const b = this.heights[i + 1];
    const c = this.heights[i + WORLD_N];
    const d = this.heights[i + WORLD_N + 1];
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
  }

  /** Baked vertex colour as an [r, g, b] triple of 0..255, for the renderer's quads. */
  colourAt(ix, iz, out) {
    const i = iz * WORLD_N + ix;
    out[0] = this.red[i];
    out[1] = this.green[i];
    out[2] = this.blue[i];
    return out;
  }
}
