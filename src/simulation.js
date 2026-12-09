import { PRODUCTS } from './data.js';
import {
  computeDemandFactor,
  getStoreBounds,
  ensureFixtureSlots,
  fixtureTotalQty,
  fixtureSlotLimit,
  syncFixtureLegacy,
  FIXTURE_CAPACITY
} from './state.js';
import { sfx } from './audio.js';

const SHIRT_PALETTE = [0x3b82f6, 0xef4444, 0x8b5cf6, 0x10b981, 0xf59e0b, 0xec4899, 0x06b6d4];

export class SimulationManager {
  constructor(state, world, onEventCallback) {
    this.state = state;
    this.world = world;
    this.onEvent = onEventCallback; // (type, payload) => void

    this.customers = []; // active shopper agents
    this.staffAgents = []; // visual agents for hired staff
    this.spawnTimer = 2.0;
    this.nextNpcSeq = 1;
    this.playerOperatingRegisterId = null;
    this.pausePatience = false;
    this.freezeClock = false;

    this.syncStaffAgents();
  }

  L(ru, en) {
    return this.state.lang === 'en' ? en : ru;
  }

  countQueue() {
    return this.customers.filter(
      (c) => c.phase === 'queue' || c.phase === 'to_queue' || c.phase === 'checkout'
    ).length;
  }

  syncStaffAgents() {
    const bounds = getStoreBounds(this.state.storeTier);
    const existingByRole = new Map(this.staffAgents.map((a) => [a.role, a]));
    this.staffAgents = this.state.staff.map((s, idx) => {
      const prev = existingByRole.get(s.role);
      if (prev) {
        prev.staffData = s;
        return prev;
      }
      return {
        id: `staff_${s.role}`,
        role: s.role,
        staffData: s,
        x: bounds.halfX - 2.5 - idx * 0.9,
        z: -bounds.halfZ + 1.8,
        rotY: 0,
        timer: 0,
        statusBubble: ''
      };
    });
  }

  getWorkingRegisters() {
    return this.state.fixtures.filter((f) => f.type === 'register' && !f.broken);
  }

  getQueueForRegister(regId) {
    return this.customers
      .filter(
        (c) =>
          c.targetRegId === regId &&
          (c.phase === 'queue' || c.phase === 'checkout' || c.phase === 'to_queue')
      )
      .sort((a, b) => a.queueJoinedAt - b.queueJoinedAt);
  }

  getActiveCheckoutCustomer(regId) {
    const q = this.getQueueForRegister(regId);
    if (q.length === 0) return null;
    const head = q[0];
    if (head.phase === 'checkout') return head;
    return null;
  }

  spawnCustomer() {
    const bounds = getStoreBounds(this.state.storeTier);
    const maxNpcs = this.state.storeTier === 3 ? 12 : this.state.storeTier === 2 ? 9 : 7;
    if (this.customers.length >= maxNpcs) return;

    // Pick 1..4 desired products from unlocked catalog
    const availableProducts = PRODUCTS.filter((p) => this.state.unlocked.includes(p.license));
    const count = 1 + Math.floor(Math.random() * 4);
    const shoppingList = [];
    for (let i = 0; i < count; i++) {
      const pick = availableProducts[Math.floor(Math.random() * availableProducts.length)];
      if (pick) shoppingList.push(pick.id);
    }

    // Customer archetypes (Section 3.3: impatient, large bills, card user, exact coins)
    const roll = Math.random();
    let archetype = 'normal';
    let patience = 68;
    if (roll < 0.25) {
      archetype = 'hurried';
      patience = 42;
    } else if (roll < 0.55) {
      archetype = 'big_bills';
      patience = 75;
    } else if (roll < 0.8) {
      archetype = 'card_lover';
      patience = 70;
    } else {
      archetype = 'coins';
      patience = 80;
    }

    const id = `cust_${this.nextNpcSeq++}`;
    const namesRu = ['Иван', 'Мария', 'Олег', 'Анна', 'Сергей', 'Елена', 'Павел', 'Ольга', 'Дима', 'Катя'];
    const namesEn = ['Ivan', 'Maria', 'Oleg', 'Anna', 'Sergey', 'Elena', 'Pavel', 'Olga', 'Dima', 'Kate'];
    const ni = this.nextNpcSeq % namesRu.length;
    this.customers.push({
      id,
      nameRu: namesRu[ni],
      nameEn: namesEn[ni],
      x: (Math.random() - 0.5) * 8,
      z: bounds.halfZ + 6.2,
      rotY: Math.PI,
      shirtColor: SHIRT_PALETTE[this.nextNpcSeq % SHIRT_PALETTE.length],
      archetype,
      patienceMax: patience,
      patience,
      shoppingList,
      listIdx: 0,
      basket: [], // [{ productId, priceCents }]
      phase: 'entering', // entering -> browsing -> to_queue -> queue -> checkout -> leaving
      targetX: (Math.random() - 0.5) * 1.4,
      targetZ: bounds.halfZ - 0.8,
      waitTimer: 0,
      targetRegId: null,
      queueJoinedAt: 0,
      bubble: '',
      // Checkout payload initialized when reaching head of queue
      checkoutData: null
    });
  }

