import { StoreWorld3D } from './world.js';
import { SimulationManager } from './simulation.js';
import { TouchControls } from './controls.js';
import { CashierController } from './cashier.js';
import {
  loadGameState,
  createInitialState,
  saveGameState,
  clearGameState,
  formatMoney,
  formatTime,
  getStoreBounds,
  computeDemandFactor,
  ensureFixtureSlots,
  fixtureTotalQty,
  fixtureSlotLimit,
  syncFixtureLegacy,
  migrateFixtures,
  FIXTURE_CAPACITY
} from './state.js';
import {
  I18N,
  PRODUCTS,
  FIXTURE_CATALOG,
  STAFF_ROLES,
  UNLOCKS_TREE,
  LOANS_CATALOG,
  COSMETIC_THEMES,
  LEADERBOARD_RIVALS
} from './data.js';
import { sfx } from './audio.js';

const $ = (id) => document.getElementById(id);

const REPAIR_CENTS = {
  shelf: 2000,
  fridge: 3500,
  register: 4500,
  rack: 1500,
  trashbin: 800,
  window: 2500,
  light: 1800
};

const EMPTY_DAILY = () => ({
  revenueCents: 0,
  stockSpentCents: 0,
  repairBonusCents: 0,
  repairsCents: 0,
  grantsCents: 0,
  salariesCents: 0,
  loanPaidCents: 0,
  servedCount: 0,
  angryLeftCount: 0,
  expiredCount: 0,
  shopliftStopped: 0,
  adsWatched: 0,
  eodDone: false
});

