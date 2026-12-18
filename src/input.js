// Keyboard + mouse state with pointer lock. Edge-triggered presses are consumed once per frame.
export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.pressed = new Set();   // keys pressed since last endFrame()
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.lmb = false;
    this.lmbPressed = false;
    this.lmbReleased = false;
    this.rmbPressed = false;    // right click is a tap action (block); holding does nothing extra
    this.locked = false;
    this.rawMouse = false;      // true when the browser gave us unaccelerated input

    addEventListener('keydown', (e) => {
      if (this.locked && !e.metaKey && !e.ctrlKey) e.preventDefault(); // no browser shortcuts mid-fight
      if (e.repeat) return;
      this.keys.add(e.code);
      this.pressed.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); this.lmb = false; });

    addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      // Chrome occasionally reports a huge bogus jump with accelerated pointer-lock input; drop those.
      if (!this.rawMouse && (Math.abs(e.movementX) > 300 || Math.abs(e.movementY) > 300)) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
    });
    addEventListener('mousedown', (e) => {
      if (!this.locked) {
        if (!e.target.closest?.('[data-ui]')) this.lock(); // any click re-pins the mouse (except on menu controls)
        return;
      }
      if (e.button === 2) { this.rmbPressed = true; return; }
      if (e.button !== 0) return;
      this.lmb = true;
      this.lmbPressed = true;
    });
    addEventListener('mouseup', (e) => {
      if (e.button !== 0) return;
      if (this.lmb) this.lmbReleased = true;
      this.lmb = false;
    });
    // No scroll-wheel weapon swapping: weapons change only with 1 / 2.
    addEventListener('wheel', (e) => e.preventDefault(), { passive: false });
    addEventListener('contextmenu', (e) => e.preventDefault());

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
      document.body.classList.toggle('locked', this.locked);
      if (!this.locked) { this.keys.clear(); this.lmb = false; }
      this.onLockChange?.(this.locked);
    });
    document.addEventListener('pointerlockerror', () => this.onLockError?.());
  }

  lock() {
    if (this.locked) return;
    // Ask for raw (unaccelerated) mouse input first, fall back to plain pointer lock.
    try {
      const p = this.canvas.requestPointerLock({ unadjustedMovement: true });
      if (p && p.then) {
        p.then(() => { this.rawMouse = true; }).catch(() => {
          this.rawMouse = false;
          const p2 = this.canvas.requestPointerLock();
          p2?.catch?.(() => this.onLockError?.());
        });
      }
    } catch {
      this.canvas.requestPointerLock();
    }
  }

  down(code) { return this.keys.has(code); }
  wasPressed(code) { return this.pressed.has(code); }

  endFrame() {
    this.pressed.clear();
    this.mouseDX = this.mouseDY = 0;
    this.lmbPressed = this.lmbReleased = this.rmbPressed = false;
  }
}
