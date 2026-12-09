import { PRODUCTS } from './data.js';

export const SAVE_KEY = 'supermarket_sim_mobile_v173_save';

// One shelf tier = one product kind. Total units per fixture stay capped at 24.
export const FIXTURE_CAPACITY = 24;
export const FIXTURE_SLOT_LIMIT = { shelf: 4, fridge: 3 };

export function ensureFixtureSlots(f) {
  if (!f || (f.type !== 'shelf' && f.type !== 'fridge')) return [];
  if (!Array.isArray(f.slots)) {
    if (f.productId && (f.qty || 0) > 0) {
      f.slots = [{ productId: f.productId, qty: f.qty, expiryDay: f.expiryDay ?? null }];
    } else {
      f.slots = [];
    }
  } else {
    f.slots = f.slots.filter((s) => s && s.productId && (s.qty || 0) > 0);
  }
  syncFixtureLegacy(f);
  return f.slots;
}

export function fixtureTotalQty(f) {
  if (!f) return 0;
  if (Array.isArray(f.slots)) return f.slots.reduce((n, s) => n + (s?.qty || 0), 0);
  return f.qty || 0;
}

export function fixtureSlotLimit(f) {
  return FIXTURE_SLOT_LIMIT[f?.type] || 0;
}

export function syncFixtureLegacy(f) {
  if (!f || (f.type !== 'shelf' && f.type !== 'fridge')) return;
  const slots = Array.isArray(f.slots) ? f.slots : [];
  const total = slots.reduce((n, s) => n + (s?.qty || 0), 0);
  f.qty = total;
  f.productId = slots.length === 1 ? slots[0].productId : slots[0]?.productId || null;
  f.expiryDay = slots.length === 1 ? (slots[0].expiryDay ?? null) : null;
}

export function migrateFixtures(state) {
  if (!state || !Array.isArray(state.fixtures)) return;
  for (const f of state.fixtures) ensureFixtureSlots(f);
}

export function createInitialState() {
  const prices = {};
  for (const p of PRODUCTS) {
    prices[p.id] = Number(p.marketPrice.toFixed(2));
  }

  return {
    version: '1.7.3',
    lang: 'ru',
    moneyCents: 65000, // $650.00 starting restoration & stock budget
    reputation: 25, // 0..100
    day: 1,
    timeMinutes: 8 * 60, // 08:00 AM -> 21:00 PM (13h shift)
    isNight: false,
    storeOpen: false,
    storeTier: 1, // 1 = Corner Market, 2 = City Mart, 3 = Hypermarket
    themeId: 'classic',
    // Settings
    settings: {
      uiScale: 1.0,
      camSensitivity: 1.0,
      requirePin: true,
      enableExpiry: true,
      cameraMode: 'walk', // 'walk' | 'iso'
      sound: true
    },
    // Tutorial & Restoration tracking
    tutorialSeen: false,
    restoration: {
      stockedOnce: false,
      servedFirst: false
    },
    // Fixtures placed on 1x1m grid (center of store is (0,0); X: -8..8, Z: -6..6; parking is Z > 6.5)
    fixtures: [
      {
        id: 'reg_1',
        type: 'register',
        gx: -3,
        gz: 3,
        rot: 0,
        broken: true, // Broken initially — part of Section 2.1 restoration!
        productId: null,
        qty: 0,
        expiryDay: null
      },
      {
        id: 'shelf_1',
        type: 'shelf',
        gx: -4,
        gz: -2,
        rot: 0,
        broken: true, // Broken shelf
        productId: null,
        qty: 0,
        expiryDay: null,
        slots: []
      },
      {
        id: 'shelf_2',
        type: 'shelf',
        gx: 0,
        gz: -2,
        rot: 0,
        broken: false,
        productId: 'bread',
        qty: 4, // A few starter loaves
        expiryDay: 4,
        slots: [{ productId: 'bread', qty: 4, expiryDay: 4 }]
      },
      {
        id: 'fridge_1',
        type: 'fridge',
        gx: 4,
        gz: -3,
        rot: 0,
        broken: true, // Broken refrigerator needing repair
        productId: null,
        qty: 0,
        expiryDay: null,
        slots: []
      },
      {
        id: 'rack_1',
        type: 'rack',
        gx: -6,
        gz: -5,
        rot: 0,
        broken: false,
        boxes: [] // Backroom storage rack holds boxes [{productId, qty, expiryDay}]
      },
      {
        id: 'bin_1',
        type: 'trashbin',
        gx: 2,
        gz: 4,
        rot: 0,
        broken: false
      }
    ],
    // Abandoned store messes & broken architectural elements (Section 2.1)
    messes: [
      { id: 'm_trash_1', kind: 'trash', x: -2.2, z: 1.2 },
      { id: 'm_trash_2', kind: 'trash', x: 3.1, z: 0.8 },
      { id: 'm_dirt_1', kind: 'dirt', x: -0.5, z: 2.8 },
      { id: 'm_dirt_2', kind: 'dirt', x: 2.2, z: -1.4 },
      { id: 'm_cart_1', kind: 'cart', x: -3.8, z: 8.6 }, // Abandoned cart in parking lot
      { id: 'm_cart_2', kind: 'cart', x: 4.4, z: 9.2 },  // Second abandoned cart in parking lot
      { id: 'm_window_1', kind: 'window', x: 4.4, z: 5.08 }, // Cracked storefront window
      { id: 'm_light_1', kind: 'light', x: 0.0, z: 0.0 }    // Flickering broken ceiling lamp
    ],
    // Boxes lying on sidewalk / floor [{ id, productId, qty, expiryDay, x, z }]
    looseBoxes: [
      { id: 'box_start_1', productId: 'milk', qty: 12, expiryDay: 3, x: 1.8, z: 8.0 },
      { id: 'box_start_2', productId: 'pasta', qty: 12, expiryDay: 14, x: 2.7, z: 8.0 }
    ],
    // Player carried box: null or { productId, qty, expiryDay }
    carriedBox: null,
    // Prices map
    prices,
    // Unlocked licenses & store tiers
    unlocked: ['basic'],
    // Staff hired [{ role, level, speed, wage, autoEnabled }]
    staff: [],
    // Active loans [{ id, remainingCents, dailyInstallmentCents }]
    loans: [],
    // Daily report counters
    dailyStats: {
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
    },
    // Lifetime stats & achievements
    lifetime: {
      totalServed: 0,
      totalRevenueCents: 0,
      perfectChangeStreak: 0,
      cleanedTotal: 0,
      repairedTotal: 0
    },
    lastSavedAt: Date.now()
  };
}

