// One sortie, run: the ring course as a state machine, the scoring, and the judgement of
// the arrival at the end of it.
//
// Rings must be flown in order. Passing through the amber ring scores a base hundred plus
// an accuracy bonus for threading the centre and a smaller bonus for carrying speed;
// flying past the ring's plane without threading it just calls the pilot back — a missed
// ring is never lost, only time is. The sortie is delivered when every ring is flown and
// the aeroplane is brought to a stop on the destination strip; a stop anywhere else, a
// ditching, or a crash each ends the sortie its own way, with the score it earned.

import { STRIPS, stripLocal } from './world.js';
import { KNOTS } from './flight.js';

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return Math.abs(d);
}

export class SortieRun {
  constructor(sortie, sortieIndex) {
    this.sortie = sortie;
    this.sortieIndex = sortieIndex;
    this.rings = sortie.rings.map((r, i) => ({ ...r, state: i === 0 ? 'next' : 'todo' }));
    this.nextIndex = 0;
    this.score = 0;
    this.ringPoints = 0;
    this.ringsFlown = 0;
    this.timeSec = 0;
    this.hasFlown = false;
    this.finished = false;
    this.outcome = null; // { kind, title, note, rows, total, grade, delivered }
    this.touchdown = null; // the arrival judgement, once down
    this.stopClock = 0;
    this.prevAlong = null;
    this.message = null;
    this.landingPoints = 0;
    this.lastRingGain = 0; // the points the last threaded ring paid, for the popup
    this.rejoin = false; // the guidance is flying the aeroplane back to rejoin the course
  }

  get allRingsDone() { return this.nextIndex >= this.rings.length; }

  /** The point the course is currently steering the pilot to: a ring, or the strip. */
  currentTarget() {
    if (!this.allRingsDone) {
      const ring = this.rings[this.nextIndex];
      return { kind: 'ring', x: ring.x, y: ring.alt, z: ring.z, label: `RING ${this.nextIndex + 1} OF ${this.rings.length}` };
    }
    const strip = STRIPS[this.sortie.landAt];
    return { kind: 'strip', x: strip.cx, y: strip.elev + 30, z: strip.cz, label: `LAND AT ${strip.name.toUpperCase()}` };
  }

  /**
   * The steering point for a pilot (the autopilot, in the demo and the screenshots):
   * a carrot on the course line, ahead of where the aeroplane's track crosses it, so the
   * course is intercepted and flown along rather than chased into an orbit around a ring.
   * Close to the ring — or on short final — the carrot is the target itself.
   */
  guidanceTarget(flight) {
    if (!this.allRingsDone) {
      const ring = this.rings[this.nextIndex];
      const prev = this.nextIndex === 0
        ? { x: STRIPS[this.sortie.startStrip].cx, z: STRIPS[this.sortie.startStrip].cz }
        : this.rings[this.nextIndex - 1];
      let dx = ring.x - prev.x;
      let dz = ring.z - prev.z;
      const segLen = Math.hypot(dx, dz) || 1;
      dx /= segLen; dz /= segLen;
      const relX = flight.pos.x - prev.x;
      const relZ = flight.pos.z - prev.z;
      const alongRaw = relX * dx + relZ * dz;
      const along = Math.max(0, Math.min(segLen, alongRaw));
      const cross = Math.abs(relX * dz - relZ * dx);
      const distToRing = Math.hypot(flight.pos.x - ring.x, flight.pos.z - ring.z);
      // Overshot the ring without threading it: fly back to a rejoin point on the course
      // line and come at it again along the line, rather than orbiting the ring itself.
      if (!this.rejoin && alongRaw > segLen + 80 && distToRing > 120) this.rejoin = true;
      if (this.rejoin) {
        const back = Math.max(150, segLen - 550);
        const point = { kind: 'ring', x: prev.x + dx * back, y: ring.alt, z: prev.z + dz * back };
        const distToPoint = Math.hypot(flight.pos.x - point.x, flight.pos.z - point.z);
        if (distToPoint < 170 || (alongRaw < segLen - 380 && cross < 220)) this.rejoin = false;
        else return point;
      }
      if (distToRing < 210) return { kind: 'ring', x: ring.x, y: ring.alt, z: ring.z };
      // The carrot runs ahead on the course line, but its lead shrinks as the ring
      // nears: a long lead cuts the corner and arrives at the ring from a bad angle,
      // while a short lead keeps the aeroplane on the line for a clean threading.
      // And when the aeroplane is well off the line, the lead shrinks hard the other
      // way — a long sliding carrot holds an offset course parallel to the line
      // forever, while a near one forces a proper intercept angle.
      let lead = clamp(distToRing * 0.8, 200, 420);
      if (cross > 150) lead = 150;
      const carrot = Math.min(segLen, along + lead);
      return {
        kind: 'ring',
        x: prev.x + dx * carrot,
        y: ring.alt,
        z: prev.z + dz * carrot,
      };
    }
    const strip = STRIPS[this.sortie.landAt];
    const sin = Math.sin(strip.heading);
    const cos = Math.cos(strip.heading);
    const threshold = {
      x: strip.cx - sin * (strip.length / 2),
      z: strip.cz + cos * (strip.length / 2),
    };
    const local = stripLocal(strip, flight.pos.x, flight.pos.z);
    const before = -(local.along + strip.length / 2); // metres before the threshold, along the strip
    const distToThreshold = Math.hypot(flight.pos.x - threshold.x, flight.pos.z - threshold.z);
    // The aim point sits below the ground itself: aim at the surface and ground effect
    // floats the aeroplane the length of the strip without ever quite arriving.
    if (distToThreshold < 240) return { kind: 'strip', x: threshold.x, y: strip.elev - 2.0, z: threshold.z };
    // A carrot on the centreline, ahead of the aeroplane's own position along it; the
    // descent is flown by distance to the threshold, a steady four-degree glide.
    const carrotBefore = Math.max(40, Math.min(2200, before) - 380);
    return {
      kind: 'strip',
      x: threshold.x - sin * carrotBefore,
      y: strip.elev + 3.5 + Math.min(72, distToThreshold * 0.075),
      z: threshold.z + cos * carrotBefore,
    };
  }

