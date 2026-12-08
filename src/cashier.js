import { DENOMINATIONS, PRODUCTS, I18N } from './data.js';
import { formatMoney } from './state.js';
import { sfx } from './audio.js';

const $ = (id) => document.getElementById(id);

export class CashierController {
  constructor(host) {
    this.host = host;
    this.state = host.state;
    this.sim = host.sim;
    this.isOpen = false;
    this.registerId = null;
    this.holdingScan = false;
    this.pointerHoldingScan = false;
    this.extraHold = false;
    this.scanProgress = 0;
    this.holdPointer = null;
    this.drag = null;
    this.swiping = null;
    this.customerSig = '';
    this.beltSig = '';
    this.traySig = '';
    this.frozeToast = false;
    this.bind();
  }

  t(key) {
    const pack = I18N[this.state.lang] || I18N.ru;
    return pack[key] || I18N.ru[key] || key;
  }

  L(ru, en) {
    return this.host.L(ru, en);
  }

  bind() {
    $('conveyor-belt').addEventListener('pointerdown', (e) => this.onBeltDown(e));
    $('payment-area').addEventListener('pointerdown', (e) => this.onPayDown(e));
    $('payment-area').addEventListener('click', (e) => this.onPayClick(e));
    $('scanner-pad').addEventListener('pointerdown', (e) => {
      if (!this.isOpen) return;
      e.preventDefault();
      this.holdingScan = true;
      this.pointerHoldingScan = true;
      this.holdPointer = e.pointerId;
    });
    window.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    window.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    $('btn-cashier-receipt').addEventListener('click', () => this.onPrint());
    $('btn-cashier-reset').addEventListener('click', () => this.onReset());
    $('btn-cashier-next').addEventListener('click', () => this.onNext());
    $('btn-cashier-leave').addEventListener('click', () => this.close());
    window.addEventListener('keydown', (e) => this.onKey(e));
  }

  open(registerId) {
    this.registerId = registerId;
    this.isOpen = true;
    this.sim.playerOperatingRegisterId = registerId;
    this.customerSig = '';
    this.scanProgress = 0;
    $('cashier-overlay').classList.add('active');
    $('lbl-cashier-title').textContent = `📠 ${this.t('cashierTitle')}`;
    sfx.drawerOpen();
    this.forceRender();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.sim.playerOperatingRegisterId = null;
    this.holdingScan = false;
    this.pointerHoldingScan = false;
    this.extraHold = false;
    this.drag = null;
    $('drag-ghost').style.display = 'none';
    $('cashier-overlay').classList.remove('active');
    this.host.refreshHud();
  }

  forceRender() {
    this.customerSig = '';
    this.beltSig = '';
    this.traySig = '';
    this.render();
  }

  getCustomer() {
    if (!this.registerId) return null;
    const cust = this.sim.getActiveCheckoutCustomer(this.registerId);
    if (cust && !cust.checkoutData) this.sim.prepareCheckoutPayload(cust);
    return cust;
  }

  allScanned(cd) {
    return !!cd && cd.beltItems.length > 0 && cd.beltItems.every((it) => it.scanned);
  }

  traySum(cd) {
    return (cd?.trayCentsList || []).reduce((a, c) => a + c, 0);
  }

  render() {
    if (!this.isOpen) return;
    const cust = this.getCustomer();
    const sig = cust ? cust.id : 'none';
    if (sig !== this.customerSig) {
      this.customerSig = sig;
      this.beltSig = '';
      this.traySig = '';
      this.frozeToast = false;
      this.mountPayment(cust);
    }
    this.patch(cust);
  }