  prepareCheckoutPayload(cust) {
    if (cust.checkoutData) return cust.checkoutData;

    const beltItems = cust.basket.map((item, idx) => ({
      uid: `${cust.id}_item_${idx}`,
      productId: item.productId,
      priceCents: item.priceCents,
      onScanner: false,
      scanned: false
    }));

    const totalCents = beltItems.reduce((acc, it) => acc + it.priceCents, 0);

    // Choose payment method based on customer archetype
    let paymentMethod = Math.random() < 0.46 ? 'card' : 'cash';
    if (cust.archetype === 'card_lover') paymentMethod = 'card';
    if (cust.archetype === 'big_bills' || cust.archetype === 'coins') paymentMethod = 'cash';

    // Realistic cash tendered calculation (exact, rounded up $5/$10/$20/$50, or quirky coins)
    let tenderedCents = totalCents;
    if (paymentMethod === 'cash') {
      if (cust.archetype === 'big_bills') {
        const bigNotes = [2000, 5000, 10000];
        tenderedCents = bigNotes.find((n) => n > totalCents + 100) || Math.ceil((totalCents + 500) / 2000) * 2000;
      } else if (cust.archetype === 'coins' && Math.random() < 0.35) {
        tenderedCents = totalCents; // occasional exact change!
      } else {
        const steps = [100, 500, 1000, 2000, 5000];
        const candidates = steps
          .map((s) => Math.ceil(totalCents / s) * s)
          .filter((v) => v >= totalCents);
        // Prefer something that requires real coin + bill change!
        const nonExact = candidates.filter((v) => v > totalCents);
        tenderedCents = nonExact.length > 0
          ? nonExact[Math.min(nonExact.length - 1, Math.floor(Math.random() * Math.min(2, nonExact.length)))]
          : totalCents + 500;
      }
    }

    const pinCode = String(1000 + Math.floor(Math.random() * 9000));
    const willFreezeOnce = paymentMethod === 'card' && Math.random() < 0.22; // 22% rare POS freeze event (Section 3.3!)

    cust.checkoutData = {
      beltItems,
      totalCents,
      paymentMethod,
      tenderedCents,
      changeDueCents: Math.max(0, tenderedCents - totalCents),
      trayCentsList: [], // coins/bills dragged into tray
      drawerOpened: paymentMethod === 'cash',
      // Card state machine: 'idle' -> 'swipe' -> 'pin' -> 'processing' -> ('frozen') -> 'approved'
      cardStage: 'idle',
      pinCode,
      enteredPin: '',
      willFreezeOnce,
      hasFrozen: false,
      processingTimer: 0,
      paidComplete: false,
      aiScanTimer: 0
    };
    return cust.checkoutData;
  }

