// The screenshot scenes behind ?shot=takeoff|flight|final|dusk.
//
// Each scene starts a real sortie and steps the real simulation forward under the
// autopilot for a fixed time at a fixed step, so the frame is one the game honestly
// produces — the same terrain, the same flight model, the same scoring — and the same
// scene always lands on the same frame. main.js freezes the world once the scene is
// staged and only the renderer's own weather (smoke, water light) keeps breathing.

import { Aircraft } from './flight.js';
import { SortieRun } from './sortie.js';
import { Autopilot } from './pilot.js';
import { SORTIES, STRIPS, stripPoint, windAt } from './world.js';

const STEP = 1 / 60;
const QUIET = { // the sound engine with the sound off: the sortie logic calls these
  ringChime() {}, ringMissed() {}, touchdown() {}, crash() {}, noiseBurst() {},
};

function bearingTo(x, z, tx, tz) {
  return Math.atan2(tx - x, -(tz - z));
}

/** Step a scene's sortie under its pilot for `seconds`, retargeting as rings are flown. */
function flySteps(flight, run, pilot, terrain, seconds, retarget) {
  const steps = Math.round(seconds / STEP);
  for (let i = 0; i < steps; i += 1) {
    retarget(flight, run, pilot);
    const wind = windAt(run.sortie, flight.time);
    pilot.wind = wind;
    const control = pilot.control(flight, STEP);
    const events = flight.step(STEP, control, wind, terrain);
    run.update(STEP, flight, events, QUIET);
    if (run.finished) break;
  }
}

function markFlown(run, count, pointsEach) {
  for (let i = 0; i < count; i += 1) {
    run.rings[i].state = 'done';
    run.ringsFlown += 1;
    run.ringPoints += pointsEach;
    run.score += pointsEach;
  }
  run.nextIndex = count;
  if (count < run.rings.length) run.rings[count].state = 'next';
}

/** Takeoff: the Kestrel at full power, just unstuck from Kestrel Field into the morning. */
function stageTakeoff(terrain) {
  const sortie = SORTIES[0];
  const flight = new Aircraft();
  flight.resetOnStrip(STRIPS[sortie.startStrip], sortie.fuel);
  const run = new SortieRun(sortie, 0);
  const pilot = new Autopilot();
  pilot.phase = 'takeoff';
  const strip = STRIPS[sortie.startStrip];
  const aim = stripPoint(strip, 2600, 0);
  flySteps(flight, run, pilot, terrain, 13.2, () => {
    pilot.setTarget(aim.x, strip.elev + 130, aim.z, 44);
    pilot.phase = flight.onGround ? 'takeoff' : 'fly';
  });
  return { flight, run, sortieIndex: 0 };
}

/** Flight (the cover): dead on the second ring's axis, close enough that the ring
 * frames the aeroplane, with the island spread out beyond it. The approach is staged
 * along the ring's own axis (the line its neighbours define), not along the incoming
 * leg: at this ring the course turns hard, and an approach along the leg would show
 * the ring edge-on as a sliver. It flies the axis toward the ring centre for the
 * short staging run — the same view a pilot gets lining up to thread it. */
function stageFlight(terrain) {
  const sortie = SORTIES[0];
  const flight = new Aircraft();
  const run = new SortieRun(sortie, 0);
  markFlown(run, 1, 142);
  const ring = sortie.rings[1];
  const prev = sortie.rings[0];
  const next = sortie.rings[2];
  let nx = next.x - prev.x;
  let nz = next.z - prev.z;
  const nl = Math.hypot(nx, nz) || 1;
  nx /= nl; nz /= nl;
  const heading = Math.atan2(nx, -nz);
  const back = 175;
  flight.resetAirborne(
    ring.x - nx * back, ring.alt + 2, ring.z - nz * back,
    heading, 47,
  );
  flight.fuel = 0.86;
  const pilot = new Autopilot();
  flySteps(flight, run, pilot, terrain, 1.7, () => {
    pilot.setTarget(ring.x, ring.alt, ring.z, 47);
  });
  run.timeSec = 74;
  return { flight, run, sortieIndex: 0 };
}

/** Final: every ring flown, on short final for Gull Rock Strip with the flaps down. */
function stageFinal(terrain) {
  const sortie = SORTIES[1];
  const flight = new Aircraft();
  const run = new SortieRun(sortie, 1);
  markFlown(run, sortie.rings.length, 138);
  const strip = STRIPS[sortie.landAt];
  const spawn = stripPoint(strip, -strip.length / 2 - 780, 0);
  flight.resetAirborne(spawn.x, strip.elev + 88, spawn.z, strip.heading, 33);
  flight.fuel = 0.31;
  const pilot = new Autopilot();
  pilot.phase = 'approach';
  pilot.flapsWanted = 2;
  flySteps(flight, run, pilot, terrain, 9.0, () => {
    const target = run.guidanceTarget(flight);
    pilot.setTarget(target.x, target.y, target.z, 26);
  });
  run.timeSec = 231;
  return { flight, run, sortieIndex: 1 };
}

/** Dusk: the homecoming leg at last light — the last ring over Kestrel island, the
 * strip lights beyond it, the whole island spread below in the afterglow. (An earlier
 * staging circled Ember Peak at 600 m, where a level chase camera frames nothing but
 * sky and sea; the low run home is the dusk scene that actually shows the world.) */
function stageDusk(terrain) {
  const sortie = SORTIES[2];
  const flight = new Aircraft();
  const run = new SortieRun(sortie, 2);
  markFlown(run, 5, 146);
  const ring = sortie.rings[5];
  const from = sortie.rings[4];
  const heading = bearingTo(from.x, from.z, ring.x, ring.z);
  const back = 430;
  flight.resetAirborne(
    ring.x - Math.sin(heading) * back, ring.alt + 24, ring.z + Math.cos(heading) * back,
    heading + 0.10, 44,
  );
  flight.fuel = 0.30;
  const pilot = new Autopilot();
  flySteps(flight, run, pilot, terrain, 5.6, () => {
    const target = run.guidanceTarget(flight);
    pilot.setTarget(target.x, target.y, target.z, 44);
  });
  run.timeSec = 268;
  return { flight, run, sortieIndex: 2 };
}

const SCENES = {
  takeoff: stageTakeoff,
  flight: stageFlight,
  final: stageFinal,
  dusk: stageDusk,
};

/** Stage the named scene (any other name stages the flight scene) on a fresh world. */
export function stageShot(name, terrain) {
  const stage = SCENES[name] || stageFlight;
  return stage(terrain);
}
