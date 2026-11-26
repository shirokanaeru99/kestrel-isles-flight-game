// Kestrel Isles — the conductor.
//
// Owns the canvas and the clock, and runs the game's states: the title screen (behind
// which the autopilot flies a demonstration circuit of the first sortie), the briefing,
// the sortie itself, pause, and the debrief. The simulation steps at a fixed 60 Hz
// whatever the display does; rendering, the instrument panel and the sound follow it.
// A ?shot=<scene> address stages one of shots.js's frozen scenes instead, for the entry's
// screenshots.

import { Input } from './input.js';
import { SoundEngine } from './audio.js';
import { Terrain } from './terrain.js';
import { STRIPS, SORTIES, PALETTES, windAt, windLabel, stripPoint, stripLocal } from './world.js';
import { Aircraft } from './flight.js';
import { Renderer } from './render.js';
import { PlaneView } from './planeView.js';
import { Cockpit } from './cockpit.js';
import { SortieRun } from './sortie.js';
import { Autopilot } from './pilot.js';
import { stageShot } from './shots.js';

const STEP = 1 / 60;

class Game {
  constructor() {
    this.canvas = document.getElementById('game');
    this.status = document.getElementById('status');
    this.input = new Input(this.canvas);
    this.sound = new SoundEngine();
    this.terrain = new Terrain(STRIPS);
    this.renderer = new Renderer(this.canvas, this.terrain);
    this.planeView = new PlaneView();
    this.cockpit = new Cockpit(this.terrain);
    this.state = 'title';
    this.menuIndex = 0;
    this.sortieIndex = 0;
    this.progress = [false, false, false];
    this.bestScores = [0, 0, 0];
    this.loadProgress();
    this.flight = new Aircraft();
    this.run = null;
    this.throttle = 0;
    this.time = 0;
    this.accumulator = 0;
    this.lastStamp = performance.now();
    this.finishClock = 0;
    this.shotMode = false;
    this.demo = null;
    this.resetDemo();
    const params = new URLSearchParams(window.location.search);
    if (params.has('shot')) this.enterShotMode(params.get('shot'));
    window.addEventListener('resize', () => this.renderer.resize());
    window.addEventListener('pointerdown', () => this.sound.start());
    window.addEventListener('keydown', () => this.sound.start());
    window.__kestrel = this; // a handle for automated play-testing
    this.modules = { Aircraft, SortieRun, Autopilot, SORTIES, STRIPS, windAt };
    requestAnimationFrame((t) => this.frame(t));
  }

  loadProgress() {
    try {
      const saved = JSON.parse(window.localStorage.getItem('kestrel-isles') || 'null');
      if (saved && Array.isArray(saved.done) && Array.isArray(saved.best)) {
        this.progress = saved.done;
        this.bestScores = saved.best;
      }
    } catch (err) { /* storage is a courtesy, never a requirement */ }
  }

  saveProgress() {
    try {
      window.localStorage.setItem('kestrel-isles', JSON.stringify({ done: this.progress, best: this.bestScores }));
    } catch (err) { /* as above */ }
  }

  announce(text) { this.status.textContent = text; }

  // ------------------------------------------------------------ the demo circuit

  resetDemo() {
    // The demonstration rotates through the sorties, one per circuit: the morning
    // round, the crosswind run, then the dusk flight around the volcano, so the
    // title screen shows the whole game the mail pilot is being asked to fly.
    const index = this.demoIndex || 0;
    this.demoIndex = (index + 1) % SORTIES.length;
    const sortie = SORTIES[index];
    const flight = new Aircraft();
    flight.resetOnStrip(STRIPS[sortie.startStrip], sortie.fuel);
    this.demo = {
      flight,
      run: new SortieRun(sortie, index),
      pilot: new Autopilot(),
      restClock: 0,
      pattern: 'downwind', // the demo's landing circuit: downwind, base, final
    };
  }