export function loadGameState() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== '1.7.3' || !Array.isArray(parsed.fixtures) || parsed.fixtures.length === 0) return null;
    const base = createInitialState();
    const merged = {
      ...base,
      ...parsed,
      settings: { ...base.settings, ...(parsed.settings || {}) },
      dailyStats: { ...base.dailyStats, ...(parsed.dailyStats || {}) },
      lifetime: { ...base.lifetime, ...(parsed.lifetime || {}) },
      prices: { ...base.prices, ...(parsed.prices || {}) }
    };
    migrateFixtures(merged);
    return merged;
  } catch (_) {
    return null;
  }
}

export function saveGameState(state) {
  try {
    state.lastSavedAt = Date.now();
    localStorage.setItem(SAVE_KEY, JSON.stringify(state));
    return true;
  } catch (_) {
    return false;
  }
}

export function clearGameState() {
  try {
    localStorage.removeItem(SAVE_KEY);
  } catch (_) {}
}

export function formatMoney(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}$${dollars}.${rem.toString().padStart(2, '0')}`;
}

export function formatTime(minutes) {
  const clamped = Math.min(23 * 60 + 59, Math.max(0, Math.floor(minutes)));
  const hh = Math.floor(clamped / 60);
  const mm = clamped % 60;
  return `${hh.toString().padStart(2, '0')}:${mm.toString().padStart(2, '0')}`;
}

export function getStoreBounds(tier) {
  // Returns half-width (halfX) and half-depth (halfZ) of store interior
  if (tier === 3) return { halfX: 11, halfZ: 7 };
  if (tier === 2) return { halfX: 9, halfZ: 6 };
  return { halfX: 7, halfZ: 5 };
}

export function computeDemandFactor(product, yourPrice) {
  const ratio = yourPrice / product.marketPrice;
  if (ratio <= 0.88) return { factor: 1.45, status: 'high' };
  if (ratio <= 1.12) return { factor: 1.05, status: 'normal' };
  if (ratio <= 1.38) return { factor: 0.45, status: 'low' };
  return { factor: 0.05, status: 'none' };
}