class Game {
  constructor() {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.has('reset') || params.has('clear')) {
        clearGameState();
      }
    } catch (_) {}
    this.state = loadGameState() || createInitialState();
    migrateFixtures(this.state);
    this.state.dailyStats = { ...EMPTY_DAILY(), ...(this.state.dailyStats || {}) };
    this.canvas = $('game-canvas');
    this.world = new StoreWorld3D(this.canvas, this.state);
    this.sim = new SimulationManager(this.state, this.world, (type, payload) => this.onSimEvent(type, payload));
    this.controls = new TouchControls({
      joystick: $('joystick-zone'),
      knob: $('joystick-knob'),
      lookZone: $('camera-look-zone'),
      canvas: this.canvas
    });
    this.cashier = new CashierController(this);
    this.pcTab = 'market';
    this.cart = [];
    this.hold = null;
    this.holdLock = false;
    this.pointerHolding = false;
    this.currentActions = [];
    this.ctxSig = '';
    this.questSig = '';
    this.lastTs = performance.now();
    this.fpsAccum = 0;
    this.fpsFrames = 0;
    this.saveTimer = 0;
    this.speedBoostUntil = 0;
    this.layoutDragging = null;
    this.layoutPanning = null;
    this.marketDrag = null;
    this.lastQueueToast = 0;
    this.tutStep = 0;
    this.adKind = null;
    this.adLeft = 0;

    this.ensureCarryChip();
    this.ensureAdOverlay();
    this.bindUI();
    this.applyLanguage();
    this.applyUiScale();
    sfx.enabled = this.state.settings.sound !== false;

    window.addEventListener('error', (e) => {
      this.toast(e.message || 'Error');
    });

    if (this.state.isNight) this.showEod();
    else if (!this.state.tutorialSeen) this.openTutorial();

    requestAnimationFrame((t) => this.frame(t));
    if (new URLSearchParams(location.search).has('debug')) globalThis.__game = this;
  }

  t(key) {
    const pack = I18N[this.state.lang] || I18N.ru;
    return pack[key] || I18N.ru[key] || key;
  }

  L(ru, en) {
    return this.state.lang === 'en' ? en : ru;
  }

  ensureCarryChip() {
    const chip = document.createElement('div');
    chip.id = 'carry-chip';
    chip.className = 'stat-chip';
    chip.style.display = 'none';
    $('hud-top-left').appendChild(chip);
  }

  ensureAdOverlay() {
    const el = document.createElement('div');
    el.id = 'ad-overlay';
    el.className = 'modal-backdrop';
    el.innerHTML = `
      <div class="modal-window" style="max-width:440px;height:auto;">
        <div class="modal-header"><div id="ad-title" style="font-weight:900;color:#fbbf24;"></div></div>
        <div class="modal-body">
          <div id="ad-copy" style="margin-bottom:12px;line-height:1.45;"></div>
          <div style="height:10px;background:#334155;border-radius:99px;overflow:hidden;">
            <div id="ad-bar" style="height:100%;width:0%;background:#38bdf8;"></div>
          </div>
        </div>
      </div>`;
    document.body.appendChild(el);
    this.adEl = el;
  }

  bindUI() {
    $('btn-toggle-store').addEventListener('click', () => this.toggleStore());
    $('btn-open-pc').addEventListener('click', () => this.openPC());
    $('btn-layout-mode').addEventListener('click', () => this.toggleLayout());
    $('btn-go-cashier').addEventListener('click', () => this.openCashier());
    $('btn-end-shift').addEventListener('click', () => this.endShift());
    $('btn-open-tutorial').addEventListener('click', () => this.openTutorial());
    $('btn-open-settings').addEventListener('click', () => this.openSettings());
    $('btn-close-pc').addEventListener('click', () => this.closePC());
    $('btn-close-settings').addEventListener('click', () => this.closeSettings());
    $('btn-close-tutorial').addEventListener('click', () => this.closeTutorial());
    $('btn-exit-layout').addEventListener('click', () => this.setLayout(false));
    $('btn-rotate-fixture').addEventListener('click', () => this.rotateSelected(1));
    $('btn-pack-fixture').addEventListener('click', () => this.packSelected());
    $('btn-zoom-in').addEventListener('click', () => {
      this.world.layoutZoom = Math.max(8, this.world.layoutZoom - 2);
    });
    $('btn-zoom-out').addEventListener('click', () => {
      this.world.layoutZoom = Math.min(30, this.world.layoutZoom + 2);
    });

    $('hud-dock')?.addEventListener('pointerdown', (e) => e.stopPropagation());
    $('hud-topbar')?.addEventListener('pointerdown', (e) => e.stopPropagation());
    $('layout-toolbar')?.addEventListener('pointerdown', (e) => e.stopPropagation());
    $('btn-ignore-portrait')?.addEventListener('click', () => {
      const g = $('portrait-guard');
      if (g) g.classList.add('dismissed');
    });

    $('context-actions').addEventListener('pointerdown', (e) => {
      const btn = e.target.closest('.ctx-btn');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const action = this.currentActions[Number(btn.dataset.idx)];
      if (!action) return;
      if (action.hold) {
        this.pointerHolding = true;
        this.startHold(action, false, e.pointerId);
      } else {
        this.performAction(action);
      }
    });

    $('pc-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab]');
      if (!btn) return;
      this.pcTab = btn.dataset.tab;
      this.renderPC();
    });
    $('pc-body').addEventListener('click', (e) => this.onPcClick(e));
    $('pc-body').addEventListener('pointerdown', (e) => this.onMarketDown(e));
    $('pc-body').addEventListener('input', (e) => this.onPcInput(e));
    $('pc-body').addEventListener('change', (e) => this.onPcInput(e));
    $('settings-body').addEventListener('click', (e) => this.onSettingsClick(e));
    $('settings-body').addEventListener('input', (e) => this.onSettingsInput(e));
    $('settings-body').addEventListener('change', (e) => this.onSettingsInput(e));
    $('tutorial-body').addEventListener('click', (e) => this.onTutorialClick(e));
    $('btn-close-shelf')?.addEventListener('click', () => this.closeShelfModal());
    $('shelf-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'shelf-modal') this.closeShelfModal();
    });
    $('shelf-body')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-shelf-take]');
      if (!btn) return;
      this.takeBackFromShelf(this.shelfModalFixtureId, btn.dataset.shelfTake);
    });
    $('btn-close-eod').addEventListener('click', () => this.closeEod());
    $('btn-eod-next').addEventListener('click', () => this.nextDay());
    $('eod-modal').addEventListener('click', (e) => {
      if (e.target.id === 'eod-modal') this.closeEod();
    });

    this.canvas.addEventListener('pointerdown', (e) => this.onLayoutDown(e));
    window.addEventListener('pointermove', (e) => {
      this.onLayoutMove(e);
      this.onMarketMove(e);
    });
    window.addEventListener('pointerup', (e) => {
      this.onLayoutUp(e);
      this.onMarketUp(e);
      if (this.hold && this.hold.pointerId === e.pointerId && !this.hold.completed) this.cancelHold();
      if (this.hold && this.hold.pointerId === e.pointerId) this.pointerHolding = false;
      this.pointerHolding = false;
    });
    window.addEventListener('pointercancel', () => this.cancelHold());
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') this.closeTop();
    });

    document.addEventListener('pointerdown', () => sfx.init(), { once: false });
  }

  frame(ts) {
    const dt = Math.min(0.05, (ts - this.lastTs) / 1000 || 0.016);
    this.lastTs = ts;

    const modal = this.isModalOpen();
    this.sim.pausePatience = this.cashier.isOpen || modal;
    this.sim.freezeClock = this.cashier.isOpen || modal;

    if (!this.world.layoutMode && !this.cashier.isOpen && !modal) {
      const mv = this.controls.getMove();
      let boost = this.controls.isDown('ShiftLeft') || this.controls.isDown('ShiftRight') ? 1.28 : 1;
      if (Date.now() < this.speedBoostUntil) boost *= 1.3;
      this.world.movePlayer(mv.x, mv.z, dt, boost);
      this.resolveCollisions();
      const look = this.controls.consumeLook();
      const sens = (this.state.settings.camSensitivity || 1) * 0.0034;
      this.world.playerYaw -= look.x * sens;
      this.world.playerPitch = Math.max(-0.85, Math.min(0.55, this.world.playerPitch - look.y * sens));
    } else {
      this.controls.consumeLook();
      if (this.world.walkVel) this.world.walkVel.set(0, 0, 0);
    }

    if (this.world.layoutMode) {
      if (this.controls.pointerCount >= 2) {
        this.layoutDragging = null;
        this.layoutPanning = null;
      }
      const pinch = this.controls.consumePinch();
      if (pinch) this.world.layoutZoom = Math.max(8, Math.min(30, this.world.layoutZoom - pinch * 0.035));
      const tw = this.controls.consumeTwistQuarter();
      if (tw) this.rotateSelected(tw);
    } else {
      this.controls.consumePinch();
      this.controls.consumeTwistQuarter();
    }

    this.handleKeys(dt);
    this.sim.update(dt);
    this.cashier.extraHold = this.cashier.isOpen && (this.controls.isDown('Space') || this.controls.isDown('KeyE'));
    this.cashier.update(dt);
    this.syncContext();
    this.refreshHud();
    this.drawMinimap();
    this.tickAd(dt);

    this.fpsFrames += 1;
    this.fpsAccum += dt;
    if (this.fpsAccum >= 0.45) {
      $('hud-fps').textContent = String(Math.round(this.fpsFrames / this.fpsAccum));
      this.fpsFrames = 0;
      this.fpsAccum = 0;
    }
    this.saveTimer += dt;
    if (this.saveTimer > 18) {
      this.saveTimer = 0;
      this.save(true);
    }

    this.world.render();
    requestAnimationFrame((t) => this.frame(t));
  }

  handleKeys(dt) {
    if (this.controls.consumePress('KeyF')) this.openCashier();
    if (this.controls.consumePress('KeyP')) this.openPC();
    if (this.controls.consumePress('KeyL')) this.toggleLayout();
    if (this.world.layoutMode && this.controls.consumePress('KeyR')) this.rotateSelected(1);

    const keyHeld = this.controls.isDown('KeyE') || this.controls.isDown('Space');
    if (!this.cashier.isOpen && !this.isModalOpen() && !this.world.layoutMode) {
      const action = this.currentActions[0];
      if (action && action.hold && keyHeld && !this.hold && !this.holdLock) this.startHold(action, true, null);
      if (action && !action.hold && (this.controls.consumePress('KeyE') || this.controls.consumePress('Space'))) {
        this.performAction(action);
      }
      if (this.hold && this.hold.fromKey && !keyHeld) this.cancelHold();
    }
    if (this.hold) {
      this.hold.elapsed += dt;
      const p = Math.min(1, this.hold.elapsed / this.hold.duration);
      const fill = document.querySelector('#context-actions .hold-fill');
      if (fill) fill.style.setProperty('--p', String(p));
      if (p >= 1 && !this.hold.completed) {
        this.hold.completed = true;
        const action = this.hold;
        this.hold = null;
        this.holdLock = true;
        this.performAction(action);
      }
    }
    if (!keyHeld && !this.pointerHolding) this.holdLock = false;
  }

  isModalOpen() {
    return (
      ['pc-modal', 'settings-modal', 'tutorial-modal', 'eod-modal', 'shelf-modal'].some((id) =>
        $(id)?.classList.contains('active')
      ) || (this.adEl && this.adEl.classList.contains('active'))
    );
  }

  distTo(x, z) {
    return Math.hypot(this.world.playerPos.x - x, this.world.playerPos.z - z);
  }

  nearest(list, range, getX, getZ) {
    let best = null;
    let bestD = range;
    for (const item of list) {
      const d = this.distTo(getX(item), getZ(item));
      if (d < bestD) {
        best = item;
        bestD = d;
      }
    }
    return best;
  }

  resolveCollisions() {
    const p = this.world.playerPos;
    for (const f of this.state.fixtures) {
      const dx = p.x - f.gx;
      const dz = p.z - f.gz;
      const min = f.type === 'trashbin' ? 0.55 : 0.78;
      const d = Math.hypot(dx, dz);
      if (d > 0.001 && d < min) {
        p.x = f.gx + (dx / d) * min;
        p.z = f.gz + (dz / d) * min;
      }
    }
  }

  cellFree(gx, gz, ignoreId = null) {
    return !this.state.fixtures.some((f) => {
      if (f.id === ignoreId) return false;
      return Math.abs(f.gx - gx) < 1.7 && Math.abs(f.gz - gz) < 1.35;
    });
  }

  findFreeCell() {
    const b = getStoreBounds(this.state.storeTier);
    for (let gz = -b.halfZ + 2; gz <= b.halfZ - 2; gz++) {
      for (let gx = -b.halfX + 2; gx <= b.halfX - 2; gx++) {
        if (this.cellFree(gx, gz)) return { gx, gz };
      }
    }
    return null;
  }

  gatherActions() {
    if (this.world.layoutMode || this.cashier.isOpen) return [];
    const actions = [];
    const carried = this.state.carriedBox;
    if (carried) {
      const prod = PRODUCTS.find((p) => p.id === carried.productId);
      const shelf = this.nearest(
        this.state.fixtures.filter((f) => f.type === 'shelf' || f.type === 'fridge'),
        1.9,
        (f) => f.gx,
        (f) => f.gz
      );
      if (shelf) {
        actions.push({
          key: `stock-${shelf.id}`,
          type: 'stock',
          id: shelf.id,
          x: shelf.gx,
          z: shelf.gz,
          hold: false,
          cls: 'good',
          label: `${this.t('actStockShelf')} ${prod?.icon || ''}`
        });
      }
      const rack = this.nearest(
        this.state.fixtures.filter((f) => f.type === 'rack' && (f.boxes || []).length < 6),
        1.9,
        (f) => f.gx,
        (f) => f.gz
      );
      if (rack) {
        actions.push({
          key: `rstore-${rack.id}`,
          type: 'rackStore',
          id: rack.id,
          x: rack.gx,
          z: rack.gz,
          hold: false,
          label: this.L('📦 На складской стеллаж', '📦 Store on rack')
        });
      }
      if (this.world.dumpsterPos && this.distTo(this.world.dumpsterPos.x, this.world.dumpsterPos.z) < 2.4) {
        actions.push({
          key: 'discard',
          type: 'discard',
          id: '',
          x: this.world.dumpsterPos.x,
          z: this.world.dumpsterPos.z,
          hold: true,
          duration: 0.85,
          cls: 'warn',
          label: this.t('actThrowEmptyBox')
        });
      }
      actions.push({ key: 'drop', type: 'drop', id: '', hold: false, label: this.t('actDropBox') });
    } else {
      const mess = this.nearest(this.state.messes, 1.9, (m) => m.x, (m) => m.z);
      if (mess) {
        const repair = mess.kind === 'window' || mess.kind === 'light';
        const cost = repair ? REPAIR_CENTS[mess.kind] : 0;
        actions.push({
          key: `mess-${mess.id}`,
          type: repair ? 'repairMess' : 'clean',
          id: mess.id,
          x: mess.x,
          z: mess.z,
          hold: true,
          duration: repair ? 1.6 : mess.kind === 'cart' ? 1.35 : 1.05,
          cls: 'warn',
          label: repair
            ? `${this.t('actRepair')} · ${formatMoney(cost)}`
            : mess.kind === 'dirt'
              ? this.t('actMopDirt')
              : mess.kind === 'cart'
                ? this.t('actReturnCart')
                : this.t('actCleanTrash')
        });
      }
      const broken = this.nearest(
        this.state.fixtures.filter((f) => f.broken),
        1.95,
        (f) => f.gx,
        (f) => f.gz
      );
      if (broken) {
        const cost = REPAIR_CENTS[broken.type] || 2000;
        actions.push({
          key: `fix-${broken.id}`,
          type: 'repair',
          id: broken.id,
          x: broken.gx,
          z: broken.gz,
          hold: true,
          duration: 1.7,
          cls: 'warn',
          label: `${this.t('actRepair')} · ${formatMoney(cost)}`
        });
      }
      const box = this.nearest(this.state.looseBoxes, 1.6, (b) => b.x, (b) => b.z);
      if (box) {
        const p = PRODUCTS.find((x) => x.id === box.productId);
        actions.push({
          key: `box-${box.id}`,
          type: 'pickup',
          id: box.id,
          x: box.x,
          z: box.z,
          hold: false,
          cls: 'good',
          label: `${this.t('actPickBox')} ${p?.icon || ''} ×${box.qty}`
        });
      }
      const rack = this.nearest(
        this.state.fixtures.filter((f) => f.type === 'rack' && (f.boxes || []).length > 0),
        1.9,
        (f) => f.gx,
        (f) => f.gz
      );
      if (rack && actions.length < 3) {
        actions.push({
          key: `rtake-${rack.id}`,
          type: 'rackTake',
          id: rack.id,
          x: rack.gx,
          z: rack.gz,
          hold: false,
          label: this.L('📦 Взять коробку со стеллажа', '📦 Take box from rack')
        });
      }
      const shelfFull = this.nearest(
        this.state.fixtures.filter(
          (f) => (f.type === 'shelf' || f.type === 'fridge') && !f.broken && fixtureTotalQty(f) > 0
        ),
        1.9,
        (f) => f.gx,
        (f) => f.gz
      );
      if (shelfFull && actions.length < 3) {
        actions.push({
          key: `shelf-${shelfFull.id}`,
          type: 'shelf',
          id: shelfFull.id,
          x: shelfFull.gx,
          z: shelfFull.gz,
          hold: false,
          label: this.t('actShelfContents')
        });
      }
      const reg = this.nearest(
        this.state.fixtures.filter((f) => f.type === 'register' && !f.broken),
        1.95,
        (f) => f.gx,
        (f) => f.gz
      );
      if (reg && actions.length < 3) {
        actions.push({
          key: `reg-${reg.id}`,
          type: 'cashier',
          id: reg.id,
          x: reg.gx,
          z: reg.gz,
          hold: false,
          cls: 'good',
          label: this.t('actOperateCashier')
        });
      }
      if (this.world.pcDeskPos && this.distTo(this.world.pcDeskPos.x, this.world.pcDeskPos.z) < 2.15 && actions.length < 3) {
        actions.push({
          key: 'pc',
          type: 'pc',
          id: '',
          x: this.world.pcDeskPos.x,
          z: this.world.pcDeskPos.z,
          hold: false,
          cls: 'pc',
          label: this.t('actOpenPC')
        });
      }
    }
    return actions.slice(0, 3);
  }

  syncContext() {
    if (this.hold) return;
    const actions = this.gatherActions();
    this.currentActions = actions;
    const sig = actions.map((a) => a.key + a.label).join('|');
    if (sig === this.ctxSig) return;
    this.ctxSig = sig;
    const aim = actions[0];
    this.world.setTarget(aim?.x ?? 0, aim?.z ?? 0, Number.isFinite(aim?.x) && !this.cashier.isOpen);
    const icon = (type) => {
      const paths = {
        clean: '<path d="M5 19l6-6"/><path d="M14 5l5 5-8 8H6v-5z"/>',
        repair: '<path d="M14.5 6.5a3 3 0 0 0-4 4L4 17l3 3 6.5-6.5a3 3 0 0 0 4-4l-2.2 2.2-1.8-1.8z"/>',
        repairMess: '<path d="M14.5 6.5a3 3 0 0 0-4 4L4 17l3 3 6.5-6.5a3 3 0 0 0 4-4l-2.2 2.2-1.8-1.8z"/>',
        pickup: '<path d="M8 11V6.5a1.5 1.5 0 0 1 3 0V11"/><path d="M11 10V5.5a1.5 1.5 0 0 1 3 0V11"/><path d="M14 11V8a1.5 1.5 0 0 1 3 0v5c0 3-2 5.5-5 5.5S6 16 6 13V10a1.5 1.5 0 0 1 3 0"/>',
        rackTake: '<path d="M8 11V6.5a1.5 1.5 0 0 1 3 0V11"/><path d="M11 10V5.5a1.5 1.5 0 0 1 3 0V11"/><path d="M14 11V8a1.5 1.5 0 0 1 3 0v5c0 3-2 5.5-5 5.5S6 16 6 13V10a1.5 1.5 0 0 1 3 0"/>',
        stock: '<path d="M4 8l8-4 8 4-8 4z"/><path d="M4 12l8 4 8-4"/><path d="M4 16l8 4 8-4"/>',
        rackStore: '<path d="M4 8l8-4 8 4-8 4z"/><path d="M4 12l8 4 8-4"/>',
        drop: '<path d="M12 4v12"/><path d="M7 11l5 5 5-5"/>',
        discard: '<path d="M5 8h14"/><path d="M9 8V5h6v3"/><path d="M7 8l1 12h8l1-12"/>',
        cashier: '<path d="M6 4h12v16l-3-1.6L12 20l-3-1.6L6 20z"/><path d="M9 9h6M9 13h6"/>',
        shelf: '<path d="M4 5h16M4 12h16M4 19h16"/><path d="M6 5v14M18 5v14"/>',
        pc: '<rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M9 20h6M12 16v4"/>'
      };
      return `<svg viewBox="0 0 24 24">${paths[type] || paths.pickup}</svg>`;
    };
    $('context-actions').innerHTML = actions
      .slice(0, 2)
      .map(
        (a, i) => `<button class="ctx-btn ${a.cls || ''}" data-idx="${i}" title="${a.label.replace(/"/g, '')}" aria-label="${a.label.replace(/"/g, '')}">
          ${a.hold ? '<div class="hold-fill"></div>' : ''}
          ${icon(a.type)}
        </button>`
      )
      .join('');
  }

  startHold(action, fromKey, pointerId) {
    const cost = this.actionCost(action);
    if (cost > 0 && this.state.moneyCents < cost) {
      this.toast(this.L('Не хватает денег на ремонт.', 'Not enough money to repair.'));
      sfx.errorBuzz();
      return;
    }
    this.hold = { ...action, elapsed: 0, fromKey, pointerId, completed: false };
  }

  cancelHold() {
    this.hold = null;
    const fill = document.querySelector('#context-actions .hold-fill');
    if (fill) fill.style.setProperty('--p', '0');
  }

  actionCost(action) {
    if (action.type === 'repair') {
      const f = this.state.fixtures.find((x) => x.id === action.id);
      return REPAIR_CENTS[f?.type] || 2000;
    }
    if (action.type === 'repairMess') {
      const m = this.state.messes.find((x) => x.id === action.id);
      return REPAIR_CENTS[m?.kind] || 1800;
    }
    return 0;
  }

  performAction(action) {
    if (!action) return;
    if (action.type === 'clean') this.cleanMess(action.id);
    else if (action.type === 'repairMess') this.repairMess(action.id);
    else if (action.type === 'repair') this.repairFixture(action.id);
    else if (action.type === 'pickup') this.pickupBox(action.id);
    else if (action.type === 'drop') this.dropBox();
    else if (action.type === 'discard') this.discardBox();
    else if (action.type === 'stock') this.stockFixture(action.id);
    else if (action.type === 'rackStore') this.storeOnRack(action.id);
    else if (action.type === 'rackTake') this.takeFromRack(action.id);
    else if (action.type === 'cashier') this.openCashier(action.id);
    else if (action.type === 'shelf') this.openShelfModal(action.id);
    else if (action.type === 'pc') this.openPC();
    this.ctxSig = '';
  }

  cleanMess(id) {
    const m = this.state.messes.find((x) => x.id === id);
    if (!m) return;
    this.state.messes = this.state.messes.filter((x) => x.id !== id);
    this.state.lifetime.cleanedTotal += 1;
    this.sim.adjustReputation(1);
    this.world.syncMesses();
    sfx.cleanPop();
    this.toast(this.L('Убрано.', 'Cleaned.'));
    this.save(false);
  }

  repairMess(id) {
    const m = this.state.messes.find((x) => x.id === id);
    if (!m) return;
    const cost = REPAIR_CENTS[m.kind] || 1800;
    if (this.state.moneyCents < cost) {
      this.toast(this.L('Не хватает денег на ремонт.', 'Not enough money to repair.'));
      sfx.errorBuzz();
      return;
    }
    this.state.moneyCents -= cost;
    this.state.dailyStats.repairsCents = (this.state.dailyStats.repairsCents || 0) + cost;
    this.state.messes = this.state.messes.filter((x) => x.id !== id);
    this.state.lifetime.repairedTotal += 1;
    this.sim.adjustReputation(2);
    this.world.syncMesses();
    sfx.repairClank();
    this.toast(this.L('Отремонтировано.', 'Repaired.'));
    this.save(false);
  }

  repairFixture(id) {
    const f = this.state.fixtures.find((x) => x.id === id);
    if (!f || !f.broken) return;
    const cost = REPAIR_CENTS[f.type] || 2000;
    if (this.state.moneyCents < cost) {
      this.toast(this.L('Не хватает денег на ремонт.', 'Not enough money to repair.'));
      sfx.errorBuzz();
      return;
    }
    this.state.moneyCents -= cost;
    this.state.dailyStats.repairsCents = (this.state.dailyStats.repairsCents || 0) + cost;
    f.broken = false;
    this.state.lifetime.repairedTotal += 1;
    this.sim.adjustReputation(2);
    this.world.syncFixtures();
    sfx.repairClank();
    this.toast(this.L('Оборудование починено.', 'Equipment repaired.'));
    this.save(false);
  }

  pickupBox(id) {
    const box = this.state.looseBoxes.find((b) => b.id === id);
    if (!box || this.state.carriedBox) return;
    this.state.carriedBox = { productId: box.productId, qty: box.qty, expiryDay: box.expiryDay };
    this.state.looseBoxes = this.state.looseBoxes.filter((b) => b.id !== id);
    this.world.syncBoxes();
    sfx.billRustle();
  }

  dropBox() {
    const b = this.state.carriedBox;
    if (!b) return;
    this.state.looseBoxes.push({
      id: `box_drop_${Date.now()}`,
      productId: b.productId,
      qty: b.qty,
      expiryDay: b.expiryDay,
      x: Math.round(this.world.playerPos.x * 10) / 10,
      z: Math.round(this.world.playerPos.z * 10) / 10
    });
    this.state.carriedBox = null;
    this.world.syncBoxes();
    sfx.billRustle();
  }

  discardBox() {
    if (!this.state.carriedBox) return;
    if (this.state.carriedBox.qty > 0) this.sim.adjustReputation(-1);
    this.state.carriedBox = null;
    this.world.syncBoxes();
    sfx.cleanPop();
    this.toast(this.L('Коробка выброшена.', 'Box discarded.'));
  }

  stockFixture(id) {
    const f = this.state.fixtures.find((x) => x.id === id);
    const box = this.state.carriedBox;
    if (!f || !box) return;
    const prod = PRODUCTS.find((p) => p.id === box.productId);
    if (!prod) return;
    if (f.broken) {
      this.toast(this.L('Сначала почините оборудование.', 'Repair this fixture first.'));
      sfx.errorBuzz();
      return;
    }
    if (f.type !== prod.storage) {
      this.toast(
        prod.storage === 'fridge'
          ? this.L('Этому товару нужен холодильник.', 'This product needs a fridge.')
          : this.L('Этому товару нужна полка.', 'This product needs a shelf.')
      );
      sfx.errorBuzz();
      return;
    }
    const slots = ensureFixtureSlots(f);
    const total = fixtureTotalQty(f);
    const space = FIXTURE_CAPACITY - total;
    if (space <= 0) {
      this.toast(this.t('shelfFull'));
      sfx.errorBuzz();
      return;
    }
    let slot = slots.find((s) => s.productId === prod.id);
    if (!slot) {
      if (slots.length >= fixtureSlotLimit(f)) {
        this.toast(this.t('shelfKindsFull'));
        sfx.errorBuzz();
        return;
      }
      slot = { productId: prod.id, qty: 0, expiryDay: box.expiryDay };
      slots.push(slot);
    }
    const moved = Math.min(space, box.qty);
    slot.qty += moved;
    slot.expiryDay = box.expiryDay;
    box.qty -= moved;
    if (box.qty <= 0) this.state.carriedBox = null;
    syncFixtureLegacy(f);
    this.state.restoration.stockedOnce = true;
    this.world.syncFixtures();
    this.world.syncBoxes();
    sfx.cleanPop();
    const kindsNote = slots.length > 1 ? ` · ${slots.length} ${this.t('shelfKinds')}` : '';
    this.toast(this.L(`Выложено ${moved} шт.${kindsNote}`, `Stocked ${moved}.${kindsNote}`));
    this.save(false);
  }

  takeBackFromShelf(fixtureId, productId) {
    const f = this.state.fixtures.find((x) => x.id === fixtureId);
    if (!f) return;
    if (this.state.carriedBox) {
      this.toast(this.t('shelfHandsBusy'));
      sfx.errorBuzz();
      return;
    }
    const slots = ensureFixtureSlots(f);
    const idx = slots.findIndex((s) => s.productId === productId);
    if (idx < 0) return;
    const [slot] = slots.splice(idx, 1);
    this.state.carriedBox = { productId: slot.productId, qty: slot.qty, expiryDay: slot.expiryDay ?? null };
    syncFixtureLegacy(f);
    this.world.syncFixtures();
    this.world.syncBoxes();
    sfx.billRustle();
    this.toast(this.t('shelfTookBack'));
    this.save(false);
    this.renderShelfModal();
  }

  storeOnRack(id) {
    const rack = this.state.fixtures.find((f) => f.id === id && f.type === 'rack');
    const box = this.state.carriedBox;
    if (!rack || !box) return;
    rack.boxes = rack.boxes || [];
    if (rack.boxes.length >= 6) {
      this.toast(this.L('Стеллаж заполнен.', 'Rack is full.'));
      return;
    }
    rack.boxes.push({ productId: box.productId, qty: box.qty, expiryDay: box.expiryDay });
    this.state.carriedBox = null;
    this.world.syncFixtures();
    this.world.syncBoxes();
    sfx.billRustle();
    this.save(false);
  }

  takeFromRack(id) {
    if (this.state.carriedBox) return;
    const rack = this.state.fixtures.find((f) => f.id === id && f.type === 'rack');
    if (!rack || !rack.boxes || !rack.boxes.length) return;
    const b = rack.boxes.shift();
    this.state.carriedBox = { productId: b.productId, qty: b.qty, expiryDay: b.expiryDay };
    this.world.syncFixtures();
    this.world.syncBoxes();
    sfx.billRustle();
  }

  toggleStore() {
    if (this.state.isNight) {
      this.toast(this.L('Смена закончена. Начните новый день.', 'Shift is over. Start the next day.'));
      return;
    }
    if (!this.state.storeOpen) {
      const working = this.state.fixtures.some((f) => f.type === 'register' && !f.broken);
      if (!working) {
        this.toast(this.L('Касса сломана — покупатели не смогут оплатить.', 'Register is broken — customers cannot pay.'));
      }
      const hasStock = this.state.fixtures.some(
        (f) => (f.type === 'shelf' || f.type === 'fridge') && fixtureTotalQty(f) > 0
      );
      if (!hasStock) {
        this.toast(this.L('Полки пусты. Закупите товар на ПК и выложите его.', 'Shelves are empty. Order stock on the PC and stock it.'));
      }
    }
    this.state.storeOpen = !this.state.storeOpen;
    this.world.updateOpenSign();
    sfx.successChime();
    this.save(false);
  }

  openCashier(regId) {
    if (this.state.isNight) {
      this.toast(this.L('Магазин закрыт на ночь.', 'The store is closed for the night.'));
      return;
    }
    if (!regId) {
      const regs = this.sim.getWorkingRegisters();
      if (!regs.length) {
        this.toast(this.L('Нет рабочей кассы. Почините её.', 'No working register. Repair it.'));
        sfx.errorBuzz();
        return;
      }
      regs.sort((a, b) => this.sim.getQueueForRegister(b.id).length - this.sim.getQueueForRegister(a.id).length);
      regId = regs[0].id;
    }
    const reg = this.state.fixtures.find((f) => f.id === regId);
    if (!reg || reg.broken) {
      this.toast(this.L('Эта касса сломана.', 'This register is broken.'));
      return;
    }
    this.closePC();
    if (this.world.layoutMode) this.setLayout(false);
    this.cashier.open(regId);
  }

  toggleLayout() {
    if (this.world.layoutMode) this.setLayout(false);
    else this.setLayout(true);
  }

  setLayout(on) {
    if (on && this.state.storeOpen) {
      this.toast(this.L('Закройте магазин перед перестановкой.', 'Close the store before moving fixtures.'));
      return;
    }
    if (on) this.cashier.close();
    this.world.layoutMode = on;
    this.controls.layoutMode = on;
    document.body.classList.toggle('layout-on', on);
    $('layout-toolbar').classList.toggle('active', on);
    if (!on) {
      this.world.selectedFixtureId = null;
      this.layoutDragging = null;
      this.layoutPanning = null;
      this.world.syncFixtures();
      this.save(false);
    } else {
      this.closePC();
      sfx.pinKey();
    }
  }

  onLayoutDown(e) {
    if (!this.world.layoutMode) return;
    if (e.button != null && e.button !== 0) return;
    const id = this.world.pickFixtureAtScreen(e.clientX, e.clientY);
    if (id) {
      this.layoutDragging = { id, pointerId: e.pointerId };
      this.world.selectedFixtureId = id;
      this.world.syncFixtures();
      this.ctxSig = '';
    } else {
      this.world.selectedFixtureId = null;
      this.world.syncFixtures();
      this.layoutPanning = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
    }
  }

  onLayoutMove(e) {
    if (this.layoutDragging && e.pointerId === this.layoutDragging.pointerId) {
      const g = this.world.screenToGrid(e.clientX, e.clientY);
      if (!g) return;
      const f = this.state.fixtures.find((x) => x.id === this.layoutDragging.id);
      if (!f) return;
      f.gx = g.gx;
      f.gz = g.gz;
      this.world.syncFixtures();
    } else if (this.layoutPanning && e.pointerId === this.layoutPanning.pointerId) {
      const dx = e.clientX - this.layoutPanning.x;
      const dy = e.clientY - this.layoutPanning.y;
      this.layoutPanning.x = e.clientX;
      this.layoutPanning.y = e.clientY;
      this.world.layoutPan.x -= dx * 0.028;
      this.world.layoutPan.y -= dy * 0.028;
    }
  }

  onLayoutUp(e) {
    if (this.layoutDragging && e.pointerId === this.layoutDragging.pointerId) this.layoutDragging = null;
    if (this.layoutPanning && e.pointerId === this.layoutPanning.pointerId) this.layoutPanning = null;
  }

  rotateSelected(dir) {
    if (!this.world.layoutMode) return;
    const f = this.state.fixtures.find((x) => x.id === this.world.selectedFixtureId);
    if (!f) {
      this.toast(this.L('Выберите объект на сетке.', 'Select a fixture on the grid.'));
      return;
    }
    f.rot = ((f.rot || 0) + dir + 4) % 4;
    this.world.syncFixtures();
    sfx.pinKey();
  }

  packSelected() {
    const f = this.state.fixtures.find((x) => x.id === this.world.selectedFixtureId);
    if (!f) {
      this.toast(this.L('Выберите объект на сетке.', 'Select a fixture on the grid.'));
      return;
    }
    if (f.type === 'register' && this.state.fixtures.filter((x) => x.type === 'register').length <= 1) {
      this.toast(this.L('Нельзя убрать последнюю кассу.', 'You must keep at least one register.'));
      return;
    }
    if (f.type === 'shelf' || f.type === 'fridge') {
      const slots = ensureFixtureSlots(f);
      slots.forEach((s, i) => {
        this.state.looseBoxes.push({
          id: `box_pack_${Date.now()}_${s.productId}_${i}`,
          productId: s.productId,
          qty: s.qty,
          expiryDay: s.expiryDay ?? null,
          x: f.gx + i * 0.4,
          z: f.gz + 1.1
        });
      });
    }
    if (f.type === 'rack' && Array.isArray(f.boxes)) {
      f.boxes.forEach((b, i) => {
        this.state.looseBoxes.push({
          id: `box_pack_${Date.now()}_${i}`,
          productId: b.productId,
          qty: b.qty,
          expiryDay: b.expiryDay,
          x: f.gx + i * 0.35,
          z: f.gz + 1.1
        });
      });
    }
    const cat = FIXTURE_CATALOG.find((c) => c.type === f.type);
    const refund = Math.round((cat?.cost || 0) * 100 * 0.4);
    this.state.moneyCents += refund;
    this.state.fixtures = this.state.fixtures.filter((x) => x.id !== f.id);
    this.world.selectedFixtureId = null;
    this.world.syncFixtures();
    this.world.syncBoxes();
    this.toast(this.L(`Возврат ${formatMoney(refund)}`, `Refund ${formatMoney(refund)}`));
    this.save(false);
  }

  refreshHud() {
    $('hud-money').textContent = formatMoney(this.state.moneyCents);
    $('hud-money').style.color = this.state.moneyCents < 0 ? '#ff9a86' : '';
    $('hud-rep').textContent = `★ ${Math.round(this.state.reputation)}`;
    $('hud-day-lbl').textContent = `${this.t('day')} ${this.state.day}`;
    $('hud-clock').textContent = `${this.state.day} · ${formatTime(this.state.timeMinutes)}`;
    const q = this.sim.countQueue();
    const badge = $('badge-queue-count');
    if (badge) {
      badge.textContent = String(q);
      badge.classList.toggle('zero', q === 0);
    }
    $('btn-go-cashier').classList.toggle('has-queue', q > 0);
    $('pc-money-display').textContent = formatMoney(this.state.moneyCents);
    const openBtn = $('btn-toggle-store');
    openBtn.style.display = this.state.isNight ? 'none' : '';
    const openLbl = openBtn.querySelector('.btn-label');
    if (openLbl) openLbl.textContent = this.state.storeOpen ? this.L('Закрыть', 'Close') : this.L('Открыть', 'Open');
    openBtn.title = this.state.storeOpen ? this.t('closeStoreBtn') : this.t('openStoreBtn');
    openBtn.classList.toggle('success', !this.state.storeOpen);
    openBtn.classList.toggle('danger', !!this.state.storeOpen);
    const endBtn = $('btn-end-shift');
    endBtn.style.display = '';
    const endLbl = endBtn.querySelector('.btn-label');
    if (endLbl) endLbl.textContent = this.state.isNight ? this.L('Новый день', 'Next day') : this.L('Смена', 'End shift');
    endBtn.title = this.state.isNight ? this.t('nextDayBtn') : this.t('endDayBtn');
    const chip = $('carry-chip');
    if (this.state.carriedBox) {
      const p = PRODUCTS.find((x) => x.id === this.state.carriedBox.productId);
      chip.style.display = 'flex';
      chip.innerHTML = `<span class="lbl">${this.L('В РУКАХ', 'CARRYING')}</span><span class="val">${p?.icon || '📦'} ×${this.state.carriedBox.qty}</span>`;
    } else {
      chip.style.display = 'none';
    }
    if (this.world.layoutMode) {
      const f = this.state.fixtures.find((x) => x.id === this.world.selectedFixtureId);
      const name = f
        ? FIXTURE_CATALOG.find((c) => c.type === f.type)?.name[this.state.lang] || f.type
        : '';
      $('lbl-layout-hint').textContent = name || this.t('layoutHint');
    }
    this.renderQuest();
  }

  renderQuest() {
    const clean = !this.state.messes.some((m) => ['trash', 'dirt', 'cart'].includes(m.kind));
    const repaired =
      !this.state.messes.some((m) => m.kind === 'window' || m.kind === 'light') &&
      !this.state.fixtures.some((f) => f.broken);
    const stocked = !!this.state.restoration.stockedOnce;
    const served = !!this.state.restoration.servedFirst;
    const sig = [clean, repaired, stocked, served, this.state.lang].join();
    if (sig === this.questSig) return;
    this.questSig = sig;
    const hints = [
      this.L('Удерживайте кнопку справа внизу — она чистит или чинит ближайшее.', 'Hold the bottom-right button to clean or repair whatever is nearest.'),
      this.L('Удерживайте ремонт у полки, кассы, окна или лампы.', 'Hold Repair on a shelf, register, window or light.'),
      this.L('Закажите коробку на ПК, поднимите у входа и выложите.', 'Order a box on the PC, pick it up outside and stock it.'),
      this.L('Откройте магазин и встаньте за кассу.', 'Open the store and operate the register.')
    ];
    const items = [
      [clean, this.t('questClean'), hints[0]],
      [repaired, this.t('questRepair'), hints[1]],
      [stocked, this.t('questBuy'), hints[2]],
      [served, this.t('questOpen'), hints[3]]
    ];
    const doneCount = items.filter((i) => i[0]).length;
    $('lbl-quest-title').textContent = `${this.L('Шаг', 'Step')} ${Math.min(4, doneCount + 1)}/4`;
    if (doneCount === 4) {
      $('quest-list').innerHTML = `<div class="quest-item done">✅ ${this.t('questDone')}</div>`;
    } else {
      const next = items.find((i) => !i[0]);
      $('quest-list').innerHTML = `<div class="quest-item">${next[1]}</div><div id="objective-hint">${next[2]}</div>`;
    }
  }

  drawMinimap() {
    const canvas = $('minimap-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const b = getStoreBounds(this.state.storeTier);
    const minX = -b.halfX - 1.5;
    const maxX = b.halfX + 1.5;
    const minZ = -b.halfZ - 0.5;
    const maxZ = b.halfZ + 8;
    const px = (x, z) => ({
      x: ((x - minX) / (maxX - minX)) * w,
      y: ((z - minZ) / (maxZ - minZ)) * h
    });
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#14110e';
    ctx.fillRect(0, 0, w, h);
    const a = px(-b.halfX, -b.halfZ);
    const c = px(b.halfX, b.halfZ);
    ctx.fillStyle = 'rgba(246, 241, 232, 0.07)';
    ctx.fillRect(a.x, a.y, c.x - a.x, c.y - a.y);
    ctx.strokeStyle = 'rgba(231, 194, 122, 0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(a.x, a.y, c.x - a.x, c.y - a.y);
    ctx.fillStyle = 'rgba(231, 194, 122, 0.75)';
    for (const box of this.state.looseBoxes) {
      const p = px(box.x, box.z);
      ctx.fillRect(p.x - 1.2, p.y - 1.2, 2.4, 2.4);
    }
    ctx.fillStyle = 'rgba(255, 143, 122, 0.85)';
    for (const m of this.state.messes) {
      const p = px(m.x, m.z);
      ctx.fillRect(p.x - 1.2, p.y - 1.2, 2.4, 2.4);
    }
    for (const f of this.state.fixtures) {
      const p = px(f.gx, f.gz);
      ctx.fillStyle = f.broken ? 'rgba(255,143,122,0.9)' : f.type === 'register' ? 'rgba(215,240,138,0.85)' : 'rgba(246,241,232,0.4)';
      ctx.fillRect(p.x - 1.6, p.y - 1.6, 3.2, 3.2);
    }
    ctx.fillStyle = 'rgba(246, 241, 232, 0.55)';
    for (const cust of this.sim.customers) {
      const p = px(cust.x, cust.z);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 1.9, 0, Math.PI * 2);
      ctx.fill();
    }
    const pp = px(this.world.playerPos.x, this.world.playerPos.z);
    ctx.save();
    ctx.translate(pp.x, pp.y);
    ctx.rotate(this.world.playerYaw);
    ctx.fillStyle = '#f6f1e8';
    ctx.beginPath();
    ctx.moveTo(0, -5);
    ctx.lineTo(3.5, 4);
    ctx.lineTo(-3.5, 4);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  applyLanguage() {
    document.documentElement.lang = this.state.lang;
    $('lbl-rotate-title').textContent = this.t('rotateDevice');
    $('lbl-rotate-sub').textContent = this.t('rotateSub');
    $('lbl-quest-title').textContent = this.t('questTitle');
    const pcLbl = $('btn-open-pc').querySelector('.btn-label');
    if (pcLbl) pcLbl.textContent = this.L('ПК', 'PC');
    $('btn-open-pc').title = this.t('btnPC');
    const layoutLbl = $('btn-layout-mode').querySelector('.btn-label');
    if (layoutLbl) layoutLbl.textContent = this.L('План', 'Plan');
    $('btn-layout-mode').title = this.t('btnLayout');
    const tillLbl = $('btn-go-cashier').querySelector('.btn-label');
    if (tillLbl) tillLbl.textContent = this.L('Касса', 'Till');
    $('btn-go-cashier').title = this.t('btnCashier');
    this.world.syncFixtures();
    this.world.syncMesses();
    this.world.syncBoxes();
    $('btn-open-tutorial').title = this.t('btnTutorial');
    $('btn-open-settings').title = this.t('btnSettings');
    $('lbl-budget-head').textContent = this.L('БЮДЖЕТ', 'BUDGET');
    $('lbl-rep-head').textContent = this.t('reputation');
    $('lbl-layout-title').textContent = this.t('layoutModeTitle');
    $('lbl-layout-hint').textContent = this.t('layoutHint');
    $('btn-rotate-fixture').textContent = this.t('btnRotate');
    $('btn-pack-fixture').textContent = this.t('btnStoreItem');
    $('btn-exit-layout').textContent = this.t('btnExitLayout');
    $('lbl-cashier-title').textContent = this.t('cashierTitle');
    $('lbl-belt-hint').textContent = this.t('beltHint');
    $('lbl-scanner-btn').textContent = this.t('scannerHold');
    $('lbl-receipt-title').textContent = this.t('receiptTitle');
    $('lbl-total').textContent = this.t('totalLabel');
    $('lbl-paid').textContent = this.t('paidLabel');
    $('lbl-change-due').textContent = this.t('changeDueLabel');
    $('lbl-change-given').textContent = this.t('changeGivenLabel');
    $('btn-cashier-receipt').textContent = this.t('btnPrintReceipt');
    $('btn-cashier-reset').textContent = this.t('btnResetTray');
    $('btn-cashier-next').textContent = this.t('btnNextCustomer');
    $('btn-cashier-leave').textContent = this.t('btnLeaveCashier');
    $('lbl-pc-title').textContent = this.t('pcTitle');
    $('lbl-settings-title').textContent = this.t('settingsTitle');
    $('lbl-tut-title').textContent = this.t('tutTitle');
    $('lbl-eod-title').textContent = `📊 ${this.t('eodTitle')}`;
    this.questSig = '';
    this.ctxSig = '';
    if (this.cashier.isOpen) this.cashier.forceRender();
    if ($('pc-modal').classList.contains('active')) this.renderPC();
    if ($('settings-modal').classList.contains('active')) this.renderSettings();
    if ($('tutorial-modal').classList.contains('active')) this.renderTutorial();
    if ($('eod-modal').classList.contains('active')) this.renderEod();
    if ($('shelf-modal')?.classList.contains('active')) this.renderShelfModal();
    this.refreshHud();
  }

  applyUiScale() {
    document.documentElement.style.setProperty('--ui-scale', String(this.state.settings.uiScale || 1));
  }

  toast(msg) {
    const box = $('toast-container');
    while (box.children.length > 2) box.firstChild.remove();
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  save() {
    return saveGameState(this.state);
  }

  onSimEvent(type, payload) {
    if (type === 'night_reached') this.showEod();
    if (type === 'sale_completed') this.refreshHud();
    if (type === 'customer_left') {
      this.toast(this.L('Покупатель ушёл недовольным.', 'A customer walked out unhappy.'));
    }
    if (type === 'shoplift') {
      this.toast(this.L('Кража в зале! Наймите охранника.', 'Shoplifting! Hire security.'));
    }
    if (type === 'customer_at_register' && !this.cashier.isOpen) {
      const now = performance.now();
      if (now - this.lastQueueToast > 8000) {
        this.lastQueueToast = now;
        this.toast(this.L('Покупатель у кассы. Нажмите «Касса».', 'Customer at the register. Tap Cashier.'));
      }
    }
    if (type === 'register_updated' && this.cashier.isOpen) this.cashier.forceRender();
    if (payload && type === 'sale_completed' && payload.byStaff) {
      /* staff sale already counted in HUD */
    }
  }

  closeTop() {
    if (this.cashier.isOpen) {
      this.cashier.close();
      return;
    }
    if ($('eod-modal').classList.contains('active')) {
      this.closeEod();
      return;
    }
    if (this.adEl.classList.contains('active')) return;
    if ($('pc-modal').classList.contains('active')) {
      this.closePC();
      return;
    }
    if ($('settings-modal').classList.contains('active')) {
      this.closeSettings();
      return;
    }
    if ($('tutorial-modal').classList.contains('active')) {
      this.closeTutorial();
      return;
    }
    if ($('shelf-modal')?.classList.contains('active')) {
      this.closeShelfModal();
      return;
    }
    if (this.world.layoutMode) this.setLayout(false);
  }

  openPC() {
    if (this.world.layoutMode) this.setLayout(false);
    this.cashier.close();
    $('pc-modal').classList.add('active');
    this.renderPC();
    sfx.pinKey();
  }

  closePC() {
    $('pc-modal').classList.remove('active');
  }

  openShelfModal(fixtureId) {
    this.shelfModalFixtureId = fixtureId;
    this.renderShelfModal();
    $('shelf-modal').classList.add('active');
    sfx.pinKey();
  }

  closeShelfModal() {
    $('shelf-modal').classList.remove('active');
    this.shelfModalFixtureId = null;
  }

  renderShelfModal() {
    const f = this.state.fixtures.find((x) => x.id === this.shelfModalFixtureId);
    const title = $('lbl-shelf-title');
    if (title) title.textContent = `🗄️ ${this.t('shelfTitle')}`;
    const closeBtn = $('btn-close-shelf');
    if (closeBtn) closeBtn.textContent = this.L('Закрыть', 'Close');
    const body = $('shelf-body');
    if (!body) return;
    if (!f) {
      body.innerHTML = `<div class="mini-note">${this.t('shelfEmpty')}</div>`;
      return;
    }
    const slots = ensureFixtureSlots(f);
    const total = fixtureTotalQty(f);
    const limit = fixtureSlotLimit(f);
    const free = Math.max(0, FIXTURE_CAPACITY - total);
    const rows = slots
      .map((s) => {
        const p = PRODUCTS.find((x) => x.id === s.productId);
        const price = this.state.prices[s.productId] ?? p?.marketPrice ?? 0;
        const name = p?.name[this.state.lang] || s.productId;
        const expired =
          this.state.settings.enableExpiry && s.expiryDay && s.expiryDay <= this.state.day
            ? ` <span class="mini-note" style="color:#ff8f7a;">⚠️</span>`
            : '';
        return `<div class="row-between shelf-row">
          <span><strong>${p?.icon || '📦'} ${name}</strong> ×${s.qty} · $${Number(price).toFixed(2)}${expired}</span>
          <button class="pill-btn" data-shelf-take="${s.productId}">${this.t('shelfTakeBack')}</button>
        </div>`;
      })
      .join('');
    body.innerHTML = `
      <div class="mini-note">${total}/${FIXTURE_CAPACITY} · ${slots.length}/${limit} ${this.t('shelfKinds')} · ${this.t('shelfFree')}: ${free}</div>
      ${rows || `<div class="mini-note">${this.t('shelfEmpty')}</div>`}
      <div class="mini-note">${this.L('Новый вид товара занимает свободный ярус. Чтобы освободить ярус — заберите товар.', 'A new product takes a free tier. Take a product back to free its tier.')}</div>`;
  }

  renderPC() {
    const tabs = [
      ['market', 'tabMarket'],
      ['pricing', 'tabPricing'],
      ['furniture', 'tabFurniture'],
      ['staff', 'tabStaff'],
      ['bank', 'tabBank'],
      ['upgrades', 'tabUpgrades']
    ];
    $('pc-tabs').innerHTML = tabs
      .map(
        ([id, key]) =>
          `<button class="tab-btn ${this.pcTab === id ? 'active' : ''}" data-tab="${id}">${this.t(key)}</button>`
      )
      .join('');
    const body = {
      market: () => this.htmlMarket(),
      pricing: () => this.htmlPricing(),
      furniture: () => this.htmlFurniture(),
      staff: () => this.htmlStaff(),
      bank: () => this.htmlBank(),
      upgrades: () => this.htmlUpgrades()
    };
    $('pc-body').innerHTML = (body[this.pcTab] || body.market)();
    $('pc-money-display').textContent = formatMoney(this.state.moneyCents);
  }

  htmlMarket() {
    const cards = PRODUCTS.map((p) => {
      const locked = !this.state.unlocked.includes(p.license);
      const stock = this.stockCount(p.id);
      const cost = Math.round(p.unitCost * 100) * p.boxQty;
      return `<div class="item-card ${locked ? 'locked' : ''}" data-drag-prod="${locked ? '' : p.id}">
        <div class="row-between"><strong>${p.icon} ${p.name[this.state.lang]}</strong><span class="mini-note">${p.storage === 'fridge' ? this.t('coldItem') : this.t('shelfItem')}</span></div>
        <div class="mini-note">${this.t('boxOf')} ${p.boxQty} ${this.t('pcs')} · ${formatMoney(cost)}</div>
        <div class="mini-note">${this.t('stockInStorage')}: ${stock}</div>
        ${
          locked
            ? `<div class="mini-note">${this.t('needLicense')}</div>`
            : `<button class="pill-btn primary" data-act="add-box" data-id="${p.id}">+ ${this.L('В корзину', 'Add box')}</button>`
        }
      </div>`;
    }).join('');
    const lines = this.cart
      .map((line) => {
        const p = PRODUCTS.find((x) => x.id === line.productId);
        const cost = Math.round(p.unitCost * 100) * p.boxQty * line.boxes;
        return `<div class="row-between" style="margin:6px 0;">
          <span>${p.icon} ×${line.boxes}</span>
          <span>${formatMoney(cost)}</span>
          <button class="pill-btn danger" data-act="sub-box" data-id="${p.id}" style="min-height:36px;">−</button>
        </div>`;
      })
      .join('');
    const total = this.cartTotalCents();
    return `<div class="market-split">
      <div class="catalog-grid">${cards}</div>
      <div class="cart-panel" id="cart-drop">
        <div>
          <div class="cart-title">${this.t('cartTitle')}</div>
          <div class="mini-note" style="margin-bottom:8px;">${this.L('Тап или перетащите карточку в корзину. Коробки приедут на парковку.', 'Tap or drag a card into the cart. Boxes arrive on the sidewalk.')}</div>
          ${lines || `<div class="mini-note">${this.L('Корзина пуста', 'Cart is empty')}</div>`}
        </div>
        <div>
          <div class="row-between" style="margin-bottom:8px;font-weight:900;"><span>${this.t('totalLabel')}</span><span>${formatMoney(total)}</span></div>
          <button class="pill-btn success" data-act="order" style="width:100%;">${this.t('orderBtn')}</button>
        </div>
      </div>
    </div>`;
  }

  htmlPricing() {
    return `<div class="catalog-grid">${PRODUCTS.map((p) => {
      const locked = !this.state.unlocked.includes(p.license);
      const price = this.state.prices[p.id] ?? p.marketPrice;
      const demand = computeDemandFactor(p, price);
      const margin = price - p.unitCost;
      const demandLabel = this.t(
        demand.status === 'high' ? 'demandHigh' : demand.status === 'low' ? 'demandLow' : demand.status === 'none' ? 'demandNone' : 'demandNormal'
      );
      return `<div class="item-card ${locked ? 'locked' : ''}">
        <strong>${p.icon} ${p.name[this.state.lang]}</strong>
        <div class="mini-note">${this.t('baseCost')} ${formatMoney(Math.round(p.unitCost * 100))} · ${this.t('marketPrice')} ${formatMoney(Math.round(p.marketPrice * 100))}</div>
        <div class="row-between">
          <span>${this.t('yourPrice')}</span>
          <span class="price-val">$${price.toFixed(2)}</span>
        </div>
        <div class="row-between">
          <button class="pill-btn" data-act="price" data-id="${p.id}" data-delta="-0.1">−0.10</button>
          <button class="pill-btn" data-act="price" data-id="${p.id}" data-delta="0.1">+0.10</button>
          <button class="pill-btn amber" data-act="price-market" data-id="${p.id}">${this.L('Рынок', 'Market')}</button>
        </div>
        <div class="mini-note">${this.t('demand')}: ${demandLabel} · ${this.t('margin')} $${margin.toFixed(2)}</div>
      </div>`;
    }).join('')}</div>`;
  }

  htmlFurniture() {
    return `<div>
      <p class="mini-note">${this.t('buyFurnitureHint')}</p>
      <div class="catalog-grid">${FIXTURE_CATALOG.map((f) => {
        const owned = this.state.fixtures.filter((x) => x.type === f.type).length;
        return `<div class="item-card">
          <strong>${f.icon} ${f.name[this.state.lang]}</strong>
          <div class="mini-note">${formatMoney(f.cost * 100)} · ${this.L('в зале', 'owned')}: ${owned}</div>
          <button class="pill-btn primary" data-act="buy-fix" data-type="${f.type}">${this.L('Купить и поставить', 'Buy & place')}</button>
        </div>`;
      }).join('')}</div>
    </div>`;
  }

  htmlStaff() {
    return `<div class="catalog-grid">${STAFF_ROLES.map((role) => {
      const hired = this.state.staff.find((s) => s.role === role.role);
      return `<div class="item-card">
        <strong>${role.icon} ${role.name[this.state.lang]}</strong>
        <div class="mini-note">${role.desc[this.state.lang]}</div>
        <div class="mini-note">${this.L('Найм', 'Hire')} ${formatMoney(role.hireCost * 100)} · ${formatMoney(role.dailyWage * 100)} ${this.t('salaryDay')}</div>
        ${
          hired
            ? `<div class="mini-note">${this.t('levelStat')} ${hired.level}/5 · ${this.t('speedStat')} ×${(1 + (hired.level - 1) * 0.28).toFixed(2)} · ${hired.autoEnabled === false ? this.L('пауза', 'paused') : this.L('авто', 'auto')}</div>
              <div class="row-between">
                <button class="pill-btn amber" data-act="train" data-role="${role.role}">${this.t('trainBtn')}</button>
                <button class="pill-btn" data-act="auto" data-role="${role.role}">${this.t('toggleAutoBtn')}</button>
                <button class="pill-btn danger" data-act="fire" data-role="${role.role}">${this.t('fireBtn')}</button>
              </div>`
            : `<button class="pill-btn success" data-act="hire" data-role="${role.role}">${this.t('hireBtn')}</button>`
        }
      </div>`;
    }).join('')}</div>`;
  }

  htmlBank() {
    const stats = this.state.dailyStats;
    const loans = LOANS_CATALOG.map((loan) => {
      const active = this.state.loans.find((l) => l.catalogId === loan.id);
      return `<div class="item-card">
        <strong>${loan.name[this.state.lang]}</strong>
        <div class="mini-note">${formatMoney(loan.principal * 100)} → ${formatMoney(loan.totalRepay * 100)} · ${loan.rateLabel}</div>
        <div class="mini-note">${this.t('dailyPayment')}: ${formatMoney(loan.dailyInstallment * 100)}</div>
        ${
          active
            ? `<div class="mini-note">${this.L('Остаток', 'Left')}: ${formatMoney(active.remainingCents)}</div>
              <button class="pill-btn danger" data-act="repay" data-id="${loan.id}">${this.t('repayLoan')}</button>`
            : `<button class="pill-btn primary" data-act="loan" data-id="${loan.id}">${this.t('takeLoan')}</button>`
        }
      </div>`;
    }).join('');
    const worth = this.netWorthCents();
    const rows = [
      ...LEADERBOARD_RIVALS.map((r) => ({ name: r.name, store: r.store, rep: r.rep, worth: r.netWorth * 100 })),
      { name: this.L('Вы', 'You'), store: `Tier #${this.state.storeTier}`, rep: Math.round(this.state.reputation), worth, you: true }
    ].sort((a, b) => b.worth - a.worth);
    return `<div class="catalog-grid">
      <div class="item-card">
        <strong>${this.L('Сегодня', 'Today')}</strong>
        <div class="mini-note">${this.t('eodRevenue')}: ${formatMoney(stats.revenueCents || 0)}</div>
        <div class="mini-note">${this.t('eodStockCost')}: ${formatMoney(stats.stockSpentCents || 0)}</div>
        <div class="mini-note">${this.t('eodServed')}: ${stats.servedCount || 0} · ${this.t('eodLeftAngry')}: ${stats.angryLeftCount || 0}</div>
        <div class="mini-note">${this.L('Охрана остановила краж', 'Shoplifts stopped')}: ${stats.shopliftStopped || 0}</div>
      </div>
      ${loans}
    </div>
    <h3 style="margin:14px 0 8px;">${this.L('Таблица сети (облако)', 'Network leaderboard (cloud)')}</h3>
    <div class="mini-note" style="margin-bottom:8px;">${this.L('Синхронизировано сегодня', 'Synced today')}</div>
    ${rows
      .map(
        (r, i) =>
          `<div class="row-between" style="padding:6px 0;border-bottom:1px solid rgba(148,163,184,.15);${r.you ? 'color:#4ade80;font-weight:800;' : ''}">
            <span>${i + 1}. ${r.name}</span><span>${r.store}</span><span>★${r.rep}</span><span>${formatMoney(r.worth)}</span>
          </div>`
      )
      .join('')}`;
  }

  htmlUpgrades() {
    const cards = UNLOCKS_TREE.map((u) => {
      const owned =
        this.state.unlocked.includes(u.id) ||
        (u.id === 'store_2' && this.state.storeTier >= 2) ||
        (u.id === 'store_3' && this.state.storeTier >= 3);
      return `<div class="item-card">
        <strong>${u.icon} ${u.name[this.state.lang]}</strong>
        <div class="mini-note">${formatMoney(u.cost * 100)} · ★ ${u.reqRep}</div>
        ${
          owned
            ? `<div class="mini-note">${this.t('unlocked')}</div>`
            : `<button class="pill-btn primary" data-act="unlock" data-id="${u.id}">${this.t('unlockBtn')}</button>`
        }
      </div>`;
    }).join('');
    const themes = COSMETIC_THEMES.map(
      (th) =>
        `<button class="pill-btn ${this.state.themeId === th.id ? 'success' : ''}" data-act="theme" data-id="${th.id}">${th.name[this.state.lang]}</button>`
    ).join(' ');
    return `<div>
      <div class="catalog-grid">${cards}</div>
      <h3 style="margin:16px 0 8px;">${this.t('adBonusTitle')}</h3>
      <div class="row-between" style="flex-wrap:wrap;gap:8px;">
        <button class="pill-btn amber" data-act="ad" data-kind="grant">${this.t('adGrantBtn')}</button>
        <button class="pill-btn amber" data-act="ad" data-kind="speed">${this.t('adSpeedBtn')}</button>
      </div>
      <p class="mini-note">${this.L('Лимит 4 ролика в день. Бонусы косметические и небольшие — без pay-to-win.', '4 ads per day. Bonuses are cosmetic or small — not pay-to-win.')}</p>
      <h3 style="margin:12px 0 8px;">${this.t('cosmeticTheme')}</h3>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">${themes}</div>
    </div>`;
  }

  stockCount(productId) {
    let n = 0;
    for (const f of this.state.fixtures) {
      if (Array.isArray(f.slots)) {
        for (const s of f.slots) if (s.productId === productId) n += s.qty || 0;
      } else if (f.productId === productId) n += f.qty || 0;
      if (Array.isArray(f.boxes)) {
        for (const b of f.boxes) if (b.productId === productId) n += b.qty;
      }
    }
    for (const b of this.state.looseBoxes) if (b.productId === productId) n += b.qty;
    if (this.state.carriedBox && this.state.carriedBox.productId === productId) n += this.state.carriedBox.qty;
    return n;
  }

  cartTotalCents() {
    return this.cart.reduce((sum, line) => {
      const p = PRODUCTS.find((x) => x.id === line.productId);
      if (!p) return sum;
      return sum + Math.round(p.unitCost * 100) * p.boxQty * line.boxes;
    }, 0);
  }

  addBox(productId) {
    const p = PRODUCTS.find((x) => x.id === productId);
    if (!p) return;
    if (!this.state.unlocked.includes(p.license)) {
      this.toast(this.t('needLicense'));
      return;
    }
    let line = this.cart.find((c) => c.productId === productId);
    if (!line) {
      line = { productId, boxes: 0 };
      this.cart.push(line);
    }
    line.boxes += 1;
    this.renderPC();
    sfx.coinDrop();
  }

  onMarketDown(e) {
    const card = e.target.closest('[data-drag-prod]');
    if (!card || !card.dataset.dragProd) return;
    if (e.target.closest('button')) return;
    this.marketDrag = { id: card.dataset.dragProd, x: e.clientX, y: e.clientY, moved: false };
    const p = PRODUCTS.find((x) => x.id === card.dataset.dragProd);
    const ghost = $('drag-ghost');
    ghost.style.display = 'block';
    ghost.style.left = `${e.clientX}px`;
    ghost.style.top = `${e.clientY}px`;
    ghost.style.background = '#0284c7';
    ghost.textContent = `${p?.icon || '📦'} ${this.L('Коробка', 'Box')}`;
  }

  onMarketMove(e) {
    if (!this.marketDrag) return;
    if (Math.hypot(e.clientX - this.marketDrag.x, e.clientY - this.marketDrag.y) > 6) this.marketDrag.moved = true;
    const ghost = $('drag-ghost');
    ghost.style.left = `${e.clientX}px`;
    ghost.style.top = `${e.clientY}px`;
  }

  onMarketUp(e) {
    if (!this.marketDrag) return;
    const drag = this.marketDrag;
    this.marketDrag = null;
    $('drag-ghost').style.display = 'none';
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!drag.moved || (el && el.closest('#cart-drop'))) this.addBox(drag.id);
  }

  onPcClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.dataset.id;
    if (act === 'add-box') this.addBox(id);
    else if (act === 'sub-box') {
      const line = this.cart.find((c) => c.productId === id);
      if (!line) return;
      line.boxes -= 1;
      if (line.boxes <= 0) this.cart = this.cart.filter((c) => c !== line);
      this.renderPC();
    } else if (act === 'order') this.placeOrder();
    else if (act === 'price') this.nudgePrice(id, parseFloat(btn.dataset.delta));
    else if (act === 'price-market') this.setMarketPrice(id);
    else if (act === 'buy-fix') this.buyFixture(btn.dataset.type);
    else if (act === 'hire') this.hire(id);
    else if (act === 'fire') this.fire(id);
    else if (act === 'train') this.train(id);
    else if (act === 'auto') this.toggleAuto(id);
    else if (act === 'loan') this.takeLoan(id);
    else if (act === 'repay') this.repayLoan(id);
    else if (act === 'unlock') this.unlock(id);
    else if (act === 'ad') this.showAd(btn.dataset.kind);
    else if (act === 'theme') this.setTheme(id);
  }

  onPcInput() {}

  nudgePrice(id, delta) {
    const p = PRODUCTS.find((x) => x.id === id);
    if (!p) return;
    let price = (this.state.prices[id] ?? p.marketPrice) + delta;
    price = Math.round(price * 100) / 100;
    price = Math.max(0.2, Math.min(p.marketPrice * 3.5, price));
    this.state.prices[id] = price;
    this.world.syncFixtures();
    this.renderPC();
    this.save(false);
  }

  setMarketPrice(id) {
    const p = PRODUCTS.find((x) => x.id === id);
    if (!p) return;
    this.state.prices[id] = Number(p.marketPrice.toFixed(2));
    this.world.syncFixtures();
    this.renderPC();
    this.save(false);
  }

  placeOrder() {
    if (!this.cart.length) {
      this.toast(this.L('Корзина пуста.', 'Cart is empty.'));
      return;
    }
    const total = this.cartTotalCents();
    if (this.state.moneyCents < total) {
      this.toast(this.L('Не хватает бюджета на закупку.', 'Not enough budget for this order.'));
      sfx.errorBuzz();
      return;
    }
    this.state.moneyCents -= total;
    this.state.dailyStats.stockSpentCents += total;
    const b = getStoreBounds(this.state.storeTier);
    let i = 0;
    for (const line of this.cart) {
      const p = PRODUCTS.find((x) => x.id === line.productId);
      for (let n = 0; n < line.boxes; n++) {
        this.state.looseBoxes.push({
          id: `box_${Date.now()}_${i}_${Math.floor(Math.random() * 999)}`,
          productId: p.id,
          qty: p.boxQty,
          expiryDay: this.state.day + p.shelfLifeDays,
          x: -4.2 + (i % 6) * 0.9,
          z: b.halfZ + 1.55 + Math.floor(i / 6) * 0.75
        });
        i += 1;
      }
    }
    this.cart = [];
    this.world.syncBoxes();
    sfx.successChime();
    this.toast(this.L('Коробки доставлены к входу на парковке.', 'Boxes delivered to the parking sidewalk.'));
    this.renderPC();
    this.save(false);
  }

  buyFixture(type) {
    const cat = FIXTURE_CATALOG.find((c) => c.type === type);
    if (!cat) return;
    const cost = Math.round(cat.cost * 100);
    if (this.state.moneyCents < cost) {
      this.toast(this.L('Не хватает денег.', 'Not enough money.'));
      sfx.errorBuzz();
      return;
    }
    const spot = this.findFreeCell();
    if (!spot) {
      this.toast(this.L('В зале нет свободной клетки сетки.', 'No free grid cell in the store.'));
      return;
    }
    this.state.moneyCents -= cost;
    this.state.dailyStats.stockSpentCents += cost;
    this.state.fixtures.push({
      id: `fix_${type}_${Date.now()}`,
      type,
      gx: spot.gx,
      gz: spot.gz,
      rot: 0,
      broken: false,
      productId: null,
      qty: 0,
      expiryDay: null,
      slots: type === 'shelf' || type === 'fridge' ? [] : undefined,
      boxes: type === 'rack' ? [] : undefined
    });
    this.world.syncFixtures();
    sfx.successChime();
    this.toast(this.L('Оборудование установлено. Подвиньте его в режиме планировки.', 'Fixture placed. Move it in Layout mode.'));
    this.renderPC();
    this.save(false);
  }

  hire(role) {
    if (this.state.staff.some((s) => s.role === role)) return;
    const def = STAFF_ROLES.find((r) => r.role === role);
    const cost = Math.round(def.hireCost * 100);
    if (this.state.moneyCents < cost) {
      this.toast(this.L('Не хватает денег на найм.', 'Not enough money to hire.'));
      sfx.errorBuzz();
      return;
    }
    this.state.moneyCents -= cost;
    this.state.staff.push({ role, level: 1, wage: def.dailyWage, autoEnabled: true });
    this.sim.syncStaffAgents();
    sfx.successChime();
    this.toast(this.L(`${def.name.ru} выходит на смену.`, `${def.name.en} is clocking in.`));
    this.renderPC();
    this.save(false);
  }

  fire(role) {
    this.state.staff = this.state.staff.filter((s) => s.role !== role);
    this.sim.syncStaffAgents();
    sfx.errorBuzz();
    this.renderPC();
    this.save(false);
  }

  train(role) {
    const st = this.state.staff.find((s) => s.role === role);
    if (!st) return;
    if (st.level >= 5) {
      this.toast(this.L('Максимальный уровень.', 'Max level reached.'));
      return;
    }
    const cost = (60 + st.level * 40) * 100;
    if (this.state.moneyCents < cost) {
      this.toast(this.L('Не хватает денег на обучение.', 'Not enough money to train.'));
      return;
    }
    this.state.moneyCents -= cost;
    st.level += 1;
    st.wage = Math.round(st.wage * 1.12 * 100) / 100;
    sfx.successChime();
    this.renderPC();
    this.save(false);
  }

  toggleAuto(role) {
    const st = this.state.staff.find((s) => s.role === role);
    if (!st) return;
    st.autoEnabled = st.autoEnabled === false;
    this.renderPC();
    this.save(false);
  }

  takeLoan(id) {
    const loan = LOANS_CATALOG.find((l) => l.id === id);
    if (!loan) return;
    if (this.state.loans.some((l) => l.catalogId === id)) {
      this.toast(this.L('Этот кредит уже открыт.', 'This loan is already active.'));
      return;
    }
    this.state.moneyCents += Math.round(loan.principal * 100);
    this.state.loans.push({
      id: `loan_${Date.now()}`,
      catalogId: loan.id,
      remainingCents: Math.round(loan.totalRepay * 100),
      dailyInstallmentCents: Math.round(loan.dailyInstallment * 100)
    });
    sfx.drawerOpen();
    this.toast(this.L('Кредит зачислен. Платёж списывается в конце смены.', 'Loan credited. Installment is due at shift end.'));
    this.renderPC();
    this.save(false);
  }

  repayLoan(id) {
    const active = this.state.loans.find((l) => l.catalogId === id);
    if (!active) return;
    if (this.state.moneyCents < active.remainingCents) {
      this.toast(this.L('Не хватает денег, чтобы закрыть кредит.', 'Not enough money to repay the loan.'));
      sfx.errorBuzz();
      return;
    }
    this.state.moneyCents -= active.remainingCents;
    this.state.loans = this.state.loans.filter((l) => l !== active);
    sfx.successChime();
    this.renderPC();
    this.save(false);
  }

  unlock(id) {
    const u = UNLOCKS_TREE.find((x) => x.id === id);
    if (!u) return;
    if (this.state.unlocked.includes(id) || (id === 'store_2' && this.state.storeTier >= 2) || (id === 'store_3' && this.state.storeTier >= 3)) {
      this.toast(this.t('unlocked'));
      return;
    }
    if (id === 'store_3' && this.state.storeTier < 2) {
      this.toast(this.L('Сначала откройте магазин №2.', 'Unlock Store #2 first.'));
      return;
    }
    if (this.state.reputation < u.reqRep) {
      this.toast(this.L(`Нужна репутация ★${u.reqRep}.`, `Need reputation ★${u.reqRep}.`));
      return;
    }
    const cost = Math.round(u.cost * 100);
    if (this.state.moneyCents < cost) {
      this.toast(this.L('Не хватает денег.', 'Not enough money.'));
      sfx.errorBuzz();
      return;
    }
    this.state.moneyCents -= cost;
    this.state.unlocked.push(id);
    if (id === 'store_2') this.state.storeTier = 2;
    if (id === 'store_3') this.state.storeTier = 3;
    if (id === 'store_2' || id === 'store_3') {
      this.world.buildEnvironment();
      this.world.syncAllFromState();
      const b = getStoreBounds(this.state.storeTier);
      this.world.playerPos.set(0, 1.65, b.halfZ + 2.2);
    }
    sfx.successChime();
    this.toast(this.L('Открыто!', 'Unlocked!'));
    this.renderPC();
    this.save(false);
  }

  setTheme(id) {
    this.state.themeId = id;
    this.world.buildEnvironment();
    this.world.syncAllFromState();
    sfx.pinKey();
    this.renderPC();
    this.save(false);
  }

  showAd(kind) {
    if ((this.state.dailyStats.adsWatched || 0) >= 4) {
      this.toast(this.L('Лимит рекламы на сегодня (4).', 'Daily ad limit reached (4).'));
      return;
    }
    this.adKind = kind;
    this.adLeft = 1.3;
    $('ad-title').textContent = this.L('Рекламный ролик спонсора', 'Sponsor video');
    $('ad-copy').textContent =
      kind === 'grant'
        ? this.L('Смотрите ролик — грант +$120 на закупку. Это не pay-to-win.', 'Watch the spot for a +$120 supply grant. Not pay-to-win.')
        : this.L('Эспрессо от спонсора: +30% скорости на 2 минуты.', 'Sponsor espresso: +30% speed for 2 minutes.');
    $('ad-bar').style.width = '0%';
    this.adEl.classList.add('active');
  }

  tickAd(dt) {
    if (!this.adEl.classList.contains('active')) return;
    this.adLeft -= dt;
    const p = Math.max(0, Math.min(1, 1 - this.adLeft / 1.3));
    $('ad-bar').style.width = `${p * 100}%`;
    if (this.adLeft > 0) return;
    this.adEl.classList.remove('active');
    this.state.dailyStats.adsWatched = (this.state.dailyStats.adsWatched || 0) + 1;
    if (this.adKind === 'grant') {
      this.state.moneyCents += 12000;
      this.state.dailyStats.grantsCents = (this.state.dailyStats.grantsCents || 0) + 12000;
      this.toast(this.L('Грант +$120 зачислен.', 'Sponsor grant +$120 credited.'));
    } else {
      this.speedBoostUntil = Date.now() + 120000;
      this.toast(this.L('Буст скорости 2 минуты.', 'Speed boost for 2 minutes.'));
    }
    sfx.successChime();
    this.save(false);
    if ($('pc-modal').classList.contains('active')) this.renderPC();
  }

  openSettings() {
    $('settings-modal').classList.add('active');
    this.renderSettings();
  }

  closeSettings() {
    $('settings-modal').classList.remove('active');
    this.save(false);
  }

  renderSettings() {
    const s = this.state.settings;
    const saved = this.state.lastSavedAt ? new Date(this.state.lastSavedAt).toLocaleString() : '—';
    $('settings-body').innerHTML = `
      <div class="form-row"><label>${this.t('langLabel')}</label>
        <div style="display:flex;gap:8px;">
          <button class="pill-btn ${this.state.lang === 'ru' ? 'success' : ''}" data-act="lang" data-lang="ru">Русский</button>
          <button class="pill-btn ${this.state.lang === 'en' ? 'success' : ''}" data-act="lang" data-lang="en">English</button>
        </div>
      </div>
      <div class="form-row"><label>${this.t('uiScaleLabel')}</label>
        <input type="range" min="0.85" max="1.35" step="0.05" data-k="uiScale" value="${s.uiScale || 1}">
      </div>
      <div class="form-row"><label>${this.t('camSensLabel')}</label>
        <input type="range" min="0.45" max="1.8" step="0.05" data-k="camSensitivity" value="${s.camSensitivity || 1}">
      </div>
      <div class="form-row"><label>${this.t('pinModeLabel')}</label>
        <input type="checkbox" data-k="requirePin" ${s.requirePin ? 'checked' : ''}>
      </div>
      <div class="form-row"><label>${this.t('expiryModeLabel')}</label>
        <input type="checkbox" data-k="enableExpiry" ${s.enableExpiry ? 'checked' : ''}>
      </div>
      <div class="form-row"><label>${this.L('Звук', 'Sound')}</label>
        <input type="checkbox" data-k="sound" ${s.sound !== false ? 'checked' : ''}>
      </div>
      <div class="form-row"><label>${this.t('cameraModeLabel')}</label>
        <div style="display:flex;gap:8px;">
          <button class="pill-btn ${s.cameraMode !== 'iso' ? 'success' : ''}" data-act="cam" data-mode="walk">${this.t('camThirdPerson')}</button>
          <button class="pill-btn ${s.cameraMode === 'iso' ? 'success' : ''}" data-act="cam" data-mode="iso">${this.t('camIso')}</button>
        </div>
      </div>
      <p class="mini-note">${this.L('Облачный слот привязан к этому браузеру (симуляция Cloud Save).', 'Cloud slot is bound to this browser (Cloud Save simulation).')} ${saved}</p>
      <div class="row-between" style="margin-top:12px;">
        <button class="pill-btn primary" data-act="save">${this.t('cloudSaveBtn')}</button>
        <button class="pill-btn danger" data-act="reset">${this.t('resetSaveBtn')}</button>
      </div>
      <p class="mini-note" style="margin-top:10px;">${this.L('Клавиши: WASD/стрелки, мышь — обзор, E — действие, F — касса, L — сетка, R — поворот, Esc — закрыть.', 'Keys: WASD/arrows, mouse look, E action, F cashier, L layout, R rotate, Esc close.')}</p>`;
  }

  onSettingsClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'lang') {
      this.state.lang = btn.dataset.lang;
      this.applyLanguage();
      this.save(false);
    } else if (btn.dataset.act === 'cam') {
      this.state.settings.cameraMode = btn.dataset.mode;
      this.renderSettings();
      this.save(false);
    } else if (btn.dataset.act === 'save') {
      const ok = this.save();
      this.toast(ok ? this.t('savedToast') : this.L('Не удалось сохранить', 'Save failed'));
    } else if (btn.dataset.act === 'reset') {
      const ok = window.confirm(this.L('Сбросить сохранение и начать заново?', 'Reset the save and start over?'));
      if (!ok) return;
      clearGameState();
      location.reload();
    }
  }

  onSettingsInput(e) {
    const k = e.target.dataset.k;
    if (!k) return;
    if (e.target.type === 'checkbox') this.state.settings[k] = e.target.checked;
    else this.state.settings[k] = parseFloat(e.target.value);
    if (k === 'uiScale') this.applyUiScale();
    if (k === 'sound') sfx.enabled = this.state.settings.sound !== false;
    this.save(true);
  }

  openTutorial() {
    this.tutStep = 0;
    $('tutorial-modal').classList.add('active');
    this.renderTutorial();
  }

  closeTutorial() {
    this.state.tutorialSeen = true;
    $('tutorial-modal').classList.remove('active');
    this.save(false);
  }

  renderTutorial() {
    const steps = (I18N[this.state.lang] || I18N.ru).tutSteps;
    const step = steps[this.tutStep] || steps[0];
    $('tutorial-body').innerHTML = `
      <div class="tut-card">
        <div class="mini-note">${this.tutStep + 1} / ${steps.length}</div>
        <h3>${step.title}</h3>
        <p>${step.body}</p>
      </div>
      <div class="row-between" style="margin-top:16px;">
        <button class="pill-btn" data-act="prev" ${this.tutStep === 0 ? 'disabled' : ''}>←</button>
        ${
          this.tutStep >= steps.length - 1
            ? `<button class="pill-btn success" data-act="done">${this.L('Начать смену', 'Start shift')}</button>`
            : `<button class="pill-btn primary" data-act="next">${this.L('Далее', 'Next')} →</button>`
        }
      </div>`;
  }

  onTutorialClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const steps = (I18N[this.state.lang] || I18N.ru).tutSteps;
    if (btn.dataset.act === 'prev') this.tutStep = Math.max(0, this.tutStep - 1);
    if (btn.dataset.act === 'next') this.tutStep = Math.min(steps.length - 1, this.tutStep + 1);
    if (btn.dataset.act === 'done') {
      this.closeTutorial();
      return;
    }
    this.renderTutorial();
  }

  endShift() {
    if (this.state.isNight) {
      this.nextDay();
      return;
    }
    this.state.timeMinutes = 21 * 60;
    this.state.isNight = true;
    this.state.storeOpen = false;
    this.world.updateOpenSign();
    this.showEod();
  }

  showEod() {
    if (this._eodRunning) return;
    this._eodRunning = true;
    this.cashier.close();
    if (this.world.layoutMode) this.setLayout(false);
    this.state.isNight = true;
    this.state.storeOpen = false;
    this.state.timeMinutes = Math.max(this.state.timeMinutes, 21 * 60);
    this.world.updateOpenSign();
    if (!this.state.dailyStats.eodDone) {
      this.applySpoilage();
      this.applyEndDeductions();
      this.state.dailyStats.eodDone = true;
      this.save(true);
    }
    this.renderEod();
    $('eod-modal').classList.add('active');
    this._eodRunning = false;
  }

  applySpoilage() {
    if (!this.state.settings.enableExpiry) return;
    const day = this.state.day;
    const dead = (expiryDay) => expiryDay && expiryDay <= day;
    for (const f of this.state.fixtures) {
      if (f.type === 'shelf' || f.type === 'fridge') {
        const slots = ensureFixtureSlots(f);
        f.slots = slots.filter((s) => {
          if ((s.qty || 0) > 0 && dead(s.expiryDay)) {
            this.state.dailyStats.expiredCount += s.qty;
            return false;
          }
          return true;
        });
        syncFixtureLegacy(f);
      }
      if (f.type === 'rack' && Array.isArray(f.boxes)) {
        f.boxes = f.boxes.filter((b) => {
          if (dead(b.expiryDay)) {
            this.state.dailyStats.expiredCount += b.qty;
            return false;
          }
          return true;
        });
      }
    }
    this.state.looseBoxes = this.state.looseBoxes.filter((b) => {
      if (dead(b.expiryDay)) {
        this.state.dailyStats.expiredCount += b.qty;
        return false;
      }
      return true;
    });
    if (this.state.carriedBox && dead(this.state.carriedBox.expiryDay)) {
      this.state.dailyStats.expiredCount += this.state.carriedBox.qty;
      this.state.carriedBox = null;
    }
    this.world.syncFixtures();
    this.world.syncBoxes();
  }

  applyEndDeductions() {
    let wagesDue = 0;
    for (const s of this.state.staff) wagesDue += Math.round(s.wage * 100);
    const wagesPaid = Math.min(wagesDue, Math.max(0, this.state.moneyCents));
    this.state.moneyCents -= wagesPaid;
    this.state.dailyStats.salariesCents = wagesPaid;
    if (wagesPaid < wagesDue) this.sim.adjustReputation(-4);

    let loanPaid = 0;
    for (const loan of this.state.loans) {
      const due = Math.min(loan.remainingCents, loan.dailyInstallmentCents);
      const actual = Math.min(due, Math.max(0, this.state.moneyCents));
      this.state.moneyCents -= actual;
      loan.remainingCents -= actual;
      loanPaid += actual;
      if (actual < due) this.sim.adjustReputation(-4);
    }
    this.state.loans = this.state.loans.filter((l) => l.remainingCents > 0);
    this.state.dailyStats.loanPaidCents = loanPaid;

    if (this.state.messes.length >= 4) this.sim.adjustReputation(-3);
    else if (this.state.messes.length === 0 && (this.state.dailyStats.servedCount || 0) >= 3) this.sim.adjustReputation(2);
  }

  renderEod() {
    const s = this.state.dailyStats;
    const revenue = s.revenueCents || 0;
    const stock = s.stockSpentCents || 0;
    const repairs = s.repairsCents || 0;
    const grants = s.grantsCents || 0;
    const salaries = s.salariesCents || 0;
    const loans = s.loanPaidCents || 0;
    const net = revenue + grants - stock - repairs - salaries - loans;
    const row = (label, value, color) =>
      `<div class="row-between" style="padding:6px 0;border-bottom:1px solid rgba(148,163,184,.15);"><span>${label}</span><strong style="color:${color || '#e2e8f0'}">${value}</strong></div>`;
    $('btn-eod-next').textContent = this.t('nextDayBtn');
    $('btn-close-eod').textContent = this.L('Закрыть', 'Close');
    $('eod-body').innerHTML = `
      <div class="mini-note">${this.t('day')} ${this.state.day} · ${this.L('касса', 'balance')} ${formatMoney(this.state.moneyCents)} · ★ ${Math.round(this.state.reputation)}</div>
      ${row(this.t('eodRevenue'), formatMoney(revenue), '#d7f08a')}
      ${row(this.t('adBonusTitle'), formatMoney(grants), '#e7c27a')}
      ${row(this.t('eodStockCost'), formatMoney(stock), '#e7c27a')}
      ${row(this.t('eodRepairBonus'), formatMoney(repairs), '#e7c27a')}
      ${row(this.t('eodSalaries'), formatMoney(salaries), '#ff8f7a')}
      ${row(this.t('eodLoanInterest'), formatMoney(loans), '#ff8f7a')}
      ${row(this.t('eodNetProfit'), formatMoney(net), net >= 0 ? '#d7f08a' : '#ff8f7a')}
      ${row(this.t('eodServed'), String(s.servedCount || 0))}
      ${row(this.t('eodLeftAngry'), String(s.angryLeftCount || 0))}
      ${row(this.t('eodExpired'), String(s.expiredCount || 0))}`;
  }

  closeEod() {
    $('eod-modal').classList.remove('active');
    this._eodRunning = false;
  }

  nextDay() {
    this.state.day += 1;
    this.state.timeMinutes = 8 * 60;
    this.state.isNight = false;
    this.state.storeOpen = false;
    this.state.dailyStats = EMPTY_DAILY();
    this.sim.customers = [];
    const keep = new Set(this.sim.staffAgents.map((s) => s.id));
    this.world.removeStaleNpcs(keep);
    if (Math.random() < 0.6) {
      const b = getStoreBounds(this.state.storeTier);
      this.state.messes.push({
        id: `m_day_${Date.now()}`,
        kind: Math.random() < 0.5 ? 'dirt' : 'trash',
        x: (Math.random() - 0.5) * b.halfX,
        z: (Math.random() - 0.5) * (b.halfZ * 0.8)
      });
    }
    this.world.updateOpenSign();
    this.world.syncMesses();
    $('eod-modal').classList.remove('active');
    this._eodRunning = false;
    sfx.successChime();
    this.toast(this.L(`День ${this.state.day}. Подготовьте зал и откройте магазин.`, `Day ${this.state.day}. Prep the floor and open the store.`));
    this.save(false);
  }

  netWorthCents() {
    let worth = this.state.moneyCents;
    for (const f of this.state.fixtures) {
      const cat = FIXTURE_CATALOG.find((c) => c.type === f.type);
      worth += Math.round((cat?.cost || 0) * 100 * 0.5);
      if (Array.isArray(f.slots)) {
        for (const s of f.slots) {
          const p = PRODUCTS.find((x) => x.id === s.productId);
          worth += Math.round((p?.unitCost || 0) * 100) * (s.qty || 0);
        }
      } else if (f.qty && f.productId) {
        const p = PRODUCTS.find((x) => x.id === f.productId);
        worth += Math.round((p?.unitCost || 0) * 100) * f.qty;
      }
      if (Array.isArray(f.boxes)) {
        for (const b of f.boxes) {
          const p = PRODUCTS.find((x) => x.id === b.productId);
          worth += Math.round((p?.unitCost || 0) * 100) * b.qty;
        }
      }
    }
    for (const loan of this.state.loans) worth -= loan.remainingCents;
    return worth;
  }
}

new Game();