  stepDemo(dt) {
    const demo = this.demo;
    const { flight, run, pilot } = demo;
    if (run.finished) {
      demo.restClock += dt;
      if (demo.restClock > 3.5) this.resetDemo();
      return;
    }
    if (run.allRingsDone) {
      this.stepDemoPattern(dt);
      return;
    }
    const target = run.guidanceTarget(flight);
    const strip = STRIPS[run.sortie.startStrip];
    // The departure is flown straight ahead until the climb is established — high
    // enough and fast enough that a turn cannot mush the wing back onto the strip.
    // Chasing the first ring from the moment the wheels leave the ground asks for a
    // hard bank at stall speed, and a tailwind liftoff sits right at that edge: the
    // aeroplane unsticks at ground speed with an airspeed barely at the stall.
    const climbingOut = pilot.phase === 'takeoff' && !flight.onGround
      && (flight.pos.y < strip.elev + 50 || flight.airspeed < flight.stallSpeed() * 1.45);
    if (flight.onGround || climbingOut) {
      // On the departure roll, and in the first climb: aim down the strip.
      const aim = stripPoint(strip, 2400, 0);
      pilot.phase = 'takeoff';
      pilot.flapsWanted = 0;
      pilot.setTarget(aim.x, strip.elev + 130, aim.z, 46);
    } else {
      pilot.phase = 'fly';
      pilot.dragFlaps = true; // the pilot works the flaps itself on the ring course
      pilot.setTarget(target.x, target.y, target.z, 41);
    }
    const wind = windAt(run.sortie, flight.time);
    pilot.wind = wind;
    const control = pilot.control(flight, dt);
    const events = flight.step(dt, control, wind, this.terrain);
    run.update(dt, flight, events, this.sound);
    if (events.crashed || events.ditched) demo.restClock = 3.4; // restart almost at once
  }

  /**
   * The demonstration's landing, flown as a proper circuit: a downwind point offset
   * from the strip, a base point on the centreline, then the final itself. Each point
   * is far away when it is assigned, so the pursuit of it converges instead of orbiting.
   */
  stepDemoPattern(dt) {
    const demo = this.demo;
    const { flight, run, pilot } = demo;
    const strip = STRIPS[run.sortie.landAt];
    pilot.dragFlaps = false; // the circuit sets its own flap stages
    if (flight.onGround && run.touchdown) {
      pilot.phase = 'rollout';
      pilot.flapsWanted = 0;
      const end = stripPoint(strip, strip.length / 2, 0);
      pilot.setTarget(end.x, strip.elev, end.z, 0);
    } else if (demo.pattern === 'final') {
      const local = stripLocal(strip, flight.pos.x, flight.pos.z);
      if (-(local.along + strip.length / 2) < -160 && !flight.onGround) demo.pattern = 'downwind'; // floated past mid-strip: around again
      pilot.phase = 'approach';
      pilot.flapsWanted = 2;
      const target = run.guidanceTarget(flight);
      pilot.setTarget(target.x, target.y, target.z, 26);
    } else if (demo.pattern === 'base') {
      const aim = stripPoint(strip, -strip.length / 2 - 480, 0);
      if (Math.hypot(flight.pos.x - aim.x, flight.pos.z - aim.z) < 210) demo.pattern = 'final';
      pilot.phase = 'fly';
      pilot.flapsWanted = 1;
      pilot.setTarget(aim.x, strip.elev + 38, aim.z, 36);
    } else {
      const aim = stripPoint(strip, -strip.length / 2 - 1050, -560);
      if (Math.hypot(flight.pos.x - aim.x, flight.pos.z - aim.z) < 280) demo.pattern = 'base';
      pilot.phase = 'fly';
      pilot.flapsWanted = 1;
      pilot.setTarget(aim.x, strip.elev + 55, aim.z, 38);
    }
    const wind = windAt(run.sortie, flight.time);
    pilot.wind = wind;
    const control = pilot.control(flight, dt);
    const events = flight.step(dt, control, wind, this.terrain);
    run.update(dt, flight, events, this.sound);
    if (events.crashed || events.ditched) demo.restClock = 3.4;
  }

