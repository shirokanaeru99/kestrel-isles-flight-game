// The Kestrel K-1 bush plane and its flight model.
//
// A vector model, arcade in feel but honest in behaviour: thrust, drag, lift from the angle
// of attack, weight, coordinated turns from bank, stalls when the wing is pulled past its
// limit, ground effect over the strip, and a ground roll that needs the speed built up
// before the aeroplane will fly. Speeds the pilot sees are knots; the model works in metres
// and seconds. Damage accrues from hard arrivals and overspeed, and the engine stops when
// the tank is dry — the aeroplane glides, and a gentle arrival in a meadow or a ditching
// in the sea is survivable where a hillside is not.

import { stripPoint } from './world.js';

export const KNOTS = 1.94384; // metres per second to knots
const GRAVITY = 9.81;
const MASS = 760; // kg, with pilot, mail and fuel
const WING_AREA = 16.5; // m^2
const MAX_THRUST = 3050; // N at sea level, full throttle, standing still
const VNE = 68; // m/s, never-exceed speed (about 132 kt)

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

export class Aircraft {
  constructor() {
    this.pos = { x: 0, y: 0, z: 0 };
    this.vel = { x: 0, y: 0, z: 0 };
    this.heading = 0;
    this.pitch = 0;
    this.roll = 0;
    this.throttle = 0;
    this.flapStage = 0; // 0 up, 1 half, 2 full
    this.brake = false;
    this.onGround = true;
    this.fuel = 1;
    this.damage = 0;
    this.rpm = 0;
    this.stalled = false;
    this.alpha = 0;
    this.airspeed = 0;
    this.propPhase = 0;
    this.gearHeight = 1.6;
    this.time = 0;
  }

  /** Park the aeroplane at the departure end of a strip, engine idling, tanks as briefed. */
  resetOnStrip(strip, fuelFraction) {
    const start = stripPoint(strip, -strip.length / 2 + 70, 0);
    this.pos = { x: start.x, y: strip.elev + this.gearHeight, z: start.z };
    this.vel = { x: 0, y: 0, z: 0 };
    this.heading = strip.heading;
    this.pitch = 0;
    this.roll = 0;
    this.throttle = 0;
    this.flapStage = 0;
    this.brake = false;
    this.onGround = true;
    this.fuel = fuelFraction;
    this.damage = 0;
    this.rpm = 0.22;
    this.stalled = false;
    this.alpha = 0;
    this.airspeed = 0;
    this.time = 0;
  }

  /** Put the aeroplane in the air at a point, for the title-screen demo and the screenshots. */
  resetAirborne(x, y, z, heading, speed) {
    this.pos = { x, y, z };
    this.heading = heading;
    this.pitch = 0.02;
    this.roll = 0;
    this.vel = { x: Math.sin(heading) * speed, y: 0, z: -Math.cos(heading) * speed };
    this.throttle = 0.62;
    this.flapStage = 0;
    this.brake = false;
    this.onGround = false;
    this.fuel = 1;
    this.damage = 0;
    this.rpm = 0.8;
    this.stalled = false;
    this.alpha = 0.05;
    this.airspeed = speed;
    this.time = 0;
  }

  get flapDeflection() { return this.flapStage * 0.5; }

  /** Stall speed right now, m/s: flaps and damage both move it. */
  stallSpeed() { return 24.5 - this.flapDeflection * 4.5; }

  /** The nose direction as a unit vector. */
  forward() {
    const cp = Math.cos(this.pitch);
    return { x: Math.sin(this.heading) * cp, y: Math.sin(this.pitch), z: -Math.cos(this.heading) * cp };
  }

