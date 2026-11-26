// The renderer: a chase camera and a hand-rolled 3D projection onto a 2D canvas.
// Painter's order — sky, sun and stars; the sea; the island heightfield as
// smooth-shaded quads (a half-step near patch, then three LOD rings); the strips;
// the set dressing and the glowing course rings, far to near. Colours come from
// the terrain's baked palette, shaded by the sun and mixed toward the sortie's
// fog. All drawing is in CSS pixels under a base transform of the device pixel
// ratio (see resize), so the frame rasterises at native sharpness.

import { WORLD_MIN, WORLD_STEP, WORLD_N, hash2 } from './terrain.js';
import { STRIPS, VILLAGES, LIGHTHOUSES, stripPoint, sunVector } from './world.js';

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function mix(a, b, t) { return a + (b - a) * t; }

const LOD_PASSES = [ // terrain detail rings around the camera: grid step and radius band
  { step: 1, rIn: 150, rOut: 700 }, // inside 210 m the half-step near patch draws instead
  { step: 2, rIn: 560, rOut: 1900 },
  { step: 4, rIn: 1750, rOut: 2950 },
];

export class Renderer {
  constructor(canvas, terrain) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.terrain = terrain;
    this.width = 0;
    this.height = 0;
    this.camPos = { x: 0, y: 100, z: 0 };
    this.camInit = false;
    this.projCache = new Map();
    this.shadeCache = new Float32Array(WORLD_N * WORLD_N); // per-frame vertex light, 0 = not yet lit
    this.nearCache = new Map(); // per-frame half-step vertices around the camera
    this.quads = [];
    this.quadCount = 0;
    this.drawables = [];
    this.clouds = [];
    for (let i = 0; i < 46; i += 1) {
      this.clouds.push({
        x: (hash2(i, 71) - 0.5) * 7800,
        y: 470 + hash2(i, 97) * 380,
        z: (hash2(i, 131) - 0.5) * 7800,
        size: 130 + hash2(i, 167) * 190,
        seed: i * 7 + 3,
      });
    }
    this.stars = [];
    for (let i = 0; i < 150; i += 1) {
      const az = hash2(i, 211) * Math.PI * 2;
      const el = 0.10 + hash2(i, 307) * 1.35;
      this.stars.push({
        x: Math.sin(az) * Math.cos(el), y: Math.sin(el), z: -Math.cos(az) * Math.cos(el),
        tw: hash2(i, 401) * 6.28,
      });
    }
    this.smoke = [];
    this.smokeClock = 0;
    this.particles = []; // ring-pass bursts, spawned when a ring flips to done
    this.popups = []; // the points, floating up off a threaded ring
    this.ringStates = null; // last frame's ring states, to catch the flips
    this.pulse = 0; // the camera's little flinch when a ring is threaded
    this.wasAirborne = false; // for catching the moment of touchdown
    this.birds = [];
    const flocks = [ // the thermals the local birds ride: the peak, the port, the rock
      { x: 2500, y: 748, z: -1900, r: 205 },
      { x: 300, y: 215, z: 380, r: 150 },
      { x: -2350, y: 195, z: 1450, r: 175 },
    ];
    flocks.forEach((f, fi) => {
      for (let i = 0; i < 4; i += 1) {
        this.birds.push({
          ...f,
          r: f.r * (0.75 + hash2(i, fi * 7 + 1) * 0.5),
          ph: hash2(i, fi * 13 + 5) * 6.28,
          w: (0.09 + hash2(i, fi * 3 + 9) * 0.07) * (fi === 1 ? -1 : 1),
          flap: 6.5 + hash2(i, fi * 11 + 31) * 3,
        });
      }
    });
    this.resize();
  }

  resize() {
    // The logical size stays in CSS pixels; the backing store is that times the
    // device pixel ratio (capped at 2), and the base transform scales every draw
    // call by it, so the whole frame rasterises at native sharpness while every
    // layout constant means the same thing at any ratio. (Setting canvas.width
    // wipes the context state, so the transform is re-applied every time.)
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.width = Math.floor(this.canvas.clientWidth || window.innerWidth);
    this.height = Math.floor(this.canvas.clientHeight || window.innerHeight);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.focal = (this.height / 2) / Math.tan(1.22 / 2);
    this.focalNow = this.focal;
  }

  /** Place the chase camera behind the aeroplane, smoothed so it never fights the pilot. */
  updateCamera(flight, dt) {
    const fwd = flight.forward();
    const back = 16.5 + flight.throttle * 2.4; // the camera leans back as the power comes on
    const target = {
      x: flight.pos.x - fwd.x * back,
      y: flight.pos.y - fwd.y * back + 5.4,
      z: flight.pos.z - fwd.z * back,
    };
    // Never let the camera sink into a hillside the aeroplane is skimming.
    const ground = this.terrain.heightAt(target.x, target.z) + 2.6;
    if (target.y < ground) target.y = ground;
    if (!this.camInit) {
      this.camPos = { ...target };
      this.camInit = true;
    } else {
      const k = 1 - Math.exp(-dt * (flight.onGround ? 10 : 5.2));
      this.camPos.x += (target.x - this.camPos.x) * k;
      this.camPos.y += (target.y - this.camPos.y) * k;
      this.camPos.z += (target.z - this.camPos.z) * k;
    }
    const look = {
      x: flight.pos.x + fwd.x * 60,
      y: flight.pos.y + fwd.y * 60 + 1.5,
      z: flight.pos.z + fwd.z * 60,
    };
    // Behind the title the camera breathes: a slow sway across the line of flight.
    if (this.attract) {
      const hl = Math.hypot(fwd.x, fwd.z) || 1;
      const sway = Math.sin(this.timeNow * 0.10) * 9;
      look.x += (-fwd.z / hl) * sway;
      look.z += (fwd.x / hl) * sway;
    }
    let fx = look.x - this.camPos.x;
    let fy = look.y - this.camPos.y;
    let fz = look.z - this.camPos.z;
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;
    // Camera basis: right level with the horizon, up completing the frame, the
    // pair then rolled a little with the aeroplane so a bank feels like a bank.
    let rx = -fz;
    let rz = fx;
    const dot = rx * fx + rz * fz; // make right perpendicular to forward
    rx -= fx * dot;
    const ry = -fy * dot;
    rz -= fz * dot;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl;
    const ryy = ry / rl;
    rz /= rl;
    const upv = { // up = right × forward
      x: ryy * fz - rz * fy,
      y: rz * fx - rx * fz,
      z: rx * fy - ryy * fx,
    };
    const rollCam = flight.roll * 0.45;
    const cr = Math.cos(rollCam);
    const sr = Math.sin(rollCam);
    this.basis = {
      f: { x: fx, y: fy, z: fz },
      r: {
        x: rx * cr + upv.x * sr,
        y: ryy * cr + upv.y * sr,
        z: rz * cr + upv.z * sr,
      },
      u: {
        x: upv.x * cr - rx * sr,
        y: upv.y * cr - ryy * sr,
        z: upv.z * cr - rz * sr,
      },
    };
  }

  /** Project a world point; null when it sits behind the near plane. */
  project(x, y, z) {
    const dx = x - this.camPos.x;
    const dy = y - this.camPos.y;
    const dz = z - this.camPos.z;
    const b = this.basis;
    const cz = dx * b.f.x + dy * b.f.y + dz * b.f.z;
    if (cz < 2.2) return null;
    const cx = dx * b.r.x + dy * b.r.y + dz * b.r.z;
    const cy = dx * b.u.x + dy * b.u.y + dz * b.u.z;
    return {
      x: this.width / 2 + (cx * this.focalNow) / cz,
      y: this.height / 2 - (cy * this.focalNow) / cz,
      z: cz,
    };
  }

  /**
   * Project a terrain vertex, clamping points at or behind the near plane onto
   * it instead of dropping them — the ground under the camera must never tear.
   */
  projectGround(x, y, z) {
    const dx = x - this.camPos.x;
    const dy = y - this.camPos.y;
    const dz = z - this.camPos.z;
    const b = this.basis;
    let cz = dx * b.f.x + dy * b.f.y + dz * b.f.z;
    const cx = dx * b.r.x + dy * b.r.y + dz * b.r.z;
    const cy = dx * b.u.x + dy * b.u.y + dz * b.u.z;
    if (cz < 2.2) cz = 2.2;
    return {
      x: this.width / 2 + (cx * this.focalNow) / cz,
      y: this.height / 2 - (cy * this.focalNow) / cz,
      z: cz,
    };
  }

  fogFactor(depth, palette) {
    // A smoothstep, not a ramp: the haze gathers gently at both ends of the
    // range, so distant islands fade in rather than crossing a visible line.
    const t = clamp((depth - palette.fogNear) / (palette.fogFar - palette.fogNear), 0, 1);
    return t * t * (3 - 2 * t);
  }

  colourString(r, g, b, palette, fog) {
    const fr = Math.round(mix(r, palette.fog[0] * 255, fog));
    const fg = Math.round(mix(g, palette.fog[1] * 255, fog));
    const fb = Math.round(mix(b, palette.fog[2] * 255, fog));
    return `rgb(${fr},${fg},${fb})`;
  }

  /** Fill a polygon through projected points, in the current fill style. */
  fillPoly(pts) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.fill();
  }

  /** The next pooled terrain quad record, grown on first use. */
  nextQuad() {
    let quad = this.quads[this.quadCount];
    if (!quad) {
      quad = { pts: new Float32Array(8), depth: 0, r: 0, g: 0, b: 0 };
      this.quads[this.quadCount] = quad;
    }
    return quad;
  }

  /** Fill a pooled quad from its four projected corners, and set its depth. */
  setQuad(quad, p00, p10, p11, p01) {
    const q = quad.pts;
    q[0] = p00.x; q[1] = p00.y; q[2] = p10.x; q[3] = p10.y;
    q[4] = p11.x; q[5] = p11.y; q[6] = p01.x; q[7] = p01.y;
    quad.depth = (p00.z + p10.z + p01.z + p11.z) / 4;
  }

  /** True when a quad's four corners all sit off the same edge of the screen. */
  offScreen(a, b, c, d) {
    const w = this.width + 80;
    const h = this.height + 80;
    return (a.x < -80 && b.x < -80 && c.x < -80 && d.x < -80)
      || (a.x > w && b.x > w && c.x > w && d.x > w)
      || (a.y < -80 && b.y < -80 && c.y < -80 && d.y < -80)
      || (a.y > h && b.y > h && c.y > h && d.y > h);
  }

  /** The whole frame: view is { flight, palette, rings, time, sortie }. */
  render(view) {
    const palette = view.palette;
    this.timeNow = view.time;
    this.attract = !!view.attract;
    // The ring pulse: a brief widening of the lens the moment a ring is threaded.
    this.pulse = Math.max(0, this.pulse - view.dt * 1.9);
    this.focalNow = this.focal * (1 + 0.05 * this.pulse * this.pulse);
    // Touchdown throws up the dust of the strip (or the spray of the sea).
    const fl = view.flight;
    if (this.wasAirborne && fl.onGround && fl.airspeed > 8) this.dustBurst(fl);
    this.wasAirborne = !fl.onGround;
    this.updateCamera(view.flight, view.dt);
    this.drawSky(palette, view.time);
    this.drawSea(palette, view.time);
    this.drawTerrain(palette);
    this.drawStrips(palette, view.time);
    this.drawPlaneShadow(view);
    this.drawWorld(view);
    this.updateSmoke(view.dt, view.wind);
    // Ring bursts and popups live in the world's time, stepped with the frame.
    for (const p of this.particles) {
      p.age += view.dt;
      p.x += p.vx * view.dt;
      p.y += p.vy * view.dt;
      p.z += p.vz * view.dt;
      if (p.kind === 'dust') { // dust drifts and settles; sparks fall
        p.vx *= 1 - 1.6 * view.dt;
        p.vz *= 1 - 1.6 * view.dt;
        p.vy *= 1 - 2.2 * view.dt;
      } else p.vy -= 2.4 * view.dt;
    }
    this.particles = this.particles.filter((p) => p.age < p.life);
    for (const p of this.popups) p.age += view.dt;
    this.popups = this.popups.filter((p) => p.age < 1.25);
    this.drawSpeedStreaks(view);
  }

  drawSky(palette, time) {
    const { ctx, width: w, height: h } = this;
    const b = this.basis;
    // The horizon's screen height: project the level-forward direction.
    const flat = Math.hypot(b.f.x, b.f.z) || 1;
    const horizonY = clamp(this.project(
      this.camPos.x + (b.f.x / flat) * 4000, this.camPos.y, this.camPos.z + (b.f.z / flat) * 4000,
    )?.y ?? h * 0.42, -h * 0.5, h * 1.2);
    const grad = ctx.createLinearGradient(0, 0, 0, Math.max(1, horizonY));
    grad.addColorStop(0, `rgb(${palette.skyTop[0] * 255 | 0},${palette.skyTop[1] * 255 | 0},${palette.skyTop[2] * 255 | 0})`);
    grad.addColorStop(1, `rgb(${palette.skyHorizon[0] * 255 | 0},${palette.skyHorizon[1] * 255 | 0},${palette.skyHorizon[2] * 255 | 0})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    // Stars fade in with the dusk.
    if (palette.stars > 0.02) {
      ctx.fillStyle = '#ffffff';
      for (const star of this.stars) {
        const p = this.project(this.camPos.x + star.x * 5000, this.camPos.y + star.y * 5000, this.camPos.z + star.z * 5000);
        if (!p || p.y > horizonY - 4) continue;
        ctx.globalAlpha = palette.stars * (0.35 + 0.3 * Math.sin(time * 1.7 + star.tw));
        ctx.fillRect(p.x, p.y, 2, 2);
      }
      ctx.globalAlpha = 1;
    }
    // The sun: a glow and a disc, wherever the sortie's hour puts it.
    const sun = sunVector(palette);
    const sp = this.project(this.camPos.x + sun.x * 5200, this.camPos.y + sun.y * 5200, this.camPos.z + sun.z * 5200);
    if (sp) {
      const radius = this.height * 0.30;
      const glow = ctx.createRadialGradient(sp.x, sp.y, 0, sp.x, sp.y, radius);
      const sc = palette.sunColour;
      glow.addColorStop(0, `rgba(${sc[0] * 255 | 0},${sc[1] * 255 | 0},${sc[2] * 255 | 0},0.55)`);
      glow.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(sp.x - radius, sp.y - radius, radius * 2, radius * 2);
      const coreR = this.height * 0.085;
      const core = ctx.createRadialGradient(sp.x, sp.y, 0, sp.x, sp.y, coreR);
      core.addColorStop(0, `rgba(${Math.min(255, sc[0] * 255 + 60) | 0},${Math.min(255, sc[1] * 255 + 50) | 0},${Math.min(255, sc[2] * 255 + 30) | 0},0.55)`);
      core.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = core;
      ctx.fillRect(sp.x - coreR, sp.y - coreR, coreR * 2, coreR * 2);
      ctx.fillStyle = `rgb(${Math.min(255, sc[0] * 255 + 40) | 0},${Math.min(255, sc[1] * 255 + 30) | 0},${sc[2] * 255 | 0})`;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, this.height * 0.028, 0, Math.PI * 2);
      ctx.fill();
      this.sunScreen = { x: sp.x, y: sp.y, horizonY };
    } else {
      this.sunScreen = null;
    }
    // A band of haze on the horizon, so the sky melts into the distance.
    const haze = ctx.createLinearGradient(0, horizonY - h * 0.10, 0, horizonY + h * 0.03);
    const fc = `${palette.fog[0] * 255 | 0},${palette.fog[1] * 255 | 0},${palette.fog[2] * 255 | 0}`;
    haze.addColorStop(0, `rgba(${fc},0)`);
    haze.addColorStop(0.72, `rgba(${fc},0.30)`);
    haze.addColorStop(1, `rgba(${fc},0)`);
    ctx.fillStyle = haze;
    ctx.fillRect(0, Math.max(0, horizonY - h * 0.10), w, h * 0.13);
    this.horizonY = horizonY;
  }

  drawSea(palette, time) {
    const { ctx, width: w, height: h } = this;
    const horizonY = clamp(this.horizonY, 0, h);
    const grad = ctx.createLinearGradient(0, horizonY, 0, h);
    grad.addColorStop(0, `rgb(${palette.seaShallow[0] * 255 | 0},${palette.seaShallow[1] * 255 | 0},${palette.seaShallow[2] * 255 | 0})`);
    grad.addColorStop(1, `rgb(${palette.seaDeep[0] * 255 | 0},${palette.seaDeep[1] * 255 | 0},${palette.seaDeep[2] * 255 | 0})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, horizonY, w, h - horizonY);
    // The sun's glitter path on the water.
    if (this.sunScreen && this.sunScreen.y > horizonY - h * 0.1) {
      const sx = this.sunScreen.x;
      const grad2 = ctx.createLinearGradient(0, horizonY, 0, h);
      grad2.addColorStop(0, 'rgba(255,230,180,0.34)');
      grad2.addColorStop(1, 'rgba(255,230,180,0)');
      ctx.fillStyle = grad2;
      ctx.beginPath();
      ctx.moveTo(sx - w * 0.02, horizonY);
      ctx.lineTo(sx + w * 0.02, horizonY);
      ctx.lineTo(sx + w * 0.11, h);
      ctx.lineTo(sx - w * 0.11, h);
      ctx.closePath();
      ctx.fill();
      // Sparkles on the path: seeded dashes that twinkle as the water moves.
      for (let i = 0; i < 46; i += 1) {
        const f = hash2(i, 733); // how far down the path
        const g = hash2(i, 977); // how far across it
        const twinkle = Math.sin(time * 2.6 + i * 2.39) * Math.sin(time * 1.3 + i * 0.71);
        if (twinkle < 0.25) continue;
        const y = horizonY + 6 + f * (h - horizonY - 12);
        const halfW = w * (0.02 + f * 0.09);
        const len = 3 + f * 9;
        ctx.fillStyle = `rgba(255,236,190,${0.34 * twinkle})`;
        ctx.fillRect(sx + (g - 0.5) * 2 * halfW - len / 2, y, len, 1.6);
      }
    }
  }

  /** One projected grid vertex, cached per frame so LOD passes share corners. */
  vertex(ix, iz) {
    const key = iz * WORLD_N + ix;
    let p = this.projCache.get(key);
    if (p === undefined) {
      const x = WORLD_MIN + ix * WORLD_STEP;
      const z = WORLD_MIN + iz * WORLD_STEP;
      p = this.projectGround(x, this.terrain.heights[key], z);
      this.projCache.set(key, p);
    }
    return p;
  }

  /**
   * The sun light at one grid vertex, from the smoothed slope across its
   * neighbouring cells, cached per frame. Neighbouring quads share the corner's
   * light, so hillsides shade continuously instead of in per-quad facets.
   */
  vertexLight(ix, iz, sun) {
    const key = iz * WORLD_N + ix;
    let light = this.shadeCache[key];
    if (light === 0) {
      const h = this.terrain.heights;
      const ixL = Math.max(0, ix - 1);
      const ixR = Math.min(WORLD_N - 1, ix + 1);
      const izU = Math.max(0, iz - 1);
      const izD = Math.min(WORLD_N - 1, iz + 1);
      const nx = (h[iz * WORLD_N + ixL] - h[iz * WORLD_N + ixR]) / ((ixR - ixL) * WORLD_STEP);
      const nz = (h[izU * WORLD_N + ix] - h[izD * WORLD_N + ix]) / ((izD - izU) * WORLD_STEP);
      const inv = 1 / Math.hypot(nx, 1, nz);
      light = clamp(0.86 + (nx * inv * sun.x + inv * sun.y + nz * inv * sun.z) * 0.30, 0.62, 1.14);
      this.shadeCache[key] = light;
    }
    return light;
  }

  /** One half-step vertex of the near patch: bilinear place, light and colour. */
  nearVertex(hx, hz, sun) {
    const key = hz * WORLD_N * 2 + hx;
    let v = this.nearCache.get(key);
    if (v === undefined) {
      const half = WORLD_STEP / 2;
      const x = WORLD_MIN + hx * half;
      const z = WORLD_MIN + hz * half;
      const h = this.terrain.heightAt(x, z);
      const nx = (this.terrain.heightAt(x - half, z) - this.terrain.heightAt(x + half, z)) / WORLD_STEP;
      const nz = (this.terrain.heightAt(x, z - half) - this.terrain.heightAt(x, z + half)) / WORLD_STEP;
      const inv = 1 / Math.hypot(nx, 1, nz);
      const light = clamp(0.86 + (nx * inv * sun.x + inv * sun.y + nz * inv * sun.z) * 0.30, 0.62, 1.14);
      const gx = Math.min(WORLD_N - 2, Math.floor(hx / 2));
      const gz = Math.min(WORLD_N - 2, Math.floor(hz / 2));
      const tx = hx / 2 - gx;
      const tz = hz / 2 - gz;
      const c00 = [0, 0, 0]; const c10 = [0, 0, 0]; const c01 = [0, 0, 0]; const c11 = [0, 0, 0];
      this.terrain.colourAt(gx, gz, c00);
      this.terrain.colourAt(gx + 1, gz, c10);
      this.terrain.colourAt(gx, gz + 1, c01);
      this.terrain.colourAt(gx + 1, gz + 1, c11);
      v = {
        p: this.projectGround(x, h, z),
        h,
        light,
        r: mix(mix(c00[0], c10[0], tx), mix(c01[0], c11[0], tx), tz),
        g: mix(mix(c00[1], c10[1], tx), mix(c01[1], c11[1], tx), tz),
        b: mix(mix(c00[2], c10[2], tx), mix(c01[2], c11[2], tx), tz),
      };
      this.nearCache.set(key, v);
    }
    return v;
  }

  /**
   * The ground nearest the camera, resampled at half the grid step: every 25 m
   * cell becomes four 12.5 m quads on the true bilinear surface, so the hillside
   * the wheels are about to touch curves smoothly. It reaches to 210 m and hands
   * over to the step-1 pass there, overlapped as the coarser passes overlap.
   */
  drawTerrainNear(palette, sun) {
    const half = WORLD_STEP / 2;
    const maxH = (WORLD_N - 1) * 2 - 1;
    const R = 210;
    this.nearCache.clear();
    const hx0 = Math.max(0, Math.floor((this.camPos.x - R - WORLD_MIN) / half));
    const hx1 = Math.min(maxH, Math.ceil((this.camPos.x + R - WORLD_MIN) / half));
    const hz0 = Math.max(0, Math.floor((this.camPos.z - R - WORLD_MIN) / half));
    const hz1 = Math.min(maxH, Math.ceil((this.camPos.z + R - WORLD_MIN) / half));
    for (let hz = hz0; hz <= hz1; hz += 1) {
      for (let hx = hx0; hx <= hx1; hx += 1) {
        const wx = WORLD_MIN + (hx + 0.5) * half;
        const wz = WORLD_MIN + (hz + 0.5) * half;
        const dxm = wx - this.camPos.x;
        const dzm = wz - this.camPos.z;
        if (dxm * dxm + dzm * dzm > R * R) continue;
        if (this.depthOf(wx, this.camPos.y, wz) < -50) continue; // behind the camera
        const v00 = this.nearVertex(hx, hz, sun);
        const v10 = this.nearVertex(hx + 1, hz, sun);
        const v01 = this.nearVertex(hx, hz + 1, sun);
        const v11 = this.nearVertex(hx + 1, hz + 1, sun);
        if (v00.h < -0.6 && v10.h < -0.6 && v01.h < -0.6 && v11.h < -0.6) continue; // open sea
        const p00 = v00.p; const p10 = v10.p; const p01 = v01.p; const p11 = v11.p;
        if (this.offScreen(p00, p10, p01, p11)) continue;
        const quad = this.nextQuad();
        this.setQuad(quad, p00, p10, p11, p01);
        const shade = (v00.light + v10.light + v01.light + v11.light) / 4 * palette.light;
        quad.r = (v00.r + v10.r + v01.r + v11.r) / 4 * shade;
        quad.g = (v00.g + v10.g + v01.g + v11.g) / 4 * shade;
        quad.b = (v00.b + v10.b + v01.b + v11.b) / 4 * shade;
        this.quadCount += 1;
      }
    }
  }

  drawTerrain(palette) {
    const { ctx } = this;
    const sun = sunVector(palette);
    this.projCache.clear();
    this.shadeCache.fill(0);
    this.quadCount = 0;
    this.drawTerrainNear(palette, sun);
    const camIx = (this.camPos.x - WORLD_MIN) / WORLD_STEP;
    const camIz = (this.camPos.z - WORLD_MIN) / WORLD_STEP;
    const col = [0, 0, 0];
    const colB = [0, 0, 0];
    for (const pass of LOD_PASSES) {
      const step = pass.step;
      const rCells = Math.ceil(pass.rOut / WORLD_STEP);
      const ix0 = Math.max(0, Math.floor(camIx) - rCells);
      const ix1 = Math.min(WORLD_N - 1 - step, Math.ceil(camIx) + rCells);
      const iz0 = Math.max(0, Math.floor(camIz) - rCells);
      const iz1 = Math.min(WORLD_N - 1 - step, Math.ceil(camIz) + rCells);
      for (let iz = iz0; iz <= iz1; iz += step) {
        for (let ix = ix0; ix <= ix1; ix += step) {
          const cxm = WORLD_MIN + (ix + step / 2) * WORLD_STEP - this.camPos.x;
          const czm = WORLD_MIN + (iz + step / 2) * WORLD_STEP - this.camPos.z;
          const dist = Math.sqrt(cxm * cxm + czm * czm);
          if (dist < pass.rIn || dist > pass.rOut) continue;
          if (this.depthOf(cxm + this.camPos.x, this.camPos.y, czm + this.camPos.z) < -50) continue; // behind the camera
          const i00 = iz * WORLD_N + ix;
          const h00 = this.terrain.heights[i00];
          const h10 = this.terrain.heights[i00 + step];
          const h01 = this.terrain.heights[i00 + step * WORLD_N];
          const h11 = this.terrain.heights[i00 + step * WORLD_N + step];
          if (h00 < -0.6 && h10 < -0.6 && h01 < -0.6 && h11 < -0.6) continue; // open sea
          const p00 = this.vertex(ix, iz);
          if (!p00) continue;
          const p10 = this.vertex(ix + step, iz);
          const p01 = this.vertex(ix, iz + step);
          const p11 = this.vertex(ix + step, iz + step);
          if (!p10 || !p01 || !p11) continue;
          if (this.offScreen(p00, p10, p01, p11)) continue;
          // Sun shading: the average of the four corners' smoothed vertex light.
          const shade = (this.vertexLight(ix, iz, sun) + this.vertexLight(ix + step, iz, sun)
            + this.vertexLight(ix, iz + step, sun) + this.vertexLight(ix + step, iz + step, sun)) / 4 * palette.light;
          this.terrain.colourAt(ix, iz, col);
          this.terrain.colourAt(ix + step, iz + step, colB);
          const quad = this.nextQuad();
          this.setQuad(quad, p00, p10, p11, p01);
          quad.r = (col[0] + colB[0]) / 2 * shade;
          quad.g = (col[1] + colB[1]) / 2 * shade;
          quad.b = (col[2] + colB[2]) / 2 * shade;
          this.quadCount += 1;
        }
      }
    }
    const quads = this.quads.slice(0, this.quadCount);
    quads.sort((a, b2) => b2.depth - a.depth);
    for (const quad of quads) {
      const fog = this.fogFactor(quad.depth, palette);
      ctx.fillStyle = this.colourString(quad.r, quad.g, quad.b, palette, fog);
      ctx.beginPath();
      ctx.moveTo(quad.pts[0], quad.pts[1]);
      ctx.lineTo(quad.pts[2], quad.pts[3]);
      ctx.lineTo(quad.pts[4], quad.pts[5]);
      ctx.lineTo(quad.pts[6], quad.pts[7]);
      ctx.closePath();
      ctx.fill();
    }
  }

  /** The strips as ground decals: dirt surface, dashes, thresholds, and lights at dusk. */
  drawStrips(palette, time) {
    const { ctx } = this;
    for (const strip of STRIPS) {
      const corners = [
        stripPoint(strip, -strip.length / 2, -strip.width / 2),
        stripPoint(strip, strip.length / 2, -strip.width / 2),
        stripPoint(strip, strip.length / 2, strip.width / 2),
        stripPoint(strip, -strip.length / 2, strip.width / 2),
      ].map((c) => this.project(c.x, strip.elev + 0.3, c.z));
      if (corners.some((c) => !c)) continue;
      const depth = corners.reduce((s, c) => s + c.z, 0) / 4;
      const fog = this.fogFactor(depth, palette);
      ctx.fillStyle = this.colourString(133, 110, 74, palette, fog);
      this.fillPoly(corners);
      // Threshold bars at both ends, in worn white.
      ctx.fillStyle = this.colourString(232, 230, 220, palette, fog);
      for (const endSign of [-1, 1]) {
        for (let bar = 0; bar < 4; bar += 1) {
          const across = -strip.width / 2 + 3.4 + bar * (strip.width - 6.8) / 3;
          const barPts = [
            stripPoint(strip, endSign * (strip.length / 2 - 4), across - 1.1),
            stripPoint(strip, endSign * (strip.length / 2 - 16), across - 1.1),
            stripPoint(strip, endSign * (strip.length / 2 - 16), across + 1.1),
            stripPoint(strip, endSign * (strip.length / 2 - 4), across + 1.1),
          ].map((c) => this.project(c.x, strip.elev + 0.35, c.z));
          if (barPts.some((c) => !c)) continue;
          this.fillPoly(barPts);
        }
      }
      // Centreline dashes.
      for (let d = -strip.length / 2 + 46; d < strip.length / 2 - 40; d += 64) {
        const dash = [
          stripPoint(strip, d, -0.9), stripPoint(strip, d + 26, -0.9),
          stripPoint(strip, d + 26, 0.9), stripPoint(strip, d, 0.9),
        ].map((c) => this.project(c.x, strip.elev + 0.35, c.z));
        if (dash.some((c) => !c)) continue;
        this.fillPoly(dash);
      }
      // Edge lights once the light goes: two rows of amber dots.
      if (palette.stars > 0.25) {
        for (let d = -strip.length / 2; d <= strip.length / 2; d += 58) {
          for (const side of [-1, 1]) {
            const c = stripPoint(strip, d, side * (strip.width / 2 + 2.5));
            const p = this.project(c.x, strip.elev + 1.1, c.z);
            if (!p) continue;
            const r = clamp(900 / p.z, 1.2, 5);
            ctx.fillStyle = `rgba(255,176,84,${0.85 - this.fogFactor(p.z, palette) * 0.6})`;
            ctx.beginPath();
            ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      void time;
    }
  }

  /** The aeroplane's shadow on the ground below it, shrinking and fading with height. */
  drawPlaneShadow(view) {
    const flight = view.flight;
    if (flight.onGround) return; // sitting on the ground, the contact speaks for itself
    const ground = Math.max(0, this.terrain.heightAt(flight.pos.x, flight.pos.z));
    const agl = flight.pos.y - ground;
    if (agl > 200) return;
    const p = this.project(flight.pos.x, ground + 0.5, flight.pos.z);
    if (!p) return;
    const { ctx } = this;
    const scale = this.focal / Math.max(20, p.z);
    const rx = 6.4 * scale * (1 + agl / 260);
    const ry = rx * 0.30;
    ctx.fillStyle = `rgba(10,16,12,${0.26 * (1 - agl / 220)})`;
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  /** Everything that stands on the world: rings, villages, lights, trees, smoke, clouds. */
  drawWorld(view) {
    const { ctx } = this;
    const palette = view.palette;
    this.drawCloudShadows(view);
    const items = [];
    // Rings, with their course direction from the sortie's running order.
    const rings = view.rings;
    if (!this.ringStates || this.ringStates.length !== rings.length) {
      this.ringStates = rings.map((r) => r.state);
    }
    for (let i = 0; i < rings.length; i += 1) {
      const ring = rings[i];
      const prev = i === 0 ? view.startPoint : rings[i - 1];
      const next = i === rings.length - 1 ? ring : rings[i + 1];
      // A ring flipping to flown earns its burst and its floating points.
      if (this.ringStates[i] !== 'done' && ring.state === 'done') this.ringBurst(ring, prev, next, view);
      this.ringStates[i] = ring.state;
      items.push({
        depth: this.depthOf(ring.x, ring.alt, ring.z),
        draw: () => this.drawRing(ring, prev, next, view),
      });
    }
    for (const village of VILLAGES) this.collectVillage(village, items, palette);
    for (const light of LIGHTHOUSES) this.collectLighthouse(light, items, view);
    this.collectTrees(items);
    for (const puff of this.smoke) {
      items.push({
        depth: this.depthOf(puff.x, puff.y, puff.z),
        draw: () => this.drawSmokePuff(puff, palette),
      });
    }
    for (const b of this.birds) {
      const a = b.ph + view.time * b.w;
      const bx = b.x + Math.cos(a) * b.r;
      const bz = b.z + Math.sin(a) * b.r;
      const by = b.y + Math.sin(view.time * 0.6 + b.ph) * 7;
      const depth = this.depthOf(bx, by, bz);
      if (depth < 15 || depth > 1100) continue;
      items.push({ depth, draw: () => this.drawBird(bx, by, bz, view.time + b.ph * 3, b.flap, palette) });
    }
    items.sort((a, b) => b.depth - a.depth);
    for (const item of items) if (item.depth > 0) item.draw();
    // Bursts and popups ride on top of the world they celebrate.
    for (const p of this.particles) this.drawParticle(p);
    for (const p of this.popups) this.drawPopup(p);
    // Clouds ride above the world, drawn last, drifting on the wind.
    const clouds = this.clouds
      .map((c) => {
        const pos = this.cloudPos(c, view.time);
        return { c, pos, depth: this.depthOf(pos.x, pos.y, pos.z) };
      })
      .filter((e) => e.depth > 0)
      .sort((a, b) => b.depth - a.depth);
    for (const { c, pos, depth } of clouds) this.drawCloud(c, pos, depth, palette);
  }

  /** A cloud's place right now: its seeded home, drifted east on the wind. */
  cloudPos(c, time) {
    const span = 7800;
    let x = (c.x + time * 2.3 + span / 2) % span;
    if (x < 0) x += span;
    return { x: x - span / 2, y: c.y, z: c.z };
  }

  /** Cloud shadows: soft dark pools on the sea and low ground, opposite the sun. */
  drawCloudShadows(view) {
    const { ctx } = this;
    const palette = view.palette;
    const sun = sunVector(palette);
    const drop = 1 / Math.max(0.14, sun.y);
    for (const c of this.clouds) {
      const pos = this.cloudPos(c, view.time);
      const sx = pos.x - sun.x * pos.y * drop;
      const sz = pos.z - sun.z * pos.y * drop;
      const depth = this.depthOf(sx, 0, sz);
      if (depth < 30 || depth > 2600) continue;
      const p = this.project(sx, 2, sz);
      if (!p) continue;
      const r = c.size * 0.62 * (this.focal / depth);
      if (r < 6 || r > 720) continue;
      ctx.fillStyle = 'rgba(10,24,20,0.13)';
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, r, r * 0.36, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** A threaded ring bursts: sparks in its own plane, and the points float up. */
  ringBurst(ring, prev, next, view) {
    this.pulse = 1;
    let nx = next.x - prev.x;
    let nz = next.z - prev.z;
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl; nz /= nl;
    const ux = -nz;
    const uz = nx;
    for (let k = 0; k < 24; k += 1) {
      const a = (k / 24) * Math.PI * 2 + hash2(k, 17) * 0.2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const sp = 5 + hash2(k, 23) * 9;
      this.particles.push({
        x: ring.x + ux * ca * ring.r * 0.92,
        y: ring.alt + sa * ring.r * 0.92,
        z: ring.z + uz * ca * ring.r * 0.92,
        vx: ux * ca * sp + nx * (hash2(k, 29) - 0.5) * 5,
        vy: sa * sp + 1.5,
        vz: uz * ca * sp + nz * (hash2(k, 29) - 0.5) * 5,
        age: 0,
        life: 0.55 + hash2(k, 31) * 0.4,
      });
    }
    if (view.scoreGain) {
      this.popups.push({ x: ring.x, y: ring.alt + ring.r + 7, z: ring.z, age: 0, text: `+${view.scoreGain}` });
    }
  }

  /** The wheels meet the ground: a rolling puff of dust, or spray over water. */
  dustBurst(flight) {
    const ground = Math.max(0, this.terrain.heightAt(flight.pos.x, flight.pos.z));
    const spray = ground < 1;
    const count = Math.min(22, 12 + Math.round(flight.airspeed * 0.25));
    for (let k = 0; k < count; k += 1) {
      const a = hash2(k, 41) * Math.PI * 2;
      const sp = 2.5 + hash2(k, 43) * 5;
      this.particles.push({
        x: flight.pos.x, y: ground + 0.8, z: flight.pos.z,
        vx: Math.cos(a) * sp - flight.vel.x * 0.25,
        vy: 0.8 + hash2(k, 47) * 1.9,
        vz: Math.sin(a) * sp - flight.vel.z * 0.25,
        age: 0, life: 0.7 + hash2(k, 53) * 0.5, kind: 'dust', spray,
      });
    }
  }

  drawParticle(p) {
    const { ctx } = this;
    if (p.kind === 'dust') {
      const a = this.project(p.x, p.y, p.z);
      if (!a) return;
      const r = clamp((1.5 + p.age * 9) * this.focal / Math.max(24, a.z) * 0.10, 1.2, 20);
      ctx.fillStyle = p.spray
        ? `rgba(225,238,242,${0.30 * (1 - p.age / p.life)})`
        : `rgba(198,180,148,${0.32 * (1 - p.age / p.life)})`;
      ctx.beginPath();
      ctx.arc(a.x, a.y, r, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    const a = this.project(p.x, p.y, p.z);
    const b = this.project(p.x + p.vx * 0.035, p.y + p.vy * 0.035, p.z + p.vz * 0.035);
    if (!a || !b) return;
    ctx.strokeStyle = `rgba(255,202,110,${0.85 * (1 - p.age / p.life)})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  drawPopup(p) {
    const { ctx } = this;
    const s = this.project(p.x, p.y + p.age * 15, p.z);
    if (!s) return;
    const size = clamp((this.focal / Math.max(24, s.z)) * 13, 13, 30);
    const alpha = p.age < 0.85 ? 1 : (1.25 - p.age) / 0.4;
    ctx.font = `800 ${size}px system-ui, 'Segoe UI', sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(10,16,22,0.55)';
    ctx.fillText(p.text, s.x + 1.5, s.y + 1.5);
    ctx.fillStyle = `rgba(255,176,84,${alpha})`;
    ctx.fillText(p.text, s.x, s.y);
  }

  /** A bird on a thermal: two wings and a flap, drawn as a gull's shallow M. */
  drawBird(x, y, z, t, flap, palette) {
    const p = this.project(x, y, z);
    if (!p) return;
    const s = clamp(this.focal * 1.35 / Math.max(18, p.z), 2.2, 13);
    const lift = Math.sin(t * flap) * s * 0.55;
    const { ctx } = this;
    ctx.strokeStyle = `rgba(26,30,34,${0.8 * (1 - this.fogFactor(p.z, palette) * 0.7)})`;
    ctx.lineWidth = Math.max(1.2, s * 0.16);
    ctx.beginPath();
    ctx.moveTo(p.x - s, p.y - lift);
    ctx.lineTo(p.x, p.y + s * 0.24);
    ctx.lineTo(p.x + s, p.y - lift);
    ctx.stroke();
  }

  /** Speed made visible: pale streaks racing outward past the frame's edges. */
  drawSpeedStreaks(view) {
    const f = clamp((view.flight.airspeed - 48) / 20, 0, 1);
    if (f <= 0) return;
    const { ctx, width: w, height: h } = this;
    const cx = w / 2;
    const cy = h / 2;
    const diag = Math.hypot(w, h) / 2;
    ctx.lineWidth = 1.6;
    for (let i = 0; i < 18; i += 1) {
      const a = hash2(i, 71) * Math.PI * 2;
      const cycle = (hash2(i, 83) + view.time * (0.9 + f)) % 1;
      const rad = (0.34 + cycle * 0.30) * diag;
      const x = cx + Math.cos(a) * rad;
      const y = cy + Math.sin(a) * rad;
      if (y > h * 0.74) continue; // never across the panel
      const len = (14 + cycle * 46) * (0.5 + f);
      ctx.strokeStyle = `rgba(235,245,255,${0.17 * f * Math.sin(cycle * Math.PI)})`;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
      ctx.stroke();
    }
  }

  depthOf(x, y, z) {
    const dx = x - this.camPos.x;
    const dy = y - this.camPos.y;
    const dz = z - this.camPos.z;
    const b = this.basis;
    return dx * b.f.x + dy * b.f.y + dz * b.f.z;
  }

  drawRing(ring, prev, next, view) {
    const { ctx } = this;
    const palette = view.palette;
    // The ring's plane faces along the course: from the previous point toward the next.
    let nx = next.x - prev.x;
    let nz = next.z - prev.z;
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl; nz /= nl;
    const ux = -nz; // in-plane axes: u sideways, v up-ish
    const uz = nx;
    const points = [];
    const SEGMENTS = 22;
    for (let i = 0; i <= SEGMENTS; i += 1) {
      const a = (i / SEGMENTS) * Math.PI * 2;
      const px = ring.x + (ux * Math.cos(a)) * ring.r;
      const pz = ring.z + (uz * Math.cos(a)) * ring.r;
      const py = ring.alt + Math.sin(a) * ring.r;
      points.push(this.project(px, py, pz));
    }
    const isNext = ring.state === 'next';
    const centre = this.project(ring.x, ring.alt, ring.z);
    if (!centre) return;
    // A ring very close to the camera projects into a screen-filling smear;
    // fade it out over the last few metres so the near pass reads as light.
    const nearFade = clamp((centre.z - 6) / 34, 0, 1);
    if (nearFade <= 0) return;
    const fog = this.fogFactor(centre.z, palette);
    let stroke;
    let width;
    let glow = null;
    if (ring.state === 'done') {
      stroke = `rgba(64,200,170,${(0.30 - fog * 0.2) * nearFade})`;
      width = Math.max(1.5, 340 / centre.z);
    } else if (isNext) {
      stroke = `rgba(255,176,64,${(0.98 - fog * 0.55) * nearFade})`;
      width = Math.max(2.5, 620 / centre.z);
      glow = `rgba(255,150,40,${(0.30 - fog * 0.2) * nearFade})`;
    } else {
      stroke = `rgba(120,220,255,${(0.62 - fog * 0.4) * nearFade})`;
      width = Math.max(1.8, 420 / centre.z);
    }
    // The next ring's beacon: a column of light down to the ground, visible across the map.
    if (isNext) {
      const ground = this.project(ring.x, this.terrain.heightAt(ring.x, ring.z), ring.z);
      if (ground) {
        const grad = ctx.createLinearGradient(0, centre.y, 0, ground.y);
        grad.addColorStop(0, 'rgba(255,176,64,0.20)');
        grad.addColorStop(1, 'rgba(255,176,64,0)');
        ctx.fillStyle = grad;
        const wpx = Math.max(3, 900 / centre.z);
        ctx.beginPath();
        ctx.moveTo(centre.x - wpx, centre.y);
        ctx.lineTo(centre.x + wpx, centre.y);
        ctx.lineTo(ground.x + wpx * 0.4, ground.y);
        ctx.lineTo(ground.x - wpx * 0.4, ground.y);
        ctx.closePath();
        ctx.fill();
      }
    }
    const trace = (style, w) => {
      ctx.strokeStyle = style;
      ctx.lineWidth = w;
      ctx.beginPath();
      let pen = false;
      for (const p of points) {
        if (!p) { pen = false; continue; }
        if (!pen) { ctx.moveTo(p.x, p.y); pen = true; } else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    };
    if (glow) trace(glow, width * 3.1);
    trace(stroke, width);
  }

  collectVillage(village, items, palette) {
    for (let i = 0; i < village.houses; i += 1) {
      const hx = village.cx + (hash2(village.seed, i * 3) - 0.5) * 190;
      const hz = village.cz + (hash2(village.seed, i * 3 + 1) - 0.5) * 190;
      const ground = this.terrain.heightAt(hx, hz);
      if (ground < 2) continue;
      const w = 7 + hash2(village.seed, i * 5) * 5;
      const hgt = 4 + hash2(village.seed, i * 7) * 3.4;
      const rot = hash2(village.seed, i * 11) * Math.PI;
      items.push({
        depth: this.depthOf(hx, ground + hgt / 2, hz),
        draw: () => this.drawHouse(hx, ground, hz, w, hgt, rot, palette),
      });
    }
  }

  /** A little house: shaded walls and a pitched roof, from projected corners. */
  drawHouse(x, ground, z, w, hgt, rot, palette) {
    const { ctx } = this;
    const depth = this.depthOf(x, ground, z);
    if (depth < 4 || depth > 2400) return;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const corner = (lx, ly, lz) => this.project(
      x + lx * cos - lz * sin, ground + ly, z + lx * sin + lz * cos,
    );
    const hw = w / 2;
    const base = [corner(-hw, 0, -hw), corner(hw, 0, -hw), corner(hw, 0, hw), corner(-hw, 0, hw)];
    const top = [corner(-hw, hgt, -hw), corner(hw, hgt, -hw), corner(hw, hgt, hw), corner(-hw, hgt, hw)];
    const ridgeA = corner(0, hgt + w * 0.34, -hw);
    const ridgeB = corner(0, hgt + w * 0.34, hw);
    if (base.some((p) => !p) || top.some((p) => !p) || !ridgeA || !ridgeB) return;
    const fog = this.fogFactor(depth, palette);
    const wall = this.colourString(226, 214, 188, palette, fog);
    const wallShade = this.colourString(196, 182, 152, palette, fog);
    const roof = this.colourString(164, 84, 58, palette, fog);
    const face = (pts, style) => { ctx.fillStyle = style; this.fillPoly(pts); };
    face([base[0], base[1], top[1], top[0]], wall);
    face([base[1], base[2], top[2], top[1]], wallShade);
    face([base[2], base[3], top[3], top[2]], wall);
    face([base[3], base[0], top[0], top[3]], wallShade);
    face([top[0], top[1], ridgeB, ridgeA], roof);
    face([top[2], top[3], ridgeA, ridgeB], roof);
  }

  collectLighthouse(light, items, view) {
    const ground = this.terrain.heightAt(light.cx, light.cz);
    if (ground < 1) return;
    items.push({
      depth: this.depthOf(light.cx, ground + 9, light.cz),
      draw: () => this.drawLighthouse(light.cx, ground, light.cz, view),
    });
  }

  drawLighthouse(x, ground, z, view) {
    const { ctx } = this;
    const depth = this.depthOf(x, ground, z);
    if (depth < 4 || depth > 2600) return;
    const palette = view.palette;
    const fog = this.fogFactor(depth, palette);
    const seg = (y0, y1, r, style) => {
      const pts = [];
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * Math.PI * 2;
        pts.push(this.project(x + Math.cos(a) * r, y0, z + Math.sin(a) * r));
      }
      const topPts = [];
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * Math.PI * 2;
        topPts.push(this.project(x + Math.cos(a) * r * 0.82, y1, z + Math.sin(a) * r * 0.82));
      }
      if (pts.some((p) => !p) || topPts.some((p) => !p)) return;
      ctx.fillStyle = style;
      for (let i = 0; i < 6; i += 1) {
        const j = (i + 1) % 6;
        ctx.beginPath();
        ctx.moveTo(pts[i].x, pts[i].y);
        ctx.lineTo(pts[j].x, pts[j].y);
        ctx.lineTo(topPts[j].x, topPts[j].y);
        ctx.lineTo(topPts[i].x, topPts[i].y);
        ctx.closePath();
        ctx.fill();
      }
    };
    seg(ground, ground + 6, 3.6, this.colourString(232, 230, 224, palette, fog));
    seg(ground + 6, ground + 11, 3.1, this.colourString(178, 52, 44, palette, fog));
    seg(ground + 11, ground + 16, 2.7, this.colourString(232, 230, 224, palette, fog));
    const lamp = this.project(x, ground + 17.6, z);
    if (lamp) {
      const r = clamp(1500 / depth, 2, 9) * (palette.stars > 0.25 ? 1.5 : 1);
      ctx.fillStyle = `rgba(255,214,120,${0.9 - fog * 0.5})`;
      ctx.beginPath();
      ctx.arc(lamp.x, lamp.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** Trees on the near ground: a seeded scatter of little conifers, thick
   * enough to read as woods — most cells grow one, many grow two. */
  collectTrees(items) {
    const cell = 95;
    const cx = Math.floor(this.camPos.x / cell);
    const cz = Math.floor(this.camPos.z / cell);
    for (let gz = cz - 10; gz <= cz + 10; gz += 1) {
      for (let gx = cx - 10; gx <= cx + 10; gx += 1) {
        if (hash2(gx, gz) < 0.36) continue;
        this.collectTree(items, gx * cell + hash2(gx, gz + 500) * 60, gz * cell + hash2(gx + 500, gz) * 60, gx, gz);
        if (hash2(gx + 31, gz + 77) > 0.55) {
          this.collectTree(items, gx * cell + 14 + hash2(gx, gz + 900) * 58, gz * cell + 12 + hash2(gx + 900, gz) * 58, gx + 400, gz);
        }
      }
    }
  }

  collectTree(items, x, z, seedX, seedZ) {
    const ground = this.terrain.heightAt(x, z);
    if (ground < 3 || ground > 210) return;
    const depth = this.depthOf(x, ground, z);
    if (depth < 6 || depth > 1000) return;
    const s = 0.8 + hash2(seedX, seedZ + 55) * 0.55;
    items.push({ depth, draw: () => this.drawTree(x, ground, z, depth, s) });
  }

  drawTree(x, ground, z, depth, s = 1) {
    const { ctx } = this;
    const base = this.project(x, ground, z);
    const mid = this.project(x, ground + 3.4 * s, z);
    const top = this.project(x, ground + 6.4 * s, z);
    if (!base || !mid || !top) return;
    const w = clamp(this.focal * 2.6 / depth, 1.5, 26) * s;
    ctx.fillStyle = 'rgba(74,52,32,0.9)';
    ctx.fillRect(base.x - w * 0.08, mid.y, w * 0.16, base.y - mid.y);
    ctx.fillStyle = 'rgba(26,66,30,0.92)';
    for (const [c, ww] of [[base, w], [mid, w * 0.66]]) {
      ctx.beginPath();
      ctx.moveTo(c.x - ww / 2, c.y);
      ctx.lineTo(c.x + ww / 2, c.y);
      ctx.lineTo(c === base ? mid.x : top.x, c === base ? mid.y : top.y);
      ctx.closePath();
      ctx.fill();
    }
  }

  /** The volcano smokes; dust rises behind the wheels on a fast ground roll. */
  updateSmoke(dt, wind) {
    this.smokeClock -= dt;
    if (this.smokeClock <= 0) {
      this.smokeClock = 0.5;
      this.smoke.push({
        x: 2500 + (Math.random() - 0.5) * 30, y: 716, z: -1900 + (Math.random() - 0.5) * 30,
        age: 0, life: 9 + Math.random() * 5, size: 16 + Math.random() * 14,
      });
      if (this.smoke.length > 26) this.smoke.splice(0, this.smoke.length - 26);
    }
    for (const puff of this.smoke) {
      puff.age += dt;
      puff.y += dt * 13;
      puff.x += (wind ? wind.x : 0) * dt * 1.6 + dt * 4;
      puff.z += (wind ? wind.z : 0) * dt * 1.6;
      puff.size += dt * 9;
    }
    this.smoke = this.smoke.filter((p) => p.age < p.life);
  }

  drawSmokePuff(puff, palette) {
    const { ctx } = this;
    const p = this.project(puff.x, puff.y, puff.z);
    if (!p) return;
    const fade = 1 - puff.age / puff.life;
    const r = (puff.size * this.focal) / Math.max(30, p.z) * 0.5;
    if (r < 1 || r > 300) return;
    const shade = palette.stars > 0.25 ? 120 : 168;
    ctx.fillStyle = `rgba(${shade},${shade},${shade + 6},${0.16 * fade})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  drawCloud(cloud, pos, depth, palette) {
    const { ctx } = this;
    if (depth > palette.fogFar * 1.5) return;
    const centre = this.project(pos.x, pos.y, pos.z);
    if (!centre) return;
    const scale = this.focal / depth;
    const alpha = 0.5 * (1 - this.fogFactor(depth, palette) * 0.8);
    ctx.fillStyle = palette.stars > 0.25 ? `rgba(214,180,170,${alpha})` : `rgba(255,255,255,${alpha})`;
    for (let i = 0; i < 5; i += 1) {
      const ox = (hash2(cloud.seed, i) - 0.5) * cloud.size * 0.9;
      const oy = (hash2(cloud.seed, i + 40) - 0.5) * cloud.size * 0.22;
      const r = cloud.size * (0.22 + hash2(cloud.seed, i + 80) * 0.2) * scale * 0.5;
      if (r < 1) continue;
      ctx.beginPath();
      ctx.ellipse(centre.x + ox * scale, centre.y + oy * scale, r, r * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
