// The Kestrel K-1 drawn from the chase camera: a high-wing bush plane seen from behind
// and a little above, built from shaded polygons on the 2D canvas.
//
// It is a working drawing, not a picture: the ailerons deflect against the roll input, the
// flaps come down in stages, the elevator and rudder move, the navigation lights burn (red
// to port, green to starboard, a white strobe that blinks), and the whole airframe shakes
// with a stall buffet or the rumble of a fast ground roll. The sprite banks with the
// aeroplane — less than the world does, because the camera banks part of the way with it.

function roundedBar(ctx, x0, y0, x1, y1, r) {
  ctx.beginPath();
  ctx.moveTo(x0 + r, y0);
  ctx.lineTo(x1 - r, y0);
  ctx.arcTo(x1, y0, x1, y1, r);
  ctx.lineTo(x1, y1 - r);
  ctx.arcTo(x1, y1, x1 - r, y1, r);
  ctx.lineTo(x0 + r, y1);
  ctx.arcTo(x0, y1, x0, y1 - r, r);
  ctx.lineTo(x0, y0 + r);
  ctx.arcTo(x0, y0, x0 + r, y0, r);
  ctx.closePath();
}

export class PlaneView {
  constructor() {
    this.smokePuffs = [];
    this.smokeClock = 0;
  }

