// Unified touch + mouse + keyboard controls for landscape play.
// Left stick / WASD move, right-side swipe looks, layout mode gets pinch + twist.

export class TouchControls {
  constructor({ joystick, knob, lookZone, canvas }) {
    this.joystick = joystick;
    this.knob = knob;
    this.lookZone = lookZone;
    this.canvas = canvas;
    this.keys = new Set();
    this.pressed = new Set();
    this.joyVec = { x: 0, y: 0 };
    this.lookDX = 0;
    this.lookDY = 0;
    this.pinchAccum = 0;
    this.twistAccum = 0;
    this.pointers = new Map();
    this.joyPointer = null;
    this.lookPointer = null;
    this.lookLastX = 0;
    this.lookLastY = 0;
    this.lastPinchDist = null;
    this.lastTwist = null;
    this._layoutMode = false;
    this._bind();
  }

  get layoutMode() {
    return this._layoutMode;
  }

  set layoutMode(val) {
    this._layoutMode = Boolean(val);
    if (this._layoutMode) {
      this.joyPointer = null;
      this.lookPointer = null;
      this.joyVec.x = 0;
      this.joyVec.y = 0;
      if (this.knob) this.knob.style.transform = 'translate(0px, 0px)';
      if (this.joystick) this.joystick.classList.remove('active');
    }
  }

  get pointerCount() {
    return this.pointers.size;
  }