  // ------------------------------------------------------------ state changes

  startBriefing(index) {
    this.sortieIndex = index;
    this.state = 'briefing';
    this.sound.click();
    this.announce(`${SORTIES[index].name}. ${SORTIES[index].brief}`);
  }

  startSortie() {
    const sortie = SORTIES[this.sortieIndex];
    this.flight.resetOnStrip(STRIPS[sortie.startStrip], sortie.fuel);
    this.run = new SortieRun(sortie, this.sortieIndex);
    this.throttle = 0;
    this.finishClock = 0;
    this.state = 'flying';
    this.sound.click();
    this.announce(`${sortie.name}: on the ground at ${STRIPS[sortie.startStrip].name}. Throttle up and take off.`);
  }

  finishToDebrief() {
    const outcome = this.run.outcome;
    if (outcome.delivered) this.progress[this.sortieIndex] = true;
    if (this.run.score > this.bestScores[this.sortieIndex]) this.bestScores[this.sortieIndex] = this.run.score;
    this.saveProgress();
    this.state = 'debrief';
    this.announce(`${outcome.title}. Score ${outcome.total}.`);
  }

  enterShotMode(name) {
    const staged = stageShot(name, this.terrain);
    this.flight = staged.flight;
    this.run = staged.run;
    this.sortieIndex = staged.sortieIndex;
    this.state = 'shot';
    this.shotMode = true;
  }

  // ------------------------------------------------------------ the sortie itself

  playerControl(dt) {
    const input = this.input;
    const stick = input.stick();
    if (input.down('KeyW')) this.throttle += dt * 0.55;
    if (input.down('KeyS')) this.throttle -= dt * 0.55;
    this.throttle -= input.takeWheel() * 0.09;
    this.throttle = Math.max(0, Math.min(1, this.throttle));
    return {
      pitch: stick.pitch,
      roll: stick.roll,
      throttle: this.throttle,
      brake: input.down('Space'),
      toggleFlaps: input.pressed('KeyF'),
    };
  }

  stepFlying(dt) {
    const control = this.run.finished
      ? { pitch: 0, roll: 0, throttle: 0, brake: true, toggleFlaps: false }
      : this.playerControl(dt);
    const events = this.flight.step(dt, control, windAt(this.run.sortie, this.flight.time), this.terrain);
    const before = this.run.message;
    this.run.update(dt, this.flight, events, this.sound);
    if (this.run.message && this.run.message !== before) this.announce(this.run.message.text);
    if (this.run.finished) {
      this.finishClock += dt;
      this.throttle = 0;
      if (this.finishClock > 1.5) this.finishToDebrief();
    }
  }

  // ------------------------------------------------------------ per-frame work

  handleKeys() {
    const input = this.input;
    if (input.pressed('KeyM')) {
      this.sound.setMuted(!this.sound.muted);
    }
    if (this.state === 'title') {
      if (input.pressed('ArrowUp')) { this.menuIndex = (this.menuIndex + SORTIES.length - 1) % SORTIES.length; this.sound.click(); }
      if (input.pressed('ArrowDown')) { this.menuIndex = (this.menuIndex + 1) % SORTIES.length; this.sound.click(); }
      for (let i = 0; i < SORTIES.length; i += 1) {
        if (input.pressed(`Digit${i + 1}`)) this.menuIndex = i;
      }
      if (input.pressed('Enter') || input.takeClick()) this.startBriefing(this.menuIndex);
    } else if (this.state === 'briefing') {
      if (input.pressed('Enter') || input.takeClick()) this.startSortie();
      if (input.pressed('Escape')) this.state = 'title';
    } else if (this.state === 'flying') {
      if (input.pressed('KeyP') || input.pressed('Escape')) this.state = 'paused';
    } else if (this.state === 'paused') {
      if (input.pressed('KeyP') || input.pressed('Escape')) this.state = 'flying';
    } else if (this.state === 'debrief') {
      if (input.pressed('Escape')) { this.state = 'title'; this.resetDemo(); }
      else if (input.pressed('KeyR')) this.startBriefing(this.sortieIndex);
      else if (input.pressed('Enter')) {
        const next = this.run.outcome.delivered && this.sortieIndex < SORTIES.length - 1
          ? this.sortieIndex + 1
          : this.sortieIndex;
        this.startBriefing(next);
      }
    }
  }