  /**
   * Draw the aeroplane. `stick` is the current control demand (for the surface
   * deflections); `time` drives the strobe and the buffet.
   */
  draw(ctx, flight, stick, time, width, height) {
    const cx = width / 2;
    const cy = height * 0.565 - flight.pitch * height * 0.028;
    const s = height * 0.205; // half-span in pixels
    ctx.save();
    // Stall buffet and ground rumble shake the airframe, not the world.
    let shake = 0;
    if (flight.stalled) shake = 3.2;
    else if (flight.onGround && flight.airspeed > 6) shake = Math.min(1.6, flight.airspeed * 0.03);
    if (shake > 0) {
      ctx.translate((Math.random() - 0.5) * shake * 2, (Math.random() - 0.5) * shake * 2);
    }
    ctx.translate(cx, cy);
    ctx.rotate(flight.roll * 0.55);
    ctx.scale(s / 100, s / 100); // draw in a 200-unit box, half-span 100

    const cream = '#f0e7d3';
    const creamShade = '#d8cbae';
    const teal = '#0e6b62';
    const orange = '#e2703a';
    const dark = '#22303a';
    const glass = '#9fd4e8';

    // Tailplane (nearest the camera) with its elevator, deflected by the pitch demand.
    ctx.save();
    ctx.translate(0, 16);
    ctx.rotate(stick.pitch * 0.10);
    ctx.fillStyle = creamShade;
    roundedBar(ctx, -34, -4.5, 34, 4.5, 4);
    ctx.fill();
    ctx.fillStyle = teal;
    roundedBar(ctx, -34, -4.5, -20, 4.5, 4);
    ctx.fill();
    roundedBar(ctx, 20, -4.5, 34, 4.5, 4);
    ctx.fill();
    ctx.restore();

    // Vertical fin and rudder above the tail, with the island sun disc.
    ctx.save();
    ctx.translate(0, 14);
    ctx.rotate(stick.roll * 0.08);
    ctx.fillStyle = teal;
    ctx.beginPath();
    ctx.moveTo(-3.4, 6);
    ctx.lineTo(-3.0, -30);
    ctx.quadraticCurveTo(0, -36, 3.4, -30);
    ctx.lineTo(3.4, 6);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = orange;
    ctx.beginPath();
    ctx.arc(0, -18, 5.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Fuselage: a tapered body from the tail (near) to the spinner (far, drawn small).
    const body = ctx.createLinearGradient(0, -26, 0, 34);
    body.addColorStop(0, cream);
    body.addColorStop(0.75, creamShade);
    body.addColorStop(1, '#b7a888');
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.moveTo(-7.5, 26);
    ctx.quadraticCurveTo(-10.5, 0, -8.5, -18);
    ctx.quadraticCurveTo(-6, -27, 0, -27);
    ctx.quadraticCurveTo(6, -27, 8.5, -18);
    ctx.quadraticCurveTo(10.5, 0, 7.5, 26);
    ctx.quadraticCurveTo(0, 31, -7.5, 26);
    ctx.closePath();
    ctx.fill();
    // The cheatline.
    ctx.fillStyle = orange;
    ctx.beginPath();
    ctx.moveTo(-9.6, 6);
    ctx.quadraticCurveTo(0, 10.5, 9.6, 6);
    ctx.lineTo(9.2, 11.5);
    ctx.quadraticCurveTo(0, 15.5, -9.2, 11.5);
    ctx.closePath();
    ctx.fill();
    // Canopy glass, catching the sky from above and behind.
    const glassGrad = ctx.createLinearGradient(0, -27, 0, -6);
    glassGrad.addColorStop(0, '#dff4fb');
    glassGrad.addColorStop(0.5, glass);
    glassGrad.addColorStop(1, '#5d93a8');
    ctx.fillStyle = glassGrad;
    ctx.beginPath();
    ctx.moveTo(-6.4, -8);
    ctx.quadraticCurveTo(-6.8, -22, 0, -24.5);
    ctx.quadraticCurveTo(6.8, -22, 6.4, -8);
    ctx.quadraticCurveTo(0, -4.5, -6.4, -8);
    ctx.closePath();
    ctx.fill();

    // Wing struts, from the lower fuselage up to the wing.
    ctx.strokeStyle = '#8d8271';
    ctx.lineWidth = 2.6;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(side * 5.5, 16);
      ctx.lineTo(side * 44, -13);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(side * 5.5, 16);
      ctx.lineTo(side * 58, -11);
      ctx.stroke();
    }

    // The wing itself, with a breath of dihedral, flaps inboard and ailerons outboard.
    const flapDrop = flight.flapDeflection * 13;
    for (const side of [-1, 1]) {
      const tipY = -19; // dihedral: the tips ride a little high
      const rootY = -13.5;
      // Main wing panel.
      ctx.fillStyle = cream;
      ctx.beginPath();
      ctx.moveTo(side * 6, rootY - 4.6);
      ctx.lineTo(side * 97, tipY - 3.6);
      ctx.quadraticCurveTo(side * 101, tipY, side * 97, tipY + 3.4);
      ctx.lineTo(side * 6, rootY + 4.4);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = teal;
      ctx.beginPath();
      ctx.moveTo(side * 84, tipY - 3.9);
      ctx.lineTo(side * 97, tipY - 3.6);
      ctx.quadraticCurveTo(side * 101, tipY, side * 97, tipY + 3.4);
      ctx.lineTo(side * 84, tipY + 3.8);
      ctx.closePath();
      ctx.fill();
      // Flap (inboard trailing edge) — drops with the flap stage.
      ctx.fillStyle = creamShade;
      ctx.save();
      ctx.translate(side * 8, rootY + 4.2);
      ctx.rotate(side * 0); // flaps hinge downward in screen space
      ctx.fillRect(side > 0 ? 0 : -30, 0, 30, 3.6 + flapDrop * 0.32);
      ctx.restore();
      // Aileron (outboard trailing edge) — deflects against the roll demand.
      ctx.fillStyle = creamShade;
      ctx.save();
      ctx.translate(side * 58, tipY + 4.6);
      ctx.rotate(-stick.roll * side * 0.16);
      ctx.fillRect(side > 0 ? 0 : -36, -1.4, 36, 3.2);
      ctx.restore();
      // Navigation light on the tip.
      ctx.fillStyle = side < 0 ? '#ff4444' : '#39e75f';
      ctx.beginPath();
      ctx.arc(side * 99, tipY + 0.4, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Landing gear: two sprung legs and tundra tyres, plus the tailwheel.
    ctx.strokeStyle = dark;
    ctx.lineWidth = 3.4;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(side * 4.5, 22);
      ctx.lineTo(side * 15, 40);
      ctx.stroke();
      ctx.fillStyle = '#1c262e';
      ctx.beginPath();
      ctx.ellipse(side * 16.5, 44, 5.4, 7.6, side * 0.10, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#5a6a75';
      ctx.beginPath();
      ctx.ellipse(side * 16.5, 44, 2.2, 3.4, side * 0.10, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#1c262e';
    ctx.beginPath();
    ctx.ellipse(0, 33, 2.6, 3.6, 0, 0, Math.PI * 2);
    ctx.fill();

    // White tail strobe, blinking twice a second.
    if ((time * 2) % 1 < 0.12) {
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.beginPath();
      ctx.arc(0, 30, 3.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Damage smoke trails behind a hurt engine, in screen space.
    if (flight.damage > 0.4) {
      this.smokeClock -= 1 / 60;
      if (this.smokeClock <= 0) {
        this.smokeClock = 0.09;
        this.smokePuffs.push({ x: cx + (Math.random() - 0.5) * 8, y: cy - s * 0.1, age: 0 });
        if (this.smokePuffs.length > 22) this.smokePuffs.shift();
      }
    }
    for (const puff of this.smokePuffs) {
      puff.age += 1 / 60;
      puff.y -= 0.7;
      puff.x += Math.sin(puff.age * 3) * 0.4;
      const r = 4 + puff.age * 16;
      ctx.fillStyle = `rgba(30,28,26,${Math.max(0, 0.34 - puff.age * 0.16)})`;
      ctx.beginPath();
      ctx.arc(puff.x, puff.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    this.smokePuffs = this.smokePuffs.filter((p) => p.age < 2.1);
  }
}