  _bind() {
    this.touchField = document.getElementById('touch-field');
    if (this.touchField) {
      this.touchField.addEventListener('pointerdown', (e) => {
        if (this._layoutMode) return;
        if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;
        e.preventDefault();
        try {
          this.touchField.setPointerCapture(e.pointerId);
        } catch (_) {}

        // Left half of screen: movement stick only.
        // Right half of screen: camera swipe look only.
        const isLeft = e.clientX < window.innerWidth * 0.5 && e.button !== 2;
        if (isLeft) {
          if (this.joyPointer == null) {
            this.joyPointer = e.pointerId;
            this._track(e, 'joy');
            this._placeJoy(e.clientX, e.clientY);
            this._updateJoy(e);
          }
        } else {
          this._track(e, 'world');
          if (this.lookPointer == null) {
            this.lookPointer = e.pointerId;
            this.lookLastX = e.clientX;
            this.lookLastY = e.clientY;
          }
        }
      });
    }

    const beginLook = (e) => {
      this._track(e, 'world');
      if (this._layoutMode) return;
      if (e.button != null && e.button !== 0 && e.button !== 2) return;
      const isRight = e.clientX >= window.innerWidth * 0.5 || e.button === 2;
      if (isRight && this.lookPointer == null) {
        this.lookPointer = e.pointerId;
        this.lookLastX = e.clientX;
        this.lookLastY = e.clientY;
      }
    };
    if (this.lookZone) this.lookZone.addEventListener('pointerdown', beginLook);
    if (this.canvas) this.canvas.addEventListener('pointerdown', beginLook);

    window.addEventListener('pointermove', (e) => {
      const tracked = this.pointers.get(e.pointerId);
      if (tracked) {
        tracked.x = e.clientX;
        tracked.y = e.clientY;
      }
      if (e.pointerId === this.joyPointer) this._updateJoy(e);
      if (e.pointerId === this.lookPointer && !this._layoutMode) {
        this.lookDX += e.clientX - this.lookLastX;
        this.lookDY += e.clientY - this.lookLastY;
        this.lookLastX = e.clientX;
        this.lookLastY = e.clientY;
      }
      if (this._layoutMode) this._updateGestures();
    });

    const endPointer = (e) => {
      if (e.pointerId === this.joyPointer) {
        this.joyPointer = null;
        this.joyVec.x = 0;
        this.joyVec.y = 0;
        if (this.knob) this.knob.style.transform = 'translate(0px, 0px)';
        if (this.joystick) this.joystick.classList.remove('active');
      }
      if (e.pointerId === this.lookPointer) this.lookPointer = null;
      this.pointers.delete(e.pointerId);
      if (this._layoutMode) this._updateGestures();
    };
    window.addEventListener('pointerup', endPointer);
    window.addEventListener('pointercancel', endPointer);

    window.addEventListener('keydown', (e) => {
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.pressed.clear();
      this.joyVec.x = 0;
      this.joyVec.y = 0;
      this.knob.style.transform = 'translate(0px, 0px)';
      this.joystick.classList.remove('active');
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.layoutMode) return;
        e.preventDefault();
        this.pinchAccum += -e.deltaY * 0.65;
      },
      { passive: false }
    );
    document.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _track(e, zone) {
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, zone });
  }

  _placeJoy(x, y) {
    const size = 108;
    const r = size / 2;
    const minX = r + 8;
    const maxX = Math.max(minX, (window.innerWidth * 0.5) - r - 6);
    const minY = r + 8;
    const maxY = Math.max(minY, window.innerHeight - r - 6);
    const px = Math.max(minX, Math.min(maxX, x));
    const py = Math.max(minY, Math.min(maxY, y));
    this.joystick.classList.add('active');
    this.joystick.style.left = `${px - r}px`;
    this.joystick.style.top = `${py - r}px`;
  }

  _updateJoy(e) {
    const rect = this.joystick.getBoundingClientRect();
    const scale = rect.width / Math.max(1, this.joystick.offsetWidth);
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let dx = (e.clientX - cx) / Math.max(0.001, scale);
    let dy = (e.clientY - cy) / Math.max(0.001, scale);
    const max = this.joystick.offsetWidth * 0.33;
    const len = Math.hypot(dx, dy) || 1;
    const clamped = Math.min(max, len);
    dx = (dx / len) * clamped;
    dy = (dy / len) * clamped;
    this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
    const raw = clamped / max;
    const eased = raw < 0.14 ? 0 : Math.pow((raw - 0.14) / 0.86, 1.7);
    this.joyVec.x = (dx / len) * eased;
    this.joyVec.y = (dy / len) * eased;
  }

  _updateGestures() {
    const pts = [...this.pointers.entries()]
      .filter(([, p]) => p.zone === 'world')
      .sort((a, b) => a[0] - b[0]);
    if (pts.length < 2) {
      this.lastPinchDist = null;
      this.lastTwist = null;
      return;
    }
    const a = pts[0][1];
    const b = pts[1][1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx);
    if (this.lastPinchDist != null) {
      this.pinchAccum += dist - this.lastPinchDist;
      let dAng = ang - this.lastTwist;
      while (dAng > Math.PI) dAng -= Math.PI * 2;
      while (dAng < -Math.PI) dAng += Math.PI * 2;
      this.twistAccum += dAng;
    }
    this.lastPinchDist = dist;
    this.lastTwist = ang;
  }

  getMove() {
    let x = this.joyVec.x;
    let z = this.joyVec.y;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) z -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) z += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) x -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) x += 1;
    const len = Math.hypot(x, z);
    if (len > 1) {
      x /= len;
      z /= len;
    }
    return { x, z };
  }

  consumeLook() {
    const d = { x: this.lookDX, y: this.lookDY };
    this.lookDX = 0;
    this.lookDY = 0;
    return d;
  }

  consumePinch() {
    const p = this.pinchAccum;
    this.pinchAccum = 0;
    return p;
  }

  consumeTwistQuarter() {
    if (Math.abs(this.twistAccum) < 0.75) return 0;
    const dir = this.twistAccum > 0 ? 1 : -1;
    this.twistAccum = 0;
    return dir;
  }

  isDown(code) {
    return this.keys.has(code);
  }

  consumePress(code) {
    if (!this.pressed.has(code)) return false;
    this.pressed.delete(code);
    return true;
  }
}