  objectiveText(flight) {
    const target = this.currentTarget();
    const dist = Math.hypot(flight.pos.x - target.x, flight.pos.z - target.z);
    const distText = dist >= 1000 ? `${(dist / 1000).toFixed(1)} km` : `${Math.round(dist)} m`;
    return `${target.label} · ${distText}`;
  }

  say(text, colour, seconds = 2.2) {
    this.message = { text, colour, until: this.timeSec + seconds };
  }

  /** Advance the sortie by one step; consumes the flight model's events. */
  update(dt, flight, events, sound) {
    if (this.finished) return;
    this.timeSec += dt;
    if (!flight.onGround) this.hasFlown = true;
    if (!flight.onGround && !this.allRingsDone) this.checkRing(flight, sound);
    if (events.crashed) {
      this.finish('crashed', events.crashed.reason, flight);
      sound.crash();
      return;
    }
    if (events.ditched) {
      this.finish('ditched', 'The aeroplane is down in the sea, floating but finished for the day.', flight);
      sound.noiseBurst(0.5, 500, 0.2);
      return;
    }
    if (events.touchdown) {
      this.judgeTouchdown(events.touchdown, flight);
      sound.touchdown(clamp(-events.touchdown.sink / 6, 0.1, 1));
    }
    // A sortie ends when the aeroplane has flown and then come to a stop on the ground.
    if (this.hasFlown && flight.onGround && this.touchdown) {
      const groundSpeed = Math.hypot(flight.vel.x, flight.vel.z);
      if (groundSpeed < 1.3) {
        this.stopClock += dt;
        if (this.stopClock > 0.9) this.finishAfterStop(flight);
      } else {
        this.stopClock = 0;
      }
    }
  }