  moveTowards(agent, tx, tz, speed, dt) {
    const dx = tx - agent.x;
    const dz = tz - agent.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.14) {
      agent.x = tx;
      agent.z = tz;
      return true;
    }
    agent.rotY = Math.atan2(dx, dz);
    const step = Math.min(dist, speed * dt);
    agent.x += (dx / dist) * step;
    agent.z += (dz / dist) * step;
    return dist <= step + 0.05;
  }

  update(dt) {
    const bounds = getStoreBounds(this.state.storeTier);

    // 1. Advance Day/Night clock when store is open or daytime progressing (08:00 -> 21:00)
    if (this.state.storeOpen && !this.state.isNight && !this.freezeClock) {
      // ~1 game minute every 0.75 real seconds => ~9.5 min full shift (fits 5-15m mobile session!)
      this.state.timeMinutes += dt * 1.35;
      if (this.state.timeMinutes >= 21 * 60) {
        this.state.timeMinutes = 21 * 60;
        this.state.isNight = true;
        this.state.storeOpen = false;
        this.world.updateOpenSign();
        this.onEvent('night_reached');
      }
    }

    // 2. Spawn customers if store is open and before 20:50
    if (this.state.storeOpen && !this.state.isNight && this.state.timeMinutes < 20 * 60 + 50) {
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0) {
        const tierMult = this.state.storeTier === 3 ? 2.0 : this.state.storeTier === 2 ? 1.4 : 1.0;
        const repFactor = 0.65 + (this.state.reputation / 100) * 0.85;
        const messPenalty = Math.max(0.45, 1 - this.state.messes.length * 0.08);
        const interval = Math.max(2.6, 8.5 / (tierMult * repFactor * messPenalty));
        this.spawnTimer = interval;
        this.spawnCustomer();
      }
    }

    // Occasional messy floor event from foot traffic
    if (this.state.storeOpen && this.customers.length > 2 && Math.random() < dt * 0.022) {
      const binsCount = this.state.fixtures.filter((f) => f.type === 'trashbin').length;
      if (this.state.messes.length < 6 && Math.random() > binsCount * 0.25) {
        this.state.messes.push({
          id: `m_dyn_${Date.now()}_${Math.floor(Math.random() * 999)}`,
          kind: Math.random() < 0.5 ? 'dirt' : 'trash',
          x: (Math.random() - 0.5) * (bounds.halfX * 1.4),
          z: (Math.random() - 0.5) * (bounds.halfZ * 1.4)
        });
        this.world.syncMesses();
      }
    }

    // 3. Update Customer AI
    const patienceScale = this.pausePatience ? 0.18 : 1;

    for (let i = this.customers.length - 1; i >= 0; i--) {
      const c = this.customers[i];

      if ((!this.state.storeOpen || this.state.isNight) && c.phase !== 'leaving' && c.phase !== 'checkout') {
        c.phase = 'leaving';
        c.bubble = this.L('🚪 Закрыто', '🚪 Closed');
        c.targetRegId = null;
        c.targetX = (Math.random() - 0.5) * 6;
        c.targetZ = bounds.halfZ + 7.2;
      }

      if (c.phase === 'entering') {
        if (this.moveTowards(c, c.targetX, c.targetZ, 2.7, dt)) {
          // React to dirty store on entry
          if (this.state.messes.length >= 4 && Math.random() < 0.35) {
            c.bubble = this.L('🤢 Грязно!', '🤢 Dirty!');
            this.adjustReputation(-1);
          }
          c.phase = 'browsing';
          this.pickNextBrowseTarget(c);
        }
      } else if (c.phase === 'browsing') {
        if (this.moveTowards(c, c.targetX, c.targetZ, 2.35, dt)) {
          c.waitTimer -= dt;
          if (c.waitTimer <= 0) {
            this.resolveShelfPick(c);
          }
        }
      } else if (c.phase === 'to_queue' || c.phase === 'queue') {
        const reg = this.state.fixtures.find((f) => f.id === c.targetRegId && !f.broken);
        if (!reg) {
          // No working register! Customer leaves angry
          c.bubble = this.L('😡 Нет кассы!', '😡 No register!');
          this.adjustReputation(-2);
          this.state.dailyStats.angryLeftCount++;
          this.onEvent('customer_left', { reason: 'no_register' });
          c.phase = 'leaving';
          c.targetX = 0;
          c.targetZ = bounds.halfZ + 6.5;
          continue;
        }

        const queue = this.getQueueForRegister(reg.id);
        const qIndex = Math.max(0, queue.indexOf(c));
        const slotX = reg.gx - 0.3;
        const slotZ = reg.gz - 1.15 - qIndex * 1.05;

        const arrived = this.moveTowards(c, slotX, slotZ, 2.5, dt);
        if (arrived && qIndex === 0) {
          c.phase = 'checkout';
          c.rotY = 0;
          const cd = this.prepareCheckoutPayload(c);
          c.bubble = cd.paymentMethod === 'cash' ? this.L('💵 Наличные', '💵 Cash') : this.L('💳 Карта', '💳 Card');
          this.onEvent('customer_at_register', { regId: reg.id, customer: c });
        } else {
          c.phase = 'queue';
          // Waiting in queue drains patience
          c.patience -= dt * (c.archetype === 'hurried' ? 1.5 : 0.85) * patienceScale;
          if (c.patience < 18) c.bubble = this.L('⏳ Долго...', '⏳ Too long...');
          if (c.patience <= 0) {
            c.bubble = this.L('🤬 Ухожу!', '🤬 Leaving!');
            this.adjustReputation(-3);
            this.state.dailyStats.angryLeftCount++;
            this.onEvent('customer_left', { reason: 'queue' });
            sfx.errorBuzz();
            c.targetRegId = null;
            c.phase = 'leaving';
            c.targetX = 0;
            c.targetZ = bounds.halfZ + 7.2;
          }
        }
      } else if (c.phase === 'checkout') {
        // Customer at head of register — POS processing timer if active
        const cd = c.checkoutData;
        if (cd && cd.cardStage === 'processing') {
          cd.processingTimer -= dt;
          if (cd.processingTimer <= 0) {
            if (cd.willFreezeOnce && !cd.hasFrozen) {
              cd.hasFrozen = true;
              cd.cardStage = 'frozen';
              sfx.errorBuzz();
              this.onEvent('register_updated');
            } else {
              cd.cardStage = 'approved';
              cd.paidComplete = true;
              sfx.successChime();
              this.onEvent('register_updated');
            }
          }
        }

        // Patience drains much slower once actively at counter, unless ignored completely
        if (this.playerOperatingRegisterId !== c.targetRegId) {
          c.patience -= dt * 0.45 * patienceScale;
          if (c.patience <= 0) {
            c.bubble = this.L('😡 Никого на кассе!', '😡 Nobody at the till!');
            this.adjustReputation(-3);
            this.state.dailyStats.angryLeftCount++;
            this.onEvent('customer_left', { reason: 'unattended' });
            c.targetRegId = null;
            c.phase = 'leaving';
            c.targetX = 0;
            c.targetZ = bounds.halfZ + 7.2;
            this.onEvent('register_updated');
          }
        }
      } else if (c.phase === 'leaving') {
        // First exit doorway if inside store
        if (c.z < bounds.halfZ + 0.4 && Math.abs(c.x) > 1.2) {
          this.moveTowards(c, 0, bounds.halfZ - 0.3, 2.8, dt);
        } else if (this.moveTowards(c, c.targetX, c.targetZ, 2.9, dt)) {
          this.customers.splice(i, 1);
          continue;
        }
      }
    }

    // 4. Update Hired Staff AI (Cashier, Merchandiser, Janitor, Security)
    this.updateStaffAI(dt, bounds);

    // 5. Sync 3D NPC visuals
    const activeIds = new Set();
    for (const c of this.customers) {
      activeIds.add(c.id);
      this.world.upsertNpcVisual(c.id, c.x, c.z, c.rotY, c.shirtColor, c.bubble, false);
    }
    for (const sa of this.staffAgents) {
      activeIds.add(sa.id);
      const roleColors = {
        cashier: 0x16a34a,
        merchandiser: 0xea580c,
        janitor: 0x0284c7,
        security: 0x1e1b4b
      };
      this.world.upsertNpcVisual(
        sa.id,
        sa.x,
        sa.z,
        sa.rotY,
        roleColors[sa.role] || 0x16a34a,
        sa.statusBubble,
        true
      );
    }
    this.world.removeStaleNpcs(activeIds);
  }

  pickNextBrowseTarget(c) {
    const bounds = getStoreBounds(this.state.storeTier);
    if (c.listIdx >= c.shoppingList.length) {
      // Done shopping! Head to checkout if basket non-empty, else leave disappointed
      if (c.basket.length === 0) {
        c.bubble = this.L('😕 Пустые полки', '😕 Empty shelves');
        this.adjustReputation(-1);
        this.state.dailyStats.angryLeftCount++;
        c.phase = 'leaving';
        c.targetX = (Math.random() - 0.5) * 8;
        c.targetZ = bounds.halfZ + 7.2;
      } else {
        // Pick shortest queue among working registers
        const regs = this.getWorkingRegisters();
        if (regs.length === 0) {
          c.bubble = this.L('😡 Касса сломана!', '😡 Register broken!');
          this.adjustReputation(-2);
          this.state.dailyStats.angryLeftCount++;
          c.phase = 'leaving';
          c.targetX = 0;
          c.targetZ = bounds.halfZ + 7.2;
        } else {
          regs.sort(
            (a, b) => this.getQueueForRegister(a.id).length - this.getQueueForRegister(b.id).length
          );
          c.targetRegId = regs[0].id;
          c.queueJoinedAt = performance.now();
          c.phase = 'to_queue';
          c.bubble = this.L('🛒 На кассу', '🛒 To checkout');
        }
      }
      return;
    }

    const prodId = c.shoppingList[c.listIdx];
    const matchingFixture = this.state.fixtures.find(
      (f) =>
        !f.broken &&
        (f.type === 'shelf' || f.type === 'fridge') &&
        ensureFixtureSlots(f).some((s) => s.productId === prodId && s.qty > 0)
    );

    if (matchingFixture) {
      c.targetFixtureId = matchingFixture.id;
      c.targetX = matchingFixture.gx + (Math.random() - 0.5) * 0.6;
      c.targetZ = matchingFixture.gz + 1.05;
      c.waitTimer = 1.1;
    } else {
      // Walk to a random shelf to look for it, then realize out of stock
      const anyShelf = this.state.fixtures.find((f) => f.type === 'shelf' || f.type === 'fridge');
      c.targetFixtureId = null;
      c.targetX = anyShelf ? anyShelf.gx : 0;
      c.targetZ = anyShelf ? anyShelf.gz + 1.05 : 0;
      c.waitTimer = 0.8;
    }
  }

  resolveShelfPick(c) {
    const prodId = c.shoppingList[c.listIdx];
    const prod = PRODUCTS.find((p) => p.id === prodId);
    c.listIdx++;

    const fix = this.state.fixtures.find((f) => f.id === c.targetFixtureId && !f.broken);
    const slot = fix ? ensureFixtureSlots(fix).find((s) => s.productId === prodId && s.qty > 0) : null;
    if (!fix || !slot || !prod) {
      c.bubble = `❓ Нет ${prod?.icon || ''}`;
      this.pickNextBrowseTarget(c);
      return;
    }

    // Check expiration if enabled
    if (this.state.settings.enableExpiry && slot.expiryDay && slot.expiryDay < this.state.day) {
      c.bubble = this.L('🤢 Просрочка!', '🤢 Expired!');
      this.adjustReputation(-3);
      this.pickNextBrowseTarget(c);
      return;
    }

    // Dynamic price demand check (Section 2.3)
    const yourPrice = this.state.prices[prodId] ?? prod.marketPrice;
    const { factor, status } = computeDemandFactor(prod, yourPrice);
    const buyProb = Math.min(1.0, factor * 0.92);

    if (Math.random() <= buyProb) {
      const takeQty = status === 'high' && slot.qty >= 2 && Math.random() < 0.4 ? 2 : 1;
      for (let k = 0; k < takeQty; k++) {
        slot.qty--;
        c.basket.push({
          productId: prodId,
          priceCents: Math.round(yourPrice * 100)
        });
      }
      if (slot.qty <= 0) {
        fix.slots = fix.slots.filter((s) => s !== slot);
      }
      syncFixtureLegacy(fix);
      c.bubble = `${prod.icon} +${takeQty}`;
      if (status === 'high') this.adjustReputation(0.4);
      this.world.syncFixtures();
    } else {
      c.bubble = this.L('Кража!', 'Theft!');
      if (status === 'none') this.adjustReputation(-1);
    }

    // Rare shoplifter check — prevented if Security Guard is hired!
    if (c.basket.length > 0 && Math.random() < 0.045) {
      const guard = this.state.staff.find((s) => s.role === 'security');
      if (guard) {
        this.state.dailyStats.shopliftStopped++;
        c.bubble = this.L('🛡️ Пойман!', '🛡️ Caught!');
      } else {
        const stolen = c.basket.pop();
        this.adjustReputation(-2);
        c.bubble = this.L('🏃 Кража!', '🏃 Theft!');
        this.onEvent('shoplift', { productId: stolen?.productId });
      }
    }

    this.pickNextBrowseTarget(c);
  }

  updateStaffAI(dt, bounds) {
    this.syncStaffAgents();

    for (const sa of this.staffAgents) {
      const st = sa.staffData;
      if (!st || st.autoEnabled === false) {
        sa.statusBubble = this.L('⏸️ Пауза', '⏸️ Paused');
        continue;
      }
      const speedMult = 1 + (st.level - 1) * 0.28;

      if (sa.role === 'cashier') {
        // Operate a working register NOT currently operated by the player
        const freeReg = this.getWorkingRegisters().find((r) => r.id !== this.playerOperatingRegisterId);
        if (freeReg) {
          this.moveTowards(sa, freeReg.gx + 0.5, freeReg.gz + 0.85, 2.6 * speedMult, dt);
          sa.rotY = Math.PI;
          const cust = this.getActiveCheckoutCustomer(freeReg.id);
          if (cust && cust.checkoutData) {
            sa.statusBubble = this.L('📠 Пробивает...', '📠 Scanning...');
            sa.timer += dt * speedMult;
            if (sa.timer >= 2.2) {
              sa.timer = 0;
              const unscanned = cust.checkoutData.beltItems.find((it) => !it.scanned);
              if (unscanned) {
                unscanned.scanned = true;
                sfx.beepScanner();
              } else {
                this.completeCustomerSale(cust, true);
              }
            }
          } else {
            sa.statusBubble = this.L('🧑‍💼 Кассир готов', '🧑‍💼 Ready');
          }
        }
      } else if (sa.role === 'janitor') {
        const mess = this.state.messes.find((m) => m.kind === 'trash' || m.kind === 'dirt' || m.kind === 'cart');
        if (mess) {
          sa.statusBubble = this.L('🧹 Уборка...', '🧹 Cleaning...');
          if (this.moveTowards(sa, mess.x, mess.z, 2.7 * speedMult, dt)) {
            sa.timer += dt * speedMult;
            if (sa.timer >= 1.6) {
              sa.timer = 0;
              this.state.messes = this.state.messes.filter((m) => m.id !== mess.id);
              this.state.lifetime.cleanedTotal++;
              this.adjustReputation(1);
              this.world.syncMesses();
              sfx.cleanPop();
            }
          }
        } else {
          sa.statusBubble = this.L('✨ Чисто', '✨ Clean');
          this.moveTowards(sa, -bounds.halfX + 1.6, -bounds.halfZ + 1.8, 2.0, dt);
        }
      } else if (sa.role === 'merchandiser') {
        // Find loose box or rack box that can restock a shelf/fridge
        const boxSource = this.findRestockCandidate();
        if (boxSource) {
          sa.statusBubble = this.L('📦 Выкладка...', '📦 Stocking...');
          if (this.moveTowards(sa, boxSource.targetShelf.gx, boxSource.targetShelf.gz + 0.95, 2.8 * speedMult, dt)) {
            sa.timer += dt * speedMult;
            if (sa.timer >= 1.8) {
              sa.timer = 0;
              this.performStaffRestock(boxSource);
            }
          }
        } else {
          sa.statusBubble = this.L('📦 Склад ОК', '📦 Stock OK');
          this.moveTowards(sa, bounds.halfX - 2.6, -bounds.halfZ + 2.0, 2.0, dt);
        }
      } else if (sa.role === 'security') {
        // Patrol entrance
        const patrolX = Math.sin(performance.now() * 0.0008) * 2.2;
        this.moveTowards(sa, patrolX, bounds.halfZ - 1.0, 1.8 * speedMult, dt);
        sa.statusBubble = this.L('🛡️ Охрана', '🛡️ Security');
      }
    }
  }

  shelfAccepts(f, prod) {
    if (!f || f.broken || f.type !== prod.storage) return false;
    const slots = ensureFixtureSlots(f);
    if (fixtureTotalQty(f) >= FIXTURE_CAPACITY) return false;
    if (slots.some((s) => s.productId === prod.id)) return true;
    return slots.length < fixtureSlotLimit(f);
  }

  findRestockCandidate() {
    for (const lb of this.state.looseBoxes) {
      if (lb.qty <= 0) continue;
      const prod = PRODUCTS.find((p) => p.id === lb.productId);
      if (!prod) continue;
      const shelf = this.state.fixtures.find((f) => this.shelfAccepts(f, prod));
      if (shelf) return { box: lb, fromRack: null, targetShelf: shelf };
    }
    for (const rack of this.state.fixtures.filter((f) => f.type === 'rack' && Array.isArray(f.boxes))) {
      for (const rb of rack.boxes) {
        const prod = PRODUCTS.find((p) => p.id === rb.productId);
        if (!prod) continue;
        const shelf = this.state.fixtures.find((f) => this.shelfAccepts(f, prod));
        if (shelf) return { box: rb, fromRack: rack, targetShelf: shelf };
      }
    }
    return null;
  }

  performStaffRestock({ box, fromRack, targetShelf }) {
    const slots = ensureFixtureSlots(targetShelf);
    let slot = slots.find((s) => s.productId === box.productId);
    if (!slot) {
      if (slots.length >= fixtureSlotLimit(targetShelf)) return;
      slot = { productId: box.productId, qty: 0, expiryDay: box.expiryDay };
      slots.push(slot);
    }
    const space = Math.max(0, FIXTURE_CAPACITY - fixtureTotalQty(targetShelf));
    const moved = Math.min(space, box.qty);
    if (moved <= 0) return;
    slot.qty += moved;
    slot.expiryDay = box.expiryDay;
    syncFixtureLegacy(targetShelf);
    box.qty -= moved;

    if (box.qty <= 0) {
      if (fromRack) {
        fromRack.boxes = fromRack.boxes.filter((b) => b !== box);
      } else {
        this.state.looseBoxes = this.state.looseBoxes.filter((b) => b !== box);
      }
    }
    this.state.restoration.stockedOnce = true;
    this.world.syncFixtures();
    this.world.syncBoxes();
  }

  completeCustomerSale(cust, byStaff = false) {
    if (!cust || !cust.checkoutData || cust.phase === 'leaving') return;
    const bounds = getStoreBounds(this.state.storeTier);
    const total = cust.checkoutData.totalCents;

    this.state.moneyCents += total;
    this.state.dailyStats.revenueCents += total;
    this.state.dailyStats.servedCount += 1;
    this.state.lifetime.totalServed += 1;
    this.state.lifetime.totalRevenueCents += total;
    this.state.restoration.servedFirst = true;

    this.adjustReputation(byStaff ? 1 : 2);
    cust.bubble = this.L('😊 Спасибо!', '😊 Thanks!');
    cust.targetRegId = null;
    cust.phase = 'leaving';
    cust.targetX = (Math.random() - 0.5) * 8;
    cust.targetZ = bounds.halfZ + 7.5;

    sfx.successChime();
    this.onEvent('sale_completed', { totalCents: total, byStaff });
  }

  adjustReputation(delta) {
    this.state.reputation = Math.max(0, Math.min(100, Math.round((this.state.reputation + delta) * 10) / 10));
  }
}