  mountPayment(cust) {
    const area = $('payment-area');
    if (!cust) {
      area.innerHTML = `<div class="mini-note" style="padding:12px;font-size:14px;line-height:1.45;">${this.t('noCustomerMsg')}</div>`;
      $('conveyor-belt').innerHTML = '';
      return;
    }
    const cd = cust.checkoutData;
    if (cd.paymentMethod === 'cash') {
      area.innerHTML = `
        <div id="tender-banner" style="font-weight:800;font-size:14px;color:#fbbf24;"></div>
        <div class="denom-grid" id="denom-grid">
          ${DENOMINATIONS.map(
            (d) =>
              `<button class="denom-chip ${d.type === 'coin' ? 'coin' : ''}" data-cents="${d.cents}" data-label="${d.label}" data-color="${d.color}" style="background:${d.color}">${d.label}</button>`
          ).join('')}
        </div>
        <div id="change-tray">
          <div class="mini-note" id="tray-hint">${this.t('trayDropHint')}</div>
          <div id="tray-tokens"></div>
          <div id="tray-sum" style="font-weight:900;"></div>
        </div>`;
    } else {
      const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', 'OK'];
      area.innerHTML = `
        <div id="pos-terminal">
          <div style="font-weight:800;font-size:13px;">${this.t('terminalTitle')}</div>
          <div id="pos-screen"><span id="pos-screen-text"></span></div>
          <div id="card-swipe-track"><div id="swipe-card-handle">CARD</div></div>
          <div class="mini-note" id="pos-pin-hint"></div>
          <div class="pin-keypad" id="pin-keypad">
            ${keys.map((k) => `<button class="pin-btn" data-pin="${k}">${k}</button>`).join('')}
          </div>
        </div>`;
    }
  }