  /** Ring capture: crossing the ring's plane inside its radius, judged on the centre. */
  checkRing(flight, sound) {
    const ring = this.rings[this.nextIndex];
    const prev = this.nextIndex === 0
      ? { x: STRIPS[this.sortie.startStrip].cx, z: STRIPS[this.sortie.startStrip].cz }
      : this.rings[this.nextIndex - 1];
    const next = this.nextIndex === this.rings.length - 1 ? ring : this.rings[this.nextIndex + 1];
    let nx = next.x - prev.x;
    let nz = next.z - prev.z;
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl; nz /= nl;
    const dx = flight.pos.x - ring.x;
    const dy = flight.pos.y - ring.alt;
    const dz = flight.pos.z - ring.z;
    const along = dx * nx + dz * nz;
    const radial = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - along * along));
    const dist3d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    // Threading the ring means passing through its disc — judged on the crossing — or
    // passing within the ring's own radius of its centre, which on a sharp turn of the
    // course is the same feat flown a little wide.
    const threaded = (this.prevAlong !== null && this.prevAlong < 0 && along >= 0 && radial <= ring.r)
      || dist3d <= ring.r;
    if (threaded) {
      const miss = Math.min(radial, dist3d);
      const accuracy = Math.round((1 - miss / ring.r) * 50);
      const speedBonus = Math.round(clamp((flight.airspeed - 28) / 42, 0, 1) * 25);
      const points = 100 + accuracy + speedBonus;
      this.score += points;
      this.ringPoints += points;
      this.lastRingGain = points;
      this.ringsFlown += 1;
      ring.state = 'done';
      this.nextIndex += 1;
      if (this.nextIndex < this.rings.length) this.rings[this.nextIndex].state = 'next';
      sound.ringChime();
      this.say(
        this.allRingsDone ? `LAST RING +${points} — NOW LAND` : `RING ${this.ringsFlown} +${points}`,
        '#ffb054',
      );
      this.prevAlong = null;
      return;
    }
    if (this.prevAlong !== null && this.prevAlong < 0 && along >= 0 && radial < ring.r * 2.6) {
      sound.ringMissed();
      this.say('SO CLOSE — CIRCLE BACK FOR THE RING', '#ff8a7a', 2.6);
    }
    if (along < -30 && this.prevAlong !== null && this.prevAlong >= 30) {
      this.say('YOU PASSED THE RING — TURN BACK FOR IT', '#ff8a7a', 2.6);
    }
    this.prevAlong = along;
  }

  /** Score the arrival itself: where, how gently, and how straight. */
  judgeTouchdown(touchdown, flight) {
    let stripIndex = -1;
    let local = null;
    STRIPS.forEach((strip, i) => {
      const l = stripLocal(strip, touchdown.x, touchdown.z);
      // The carved plateau runs a little past the painted ends; an arrival there is an
      // arrival on the strip, not in the field.
      if (Math.abs(l.across) <= strip.width / 2 + 7 && Math.abs(l.along) <= strip.length / 2 + 40) {
        stripIndex = i;
        local = l;
      }
    });
    const sink = touchdown.sink;
    let quality;
    let points;
    if (sink >= -1.3) { quality = 'GREASED'; points = 300; }
    else if (sink >= -2.3) { quality = 'SMOOTH'; points = 245; }
    else if (sink >= -3.3) { quality = 'FIRM'; points = 175; }
    else if (sink >= -4.4) { quality = 'HEAVY'; points = 105; }
    else { quality = 'HARD — THE GEAR IS BENT'; points = 45; }
    let alignment = 0;
    if (stripIndex >= 0) {
      const strip = STRIPS[stripIndex];
      const err = Math.min(angleDiff(flight.heading, strip.heading), angleDiff(flight.heading, strip.heading + Math.PI));
      alignment = err < 0.10 ? 60 : err < 0.26 ? 30 : 0;
    }
    this.touchdown = {
      stripIndex,
      quality,
      points: stripIndex >= 0 ? points + alignment : Math.round(points * 0.3),
      sink,
      speedKt: Math.round(touchdown.speed * KNOTS),
      onStrip: stripIndex >= 0,
      local,
    };
    if (stripIndex >= 0) {
      this.say(`TOUCHDOWN — ${quality} · ${this.touchdown.speedKt} KT`, '#7dd87d', 3);
    } else {
      this.say('DOWN IN THE FIELD — NOT THE STRIP', '#ffb054', 3);
    }
  }

  finishAfterStop(flight) {
    const td = this.touchdown;
    if (td && td.stripIndex === this.sortie.landAt && this.allRingsDone) {
      this.landingPoints = td.points;
      this.finish('delivered', null, flight);
    } else if (td && td.stripIndex >= 0 && td.stripIndex !== this.sortie.landAt) {
      this.landingPoints = Math.round(td.points * 0.4);
      this.finish('wrongfield', `You put down safely at ${STRIPS[td.stripIndex].name} — but the mail was for ${STRIPS[this.sortie.landAt].name}.`, flight);
    } else if (!this.allRingsDone) {
      this.finish('early', 'Down safe, but the mail run was not finished — the remaining rings were never flown.', flight);
    } else {
      this.landingPoints = td ? td.points : 0;
      this.finish('field', 'Down in one piece off the strip. The mail survives; the schedule does not.', flight);
    }
  }

  /** Build the result the debrief screen shows, and close the sortie. */
  finish(kind, note, flight) {
    if (this.finished) return;
    this.finished = true;
    const delivered = kind === 'delivered';
    let timeBonus = 0;
    if (delivered) {
      const par = this.sortie.rings.length * 38 + 170;
      timeBonus = Math.round(clamp((par - this.timeSec) * 2, 0, 320));
    }
    const damagePenalty = flight ? Math.round(flight.damage * 150) : 0;
    const rows = [
      { label: `Rings flown (${this.ringsFlown} of ${this.rings.length})`, value: this.ringPoints },
    ];
    if (this.landingPoints > 0) {
      rows.push({ label: `Landing — ${this.touchdown ? this.touchdown.quality.toLowerCase() : ''}`, value: this.landingPoints });
    }
    if (timeBonus > 0) rows.push({ label: 'Time bonus', value: timeBonus });
    if (damagePenalty > 0) rows.push({ label: 'Airframe damage', value: -damagePenalty });
    const total = Math.max(0, this.ringPoints + this.landingPoints + timeBonus - damagePenalty);
    const maxScore = this.rings.length * 175 + 360 + 320;
    let grade = null;
    if (delivered) {
      const frac = total / maxScore;
      grade = frac >= 0.78 ? 'S' : frac >= 0.62 ? 'A' : frac >= 0.45 ? 'B' : 'C';
    }
    const titles = {
      delivered: 'MAIL DELIVERED',
      wrongfield: 'WRONG FIELD',
      early: 'PUT DOWN EARLY',
      field: 'DOWN IN THE FIELD',
      ditched: 'DITCHED',
      crashed: 'CRASHED',
    };
    this.outcome = {
      kind,
      delivered,
      title: titles[kind] || 'SORTIE OVER',
      note: note || (delivered ? `Every ring flown and a ${this.touchdown.quality.toLowerCase()} arrival at ${STRIPS[this.sortie.landAt].name}.` : ''),
      rows,
      total,
      grade,
    };
    this.score = total;
  }
}
