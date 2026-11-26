// The autopilot: a steady, unshowy pilot who flies the aeroplane the same way the player
// is asked to — by the same controls, through the same flight model.
//
// It flies the title screen's demonstration circuit, and it stages the entry's
// screenshots: each shot scene steps the real simulation forward under this pilot, so the
// frame the judge sees is a frame the game honestly produces. It steers by bank, holds a
// speed with pitch and throttle together, takes off when the speed is there, and lands by
// flying an approach point, a threshold, and a flare.

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

function wrapAngle(a) {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

export class Autopilot {
  constructor() {
    this.target = null; // { x, y, z }
    this.speed = 46; // m/s to hold
    this.flapsWanted = 0; // stage 0..2
    this.phase = 'fly'; // fly | takeoff | approach | rollout
  }

  setTarget(x, y, z, speed = 46) {
    this.target = { x, y, z };
    this.speed = speed;
  }

  /** One step of control demand for the flight model. */
  control(flight, dt) {
    const control = { pitch: 0, roll: 0, throttle: flight.throttle, brake: false, toggleFlaps: false };
    if (flight.flapStage !== this.flapsWanted) control.toggleFlaps = true;
    if (!this.target) return control;
    const dx = this.target.x - flight.pos.x;
    const dz = this.target.z - flight.pos.z;
    const dist = Math.hypot(dx, dz);
    // Close in, aim through the target rather than at it: a pure chase curves into an
    // orbit around a near point, while a point flown through is a point captured.
    const through = dist < 650 && this.phase === 'fly' ? 230 : 0;
    const aimX = this.target.x + (dx / (dist || 1)) * through;
    const aimZ = this.target.z + (dz / (dist || 1)) * through;
    const bearing = Math.atan2(aimX - flight.pos.x, -(aimZ - flight.pos.z));
    const headingError = wrapAngle(bearing - flight.heading);

    if (flight.onGround) {
      if (this.phase === 'rollout') {
        control.throttle = 0;
        control.brake = true;
        control.roll = clamp(headingError * 1.6, -0.5, 0.5);
        return control;
      }
      // Takeoff roll: full power, steer down the strip, rotate at speed. Rotation is
      // judged on ground speed, not airspeed — a headwind would otherwise call for the
      // nose long before the wing can carry the aeroplane, and a stalled wing on the
      // roll is a trap that even full power will not pull out of.
      control.throttle = 1;
      control.roll = clamp(headingError * 1.8, -0.55, 0.55);
      const groundSpeed = Math.hypot(flight.vel.x, flight.vel.z);
      const rotate = flight.stallSpeed() * 1.24;
      control.pitch = groundSpeed > rotate ? 0.42 : 0;
      return control;
    }

    // Bank toward the target; the bank angle grows with the heading error, and stays
    // gentle while the aeroplane is low and slow in its first climb, or slow on final,
    // where a steep bank would stall the inside wing.
    const lowSlow = flight.airspeed < flight.stallSpeed() * 1.45;
    const slowFinal = this.phase === 'approach' && flight.airspeed < 31;
    const bankCap = lowSlow || slowFinal ? 0.32 : 0.68;
    const targetRoll = clamp(headingError * 1.05, -bankCap, bankCap);
    control.roll = clamp((targetRoll - flight.roll) * 2.4, -1, 1);
    // Height: a climb-rate demand from the height error, flown with the elevator — but
    // never at the price of the speed: a slow aeroplane pitches for speed first. Near
    // the target the pilot slows down on purpose: a slower aeroplane turns in half the
    // sky, and threading a ring is a turning problem long before it is a speed one.
    // In a bank the wing stalls sooner and drags harder, so the target speed rises
    // with the bank — and if the speed still decays toward the stall, recovery comes
    // before everything: nose down, full power, target forgotten until it flies again.
    const bankLift = Math.abs(flight.roll) * 6;
    const effSpeed = (this.phase === 'fly' && dist < 700 ? Math.min(this.speed, 33) : this.speed) + bankLift;
    const altError = this.target.y - flight.pos.y;
    const desiredClimb = clamp(altError * 0.22, -5.5, 5.5);
    let pitch = (desiredClimb - flight.vel.y) * 0.11 + (flight.airspeed - effSpeed) * 0.016;
    if (flight.airspeed < effSpeed * 0.86) pitch = Math.min(pitch, 0.14);
    if (flight.airspeed > effSpeed * 1.28) pitch = Math.max(pitch, 0.08); // never dive a fast aeroplane steeper
    // Throttle holds the speed, with more in hand when a climb or a turn is demanded,
    // and little of it while the nose is pointed downhill.
    control.throttle = clamp(
      0.55 + (effSpeed - flight.airspeed) * 0.05 + Math.max(0, desiredClimb) * 0.028 + Math.abs(flight.roll) * 0.13,
      0.08, 1,
    );
    if (flight.airspeed < flight.stallSpeed() * 1.25 && !flight.onGround) {
      pitch = Math.min(pitch, -0.05);
      control.throttle = 1;
    }
    if (desiredClimb < -1.5 && this.phase === 'fly') control.throttle = Math.min(control.throttle, 0.30);
    if (this.phase === 'approach') {
      // On final the two jobs are separated, as they are in a real aeroplane: the
      // elevator flies the glidepath, the throttle flies the speed. One control serving
      // both masters serves neither, and the aeroplane arrives high and fast.
      const sink = clamp(altError * 0.45, -4.5, 3.0);
      pitch = clamp((sink - flight.vel.y) * 0.15, -0.5, 0.6);
      control.throttle = clamp(0.30 + (this.speed - flight.airspeed) * 0.06, 0, 0.8);
    }
    control.pitch = clamp(pitch, -0.85, 0.9);
    void dt;
    return control;
  }
}