  /**
   * Advance one step. `control` is { pitch, roll, throttle, brake, toggleFlaps } with pitch
   * and roll in -1..1; `wind` is { x, z, gustX, gustZ } in m/s. Returns an events object:
   * { touchdown, crashed, ditched } with at most one of them set.
   */
  step(dt, control, wind, terrain) {
    const events = { touchdown: null, crashed: null, ditched: false };
    this.time += dt;
    if (control.toggleFlaps) this.flapStage = (this.flapStage + 1) % 3;
    this.throttle = clamp(control.throttle, 0, 1);
    this.brake = !!control.brake;

    // Air-relative velocity and the quantities the wing feels.
    const wax = wind.x + (wind.gustX || 0);
    const waz = wind.z + (wind.gustZ || 0);
    const vax = this.vel.x - wax;
    const vay = this.vel.y;
    const vaz = this.vel.z - waz;
    const airspeed = Math.sqrt(vax * vax + vay * vay + vaz * vaz);
    this.airspeed = airspeed;
    const fwd = this.forward();

    // Attitude: the stick moves pitch and roll at rates the airspeed makes honest, the
    // dihedral settles the wings when the stick is centred, and a stalled wing drops the nose.
    const authority = this.onGround ? clamp(airspeed / 30, 0.08, 0.8) : clamp(airspeed / 26, 0.3, 1);
    this.pitch += control.pitch * 0.85 * authority * dt;
    if (this.stalled && !this.onGround) this.pitch -= 0.55 * dt;
    this.pitch = clamp(this.pitch, -0.52, 0.60);
    this.roll += control.roll * 1.85 * authority * dt;
    if (Math.abs(control.roll) < 0.05) this.roll -= this.roll * 0.5 * dt;
    this.roll = clamp(this.roll, -1.25, 1.25);

    // Turning: bank makes the turn in the air; the nosewheel steers on the ground.
    if (this.onGround) {
      const groundSpeed = Math.hypot(this.vel.x, this.vel.z);
      this.heading += control.roll * clamp(groundSpeed / 12, 0, 1) * 0.55 * dt;
    } else {
      this.heading += (GRAVITY * Math.tan(this.roll) / Math.max(airspeed, 14)) * dt;
    }

    // Aerodynamics.
    const gamma = Math.atan2(vay, Math.max(1, Math.hypot(vax, vaz)));
    let alpha = this.pitch - gamma;
    while (alpha > Math.PI) alpha -= 2 * Math.PI;
    while (alpha < -Math.PI) alpha += 2 * Math.PI;
    this.alpha = alpha;
    const flap = this.flapDeflection;
    let cl = 5.7 * alpha + 0.38 * flap;
    cl = clamp(cl, -1.25, 1.42 + 0.30 * flap);
    this.stalled = !this.onGround && alpha > 0.245 && airspeed > 6;
    if (alpha > 0.245) cl *= Math.max(0.42, 1 - (alpha - 0.245) * 2.1);
    let cd = 0.034 + 0.052 * cl * cl + 0.030 * flap;
    if (alpha > 0.245) cd += (alpha - 0.245) * 0.55;
    const q = 0.5 * 1.225 * airspeed * airspeed;
    // Ground effect: within a wingspan of the ground the wing lifts a little better.
    const groundY = terrain.heightAt(this.pos.x, this.pos.z);
    const heightAboveGround = this.pos.y - groundY;
    const groundEffect = heightAboveGround < 11 ? 1 + 0.16 * (1 - heightAboveGround / 11) : 1;

    // The wing's up vector, from heading, pitch and roll (yaw, then pitch, then roll,
    // with a positive roll banking the up vector toward the right wingtip).
    const sh = Math.sin(this.heading);
    const ch = Math.cos(this.heading);
    const sp = Math.sin(this.pitch);
    const cp = Math.cos(this.pitch);
    const sr = Math.sin(this.roll);
    const cr = Math.cos(this.roll);
    const up = {
      x: sr * ch - cr * sp * sh,
      y: cp * cr,
      z: sr * sh + cr * sp * ch,
    };

    let fx = 0;
    let fy = -MASS * GRAVITY;
    let fz = 0;
    if (airspeed > 0.5) {
      const inv = 1 / airspeed;
      const ux = vax * inv;
      const uy = vay * inv;
      const uz = vaz * inv;
      // Lift acts perpendicular to the airflow, toward the wing's up.
      let lx = up.x - ux * (up.x * ux + up.y * uy + up.z * uz);
      let ly = up.y - uy * (up.x * ux + up.y * uy + up.z * uz);
      let lz = up.z - uz * (up.x * ux + up.y * uy + up.z * uz);
      const llen = Math.hypot(lx, ly, lz) || 1;
      lx /= llen; ly /= llen; lz /= llen;
      const lift = q * WING_AREA * cl * groundEffect;
      const drag = q * WING_AREA * cd;
      fx += lx * lift - ux * drag;
      fy += ly * lift - uy * drag;
      fz += lz * lift - uz * drag;
    }
    const engineAlive = this.fuel > 0 && this.damage < 1;
    const thrust = engineAlive ? this.throttle * MAX_THRUST * Math.max(0.22, 1 - airspeed / 98) : 0;
    fx += fwd.x * thrust;
    fy += fwd.y * thrust;
    fz += fwd.z * thrust;

    // Fuel and the engine note follow the throttle.
    if (engineAlive && this.throttle > 0.02) {
      this.fuel = Math.max(0, this.fuel - dt * (0.00055 + 0.0021 * this.throttle));
    }
    const rpmTarget = this.fuel > 0 ? 0.22 + this.throttle * 0.78 : 0.16;
    this.rpm += (rpmTarget - this.rpm) * Math.min(1, dt * 1.6);
    this.propPhase += dt * (4 + this.rpm * 46);

    // Overspeed hurts the airframe.
    if (!this.onGround && airspeed > VNE) {
      this.damage = Math.min(1, this.damage + dt * 0.055 * (airspeed - VNE) / 8);
      if (this.damage >= 1) {
        events.crashed = { reason: 'The airframe came apart past its never-exceed speed.' };
        return events;
      }
    }

    if (this.onGround) return this.stepOnGround(dt, events, terrain, groundY, fx, fz);

    // Integrate in the air.
    this.vel.x += (fx / MASS) * dt;
    this.vel.y += (fy / MASS) * dt;
    this.vel.z += (fz / MASS) * dt;
    this.pos.x += this.vel.x * dt;
    this.pos.y += this.vel.y * dt;
    this.pos.z += this.vel.z * dt;

    // Arrival: the belly reaches the ground.
    const floor = Math.max(groundY, 0); // the sea is a floor of its own kind
    if (this.pos.y <= floor + this.gearHeight) {
      this.pos.y = floor + this.gearHeight;
      return this.arrive(events, terrain, groundY);
    }
    return events;
  }