  frame(stamp) {
    requestAnimationFrame((t) => this.frame(t));
    let dt = Math.min(0.1, (stamp - this.lastStamp) / 1000 || 0);
    this.lastStamp = stamp;
    this.time += dt;
    this.handleKeys();
    if (this.state === 'title' || this.state === 'briefing') {
      this.accumulator += dt;
      while (this.accumulator >= STEP) {
        this.stepDemo(STEP);
        this.accumulator -= STEP;
      }
      this.drawScene(this.demo.flight, this.demo.run, dt, true);
      this.sound.update(dt, this.demo.flight);
    } else if (this.state === 'flying' || this.state === 'paused') {
      if (this.state === 'flying') {
        this.accumulator += dt;
        let steps = 0;
        while (this.accumulator >= STEP && steps < 6) {
          this.stepFlying(STEP);
          this.accumulator -= STEP;
          steps += 1;
          if (this.state !== 'flying') { this.accumulator = 0; break; }
        }
      }
      this.drawScene(this.flight, this.run, dt, false);
      this.sound.update(dt, this.flight);
    } else if (this.state === 'debrief') {
      this.drawScene(this.flight, this.run, 0, false);
      const ctx = this.renderer.ctx;
      this.cockpit.drawDebrief(ctx, {
        result: this.run.outcome, sortieIndex: this.sortieIndex, timeSec: this.time,
      }, this.renderer.width, this.renderer.height);
    } else if (this.state === 'shot') {
      this.drawScene(this.flight, this.run, dt, false);
    }
  }

  /** Render one frame of a flight: world, aeroplane, panel, and the state's screens. */
  drawScene(flight, run, dt, isDemo) {
    const renderer = this.renderer;
    const ctx = renderer.ctx;
    const sortie = run.sortie;
    const palette = PALETTES[sortie.palette];
    renderer.render({
      flight,
      palette,
      rings: run.rings,
      startPoint: { x: STRIPS[sortie.startStrip].cx, z: STRIPS[sortie.startStrip].cz },
      time: this.time,
      dt,
      wind: windAt(sortie, flight.time),
      scoreGain: run.lastRingGain,
    });
    const stick = isDemo ? { pitch: 0, roll: 0 } : this.input.stick();
    this.planeView.draw(ctx, flight, stick, this.time, renderer.width, renderer.height);
    this.cockpit.drawPanel(ctx, flight, renderer.width, renderer.height);
    if (this.state === 'title') {
      this.cockpit.drawTitle(ctx, {
        menuIndex: this.menuIndex, progress: this.progress, bestScores: this.bestScores, timeSec: this.time,
      }, renderer.width, renderer.height);
    } else if (this.state === 'briefing') {
      this.cockpit.drawBriefing(ctx, {
        sortieIndex: this.sortieIndex, timeSec: this.time, windLabel: windLabel(sortie),
      }, renderer.width, renderer.height);
    } else if (this.state === 'paused') {
      this.cockpit.drawPaused(ctx, renderer.width, renderer.height);
    } else if (!isDemo) {
      this.cockpit.drawHud(ctx, {
        flight,
        score: run.finished ? run.score : run.ringPoints,
        objective: run.objectiveText(flight),
        timeSec: run.timeSec,
        message: run.message,
        rings: run.rings,
        windLabel: windLabel(sortie),
      }, renderer.width, renderer.height);
    }
  }
}

new Game();