  renderBelt(cd) {
    const belt = $('conveyor-belt');
    const items = cd.beltItems.filter((it) => !it.scanned);
    if (!items.length) {
      belt.innerHTML = `<div class="mini-note" style="color:#86efac;font-weight:800;padding:8px;">${this.L('Лента пуста — все товары отсканированы', 'Belt clear — all items scanned')}</div>`;
      return;
    }
    belt.innerHTML = items
      .map((it) => {
        const p = PRODUCTS.find((x) => x.id === it.productId);
        const name = (p?.name[this.state.lang] || it.productId).replace(/"/g, '');
        return `<button class="belt-item ${it.onScanner ? 'on-scanner' : ''}" data-uid="${it.uid}" data-label="${p?.icon || '📦'} ${name}">
          <span class="ico">${p?.icon || '📦'}</span>
          <span>${name}</span>
        </button>`;
      })
      .join('');
  }

  renderTray(cd) {
    const box = $('tray-tokens');
    if (!box) return;
    box.innerHTML = cd.trayCentsList
      .map((cents, idx) => {
        const d = DENOMINATIONS.find((x) => x.cents === cents);
        return `<button class="tray-token" data-idx="${idx}">${d?.label || cents} ✕</button>`;
      })
      .join('');
  }

  patch(cust) {
    const q = this.sim.getQueueForRegister(this.registerId);
    $('cashier-queue-info').textContent = `${this.t('queue')}: ${q.length}`;
    $('cashier-money-info').textContent = formatMoney(this.state.moneyCents);
    $('payment-method-banner').textContent = cust
      ? cust.checkoutData.paymentMethod === 'cash'
        ? this.t('paymentCash')
        : this.t('paymentCard')
      : this.L('Способ оплаты', 'Payment method');

    if (!cust) {
      const walking = q.length > 0;
      $('cashier-customer-badge').textContent = walking
        ? this.L('Покупатель подходит к кассе...', 'Customer is walking up...')
        : this.L('Ожидание покупателя...', 'Waiting for a customer...');
      $('scanner-current-item').textContent = this.t('noCustomerMsg');
      $('receipt-lines').innerHTML = `<div style="color:#64748b;">${this.t('receiptEmpty')}</div>`;
      $('rcpt-total').textContent = formatMoney(0);
      $('rcpt-paid').textContent = formatMoney(0);
      $('rcpt-change-due').textContent = formatMoney(0);
      $('rcpt-change-given').textContent = formatMoney(0);
      return;
    }

    const cd = cust.checkoutData;
    const name = this.state.lang === 'en' ? cust.nameEn : cust.nameRu;
    const archMap = {
      hurried: this.L('торопится', 'in a hurry'),
      big_bills: this.L('крупные купюры', 'big bills'),
      card_lover: this.L('любит карту', 'card user'),
      coins: this.L('мелочь', 'exact coins'),
      normal: this.L('обычный', 'regular')
    };
    $('cashier-customer-badge').textContent = `${name} · ${archMap[cust.archetype] || ''} · ${Math.max(0, Math.ceil(cust.patience))}s`;

    const bsig = cd.beltItems.map((it) => `${it.uid}:${it.scanned ? 1 : 0}:${it.onScanner ? 1 : 0}`).join('|');
    if (bsig !== this.beltSig) {
      this.beltSig = bsig;
      this.renderBelt(cd);
    }
    const tsig = cd.trayCentsList.join(',');
    if (tsig !== this.traySig) {
      this.traySig = tsig;
      this.renderTray(cd);
    }

    const scanned = cd.beltItems.filter((it) => it.scanned).length;
    $('receipt-lines').innerHTML =
      cd.beltItems
        .map((it) => {
          const p = PRODUCTS.find((x) => x.id === it.productId);
          const name = p?.name[this.state.lang] || it.productId;
          if (!it.scanned) {
            return `<div class="rcpt-row" style="color:#94a3b8"><span>···· ${p?.icon || ''} ${name}</span><span></span></div>`;
          }
          return `<div class="rcpt-row"><span>${p?.icon || ''} ${name}</span><span>${formatMoney(it.priceCents)}</span></div>`;
        })
        .join('') || `<div>${this.t('receiptEmpty')}</div>`;

    const ready = this.allScanned(cd);
    $('rcpt-total').textContent = formatMoney(cd.totalCents);
    const tendered = cd.paymentMethod === 'cash' ? cd.tenderedCents : ready && (cd.cardStage === 'approved' || cd.paidComplete) ? cd.totalCents : 0;
    $('rcpt-paid').textContent = formatMoney(tendered);
    const due = cd.paymentMethod === 'cash' ? cd.changeDueCents : 0;
    const given = this.traySum(cd);
    $('rcpt-change-due').textContent = formatMoney(due);
    $('rcpt-change-given').textContent = formatMoney(cd.paymentMethod === 'cash' ? given : 0);

    const onScan = cd.beltItems.find((it) => it.onScanner && !it.scanned);
    const prod = onScan ? PRODUCTS.find((p) => p.id === onScan.productId) : null;
    $('scanner-current-item').textContent = onScan
      ? `${this.t('scanning')} ${prod?.icon || ''} ${prod?.name[this.state.lang] || ''}`
      : ready
        ? this.L('Сканирование завершено', 'Scanning complete')
        : this.L('Положите товар с ленты на сканер', 'Move a belt item onto the scanner');
    $('scanner-pad').classList.toggle('ready', !!onScan);
    $('scanner-progress').style.width = `${Math.min(100, this.scanProgress * 100)}%`;

    if (cd.paymentMethod === 'cash') {
      const banner = $('tender-banner');
      if (banner) {
        banner.textContent = this.L(
          `Покупатель дал ${formatMoney(cd.tenderedCents)}. Сдача: ${formatMoney(due)}`,
          `Customer tendered ${formatMoney(cd.tenderedCents)}. Change due: ${formatMoney(due)}`
        );
      }
      const grid = $('denom-grid');
      if (grid) {
        grid.style.opacity = ready ? '1' : '0.4';
        grid.style.pointerEvents = ready ? 'auto' : 'none';
      }
      const tray = $('change-tray');
      if (tray) {
        tray.classList.toggle('exact-match', ready && given === due);
        tray.style.borderColor = given > due ? '#ef4444' : '';
      }
      const sum = $('tray-sum');
      if (sum) {
        const diff = given - due;
        sum.style.color = diff === 0 ? '#4ade80' : diff > 0 ? '#f87171' : '#fbbf24';
        sum.textContent =
          diff === 0
            ? this.L('Точная сдача', 'Exact change')
            : diff > 0
              ? this.L(`Лишних ${formatMoney(diff)}`, `Over by ${formatMoney(diff)}`)
              : this.L(`Ещё ${formatMoney(-diff)}`, `Need ${formatMoney(-diff)} more`);
      }
    } else {
      this.patchTerminal(cd, ready);
    }
  }

  patchTerminal(cd, ready) {
    const screen = $('pos-screen');
    const text = $('pos-screen-text');
    const keypad = $('pin-keypad');
    const hint = $('pos-pin-hint');
    const track = $('card-swipe-track');
    if (!screen || !text) return;
    screen.classList.toggle('frozen', cd.cardStage === 'frozen');
    if (!ready && cd.cardStage === 'idle') {
      text.textContent = this.t('scanAllFirstMsg');
    } else if (cd.cardStage === 'idle') {
      text.textContent = this.t('terminalTapStart');
    } else if (cd.cardStage === 'swipe') {
      text.textContent = this.t('terminalSwipeCard');
    } else if (cd.cardStage === 'pin') {
      text.textContent = `${this.t('terminalEnterPin')} ${cd.enteredPin.padEnd(4, '·')}`;
    } else if (cd.cardStage === 'processing') {
      text.textContent = `${this.t('terminalProcessing')} ${Math.max(0, cd.processingTimer).toFixed(1)}s`;
    } else if (cd.cardStage === 'frozen') {
      text.textContent = this.t('terminalFrozen');
      if (!this.frozeToast) {
        this.frozeToast = true;
        this.host.toast(this.t('terminalFrozen'));
        sfx.errorBuzz();
      }
    } else if (cd.cardStage === 'approved') {
      text.textContent = this.t('terminalApproved');
    }
    if (keypad) keypad.style.display = cd.cardStage === 'pin' ? 'grid' : 'none';
    if (hint) {
      hint.textContent =
        cd.cardStage === 'pin'
          ? this.L(`Клиент называет PIN: ${cd.pinCode}`, `Customer says PIN: ${cd.pinCode}`)
          : ready
            ? this.L('Сумма к оплате ', 'Amount due ') + formatMoney(cd.totalCents)
            : '';
    }
    if (track) track.style.opacity = cd.cardStage === 'swipe' ? '1' : '0.4';
    if (cd.cardStage !== 'frozen') this.frozeToast = false;
  }

  update(dt) {
    if (!this.isOpen) return;
    const cust = this.getCustomer();
    const cd = cust?.checkoutData;
    const holding = this.holdingScan || this.extraHold;
    const item = cd?.beltItems.find((it) => it.onScanner && !it.scanned);
    if (holding && item) {
      this.scanProgress += dt / 0.85;
      if (this.scanProgress >= 1) {
        item.scanned = true;
        item.onScanner = false;
        this.scanProgress = 0;
        this.holdingScan = false;
        sfx.beepScanner();
        this.beltSig = '';
        if (this.allScanned(cd)) sfx.successChime();
      }
    } else if (!holding) {
      this.scanProgress = Math.max(0, this.scanProgress - dt * 1.8);
    }
    this.render();
  }

  onBeltDown(e) {
    if (!this.isOpen) return;
    const item = e.target.closest('.belt-item');
    if (!item) return;
    e.preventDefault();
    this.drag = {
      kind: 'item',
      uid: item.dataset.uid,
      pointerId: e.pointerId,
      moved: false,
      x: e.clientX,
      y: e.clientY,
      label: item.dataset.label || 'Item'
    };
    this.showGhost(e.clientX, e.clientY, this.drag.label, '#2563eb');
  }

  onPayDown(e) {
    if (!this.isOpen) return;
    const chip = e.target.closest('.denom-chip');
    if (chip) {
      e.preventDefault();
      this.drag = {
        kind: 'bill',
        cents: Number(chip.dataset.cents),
        pointerId: e.pointerId,
        moved: false,
        x: e.clientX,
        y: e.clientY,
        label: chip.dataset.label,
        color: chip.dataset.color
      };
      this.showGhost(e.clientX, e.clientY, chip.dataset.label, chip.dataset.color || '#16a34a');
      return;
    }
    const handle = e.target.closest('#swipe-card-handle');
    if (handle) {
      e.preventDefault();
      this.swiping = { pointerId: e.pointerId };
    }
  }

  onPointerMove(e) {
    if (this.drag && this.drag.pointerId === e.pointerId) {
      if (Math.hypot(e.clientX - this.drag.x, e.clientY - this.drag.y) > 7) this.drag.moved = true;
      this.moveGhost(e.clientX, e.clientY);
    }
    if (this.swiping && this.swiping.pointerId === e.pointerId) this.moveSwipe(e.clientX);
  }

  onPointerUp(e) {
    if (this.holdPointer === e.pointerId) {
      this.holdingScan = false;
      this.pointerHoldingScan = false;
      this.holdPointer = null;
      if (this.scanProgress < 1) this.scanProgress = 0;
    }
    if (this.drag && this.drag.pointerId === e.pointerId) this.finishDrag(e.clientX, e.clientY);
    if (this.swiping && this.swiping.pointerId === e.pointerId) {
      this.swiping = null;
      const handle = $('swipe-card-handle');
      if (handle) handle.style.left = '6px';
    }
  }

  showGhost(x, y, label, color) {
    const g = $('drag-ghost');
    g.style.display = 'block';
    g.style.left = `${x}px`;
    g.style.top = `${y}px`;
    g.style.background = color || '#16a34a';
    g.textContent = label;
  }

  moveGhost(x, y) {
    const g = $('drag-ghost');
    g.style.left = `${x}px`;
    g.style.top = `${y}px`;
  }

  finishDrag(x, y) {
    const drag = this.drag;
    this.drag = null;
    $('drag-ghost').style.display = 'none';
    if (!drag || !this.isOpen) return;
    const cust = this.getCustomer();
    const cd = cust?.checkoutData;
    if (!cd) return;
    const el = document.elementFromPoint(x, y);
    if (drag.kind === 'item') {
      if (!drag.moved || (el && el.closest('#scanner-pad'))) this.placeOnScanner(drag.uid);
      return;
    }
    if (drag.kind === 'bill') {
      if (!this.allScanned(cd)) {
        this.host.toast(this.t('scanAllFirstMsg'));
        sfx.errorBuzz();
        return;
      }
      if (!drag.moved || (el && el.closest('#change-tray'))) {
        cd.trayCentsList.push(drag.cents);
        if (drag.cents >= 100) sfx.billRustle();
        else sfx.coinDrop();
        this.traySig = '';
      }
    }
  }

  placeOnScanner(uid) {
    const cd = this.getCustomer()?.checkoutData;
    if (!cd) return;
    for (const it of cd.beltItems) {
      if (!it.scanned) it.onScanner = it.uid === uid;
    }
    this.beltSig = '';
    sfx.pinKey();
  }

  onPayClick(e) {
    if (!this.isOpen) return;
    const pin = e.target.closest('[data-pin]');
    if (pin) {
      this.onPin(pin.dataset.pin);
      return;
    }
    if (e.target.closest('#pos-screen')) {
      this.onTerminalTap();
      return;
    }
    const token = e.target.closest('.tray-token');
    if (token) {
      const cd = this.getCustomer()?.checkoutData;
      if (!cd) return;
      cd.trayCentsList.splice(Number(token.dataset.idx), 1);
      this.traySig = '';
      sfx.coinDrop();
    }
  }

  onTerminalTap() {
    const cd = this.getCustomer()?.checkoutData;
    if (!cd || cd.paymentMethod !== 'card') return;
    if (!this.allScanned(cd)) {
      this.host.toast(this.t('scanAllFirstMsg'));
      sfx.errorBuzz();
      return;
    }
    if (cd.cardStage === 'idle') {
      cd.cardStage = 'swipe';
      sfx.pinKey();
    }
  }

  moveSwipe(clientX) {
    const cd = this.getCustomer()?.checkoutData;
    if (!cd || cd.cardStage !== 'swipe') return;
    const track = $('card-swipe-track');
    const handle = $('swipe-card-handle');
    if (!track || !handle) return;
    const rect = track.getBoundingClientRect();
    const x = Math.max(6, Math.min(rect.width - 80, clientX - rect.left - 18));
    handle.style.left = `${x}px`;
    if (x > rect.width * 0.58) {
      this.swiping = null;
      handle.style.left = '6px';
      this.onSwipeComplete();
    }
  }

  onSwipeComplete() {
    const cd = this.getCustomer()?.checkoutData;
    if (!cd || cd.cardStage !== 'swipe') return;
    if (!this.allScanned(cd)) {
      this.host.toast(this.t('scanAllFirstMsg'));
      return;
    }
    sfx.cardSwipe();
    if (this.state.settings.requirePin) {
      cd.cardStage = 'pin';
      cd.enteredPin = '';
    } else {
      cd.cardStage = 'processing';
      cd.processingTimer = 1.2;
    }
  }

  onPin(key) {
    const cd = this.getCustomer()?.checkoutData;
    if (!cd || cd.cardStage !== 'pin') return;
    sfx.pinKey();
    if (key === 'C') {
      cd.enteredPin = '';
      return;
    }
    if (key === 'OK') {
      this.submitPin(cd);
      return;
    }
    if (cd.enteredPin.length >= 4) return;
    cd.enteredPin += key;
    if (cd.enteredPin.length === 4) this.submitPin(cd);
  }

  submitPin(cd) {
    if (cd.enteredPin === cd.pinCode) {
      cd.cardStage = 'processing';
      cd.processingTimer = 1.25;
      sfx.successChime();
    } else {
      cd.enteredPin = '';
      sfx.errorBuzz();
      this.sim.adjustReputation(-0.4);
      this.host.toast(this.L('Неверный PIN. Клиент повторяет код.', 'Wrong PIN. The customer repeats the code.'));
    }
  }

  onReset() {
    const cd = this.getCustomer()?.checkoutData;
    if (!cd) {
      this.host.toast(this.t('noCustomerMsg'));
      return;
    }
    cd.trayCentsList = [];
    this.traySig = '';
    if (cd.paymentMethod === 'card' && cd.cardStage !== 'approved') {
      const wasFrozen = cd.cardStage === 'frozen';
      cd.cardStage = 'swipe';
      cd.enteredPin = '';
      cd.processingTimer = 0;
      if (wasFrozen) {
        sfx.repairClank();
        this.host.toast(this.L('Терминал перезагружен. Проведите карту снова.', 'Terminal rebooted. Swipe the card again.'));
      } else {
        sfx.errorBuzz();
      }
    } else {
      sfx.drawerOpen();
    }
  }

  onNext() {
    this.onPrint();
  }

  onPrint() {
    const cust = this.getCustomer();
    if (!cust || !cust.checkoutData) {
      this.host.toast(this.t('noCustomerMsg'));
      sfx.errorBuzz();
      return;
    }
    const cd = cust.checkoutData;
    if (!this.allScanned(cd)) {
      this.host.toast(this.t('scanAllFirstMsg'));
      sfx.errorBuzz();
      return;
    }
    if (cd.paymentMethod === 'cash') {
      const given = this.traySum(cd);
      if (given !== cd.changeDueCents) {
        sfx.errorBuzz();
        cd.trayCentsList = [];
        this.traySig = '';
        this.state.lifetime.perfectChangeStreak = 0;
        this.sim.adjustReputation(-1);
        cust.patience = Math.max(8, cust.patience - 8);
        this.host.toast(this.t('wrongChangeMsg'));
        return;
      }
      this.state.lifetime.perfectChangeStreak = (this.state.lifetime.perfectChangeStreak || 0) + 1;
      if (this.state.lifetime.perfectChangeStreak === 3 || this.state.lifetime.perfectChangeStreak === 7) {
        this.state.moneyCents += 800;
        this.host.toast(this.L('Бонус за серию точной сдачи +$8.00', 'Exact-change streak bonus +$8.00'));
      }
    } else if (cd.cardStage !== 'approved' && !cd.paidComplete) {
      this.host.toast(this.t('completePaymentMsg'));
      sfx.errorBuzz();
      return;
    }
    this.sim.completeCustomerSale(cust, false);
    this.customerSig = '';
    this.host.refreshHud();
    this.host.save(false);
    this.host.toast(this.L('Чек выдан. Следующий покупатель!', 'Receipt printed. Next customer!'));
  }

  onKey(e) {
    if (!this.isOpen) return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const cd = this.getCustomer()?.checkoutData;
    if (cd && cd.cardStage === 'pin') {
      if (e.key >= '0' && e.key <= '9') this.onPin(e.key);
      if (e.key === 'Backspace') this.onPin('C');
      if (e.key === 'Enter') this.onPin('OK');
      return;
    }
    if (e.key === 'Enter') this.onPrint();
  }
}
