// Keyboard and mouse input for Kestrel Isles.
//
// Keyboard: the arrow keys pitch and roll (A and D roll too), W/S and the mouse wheel run
// the throttle, F toggles the flaps, Space is the wheel brake, P pauses and M mutes.
// Mouse: moving the pointer away from the screen centre steers the aeroplane (right to bank
// right, low to pitch down, high to pitch up), which is how the game is played with the mouse
// alone together with the wheel. Every control is exposed both as a held level and as an edge
// (pressed this frame), and main.js reads one InputState per simulation step.

export class Input {
  constructor(canvas) {
    this.keys = new Set();
    this.pressedEdges = new Set();
    this.mouseX = 0.5; // pointer position as a fraction of the window, 0..1
    this.mouseY = 0.5;
    this.mouseSeen = false;
    this.wheelDelta = 0; // accumulated wheel notches since the last read
    this.clicked = false; // a click (or tap) since the last read
    window.addEventListener('keydown', (event) => this.onKeyDown(event));
    window.addEventListener('keyup', (event) => this.keys.delete(event.code));
    window.addEventListener('blur', () => this.keys.clear());
    canvas.addEventListener('mousemove', (event) => {
      this.mouseX = event.clientX / Math.max(1, window.innerWidth);
      this.mouseY = event.clientY / Math.max(1, window.innerHeight);
      this.mouseSeen = true;
    });
    canvas.addEventListener('mousedown', () => { this.clicked = true; });
    canvas.addEventListener('wheel', (event) => {
      event.preventDefault();
      this.wheelDelta += Math.sign(event.deltaY);
    }, { passive: false });
    canvas.addEventListener('touchstart', (event) => {
      const touch = event.touches[0];
      if (touch) {
        this.mouseX = touch.clientX / Math.max(1, window.innerWidth);
        this.mouseY = touch.clientY / Math.max(1, window.innerHeight);
        this.mouseSeen = true;
      }
      this.clicked = true;
    }, { passive: true });
  }

  onKeyDown(event) {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(event.code)) event.preventDefault();
    if (!event.repeat) this.pressedEdges.add(event.code);
    this.keys.add(event.code);
  }

  /** True while the key is held. */
  down(code) { return this.keys.has(code); }

  /** True once, on the step after the key went down; reading clears the edge. */
  pressed(code) {
    if (!this.pressedEdges.has(code)) return false;
    this.pressedEdges.delete(code);
    return true;
  }

  /** A click since the last step; reading clears it. */
  takeClick() { const was = this.clicked; this.clicked = false; return was; }

  /** Wheel notches since the last step (positive = wheel down = throttle back); reading clears them. */
  takeWheel() { const was = this.wheelDelta; this.wheelDelta = 0; return was; }

  /**
   * The pilot's control demand for one step: pitch and roll in -1..1 (pitch +1 = nose up),
   * blended from the keys and the mouse. The mouse only steers once it has moved, and its
   * dead zone keeps the aeroplane calm when the pointer rests near the centre.
   */
  stick() {
    let pitch = 0;
    let roll = 0;
    if (this.down('ArrowUp')) pitch += 1;
    if (this.down('ArrowDown')) pitch -= 1;
    if (this.down('ArrowLeft') || this.down('KeyA')) roll -= 1;
    if (this.down('ArrowRight') || this.down('KeyD')) roll += 1;
    if (this.mouseSeen) {
      const dx = (this.mouseX - 0.5) * 2;
      const dy = (this.mouseY - 0.5) * 2;
      const dead = 0.08;
      if (Math.abs(dx) > dead) roll += (dx - Math.sign(dx) * dead) / (1 - dead) * 1.15;
      if (Math.abs(dy) > dead) pitch += (dy - Math.sign(dy) * dead) / (1 - dead) * 1.15;
    }
    return {
      pitch: Math.max(-1, Math.min(1, pitch)),
      roll: Math.max(-1, Math.min(1, roll)),
    };
  }
}