  /** Rolling on the ground: thrust against drag, friction and brakes; lift decides leaving. */
  stepOnGround(dt, events, terrain, groundY, fx, fz) {
    const fwdH = { x: Math.sin(this.heading), z: -Math.cos(this.heading) };
    let along = this.vel.x * fwdH.x + this.vel.z * fwdH.z;
    // Rebuild the ground velocity along the nose each step: no sideways sliding.
    let accel = (fx * fwdH.x + fz * fwdH.z) / MASS;
    accel -= 0.045 * along; // rolling drag, roughly proportional at these speeds
    accel -= Math.sign(along) * Math.min(Math.abs(along) / Math.max(dt, 0.001), 0.35); // rolling friction
    if (this.brake) accel -= Math.sign(along) * Math.min(Math.abs(along) / Math.max(dt, 0.001), 4.6);
    along = Math.max(0, along + accel * dt);
    this.vel.x = fwdH.x * along;
    this.vel.z = fwdH.z * along;
    this.vel.y = 0;
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    const newGround = terrain.heightAt(this.pos.x, this.pos.z);
    this.pos.y = Math.max(newGround, 0) + this.gearHeight;
    // Running off the end of the land into the sea at speed is a crash; rolling in gently is a ditching.
    if (newGround < -1.5 && this.pos.y <= this.gearHeight + 0.2) {
      if (along > 16) { events.crashed = { reason: 'You ran off the island into the sea.' }; return events; }
      events.ditched = true;
      return events;
    }
    // Liftoff: enough speed, a wing that can hold the weight, a nose held up — and power
    // still on. With the throttle closed the aeroplane stays down and rolls out.
    const liftSpeed = this.stallSpeed() * 1.12;
    if (along > liftSpeed && this.pitch > 0.045 && this.throttle > 0.3) {
      this.onGround = false;
      this.vel.y = Math.sin(this.pitch) * along * 0.55 + 0.6;
    }
    return events;
  }

  /** Judge an arrival from the air: a landing, a ditching, or a crash, by how it was flown. */
  arrive(events, terrain, groundY) {
    const sink = this.vel.y;
    const speed = Math.hypot(this.vel.x, this.vel.z);
    const onWater = groundY < -0.5;
    // Slope ahead: arriving into a hillside is not a landing.
    const ahead = terrain.heightAt(this.pos.x + Math.sin(this.heading) * 26, this.pos.z - Math.cos(this.heading) * 26);
    const slope = (ahead - groundY) / 26;
    if (onWater) {
      if (sink > -3.6 && speed < 36 && Math.abs(this.roll) < 0.3) {
        events.ditched = true;
        this.vel = { x: 0, y: 0, z: 0 };
      } else {
        events.crashed = { reason: 'The aeroplane went into the sea.' };
      }
      return events;
    }
    if (slope > 0.38 || sink < -8.2 || Math.abs(this.roll) > 0.55 || speed > 74) {
      const reason = slope > 0.38
        ? 'You flew into the hillside.'
        : sink < -8.2
          ? 'The arrival was far too hard — the gear collapsed.'
          : Math.abs(this.roll) > 0.55
            ? 'A wingtip caught the ground and the aeroplane cartwheeled.'
            : 'Far too fast to land — the aeroplane broke up on impact.';
      events.crashed = { reason };
      return events;
    }
    // A landing. Firm ones bend the aeroplane a little.
    let damage = 0;
    if (sink < -4.4) damage = Math.min(0.5, (-sink - 4.4) * 0.10);
    if (Math.abs(this.roll) > 0.3) damage += 0.12;
    this.damage = Math.min(1, this.damage + damage);
    this.onGround = true;
    events.touchdown = {
      sink,
      speed,
      damage,
      roll: this.roll,
      pitch: this.pitch,
      x: this.pos.x,
      z: this.pos.z,
    };
    this.vel.y = 0;
    return events;
  }
}
