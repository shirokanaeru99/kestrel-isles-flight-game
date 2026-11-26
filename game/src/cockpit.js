// The cockpit: a backlit instrument panel, the head-up readouts, the minimap, and
// the game's screens (title, briefing, pause and debrief), on the same canvas.
// Six round gauges — airspeed, horizon, altimeter, heading, vertical speed and
// tachometer — plus fuel and throttle bars and the flap lamps, in amber backlight.
// The horizon is a real one: it rolls against the bank and slides with the pitch,
// so the panel can genuinely be flown by, not just looked at.

import { KNOTS } from './flight.js';
import { WORLD_MIN } from './terrain.js';
import { STRIPS, SORTIES } from './world.js';

const FT = 3.28084;
const AMBER = '#ffb054';
const CREAM = '#f3e9d2';
const PANEL = '#141a20';

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

function text(ctx, str, x, y, size, colour, align = 'left', weight = 600) {
  ctx.font = `${weight} ${size}px system-ui, 'Segoe UI', sans-serif`;
  ctx.fillStyle = colour;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
}

export class Cockpit {
  constructor(terrain) {
    this.terrain = terrain;
    this.mapCanvas = this.buildMinimapBase();
  }

  /** The islands as a little chart, rendered once from the heightfield, baked
   * at twice the size it is drawn at so it stays crisp at a pixel ratio of 2. */
  buildMinimapBase() {
    const size = 304;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(size, size);
    for (let py = 0; py < size; py += 1) {
      for (let px = 0; px < size; px += 1) {
        const wx = WORLD_MIN + (px / size) * 6800;
        const wz = WORLD_MIN + (py / size) * 6800;
        const h = this.terrain.heightAt(wx, wz);
        const i = (py * size + px) * 4;
        let r; let g; let b;
        if (h < 0.5) { r = 18; g = 62; b = 92; }
        else if (h < 5) { r = 196; g = 178; b = 128; }
        else if (h > 320) { r = 108; g = 96; b = 92; }
        else { r = 74; g = 122; b = 58; }
        img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  // ---------------------------------------------------------------- the panel

  /** One round gauge shell: dark face, amber ring, glass glint. The name sits
   * low on the face, below the tick labels' arc, where it cannot collide. */
  gaugeShell(ctx, cx, cy, r, label, labelY = 0.80) {
    ctx.fillStyle = '#0b0f13';
    ctx.beginPath();
    ctx.arc(cx, cy, r + 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1a2129';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,176,84,0.5)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 1, 0, Math.PI * 2);
    ctx.stroke();
    if (label) text(ctx, label, cx, cy + r * labelY, r * 0.18, AMBER, 'center', 700);
  }

  /** A digital readout window: a dark inset box that keeps the figures legible. */
  readout(ctx, cx, cy, r, str, width) {
    const w = r * width;
    const h = r * 0.30;
    const y = cy + r * 0.31;
    ctx.fillStyle = '#05080b';
    ctx.fillRect(cx - w / 2, y - h / 2, w, h);
    ctx.strokeStyle = 'rgba(255,176,84,0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(cx - w / 2, y - h / 2, w, h);
    text(ctx, str, cx, y + 0.5, r * 0.19, CREAM, 'center', 700);
  }

  /** Tick marks around a gauge, from angle a0 to a1 (radians, 0 = up, clockwise). */
  ticks(ctx, cx, cy, r, a0, a1, count, labels = null, size = 0.17, labelRadius = 0.60, skipLine = -1) {
    ctx.strokeStyle = CREAM;
    ctx.fillStyle = CREAM;
    for (let i = 0; i < count; i += 1) {
      const a = a0 + (a1 - a0) * (i / (count - 1));
      const x0 = cx + Math.sin(a) * r * 0.80;
      const y0 = cy - Math.cos(a) * r * 0.80;
      const x1 = cx + Math.sin(a) * r * 0.92;
      const y1 = cy - Math.cos(a) * r * 0.92;
      if (i !== skipLine) {
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
      if (labels) {
        text(ctx, labels[i], cx + Math.sin(a) * r * labelRadius, cy - Math.cos(a) * r * labelRadius, r * size, CREAM, 'center', 600);
      }
    }
  }

  needle(ctx, cx, cy, r, angle, colour = AMBER) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = Math.max(2, r * 0.05);
    ctx.beginPath();
    ctx.moveTo(cx - Math.sin(angle) * r * 0.18, cy + Math.cos(angle) * r * 0.18);
    ctx.lineTo(cx + Math.sin(angle) * r * 0.80, cy - Math.cos(angle) * r * 0.80);
    ctx.stroke();
    ctx.fillStyle = '#0b0f13';
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.10, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  drawPanel(ctx, flight, w, h) {
    const panelH = Math.max(128, h * 0.225);
    const top = h - panelH;
    const grad = ctx.createLinearGradient(0, top, 0, h);
    grad.addColorStop(0, '#232c35');
    grad.addColorStop(0.06, PANEL);
    grad.addColorStop(1, '#0d1116');
    ctx.fillStyle = grad;
    ctx.fillRect(0, top, w, panelH);
    ctx.fillStyle = 'rgba(255,176,84,0.35)';
    ctx.fillRect(0, top, w, 1.6);
    const cy = top + panelH * 0.52;
    const r = Math.min(panelH * 0.40, w * 0.052);
    const xs = [0.10, 0.235, 0.37, 0.63, 0.765, 0.90].map((f) => w * f);

    // Airspeed, knots: green band in the working range, red at the never-exceed line.
    this.gaugeShell(ctx, xs[0], cy, r, 'AIRSPEED');
    const a0 = -2.25;
    const a1 = 2.25;
    const ktToAngle = (kt) => a0 + (clamp(kt, 0, 150) / 150) * (a1 - a0);
    ctx.strokeStyle = '#3fae5a';
    ctx.lineWidth = r * 0.09;
    ctx.beginPath();
    ctx.arc(xs[0], cy, r * 0.86, -Math.PI / 2 + ktToAngle(52), -Math.PI / 2 + ktToAngle(115));
    ctx.stroke();
    ctx.strokeStyle = '#d33f2e';
    ctx.beginPath();
    ctx.arc(xs[0], cy, r * 0.86, -Math.PI / 2 + ktToAngle(130), -Math.PI / 2 + ktToAngle(133));
    ctx.stroke();
    this.ticks(ctx, xs[0], cy, r, a0, a1, 7, ['0', '', '50', '', '100', '', '150']);
    this.needle(ctx, xs[0], cy, r, ktToAngle(flight.airspeed * KNOTS));
    this.readout(ctx, xs[0], cy, r, `${Math.round(flight.airspeed * KNOTS)} kt`, 0.84);

    // Artificial horizon: the bar rolls against the bank and slides with the
    // pitch. (Its name is lettered after the art, which would paint over it.)
    this.gaugeShell(ctx, xs[1], cy, r, '');
    ctx.save();
    ctx.beginPath();
    ctx.arc(xs[1], cy, r * 0.92, 0, Math.PI * 2);
    ctx.clip();
    ctx.translate(xs[1], cy);
    ctx.rotate(-flight.roll);
    const pitchPx = clamp(flight.pitch, -0.5, 0.6) * r * 1.15;
    ctx.fillStyle = '#3d7ab8';
    ctx.fillRect(-r, -r * 2 + pitchPx, r * 2, r * 2);
    ctx.fillStyle = '#7a5c38';
    ctx.fillRect(-r, pitchPx, r * 2, r * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-r, pitchPx - 1, r * 2, 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineWidth = 1.2;
    for (const off of [-0.35, 0.35]) {
      ctx.beginPath();
      ctx.moveTo(-r * 0.32, pitchPx + off * r);
      ctx.lineTo(r * 0.32, pitchPx + off * r);
      ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = AMBER;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(xs[1] - r * 0.52, cy);
    ctx.lineTo(xs[1] - r * 0.16, cy);
    ctx.lineTo(xs[1], cy + r * 0.13);
    ctx.lineTo(xs[1] + r * 0.16, cy);
    ctx.lineTo(xs[1] + r * 0.52, cy);
    ctx.stroke();
    text(ctx, 'HORIZON', xs[1], cy + r * 0.80, r * 0.18, AMBER, 'center', 700);

    // Altimeter, feet: one needle turn per 2,000 ft, with a digital window. The
    // bottom tick is left unnumbered — the gauge's name sits under it.
    this.gaugeShell(ctx, xs[2], cy, r, 'ALTIMETER');
    this.ticks(ctx, xs[2], cy, r, 0, Math.PI * 2 * 0.999, 11, ['0', '2', '4', '6', '8', '', '12', '14', '16', '18', ''], 0.155, 0.68, 5);
    const altFt = Math.max(0, flight.pos.y * FT);
    this.needle(ctx, xs[2], cy, r, (altFt / 2000) * Math.PI * 2);
    this.readout(ctx, xs[2], cy, r, `${Math.round(altFt)} ft`, 1.06);

    // Heading: a compass card turning under a fixed marker; its figures ride
    // close in and small, so one passing the bottom clears the gauge's name.
    this.gaugeShell(ctx, xs[3], cy, r, 'HEADING', 0.85);
    ctx.save();
    ctx.beginPath();
    ctx.arc(xs[3], cy, r * 0.92, 0, Math.PI * 2);
    ctx.clip();
    const cardinals = ['N', '3', '6', 'E', '12', '15', 'S', '21', '24', 'W', '30', '33'];
    for (let i = 0; i < 12; i += 1) {
      const a = i * (Math.PI / 6) - flight.heading;
      const lx = xs[3] + Math.sin(a) * r * 0.62;
      const ly = cy - Math.cos(a) * r * 0.62;
      if (Math.abs(Math.sin(a)) < 0.99) text(ctx, cardinals[i], lx, ly, r * 0.17, i % 3 === 0 ? AMBER : CREAM, 'center', 700);
    }
    ctx.restore();
    ctx.fillStyle = '#d33f2e';
    ctx.beginPath();
    ctx.moveTo(xs[3] - 5, cy - r * 0.97);
    ctx.lineTo(xs[3] + 5, cy - r * 0.97);
    ctx.lineTo(xs[3], cy - r * 0.78);
    ctx.closePath();
    ctx.fill();
    const hdg = ((Math.round(flight.heading * 180 / Math.PI) % 360) + 360) % 360;
    this.readout(ctx, xs[3], cy, r, `${String(hdg).padStart(3, '0')}°`, 0.76);

    // Vertical speed, thousands of feet per minute.
    this.gaugeShell(ctx, xs[4], cy, r, 'VERT SPEED');
    this.ticks(ctx, xs[4], cy, r, -2.3, 2.3, 5, ['-2', '-1', '0', '1', '2']);
    const fpm = clamp(flight.vel.y * FT * 60 / 1000, -2.4, 2.4);
    this.needle(ctx, xs[4], cy, r, (fpm / 2.4) * 2.3);

    // Tachometer: engine rpm as a percentage.
    this.gaugeShell(ctx, xs[5], cy, r, 'RPM %');
    this.ticks(ctx, xs[5], cy, r, -2.25, 2.25, 6, ['0', '20', '40', '60', '80', '100']);
    this.needle(ctx, xs[5], cy, r, -2.25 + clamp(flight.rpm, 0, 1.05) / 1.05 * 4.5, flight.fuel <= 0 ? '#d33f2e' : AMBER);

    // Fuel and throttle bars and the flap lamps, between the gauge groups.
    const bx = w * 0.475;
    const bw = w * 0.055;
    const bh = panelH * 0.52;
    const by = top + panelH * 0.16;
    ctx.fillStyle = '#0b0f13';
    ctx.fillRect(bx, by, bw * 0.38, bh);
    const fuelLevel = clamp(flight.fuel, 0, 1);
    ctx.fillStyle = fuelLevel < 0.15 ? '#d33f2e' : '#e8a33d';
    ctx.fillRect(bx, by + bh * (1 - fuelLevel), bw * 0.38, bh * fuelLevel);
    text(ctx, 'FUEL', bx + bw * 0.19, by + bh + 13, 11, AMBER, 'center', 700);
    ctx.fillStyle = '#0b0f13';
    ctx.fillRect(bx + bw * 0.55, by, bw * 0.38, bh);
    ctx.fillStyle = '#7fc4e8';
    ctx.fillRect(bx + bw * 0.55, by + bh * (1 - flight.throttle), bw * 0.38, bh * flight.throttle);
    text(ctx, 'THR', bx + bw * 0.74, by + bh + 13, 11, AMBER, 'center', 700);
    const flapNames = ['UP', 'HALF', 'FULL'];
    for (let i = 0; i < 3; i += 1) {
      ctx.fillStyle = flight.flapStage === i ? AMBER : '#2a323b';
      ctx.beginPath();
      ctx.arc(bx + 10 + i * 17, by + bh + 30, 4.6, 0, Math.PI * 2);
      ctx.fill();
    }
    text(ctx, `FLAPS ${flapNames[flight.flapStage]}`, bx + bw / 2, by + bh + 46, 10.5, CREAM, 'center', 700);
    if (flight.brake) text(ctx, 'BRAKE', bx + bw / 2, by - 4, 11, '#d33f2e', 'center', 800);
  }

  // ---------------------------------------------------------------- the HUD

  drawHud(ctx, view, w, h) {
    const flight = view.flight;
    // Objective line, top centre.
    ctx.fillStyle = 'rgba(10,16,22,0.45)';
    const objW = Math.min(w * 0.52, 620);
    ctx.fillRect(w / 2 - objW / 2, 12, objW, 40);
    text(ctx, view.objective, w / 2, 32, 17, CREAM, 'center', 700);
    // Score and clock, top left.
    text(ctx, `SCORE ${view.score}`, 18, 24, 19, AMBER, 'left', 800);
    const mm = String(Math.floor(view.timeSec / 60)).padStart(2, '0');
    const ss = String(Math.floor(view.timeSec % 60)).padStart(2, '0');
    text(ctx, `${mm}:${ss}`, 18, 48, 15, CREAM, 'left', 600);
    if (view.windLabel) text(ctx, view.windLabel, 18, 70, 13, '#bcd6e4', 'left', 600);
    // Airframe integrity, under the score.
    if (flight.damage > 0.02) {
      ctx.fillStyle = 'rgba(10,16,22,0.45)';
      ctx.fillRect(18, 84, 128, 12);
      ctx.fillStyle = flight.damage > 0.6 ? '#d33f2e' : '#e8a33d';
      ctx.fillRect(20, 86, 124 * (1 - flight.damage), 8);
      text(ctx, 'AIRFRAME', 18, 108, 11, CREAM, 'left', 700);
    }
    // The big transient message, centre screen.
    if (view.message && view.timeSec < view.message.until) {
      const remain = view.message.until - view.timeSec;
      ctx.globalAlpha = clamp(remain / 0.5, 0, 1);
      text(ctx, view.message.text, w / 2, h * 0.30, 30, view.message.colour || AMBER, 'center', 800);
      ctx.globalAlpha = 1;
    }
    // Warnings under the objective.
    let wy = 66;
    if (flight.stalled) {
      if ((view.timeSec * 2.4) % 1 < 0.62) text(ctx, 'STALL', w / 2, wy, 22, '#ff5147', 'center', 800);
      wy += 26;
    }
    if (!flight.onGround && flight.airspeed * KNOTS > 128) {
      text(ctx, 'OVERSPEED — AIRFRAME STRAIN', w / 2, wy, 15, '#ff5147', 'center', 800);
      wy += 22;
    }
    if (flight.fuel < 0.15 && flight.fuel > 0) {
      text(ctx, 'LOW FUEL', w / 2, wy, 15, '#ffb054', 'center', 800);
      wy += 22;
    }
    if (flight.fuel <= 0 && !flight.onGround) {
      text(ctx, 'ENGINE STARVED — GLIDE', w / 2, wy, 15, '#ffb054', 'center', 800);
    }
    this.drawMinimap(ctx, view, w - 168, 14, 152);
  }

  drawMinimap(ctx, view, x, y, size) {
    const flight = view.flight;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(this.mapCanvas, x, y, size, size);
    const toMap = (wx, wz) => [x + ((wx - WORLD_MIN) / 6800) * size, y + ((wz - WORLD_MIN) / 6800) * size];
    // Strips as white ticks.
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.4;
    for (const strip of STRIPS) {
      const [ax, ay] = toMap(strip.cx - Math.sin(strip.heading) * strip.length / 2, strip.cz + Math.cos(strip.heading) * strip.length / 2);
      const [bx, by] = toMap(strip.cx + Math.sin(strip.heading) * strip.length / 2, strip.cz - Math.cos(strip.heading) * strip.length / 2);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
    }
    // Rings.
    for (const ring of view.rings) {
      const [rx, ry] = toMap(ring.x, ring.z);
      ctx.fillStyle = ring.state === 'done' ? '#3fae5a' : ring.state === 'next' ? '#ffb054' : '#7fd4ff';
      ctx.beginPath();
      ctx.arc(rx, ry, ring.state === 'next' ? 4.4 : 3, 0, Math.PI * 2);
      ctx.fill();
    }
    // The aeroplane, a triangle on its heading.
    const [px, py] = toMap(flight.pos.x, flight.pos.z);
    ctx.translate(px, py);
    ctx.rotate(flight.heading);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(0, -6.5);
    ctx.lineTo(4.4, 5);
    ctx.lineTo(0, 2.6);
    ctx.lineTo(-4.4, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = 'rgba(255,176,84,0.6)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
    ctx.stroke();
  }

  // ---------------------------------------------------------------- screens

  shade(ctx, w, h, alpha) {
    ctx.fillStyle = `rgba(8,13,19,${alpha})`;
    ctx.fillRect(0, 0, w, h);
  }

  /** The screens' shared card: a dark panel with an amber edge. */
  panelBox(ctx, px, py, pw, ph) {
    ctx.fillStyle = 'rgba(13,19,26,0.93)';
    ctx.fillRect(px, py, pw, ph);
    ctx.strokeStyle = 'rgba(255,176,84,0.55)';
    ctx.lineWidth = 1.6;
    ctx.strokeRect(px, py, pw, ph);
  }

  drawTitle(ctx, view, w, h) {
    const grad = ctx.createLinearGradient(0, 0, w * 0.62, 0);
    grad.addColorStop(0, 'rgba(8,13,19,0.82)');
    grad.addColorStop(1, 'rgba(8,13,19,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    text(ctx, 'KESTREL ISLES', 44, h * 0.16, Math.min(64, w * 0.055), CREAM, 'left', 800);
    text(ctx, 'A R C H I P E L A G O   A I R   M A I L', 46, h * 0.16 + 44, 17, AMBER, 'left', 700);
    text(ctx, 'Fly the mail through the sky rings, then land it at the far strip.', 46, h * 0.16 + 74, 16, '#cfe0ea', 'left', 500);
    let y = h * 0.16 + 128;
    SORTIES.forEach((sortie, i) => {
      const selected = i === view.menuIndex;
      const done = view.progress[i];
      if (selected) {
        ctx.fillStyle = 'rgba(255,176,84,0.16)';
        ctx.fillRect(36, y - 21, Math.min(560, w * 0.5), 44);
        ctx.fillStyle = AMBER;
        ctx.fillRect(36, y - 21, 4, 44);
      }
      text(ctx, `${i + 1}.  ${sortie.name}${done ? '   ✓ flown' : ''}`, 54, y, 21, selected ? '#ffffff' : CREAM, 'left', 700);
      text(ctx, sortie.sub, 54, y + 21, 13.5, '#9fb8c6', 'left', 500);
      if (view.bestScores[i] > 0) text(ctx, `best ${view.bestScores[i]}`, Math.min(560, w * 0.5) + 20, y, 14, AMBER, 'right', 700);
      y += 62;
    });
    const panelH = Math.max(128, h * 0.225);
    const cy = h - panelH - 104;
    text(ctx, 'CONTROLS', 46, cy, 14, AMBER, 'left', 800);
    const lines = [
      'Arrows or mouse — steer      W / S or wheel — throttle',
      'F — flaps      Space — brake      P — pause      M — sound',
      'Take off past 55 kt, fly the amber ring, land gently at the far strip.',
    ];
    lines.forEach((line, i) => text(ctx, line, 46, cy + 22 + i * 20, 14.5, '#cfe0ea', 'left', 500));
    if ((view.timeSec * 1.4) % 1 < 0.7) {
      text(ctx, 'CLICK OR PRESS ENTER TO FLY', 46, h - panelH - 16, 17, '#ffffff', 'left', 800);
    }
  }

  drawBriefing(ctx, view, w, h) {
    this.shade(ctx, w, h, 0.45);
    const sortie = SORTIES[view.sortieIndex];
    const pw = Math.min(620, w * 0.86);
    const ph = 300;
    const px = w / 2 - pw / 2;
    const py = h / 2 - ph / 2 - 30;
    this.panelBox(ctx, px, py, pw, ph);
    text(ctx, sortie.name.toUpperCase(), px + 30, py + 42, 30, CREAM, 'left', 800);
    text(ctx, sortie.sub, px + 30, py + 72, 15, AMBER, 'left', 600);
    // Wrap the brief by hand: it is written to fit three lines at this size.
    const words = sortie.brief.split(' ');
    const wrapped = [];
    let line = '';
    for (const word of words) {
      if ((line + ' ' + word).length > 62 && line) { wrapped.push(line); line = word; }
      else line = line ? line + ' ' + word : word;
    }
    if (line) wrapped.push(line);
    wrapped.forEach((l, i) => text(ctx, l, px + 30, py + 112 + i * 23, 16, '#dcebf3', 'left', 500));
    const dest = STRIPS[sortie.landAt];
    const facts = [
      `Rings: ${sortie.rings.length}   ·   Fuel: ${Math.round(sortie.fuel * 100)}%   ·   Land at: ${dest.name}`,
      `Wind: ${view.windLabel}`,
    ];
    facts.forEach((f, i) => text(ctx, f, px + 30, py + 196 + i * 24, 15.5, CREAM, 'left', 600));
    if ((view.timeSec * 1.4) % 1 < 0.7) {
      text(ctx, 'PRESS ENTER OR CLICK — ENGINE START', px + pw / 2, py + ph - 28, 16, '#ffffff', 'center', 800);
    }
  }

  drawDebrief(ctx, view, w, h) {
    this.shade(ctx, w, h, 0.52);
    const result = view.result;
    const pw = Math.min(600, w * 0.88);
    const ph = 356;
    const px = w / 2 - pw / 2;
    const py = h / 2 - ph / 2 - 26;
    this.panelBox(ctx, px, py, pw, ph);
    text(ctx, result.title, px + 30, py + 40, 27, result.delivered ? '#7dd87d' : '#ffb054', 'left', 800);
    text(ctx, result.note, px + 30, py + 68, 15, '#cfe0ea', 'left', 500);
    let y = py + 108;
    for (const row of result.rows) {
      text(ctx, row.label, px + 30, y, 16, CREAM, 'left', 600);
      text(ctx, `${row.value}`, px + pw - 110, y, 16, CREAM, 'right', 700);
      y += 27;
    }
    ctx.fillStyle = 'rgba(255,176,84,0.4)';
    ctx.fillRect(px + 30, y - 6, pw - 190, 1.4);
    text(ctx, 'TOTAL', px + 30, y + 14, 19, AMBER, 'left', 800);
    text(ctx, `${result.total}`, px + pw - 110, y + 14, 22, AMBER, 'right', 800);
    if (result.grade) {
      // The grade lands like a rubber stamp: big, tilted and faint, then it
      // slams to size and settles at a working angle in its double ring.
      if (this.debResult !== result) { this.debResult = result; this.debStart = performance.now(); }
      const t = (performance.now() - this.debStart) / 1000;
      const k = clamp(t / 0.42, 0, 1);
      const ease = 1 - Math.pow(1 - k, 3);
      const gx = px + pw - 52;
      ctx.save();
      ctx.translate(gx, py + 100);
      ctx.rotate(-0.32 + 0.21 * ease);
      const stampScale = 2.1 - 1.1 * ease;
      ctx.scale(stampScale, stampScale);
      ctx.globalAlpha = Math.min(1, t / 0.15);
      ctx.strokeStyle = AMBER;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(0, 0, 41, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(0, 0, 35, 0, Math.PI * 2);
      ctx.stroke();
      text(ctx, result.grade, 0, 2, 47, AMBER, 'center', 800);
      ctx.restore();
      text(ctx, 'GRADE', gx, py + 140, 12, CREAM, 'center', 700);
    }
    const hint = result.delivered && view.sortieIndex < SORTIES.length - 1
      ? 'ENTER — NEXT SORTIE      R — FLY AGAIN      ESC — MENU'
      : 'ENTER / R — FLY AGAIN      ESC — MENU';
    text(ctx, hint, px + pw / 2, py + ph - 24, 14.5, '#ffffff', 'center', 700);
  }

  drawPaused(ctx, w, h) {
    this.shade(ctx, w, h, 0.45);
    text(ctx, 'PAUSED', w / 2, h / 2 - 16, 34, CREAM, 'center', 800);
    text(ctx, 'P or Esc to resume · M for sound', w / 2, h / 2 + 22, 15, '#cfe0ea', 'center', 500);
  }
}
