import * as THREE from 'three';
import { PRODUCTS, COSMETIC_THEMES } from './data.js';
import { getStoreBounds, ensureFixtureSlots, fixtureTotalQty, FIXTURE_CAPACITY } from './state.js';

export class StoreWorld3D {
  constructor(canvas, state) {
    this.canvas = canvas;
    this.state = state;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xd2d9d6);
    this.scene.fog = new THREE.Fog(0xd2d9d6, 24, 54);

    this.skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(72, 24, 16),
      new THREE.MeshBasicMaterial({ map: this.makeSkyTexture(), side: THREE.BackSide, fog: false, depthWrite: false })
    );
    this.scene.add(this.skyDome);

    this.camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
      0.15,
      90
    );

    // Player controller transform (First-person / Close walk camera like PC Supermarket Simulator)
    const startBounds = getStoreBounds(state.storeTier);
    this.playerPos = new THREE.Vector3(0.6, 1.65, 0.35);
    this.playerYaw = 0; // 0 looks toward -Z (into the store)
    this.playerPitch = -0.08;

    // Layout / Isometric camera state
    this.layoutMode = false;
    this.layoutZoom = 14;
    this.layoutPan = new THREE.Vector2(0, 0);
    this.selectedFixtureId = null;

    // Groups for clean rebuilding & object pooling
    this.envGroup = new THREE.Group();
    this.fixtureGroup = new THREE.Group();
    this.messGroup = new THREE.Group();
    this.boxGroup = new THREE.Group();
    this.npcGroup = new THREE.Group();
    this.gridHelperGroup = new THREE.Group();
    this.carriedBoxGroup = new THREE.Group();

    this.scene.add(
      this.envGroup,
      this.fixtureGroup,
      this.messGroup,
      this.boxGroup,
      this.npcGroup,
      this.gridHelperGroup
    );
    this.camera.add(this.carriedBoxGroup);
    this.scene.add(this.camera);

    // Lights
    this.ambientLight = new THREE.AmbientLight(0xfff6e8, 0.62);
    this.sunLight = new THREE.DirectionalLight(0xfff0d8, 1.15);
    this.sunLight.position.set(10, 22, 14);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 48;
    this.sunLight.shadow.camera.left = -16;
    this.sunLight.shadow.camera.right = 16;
    this.sunLight.shadow.camera.top = 16;
    this.sunLight.shadow.camera.bottom = -16;

    this.storeInteriorLight = new THREE.PointLight(0xfff4e2, 0.7, 22);
    this.storeInteriorLight.position.set(0, 3.5, 0);

    this.scene.add(this.ambientLight, this.sunLight, this.storeInteriorLight);

    // Shared geometries & materials cache (mobile GPU optimization)
    this.geoBoxUnit = new THREE.BoxGeometry(1, 1, 1);
    this.geoCylUnit = new THREE.CylinderGeometry(0.5, 0.5, 1, 10);
    this.geoSphereUnit = new THREE.SphereGeometry(0.5, 10, 8);
    this.labelTextureCache = new Map();

    // Maps of dynamic meshes
    this.fixtureMeshes = new Map(); // fixture.id -> Group
    this.messMeshes = new Map();    // mess.id -> Group
    this.boxMeshes = new Map();     // looseBox.id -> Group
    this.npcMeshes = new Map();     // npc.id -> Group

    this.raycaster = new THREE.Raycaster();
    this.groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

    this.playerMarker = new THREE.Group();
    const markerCone = new THREE.Mesh(
      new THREE.ConeGeometry(0.32, 0.85, 8),
      new THREE.MeshLambertMaterial({ color: 0x38bdf8 })
    );
    markerCone.position.y = 0.72;
    const markerRing = new THREE.Mesh(
      new THREE.RingGeometry(0.4, 0.55, 18),
      new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide })
    );
    markerRing.rotation.x = -Math.PI / 2;
    markerRing.position.y = 0.06;
    this.playerMarker.add(markerCone, markerRing);
    this.playerMarker.visible = false;
    this.scene.add(this.playerMarker);

    this.targetRing = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.58, 28),
      new THREE.MeshBasicMaterial({ color: 0xe7c27a, side: THREE.DoubleSide, transparent: true, opacity: 0.95 })
    );
    this.targetRing.rotation.x = -Math.PI / 2;
    this.targetRing.position.y = 0.045;
    this.targetRing.visible = false;
    this.scene.add(this.targetRing);

    this.buildEnvironment();
    this.syncAllFromState();

    window.addEventListener('resize', () => this.onResize());
  }

  onResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  makeFloorTexture(color) {
    const key = `floor|${color}`;
    if (this.labelTextureCache.has(key)) return this.labelTextureCache.get(key);
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d');
    const hex = '#' + color.toString(16).padStart(6, '0');
    ctx.fillStyle = hex;
    ctx.fillRect(0, 0, 128, 128);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.16)';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 124, 124);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(8, 8, 28, 8);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    this.labelTextureCache.set(key, tex);
    return tex;
  }

  setTarget(x, z, visible) {
    this.targetRing.visible = !!visible;
    if (visible) this.targetRing.position.set(x, 0.045, z);
  }

  makeSkyTexture() {
    const c = document.createElement('canvas');
    c.width = 16;
    c.height = 256;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#a8bcc4');
    g.addColorStop(0.55, '#c9d2cf');
    g.addColorStop(1, '#e6e2d6');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 16, 256);
    const tex = new THREE.CanvasTexture(c);
    if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  cleanLabelText(value) {
    return String(value || '')
      .replace(/[\p{Extended_Pictographic}\uFE0F\u200D\u20E3]/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  makeBadgeTexture(rawText, rawSub = '', bgColor = '#1e293b', borderColor = '#38bdf8') {
    const text = this.cleanLabelText(rawText) || '•';
    const subText = this.cleanLabelText(rawSub);
    const key = `${text}|${subText}|${bgColor}|${borderColor}`;
    if (this.labelTextureCache.has(key)) return this.labelTextureCache.get(key);

    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 96;
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgba(16, 14, 12, 0.82)';
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(6, 10, 244, 76, 26);
    } else {
      ctx.rect(6, 10, 244, 76);
    }
    ctx.fill();
    ctx.stroke();
    ctx.globalAlpha = 1;

    const fit = (label, maxWidth, startSize, weight) => {
      let size = startSize;
      ctx.font = `${weight} ${size}px Outfit, system-ui, sans-serif`;
      while (size > 14 && ctx.measureText(label).width > maxWidth) {
        size -= 2;
        ctx.font = `${weight} ${size}px system-ui, sans-serif`;
      }
      return size;
    };
    ctx.fillStyle = '#f6f1e8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    fit(text, 220, 24, '600');
    ctx.fillText(text, 128, subText ? 36 : 48);

    if (subText) {
      ctx.fillStyle = '#a89c8b';
      fit(subText, 220, 16, '500');
      ctx.fillText(subText, 128, 67);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.needsUpdate = true;
    this.labelTextureCache.set(key, tex);
    return tex;
  }

  makeShelfTag(title, price) {
    const key = `shelf|${title}|${price}`;
    let tex = this.labelTextureCache.get(key);
    if (!tex) {
      const c = document.createElement('canvas');
      c.width = 512;
      c.height = 96;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#f6f1e8';
      ctx.fillRect(0, 0, 512, 96);
      ctx.fillStyle = '#c45c26';
      ctx.fillRect(0, 0, 14, 96);
      ctx.fillStyle = '#efe6d6';
      ctx.fillRect(348, 0, 164, 96);
      ctx.fillStyle = '#2a241c';
      ctx.font = '600 32px Outfit, system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      let name = title;
      while (name.length > 1 && ctx.measureText(name).width > 300) name = name.slice(0, -1);
      if (name !== title) name = `${name.slice(0, -1)}…`;
      ctx.fillText(name, 26, 48);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#6a4a22';
      ctx.fillText(price, 496, 48);
      tex = new THREE.CanvasTexture(c);
      tex.needsUpdate = true;
      this.labelTextureCache.set(key, tex);
    }
    return new THREE.Mesh(
      new THREE.PlaneGeometry(0.72, 0.135),
      new THREE.MeshBasicMaterial({ map: tex })
    );
  }

  makePcScreenTexture() {
    if (this._pcScreenTex) return this._pcScreenTex;
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 288;
    const ctx = c.getContext('2d');
    const round = (x, y, w, h, r) => {
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r);
      else ctx.rect(x, y, w, h);
    };

    ctx.fillStyle = '#0a0f13';
    ctx.fillRect(0, 0, 512, 288);

    // Top bar
    ctx.fillStyle = '#0f151b';
    ctx.fillRect(0, 0, 512, 36);
    ctx.fillStyle = '#e3c48c';
    round(16, 13, 10, 10, 3);
    ctx.fill();
    ctx.fillStyle = '#f6f1e8';
    ctx.font = '600 13px Outfit, system-ui, sans-serif';
    ctx.fillText('MarketOS', 34, 24);
    ctx.fillStyle = '#5f6a75';
    ctx.font = '500 10px Outfit, system-ui, sans-serif';
    ctx.fillText('v1.7.3', 112, 24);
    ctx.textAlign = 'right';
    ctx.fillText('08:00', 492, 24);
    ctx.textAlign = 'left';

    // Sidebar
    ctx.fillStyle = '#0c1116';
    ctx.fillRect(0, 36, 118, 252);
    const items = ['Обзор', 'Закупки', 'Цены', 'Склад', 'Банк', 'Отчёты'];
    items.forEach((label, i) => {
      const y = 62 + i * 32;
      if (i === 0) {
        ctx.fillStyle = 'rgba(227, 196, 140, 0.12)';
        round(10, y - 13, 98, 26, 7);
        ctx.fill();
        ctx.fillStyle = '#e3c48c';
      } else {
        ctx.fillStyle = '#6d7883';
      }
      ctx.font = '500 11px Outfit, system-ui, sans-serif';
      ctx.fillText(label, 22, y + 3);
      ctx.beginPath();
      ctx.arc(14.5, y - 1, 2, 0, Math.PI * 2);
      ctx.fill();
    });

    // Heading + balance
    ctx.fillStyle = '#6d7883';
    ctx.font = '600 9px Outfit, system-ui, sans-serif';
    ctx.fillText('ОБЗОР МАГАЗИНА', 140, 62);
    ctx.fillStyle = '#f6f1e8';
    ctx.font = '700 30px Outfit, system-ui, sans-serif';
    const money = `$${((this.state.moneyCents || 0) / 100).toFixed(2)}`;
    ctx.fillText(money, 140, 98);
    ctx.fillStyle = '#94b07f';
    ctx.font = '500 10px Outfit, system-ui, sans-serif';
    ctx.fillText('+ $412.80 сегодня', 140, 116);

    // Sales chart card
    ctx.fillStyle = '#10161c';
    round(140, 130, 234, 120, 10);
    ctx.fill();
    ctx.fillStyle = '#6d7883';
    ctx.font = '600 8.5px Outfit, system-ui, sans-serif';
    ctx.fillText('ПРОДАЖИ · 7 ДНЕЙ', 154, 149);
    const bars = [30, 46, 26, 58, 40, 66, 52];
    bars.forEach((h, i) => {
      ctx.fillStyle = i === bars.length - 1 ? '#e3c48c' : '#26313b';
      round(158 + i * 30, 236 - h, 15, h, 4);
      ctx.fill();
    });

    // Side cards
    const card = (y, title, value) => {
      ctx.fillStyle = '#10161c';
      round(386, y, 112, 56, 10);
      ctx.fill();
      ctx.fillStyle = '#6d7883';
      ctx.font = '600 8px Outfit, system-ui, sans-serif';
      ctx.fillText(title, 400, y + 20);
      ctx.fillStyle = '#f6f1e8';
      ctx.font = '600 18px Outfit, system-ui, sans-serif';
      ctx.fillText(value, 400, y + 43);
    };
    card(130, 'НА ПОЛКАХ', '24');
    card(194, 'В ОЧЕРЕДИ', '0');

    // Footer status
    ctx.fillStyle = '#94b07f';
    ctx.beginPath();
    ctx.arc(148, 268, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#6d7883';
    ctx.font = '500 9px Outfit, system-ui, sans-serif';
    ctx.fillText('Смена открыта · касса №1', 158, 271);

    const tex = new THREE.CanvasTexture(c);
    if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this._pcScreenTex = tex;
    return tex;
  }

  makeKeyboardTexture() {
    if (this._pcKeyboardTex) return this._pcKeyboardTex;
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 96;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#15120f';
    ctx.fillRect(0, 0, 256, 96);
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 13; col++) {
        const wide = row === 3 && col > 4 && col < 10;
        if (row === 3 && ((col > 4 && col < 10) || col > 10)) continue;
        ctx.fillStyle = row === 3 && col === 12 ? '#a8875a' : '#26221c';
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(8 + col * 19, 9 + row * 21, wide ? 120 : 15, 15, 3);
        else ctx.rect(8 + col * 19, 9 + row * 21, wide ? 120 : 15, 15);
        ctx.fill();
      }
    }
    const tex = new THREE.CanvasTexture(c);
    if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
    this._pcKeyboardTex = tex;
    return tex;
  }

  buildEnvironment() {
    this.clearGroup(this.envGroup);

    const bounds = getStoreBounds(this.state.storeTier);
    const theme = COSMETIC_THEMES.find((t) => t.id === this.state.themeId) || COSMETIC_THEMES[0];
    const W = bounds.halfX * 2;
    const D = bounds.halfZ * 2;
    const frontZ = bounds.halfZ;
    const backZ = -bounds.halfZ;

    // 1. Outdoor grass & city sidewalk / parking asphalt
    const grass = new THREE.Mesh(
      new THREE.PlaneGeometry(80, 80),
      new THREE.MeshLambertMaterial({ color: 0x5c8d4f })
    );
    grass.rotation.x = -Math.PI / 2;
    grass.position.y = -0.04;
    this.envGroup.add(grass);

    const parking = new THREE.Mesh(
      new THREE.PlaneGeometry(34, 14),
      new THREE.MeshLambertMaterial({ color: 0x333942 })
    );
    parking.rotation.x = -Math.PI / 2;
    parking.position.set(0, -0.02, frontZ + 6.5);
    parking.receiveShadow = true;
    this.envGroup.add(parking);

    // Parking stripes
    const stripeMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    for (let x = -10; x <= 10; x += 3.2) {
      const stripe = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 3.6), stripeMat);
      stripe.rotation.x = -Math.PI / 2;
      stripe.position.set(x, -0.01, frontZ + 5.2);
      this.envGroup.add(stripe);
    }

    // Sidewalk curb in front of store
    const sidewalk = new THREE.Mesh(
      new THREE.BoxGeometry(W + 8, 0.08, 2.8),
      new THREE.MeshLambertMaterial({ color: 0x9ca3af })
    );
    sidewalk.position.set(0, 0.02, frontZ + 1.4);
    sidewalk.receiveShadow = true;
    this.envGroup.add(sidewalk);

    // 2. Store tiled floor
    const floorMat = new THREE.MeshStandardMaterial({
      color: theme.floor,
      roughness: 0.82,
      metalness: 0.02,
      map: this.makeFloorTexture(theme.floor)
    });
    if (floorMat.map) floorMat.map.repeat.set(W, D);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, 0.01, 0);
    floor.receiveShadow = true;
    this.envGroup.add(floor);

    // Backroom storage zone floor tint + Management PC desk
    const backroomFloor = new THREE.Mesh(
      new THREE.PlaneGeometry(4.4, 3.2),
      new THREE.MeshLambertMaterial({ color: 0x64748b })
    );
    backroomFloor.rotation.x = -Math.PI / 2;
    backroomFloor.position.set(bounds.halfX - 2.2, 0.015, backZ + 1.6);
    this.envGroup.add(backroomFloor);

    // 3. Walls (Back, Left, Right, and Front glass storefront with entrance gap x: -1.6..1.6)
    const wallMat = new THREE.MeshLambertMaterial({ color: theme.wall });
    const wallH = 3.8;

    const backWall = new THREE.Mesh(new THREE.BoxGeometry(W + 0.3, wallH, 0.25), wallMat);
    backWall.position.set(0, wallH / 2, backZ - 0.1);
    backWall.receiveShadow = true;
    this.envGroup.add(backWall);

    const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.25, wallH, D + 0.2), wallMat);
    leftWall.position.set(-bounds.halfX - 0.1, wallH / 2, 0);
    this.envGroup.add(leftWall);

    const rightWall = new THREE.Mesh(new THREE.BoxGeometry(0.25, wallH, D + 0.2), wallMat);
    rightWall.position.set(bounds.halfX + 0.1, wallH / 2, 0);
    this.envGroup.add(rightWall);

    // Front header signboard
    const fascia = new THREE.Mesh(
      new THREE.BoxGeometry(W + 0.5, 0.95, 0.4),
      new THREE.MeshLambertMaterial({ color: theme.accent })
    );
    fascia.position.set(0, wallH - 0.3, frontZ + 0.05);
    this.envGroup.add(fascia);

    const signSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.makeBadgeTexture('SUPERMARKET', `TIER #${this.state.storeTier}`, '#0f172a', '#facc15')
      })
    );
    signSprite.scale.set(5.2, 1.4, 1);
    signSprite.position.set(0, wallH + 0.3, frontZ + 0.35);
    this.envGroup.add(signSprite);

    // Storefront glass panels left & right of entrance
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.32,
      roughness: 0.15
    });
    const sideSpan = (W - 3.2) / 2;
    if (sideSpan > 0.5) {
      const glassL = new THREE.Mesh(new THREE.BoxGeometry(sideSpan, 2.9, 0.1), glassMat);
      glassL.position.set(-1.6 - sideSpan / 2, 1.45, frontZ);
      const glassR = new THREE.Mesh(new THREE.BoxGeometry(sideSpan, 2.9, 0.1), glassMat);
      glassR.position.set(1.6 + sideSpan / 2, 1.45, frontZ);
      this.envGroup.add(glassL, glassR);
    }

    // Open/Closed plaque beside the door, facing the parking lot (not a camera-facing billboard)
    this.openSignPosition = new THREE.Vector3(-2.55, 2.15, frontZ + 0.16);
    const signMap = this.makeBadgeTexture(
      this.state.storeOpen ? 'OPEN' : 'CLOSED',
      this.state.storeOpen ? 'ОТКРЫТО' : 'ЗАКРЫТО',
      this.state.storeOpen ? '#15803d' : '#b91c1c',
      '#ffffff'
    );
    this.openSignSprite = new THREE.Mesh(
      new THREE.PlaneGeometry(0.7, 0.3),
      new THREE.MeshBasicMaterial({ map: signMap, transparent: true, side: THREE.DoubleSide })
    );
    this.openSignSprite.position.copy(this.openSignPosition);
    this.envGroup.add(this.openSignSprite);

    const ceiling = new THREE.Mesh(
      new THREE.PlaneGeometry(W, D),
      new THREE.MeshLambertMaterial({ color: 0xf8fafc, side: THREE.FrontSide })
    );
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.set(0, wallH - 0.02, 0);
    this.envGroup.add(ceiling);
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xfff7e6 });
    for (const [lx, lz] of [[-3.2, -1.5], [3.2, -1.5], [0, 2.4]]) {
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.06, 0.42), lampMat);
      lamp.position.set(lx, wallH - 0.2, lz);
      this.envGroup.add(lamp);
    }

    const frameMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
    const postL = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.7, 0.2), frameMat);
    postL.position.set(-1.72, 1.35, frontZ);
    const postR = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.7, 0.2), frameMat);
    postR.position.set(1.72, 1.35, frontZ);
    const doorHead = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.18, 0.2), frameMat);
    doorHead.position.set(0, 2.7, frontZ);
    this.envGroup.add(postL, postR, doorHead);

    const dropOff = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.makeBadgeTexture('📦 DROP', this.state.lang === 'en' ? 'Deliveries' : 'Разгрузка', '#292524', '#c9a76a')
      })
    );
    dropOff.scale.set(1.35, 0.48, 1);
    dropOff.position.set(-1.6, 1.15, frontZ + 1.7);
    this.envGroup.add(dropOff);

    // 4. Management PC station in the backroom corner
    this.pcDeskPos = new THREE.Vector3(bounds.halfX - 1.5, 0, backZ + 1.1);
    const pcStation = new THREE.Group();
    pcStation.position.copy(this.pcDeskPos);

    const woodTopMat = new THREE.MeshLambertMaterial({ color: 0x8a5a36 });
    const woodDarkMat = new THREE.MeshLambertMaterial({ color: 0x5f3d25 });
    const metalMat = new THREE.MeshLambertMaterial({ color: 0x26221d });
    const plasticMat = new THREE.MeshLambertMaterial({ color: 0x16130f });

    const deskTop = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.055, 0.85), woodTopMat);
    deskTop.position.y = 0.765;
    pcStation.add(deskTop);

    const legGeo = new THREE.BoxGeometry(0.055, 0.74, 0.055);
    [[-0.82, -0.36], [0.82, -0.36], [-0.82, 0.36], [0.82, 0.36]].forEach(([lx, lz]) => {
      const leg = new THREE.Mesh(legGeo, metalMat);
      leg.position.set(lx, 0.37, lz);
      pcStation.add(leg);
    });

    const drawer = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.6, 0.72), woodDarkMat);
    drawer.position.set(0.58, 0.31, 0);
    pcStation.add(drawer);
    const drawerHandle = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.018, 0.018), metalMat);
    drawerHandle.position.set(0.58, 0.48, 0.372);
    pcStation.add(drawerHandle);

    // Monitor with a live-looking dashboard
    const monitorGroup = new THREE.Group();
    monitorGroup.position.set(0, 0, -0.16);
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.57, 0.045), plasticMat);
    bezel.position.y = 1.24;
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.83, 0.5),
      new THREE.MeshBasicMaterial({ map: this.makePcScreenTexture() })
    );
    screen.material.toneMapped = false;
    screen.position.set(0, 1.24, 0.026);
    const neck = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.17, 0.05), plasticMat);
    neck.position.set(0, 0.865, 0);
    const baseIron = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.024, 0.2), metalMat);
    baseIron.position.set(0, 0.792, 0);
    monitorGroup.add(bezel, screen, neck, baseIron);
    pcStation.add(monitorGroup);

    // Keyboard, mouse, mug
    const keyboardBase = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.016, 0.17), plasticMat);
    keyboardBase.position.set(0, 0.8, 0.16);
    pcStation.add(keyboardBase);
    const keys = new THREE.Mesh(
      new THREE.PlaneGeometry(0.44, 0.15),
      new THREE.MeshBasicMaterial({ map: this.makeKeyboardTexture() })
    );
    keys.material.toneMapped = false;
    keys.rotation.x = -Math.PI / 2;
    keys.position.set(0, 0.8095, 0.16);
    pcStation.add(keys);

    const mouse = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.03, 0.11), plasticMat);
    mouse.position.set(0.33, 0.808, 0.17);
    pcStation.add(mouse);

    const mug = new THREE.Mesh(
      new THREE.CylinderGeometry(0.042, 0.038, 0.09, 14),
      new THREE.MeshLambertMaterial({ color: 0xd9cdb8 })
    );
    mug.position.set(-0.34, 0.838, 0.17);
    pcStation.add(mug);

    // Tower under the desk with a warm light strip
    const tower = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.47, 0.42), plasticMat);
    tower.position.set(-0.64, 0.245, 0);
    pcStation.add(tower);
    const towerLight = new THREE.Mesh(
      new THREE.BoxGeometry(0.012, 0.26, 0.008),
      new THREE.MeshBasicMaterial({ color: 0xe3c48c })
    );
    towerLight.position.set(-0.64, 0.26, 0.212);
    pcStation.add(towerLight);

    // Office chair tucked behind the desk
    const chair = new THREE.Group();
    chair.position.set(-0.3, 0, -0.68);
    const chairMat = new THREE.MeshLambertMaterial({ color: 0x3d362e });
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.07, 0.42), chairMat);
    seat.position.y = 0.45;
    const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.48, 0.06), chairMat);
    backrest.position.set(0, 0.71, -0.2);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.38, 10), metalMat);
    pole.position.y = 0.22;
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, 0.03, 14), metalMat);
    foot.position.y = 0.02;
    chair.add(seat, backrest, pole, foot);
    pcStation.add(chair);

    this.envGroup.add(pcStation);

    // 5. Outdoor Dumpster (for empty boxes & trash) + Cart Corral in parking lot
    this.dumpsterPos = new THREE.Vector3(-bounds.halfX + 1.2, 0, frontZ + 2.2);
    const dumpster = new THREE.Mesh(
      new THREE.BoxGeometry(1.6, 1.1, 1.0),
      new THREE.MeshLambertMaterial({ color: 0x166534 })
    );
    dumpster.position.set(this.dumpsterPos.x, 0.55, this.dumpsterPos.z);
    this.envGroup.add(dumpster);

    // Rebuild grid helper for Layout Mode
    this.clearGroup(this.gridHelperGroup);
    const grid = new THREE.GridHelper(Math.max(W, D), Math.max(W, D), 0x38bdf8, 0x64748b);
    grid.position.y = 0.03;
    this.gridHelperGroup.add(grid);
    this.gridHelperGroup.visible = this.layoutMode;
  }

  updateOpenSign() {
    if (!this.openSignSprite) return;
    const map = this.makeBadgeTexture(
      this.state.storeOpen ? 'OPEN' : 'CLOSED',
      this.state.storeOpen ? 'ОТКРЫТО' : 'ЗАКРЫТО',
      this.state.storeOpen ? '#15803d' : '#b91c1c',
      '#ffffff'
    );
    this.openSignSprite.material.map = map;
    this.openSignSprite.material.needsUpdate = true;
  }

  sharedGeo(key, build) {
    if (!this._geos) this._geos = new Map();
    if (!this._geos.has(key)) this._geos.set(key, build());
    return this._geos.get(key);
  }

  sharedMat(color) {
    if (!this._mats) this._mats = new Map();
    const key = color >>> 0;
    if (!this._mats.has(key)) this._mats.set(key, new THREE.MeshLambertMaterial({ color: key }));
    return this._mats.get(key);
  }

  makeProductPiece(prod) {
    const g = new THREE.Group();
    const mat = this.sharedMat(prod.color || 0xc8b89a);
    const paper = this.sharedMat(0xf6f1e8);
    const cap = this.sharedMat(0x2a2622);
    const shape = prod.shape || 'box';
    const add = (geo, material, x, y, z, sx = 1, sy = 1, sz = 1) => {
      const mesh = new THREE.Mesh(geo, material);
      mesh.position.set(x, y, z);
      mesh.scale.set(sx, sy, sz);
      g.add(mesh);
      return mesh;
    };
    if (shape === 'bottle') {
      add(this.sharedGeo('bottle', () => new THREE.CylinderGeometry(0.05, 0.055, 0.2, 10)), mat, 0, 0.1, 0);
      add(this.sharedGeo('cap', () => new THREE.CylinderGeometry(0.028, 0.028, 0.03, 8)), cap, 0, 0.215, 0);
    } else if (shape === 'carton') {
      add(this.sharedGeo('carton', () => new THREE.BoxGeometry(0.11, 0.2, 0.1)), paper, 0, 0.1, 0);
      add(this.sharedGeo('roof', () => new THREE.BoxGeometry(0.11, 0.04, 0.1)), mat, 0, 0.21, 0);
    } else if (shape === 'loaf') {
      add(this.sharedGeo('loaf', () => new THREE.BoxGeometry(0.22, 0.11, 0.1)), mat, 0, 0.055, 0);
      add(this.sharedGeo('loafband', () => new THREE.BoxGeometry(0.222, 0.032, 0.102)), paper, 0, 0.086, 0.002);
    } else if (shape === 'bag') {
      add(this.sharedGeo('bag', () => new THREE.BoxGeometry(0.14, 0.18, 0.07)), mat, 0, 0.09, 0);
      add(this.sharedGeo('bagtop', () => new THREE.BoxGeometry(0.09, 0.03, 0.055)), paper, 0, 0.19, 0);
    } else if (shape === 'fruit') {
      const fruit = this.sharedGeo('fruit', () => new THREE.SphereGeometry(0.048, 10, 8));
      add(fruit, mat, 0, 0.048, 0);
      add(fruit, mat, -0.045, 0.042, 0.02);
      add(fruit, mat, 0.042, 0.04, -0.018);
    } else if (shape === 'cup') {
      add(this.sharedGeo('cup', () => new THREE.CylinderGeometry(0.05, 0.042, 0.1, 10)), paper, 0, 0.05, 0);
      add(this.sharedGeo('lid', () => new THREE.CylinderGeometry(0.052, 0.052, 0.016, 10)), mat, 0, 0.108, 0);
    } else if (shape === 'bar') {
      add(this.sharedGeo('bar', () => new THREE.BoxGeometry(0.14, 0.04, 0.08)), mat, 0, 0.02, 0);
    } else if (shape === 'eggs') {
      add(this.sharedGeo('tray', () => new THREE.BoxGeometry(0.16, 0.04, 0.11)), paper, 0, 0.02, 0);
      const egg = this.sharedGeo('egg', () => new THREE.SphereGeometry(0.024, 8, 6));
      for (let i = 0; i < 5; i++) add(egg, mat, -0.055 + i * 0.027, 0.05, 0);
    } else if (shape === 'wedge') {
      add(this.sharedGeo('wedge', () => new THREE.CylinderGeometry(0.075, 0.075, 0.055, 3)), mat, 0, 0.03, 0);
    } else if (shape === 'roll') {
      const roll = add(this.sharedGeo('roll', () => new THREE.CylinderGeometry(0.055, 0.055, 0.12, 12)), paper, 0, 0.055, 0);
      roll.rotation.z = Math.PI / 2;
    } else if (shape === 'can') {
      add(this.sharedGeo('can', () => new THREE.CylinderGeometry(0.048, 0.048, 0.14, 12)), mat, 0, 0.07, 0);
      add(this.sharedGeo('canrim', () => new THREE.CylinderGeometry(0.05, 0.05, 0.012, 12)), paper, 0, 0.14, 0);
    } else {
      add(this.sharedGeo('pack', () => new THREE.BoxGeometry(0.12, 0.16, 0.075)), mat, 0, 0.08, 0);
      add(this.sharedGeo('stripe', () => new THREE.BoxGeometry(0.122, 0.032, 0.078)), paper, 0, 0.12, 0);
    }
    return g;
  }

  pieceBottom(shape) {
    if (shape === 'bar' || shape === 'eggs') return 0.0;
    if (shape === 'wedge') return 0.002;
    return 0;
  }

  buildFixtureMesh(fix) {
    const g = new THREE.Group();
    g.userData.fixtureId = fix.id;
    const isBroken = !!fix.broken;
    const isSelected = this.selectedFixtureId === fix.id;

    if (fix.type === 'shelf') {
      const frameMat = new THREE.MeshLambertMaterial({ color: isBroken ? 0x6b5a4a : 0xcfc7b8 });
      const plankMat = new THREE.MeshLambertMaterial({ color: isBroken ? 0x5a4a3c : 0xb7ada0 });

      const back = new THREE.Mesh(new THREE.BoxGeometry(1.85, 1.78, 0.06), frameMat);
      back.position.set(0, 0.94, -0.36);

      const sideGeo = new THREE.BoxGeometry(0.06, 1.82, 0.76);
      const sideL = new THREE.Mesh(sideGeo, frameMat);
      sideL.position.set(-0.9, 0.93, 0);
      const sideR = new THREE.Mesh(sideGeo, frameMat);
      sideR.position.set(0.9, 0.93, 0);

      const plinth = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.12, 0.76), plankMat);
      plinth.position.set(0, 0.06, 0);

      g.add(back, sideL, sideR, plinth);

      for (let tier = 0; tier < 4; tier++) {
        const plank = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.07, 0.7), plankMat);
        plank.position.set(0, 0.28 + tier * 0.42, 0);
        if (isBroken && tier === 2) plank.rotation.z = -0.12;
        const lip = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.05, 0.03), frameMat);
        lip.position.set(0, 0.30 + tier * 0.42, 0.355);
        g.add(plank, lip);
      }
    } else if (fix.type === 'fridge') {
      const shellMat = new THREE.MeshLambertMaterial({ color: isBroken ? 0xb7b9b3 : 0xd7d9d3 });
      // Open-front carcass built from panels so stock inside stays visible through the glass.
      const back = new THREE.Mesh(new THREE.BoxGeometry(1.88, 2.02, 0.08), shellMat);
      back.position.set(0, 1.02, -0.39);
      const left = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.02, 0.86), shellMat);
      left.position.set(-0.9, 1.02, 0);
      const right = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.02, 0.86), shellMat);
      right.position.set(0.9, 1.02, 0);
      const top = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.1, 0.86), shellMat);
      top.position.set(0, 1.98, 0);
      const bottom = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.14, 0.86), shellMat);
      bottom.position.set(0, 0.08, 0);
      const glassFront = new THREE.Mesh(
        new THREE.BoxGeometry(1.7, 1.7, 0.03),
        new THREE.MeshLambertMaterial({
          color: isBroken ? 0x6e787c : 0x9eb8c4,
          transparent: true,
          opacity: isBroken ? 0.45 : 0.28
        })
      );
      glassFront.position.set(0, 1.08, 0.44);
      const innerBack = new THREE.Mesh(
        new THREE.BoxGeometry(1.66, 1.66, 0.02),
        new THREE.MeshLambertMaterial({ color: isBroken ? 0x5c5c56 : 0xe8eae2 })
      );
      innerBack.position.set(0, 1.08, -0.33);
      const shelfBars = new THREE.Group();
      for (let i = 0; i < 3; i++) {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.03, 0.62), new THREE.MeshLambertMaterial({ color: 0x8f948d }));
        bar.position.set(0, 0.55 + i * 0.52, 0.02);
        shelfBars.add(bar);
      }
      const handle = new THREE.Mesh(
        new THREE.BoxGeometry(0.05, 0.6, 0.05),
        new THREE.MeshLambertMaterial({ color: 0x2a2823 })
      );
      handle.position.set(0.72, 1.1, 0.47);
      const sideSeam = new THREE.Mesh(
        new THREE.BoxGeometry(0.02, 1.55, 0.02),
        new THREE.MeshLambertMaterial({ color: 0x3a3c38 })
      );
      sideSeam.position.set(0.94, 1.08, 0.28);
      const frameTop = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.16, 0.06), new THREE.MeshLambertMaterial({ color: 0x3a3c38 }));
      frameTop.position.set(0, 1.95, 0.44);
      g.add(back, left, right, top, bottom, innerBack, shelfBars, glassFront, handle, sideSeam, frameTop);
    } else if (fix.type === 'register') {
      const counterBody = new THREE.MeshLambertMaterial({ color: isBroken ? 0x6b635a : 0xd9d2c4 });
      const darkTrim = new THREE.MeshLambertMaterial({ color: 0x2a2722 });
      const metal = new THREE.MeshLambertMaterial({ color: 0x8b8578 });

      const counter = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.86, 0.9), counterBody);
      counter.position.set(0, 0.47, 0);
      g.add(counter);

      const kick = new THREE.Mesh(new THREE.BoxGeometry(1.83, 0.12, 0.88), darkTrim);
      kick.position.set(0, 0.08, 0);
      const topPlate = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.05, 0.94), metal);
      topPlate.position.set(0, 0.925, 0);
      const belt = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.05, 0.6), new THREE.MeshLambertMaterial({ color: 0x1c1a17 }));
      belt.position.set(-0.32, 0.955, 0.02);
      const beltRail = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.03, 0.66), metal);
      beltRail.position.set(-0.32, 0.94, 0.02);

      // Scanner tower
      const scannerBase = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.2, 0.26), darkTrim);
      scannerBase.position.set(0.34, 1.05, 0.02);
      const scannerGlass = new THREE.Mesh(
        new THREE.BoxGeometry(0.26, 0.02, 0.16),
        new THREE.MeshBasicMaterial({ color: isBroken ? 0x8a3b30 : 0x9fb98a })
      );
      scannerGlass.position.set(0.34, 1.16, 0.02);
      scannerGlass.rotation.x = -0.25;

      // POS monitor facing the cashier
      const posStand = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.22, 0.05), darkTrim);
      posStand.position.set(0.62, 1.05, -0.28);
      const posHead = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.24, 0.05), darkTrim);
      posHead.position.set(0.62, 1.26, -0.28);
      const posScreen = new THREE.Mesh(
        new THREE.PlaneGeometry(0.29, 0.19),
        new THREE.MeshBasicMaterial({ color: isBroken ? 0x8a3b30 : 0xcbb27e })
      );
      posScreen.position.set(0.62, 1.26, -0.252);
      posScreen.material.toneMapped = false;

      // Card terminal
      const terminal = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.16, 0.08), darkTrim);
      terminal.position.set(0.14, 1.02, -0.3);
      terminal.rotation.x = -0.3;

      // Cash drawer front
      const drawer = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.28, 0.04), metal);
      drawer.position.set(-0.42, 0.62, 0.46);
      const drawerHandle = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.03, 0.03), darkTrim);
      drawerHandle.position.set(-0.42, 0.62, 0.49);

      g.add(kick, topPlate, beltRail, belt, scannerBase, scannerGlass, posStand, posHead, posScreen, terminal, drawer, drawerHandle);
    } else if (fix.type === 'rack') {
      const metal = new THREE.MeshLambertMaterial({ color: isBroken ? 0x6a6258 : 0x3e3b36 });
      const board = new THREE.MeshLambertMaterial({ color: isBroken ? 0x8a7b68 : 0xd7c7ae });
      const postGeo = new THREE.BoxGeometry(0.07, 1.92, 0.07);
      for (const [x, z] of [[-0.82, -0.32], [0.82, -0.32], [-0.82, 0.32], [0.82, 0.32]]) {
        const post = new THREE.Mesh(postGeo, metal);
        post.position.set(x, 0.96, z);
        g.add(post);
      }
      for (let tier = 0; tier < 3; tier++) {
        const beam = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.08, 0.72), board);
        beam.position.set(0, 0.32 + tier * 0.56, 0);
        g.add(beam);
      }
    } else if (fix.type === 'trashbin') {
      const bin = new THREE.Mesh(
        new THREE.CylinderGeometry(0.34, 0.29, 0.82, 14),
        new THREE.MeshLambertMaterial({ color: isBroken ? 0x5a5a55 : 0x53665c })
      );
      bin.position.set(0, 0.41, 0);
      const lid = new THREE.Mesh(
        new THREE.CylinderGeometry(0.36, 0.36, 0.06, 14),
        new THREE.MeshLambertMaterial({ color: 0x2f3a33 })
      );
      lid.position.set(0, 0.84, 0);
      g.add(bin, lid);
    }

    // Render stocked product items visually on shelf/fridge (one kind per tier)
    if ((fix.type === 'shelf' || fix.type === 'fridge') && !isBroken) {
      const slots = ensureFixtureSlots(fix).filter((s) => s.qty > 0);
      const tiers = fix.type === 'fridge' ? [1, 0, 2] : [2, 1, 3, 0];
      const per = 5;
      const spacing = 0.3;
      const isFridge = fix.type === 'fridge';
      const placeRow = (prod, tier, count) => {
        const shown = Math.min(per, count);
        const top = isFridge ? 0.565 + tier * 0.52 : 0.315 + tier * 0.42;
        for (let col = 0; col < shown; col++) {
          const item = this.makeProductPiece(prod);
          const x = -((shown - 1) * spacing) / 2 + col * spacing;
          item.position.set(x, top - this.pieceBottom(prod.shape) + 0.004, isFridge ? 0.06 : 0.08);
          g.add(item);
        }
      };
      const placeTag = (prod, tier) => {
        if (fix.type !== 'shelf') return;
        const price = this.state.prices?.[prod.id] ?? prod.marketPrice;
        const title = prod.name?.[this.state.lang] || prod.name?.ru || '';
        const tag = this.makeShelfTag(title, `$${Number(price).toFixed(2)}`);
        tag.position.set(0, 0.30 + tier * 0.42, 0.378);
        g.add(tag);
      };
      if (slots.length === 1) {
        const prod = PRODUCTS.find((p) => p.id === slots[0].productId);
        if (prod) {
          // Single kind spreads across tiers so the shelf looks full.
          const maxShown = Math.min(per * tiers.length, slots[0].qty);
          for (let i = 0; i < maxShown; i++) {
            const row = Math.floor(i / per);
            const col = i % per;
            const inRow = Math.min(per, maxShown - row * per);
            const tier = tiers[row];
            const item = this.makeProductPiece(prod);
            const top = isFridge ? 0.565 + tier * 0.52 : 0.315 + tier * 0.42;
            const x = -((inRow - 1) * spacing) / 2 + col * spacing;
            item.position.set(x, top - this.pieceBottom(prod.shape) + 0.004, isFridge ? 0.06 : 0.08);
            g.add(item);
          }
          if (!isFridge && maxShown > 0) {
            const price = this.state.prices?.[prod.id] ?? prod.marketPrice;
            const title = prod.name?.[this.state.lang] || prod.name?.ru || '';
            const tag = this.makeShelfTag(title, `$${Number(price).toFixed(2)}`);
            tag.position.set(0, 0.30 + tiers[0] * 0.42, 0.378);
            g.add(tag);
          }
        }
      } else {
        slots.forEach((s, idx) => {
          const prod = PRODUCTS.find((p) => p.id === s.productId);
          if (!prod) return;
          const tier = tiers[idx % tiers.length];
          placeRow(prod, tier, s.qty);
          placeTag(prod, tier);
        });
      }
    }

    // Render stored boxes on storage rack
    if (fix.type === 'rack' && Array.isArray(fix.boxes)) {
      fix.boxes.forEach((b, idx) => {
        const boxM = new THREE.Mesh(
          new THREE.BoxGeometry(0.48, 0.36, 0.48),
          new THREE.MeshLambertMaterial({ color: 0xc89d66 })
        );
        const tier = Math.floor(idx / 3);
        boxM.position.set(-0.5 + (idx % 3) * 0.5, 0.54 + tier * 0.56, 0);
        g.add(boxM);
      });
    }

    // Floating status badge above fixture
    let badgeTitle = '';
    let badgeSub = '';
    let bg = '#1e293b';
    let border = '#475569';

    const ru = this.state.lang !== 'en';
    if (isBroken) {
      badgeTitle = ru ? 'Сломано' : 'Broken';
      badgeSub = '';
      bg = '#7f1d1d';
      border = '#d98b74';
    } else if (fix.type === 'shelf' || fix.type === 'fridge') {
      const slots = ensureFixtureSlots(fix).filter((s) => s.qty > 0);
      const total = fixtureTotalQty(fix);
      if (slots.length > 0 && total > 0) {
        if (slots.length === 1) {
          const prod = PRODUCTS.find((p) => p.id === slots[0].productId);
          const price = this.state.prices[slots[0].productId] || prod?.marketPrice || 0;
          badgeTitle = `${prod?.icon || ''} ${total}/${FIXTURE_CAPACITY}`;
          badgeSub = `$${price.toFixed(2)}`;
        } else {
          const icons = slots
            .slice(0, 4)
            .map((s) => PRODUCTS.find((p) => p.id === s.productId)?.icon || '•')
            .join('');
          badgeTitle = `${icons} ${total}/${FIXTURE_CAPACITY}`;
          badgeSub = ru ? `${slots.length} вида` : `${slots.length} kinds`;
        }
        border = '#bfae8f';
      } else {
        badgeTitle = ru ? 'Пусто' : 'Empty';
        badgeSub = '';
        border = '#8b8274';
      }
    } else if (fix.type === 'register') {
      badgeTitle = ru ? 'Касса' : 'Register';
      badgeSub = '';
      bg = '#0f172a';
      border = '#93a87c';
    } else if (fix.type === 'rack') {
      badgeTitle = `Склад ${(fix.boxes || []).length}/6`;
      border = '#c9a76a';
    }

    if (badgeTitle) {
      const sp = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.makeBadgeTexture(badgeTitle, badgeSub, bg, isSelected ? '#facc15' : border)
        })
      );
      sp.name = 'badge';
      sp.scale.set(0.62, 0.24, 1);
      sp.position.set(0, 2.05, 0);
      sp.material.depthTest = false;
      g.add(sp);
    }

    // Selection outline ring in Layout Mode
    if (isSelected) {
      const selRing = new THREE.Mesh(
        new THREE.RingGeometry(1.05, 1.22, 24),
        new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide })
      );
      selRing.rotation.x = -Math.PI / 2;
      selRing.position.y = 0.04;
      g.add(selRing);
    }

    g.position.set(fix.gx, 0, fix.gz);
    g.rotation.y = (fix.rot || 0) * (Math.PI / 2);
    return g;
  }

  syncFixtures() {
    this.clearGroup(this.fixtureGroup);
    this.fixtureMeshes.clear();
    for (const fix of this.state.fixtures) {
      const mesh = this.buildFixtureMesh(fix);
      this.fixtureGroup.add(mesh);
      this.fixtureMeshes.set(fix.id, mesh);
    }
  }

  syncMesses() {
    this.clearGroup(this.messGroup);
    this.messMeshes.clear();

    for (const m of this.state.messes) {
      const g = new THREE.Group();
      if (m.kind === 'trash') {
        const paperMat = new THREE.MeshLambertMaterial({ color: 0xd9d2c4 });
        const bagMat = new THREE.MeshLambertMaterial({ color: 0x55504a });
        const bag = new THREE.Mesh(new THREE.DodecahedronGeometry(0.3, 0), bagMat);
        bag.position.y = 0.22;
        const crumple = new THREE.Mesh(new THREE.IcosahedronGeometry(0.11, 0), paperMat);
        crumple.position.set(0.3, 0.1, 0.14);
        const crumple2 = new THREE.Mesh(new THREE.IcosahedronGeometry(0.085, 0), paperMat);
        crumple2.position.set(-0.26, 0.08, 0.2);
        const canMat = new THREE.MeshLambertMaterial({ color: 0xa8624a });
        const can = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.16, 10), canMat);
        can.rotation.z = Math.PI / 2;
        can.position.set(0.14, 0.07, -0.28);
        g.add(bag, crumple, crumple2, can);
      } else if (m.kind === 'dirt') {
        const stainMat = new THREE.MeshLambertMaterial({ color: 0x7a6a56, transparent: true, opacity: 0.5 });
        const puddle = new THREE.Mesh(new THREE.CircleGeometry(0.62, 16), stainMat);
        puddle.rotation.x = -Math.PI / 2;
        puddle.position.y = 0.028;
        const puddle2 = new THREE.Mesh(new THREE.CircleGeometry(0.28, 12), stainMat);
        puddle2.rotation.x = -Math.PI / 2;
        puddle2.position.set(0.42, 0.027, -0.3);
        g.add(puddle, puddle2);
      } else if (m.kind === 'cart') {
        const chromeMat = new THREE.MeshLambertMaterial({ color: 0x9a958a });
        const basketMat = new THREE.MeshLambertMaterial({ color: 0x8f8b80 });
        const cart = new THREE.Group();
        const basket = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.42, 0.88), basketMat);
        basket.position.y = 0.62;
        const handle = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.05, 0.05), chromeMat);
        handle.position.set(0, 0.95, -0.44);
        const wheelGeo = new THREE.CylinderGeometry(0.07, 0.07, 0.05, 10);
        [[-0.26, 0.36], [0.26, 0.36], [-0.26, -0.36], [0.26, -0.36]].forEach(([x, z]) => {
          const wheel = new THREE.Mesh(wheelGeo, chromeMat);
          wheel.rotation.z = Math.PI / 2;
          wheel.position.set(x, 0.07, z);
          cart.add(wheel);
        });
        cart.add(basket, handle);
        cart.rotation.y = 0.4;
        g.add(cart);
      } else if (m.kind === 'window') {
        const shardMat = new THREE.MeshBasicMaterial({ color: 0xdfe6e4, transparent: true, opacity: 0.55 });
        const shardA = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.03, 0.02), shardMat);
        shardA.position.set(0.1, 1.62, 0.02);
        shardA.rotation.z = 0.62;
        const shardB = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.03, 0.02), shardMat);
        shardB.position.set(-0.12, 1.42, 0.02);
        shardB.rotation.z = -0.4;
        const shardC = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.03, 0.02), shardMat);
        shardC.position.set(0.22, 1.24, 0.02);
        shardC.rotation.z = -0.95;
        g.add(shardA, shardB, shardC);
      } else if (m.kind === 'light') {
        const bulb = new THREE.Mesh(
          new THREE.BoxGeometry(0.36, 0.05, 0.16),
          new THREE.MeshBasicMaterial({ color: 0xe8d8a8 })
        );
        bulb.position.y = 3.2;
        bulb.rotation.z = 0.08;
        g.add(bulb);
      }

      const ruTag = this.state.lang !== 'en';
      const tagMap = {
        trash: [ruTag ? 'Мусор' : 'Trash', ''],
        dirt: [ruTag ? 'Пятно' : 'Spill', ''],
        cart: [ruTag ? 'Тележка' : 'Cart', ''],
        window: [ruTag ? 'Окно' : 'Window', ''],
        light: [ruTag ? 'Лампа' : 'Light', '']
      };
      const [t1, t2] = tagMap[m.kind] || ['!', ''];
      const sp = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.makeBadgeTexture(t1, t2, '#211d19', '#cf9a6a')
        })
      );
      sp.name = 'badge';
      sp.scale.set(0.66, 0.25, 1);
      sp.position.y = m.kind === 'light' ? 2.55 : 0.95;
      g.add(sp);

      g.position.set(m.x, 0, m.z);
      this.messGroup.add(g);
      this.messMeshes.set(m.id, g);
    }
  }

  syncBoxes() {
    this.clearGroup(this.boxGroup);
    this.boxMeshes.clear();

    for (const b of this.state.looseBoxes) {
      const prod = PRODUCTS.find((p) => p.id === b.productId);
      const g = new THREE.Group();
      const carton = new THREE.Mesh(
        new THREE.BoxGeometry(0.56, 0.44, 0.56),
        new THREE.MeshLambertMaterial({ color: 0xc69760 })
      );
      carton.position.y = 0.22;
      carton.castShadow = true;
      g.add(carton);

      const sp = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.makeBadgeTexture(
            `📦 ${prod?.icon || ''} ×${b.qty}`,
            prod?.name[this.state.lang] || b.productId,
            '#292524',
            '#c9a76a'
          )
        })
      );
      sp.name = 'badge';
      sp.scale.set(0.86, 0.33, 1);
      sp.position.y = 0.8;
      g.add(sp);

      g.position.set(b.x, 0, b.z);
      this.boxGroup.add(g);
      this.boxMeshes.set(b.id, g);
    }

    // Update player first-person carried box viewmodel
    this.clearGroup(this.carriedBoxGroup);
    if (this.state.carriedBox) {
      const cb = this.state.carriedBox;
      const prod = PRODUCTS.find((p) => p.id === cb.productId);
      const boxMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.46, 0.3, 0.38),
        new THREE.MeshLambertMaterial({ color: cb.qty > 0 ? 0xc69760 : 0x78716c })
      );
      boxMesh.position.set(0.28, -0.34, -0.68);
      boxMesh.rotation.y = -0.18;
      this.carriedBoxGroup.add(boxMesh);

      if (prod && cb.qty > 0) {
        const cap = new THREE.Mesh(
          new THREE.BoxGeometry(0.22, 0.08, 0.22),
          new THREE.MeshBasicMaterial({ color: prod.color })
        );
        cap.position.set(0.28, -0.17, -0.68);
        this.carriedBoxGroup.add(cap);
      }
    }
  }

  syncAllFromState() {
    this.updateOpenSign();
    this.syncFixtures();
    this.syncMesses();
    this.syncBoxes();
  }

  // Create or update low-poly humanoid NPC (Customers & Hired Staff)
  upsertNpcVisual(id, x, z, rotY, shirtColor, bubbleText = '', isStaff = false) {
    let g = this.npcMeshes.get(id);
    if (!g) {
      g = new THREE.Group();
      const torso = new THREE.Mesh(
        new THREE.CylinderGeometry(0.24, 0.28, 0.88, 8),
        new THREE.MeshLambertMaterial({ color: shirtColor })
      );
      torso.position.y = 0.78;
      torso.castShadow = true;

      const legs = new THREE.Mesh(
        new THREE.CylinderGeometry(0.2, 0.18, 0.42, 8),
        new THREE.MeshLambertMaterial({ color: 0x1e293b })
      );
      legs.position.y = 0.21;

      const head = new THREE.Mesh(
        new THREE.SphereGeometry(0.21, 10, 8),
        new THREE.MeshLambertMaterial({ color: 0xfcd3b6 })
      );
      head.position.y = 1.44;

      const hair = new THREE.Mesh(
        new THREE.SphereGeometry(0.215, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.55),
        new THREE.MeshLambertMaterial({ color: 0x4a3b2c })
      );
      hair.position.y = 1.47;

      const armGeo = new THREE.CylinderGeometry(0.045, 0.04, 0.6, 6);
      const armMat = new THREE.MeshLambertMaterial({ color: shirtColor });
      const armL = new THREE.Mesh(armGeo, armMat);
      armL.position.set(-0.25, 0.82, 0);
      armL.rotation.z = 0.12;
      const armR = new THREE.Mesh(armGeo, armMat);
      armR.position.set(0.25, 0.82, 0);
      armR.rotation.z = -0.12;

      const shoeGeo = new THREE.BoxGeometry(0.16, 0.08, 0.26);
      const shoeMat = new THREE.MeshLambertMaterial({ color: 0x26221d });
      const shoeL = new THREE.Mesh(shoeGeo, shoeMat);
      shoeL.position.set(-0.1, 0.04, 0.04);
      const shoeR = new THREE.Mesh(shoeGeo, shoeMat);
      shoeR.position.set(0.1, 0.04, 0.04);

      const bubble = new THREE.Sprite(new THREE.SpriteMaterial());
      bubble.scale.set(0.92, 0.35, 1);
      bubble.position.y = 1.98;
      bubble.name = 'bubble';

      g.add(legs, torso, head, hair, armL, armR, shoeL, shoeR, bubble);
      this.npcGroup.add(g);
      this.npcMeshes.set(id, g);
    }

    g.position.set(x, 0, z);
    g.rotation.y = rotY;

    const bubble = g.getObjectByName('bubble');
    if (bubble) {
      if (bubbleText) {
        bubble.visible = true;
        if (bubble.userData.lastText !== bubbleText) {
          bubble.userData.lastText = bubbleText;
          bubble.material.map = this.makeBadgeTexture(
            bubbleText,
            '',
            isStaff ? '#064e3b' : '#1e293b',
            isStaff ? '#34d399' : '#fbbf24'
          );
          bubble.material.needsUpdate = true;
        }
      } else {
        bubble.visible = false;
      }
    }
  }

  removeStaleNpcs(activeIdsSet) {
    for (const [id, mesh] of this.npcMeshes.entries()) {
      if (!activeIdsSet.has(id)) {
        this.npcGroup.remove(mesh);
        this.npcMeshes.delete(id);
      }
    }
  }

  updateDayNightLighting() {
    const mins = this.state.timeMinutes;
    // Daylight 08:00 (480) -> Dusk 19:00 (1140) -> Night 21:00 (1260)
    const t = Math.max(0, Math.min(1, (mins - 960) / 280));
    const skyDay = new THREE.Color(0xd2d9d6);
    const skyNight = new THREE.Color(0x1b1d1f);
    const currentSky = skyDay.clone().lerp(skyNight, t);
    if (this.scene.background && this.scene.background.copy) this.scene.background.copy(currentSky);
    this.scene.fog.color.copy(currentSky);
    if (this.skyDome) {
      const domeTint = new THREE.Color(0xffffff).lerp(new THREE.Color(0x2b2f33), t);
      this.skyDome.material.color.copy(domeTint);
    }

    this.sunLight.intensity = 1.15 * (1 - t * 0.85);
    this.ambientLight.intensity = 0.62 - t * 0.24;

    // Broken ceiling light flickers until repaired!
    const hasBrokenLight = this.state.messes.some((m) => m.kind === 'light');
    if (hasBrokenLight) {
      this.storeInteriorLight.intensity = Math.random() < 0.08 ? 0.2 : 0.66;
    } else {
      this.storeInteriorLight.intensity = 0.78;
    }
  }

  movePlayer(moveX, moveZ, dt, speedBoost = 1.0) {
    if (this.layoutMode) return;
    if (!this.walkVel) this.walkVel = new THREE.Vector3();
    const len = Math.hypot(moveX, moveZ);
    const wish = new THREE.Vector3();
    if (len > 0.04) {
      const walk = 2.15 * speedBoost;
      const forward = new THREE.Vector3(-Math.sin(this.playerYaw), 0, -Math.cos(this.playerYaw));
      const right = new THREE.Vector3(Math.cos(this.playerYaw), 0, -Math.sin(this.playerYaw));
      wish.addScaledVector(right, (moveX / len) * walk);
      wish.addScaledVector(forward, (-moveZ / len) * walk);
    }
    const rate = wish.lengthSq() > 0.001 ? 5.2 : 8.5;
    this.walkVel.lerp(wish, 1 - Math.exp(-rate * Math.min(dt, 0.05)));
    if (this.walkVel.lengthSq() < 0.0008) {
      this.walkVel.set(0, 0, 0);
      return;
    }

    const next = this.playerPos.clone();
    next.addScaledVector(this.walkVel, dt);

    // Clamp to playable Store + Parking area with doorway check
    const bounds = getStoreBounds(this.state.storeTier);
    next.x = Math.max(-bounds.halfX - 2.5, Math.min(bounds.halfX + 2.5, next.x));
    next.z = Math.max(-bounds.halfZ + 0.55, Math.min(bounds.halfZ + 8.5, next.z));

    // Storefront wall collision except doorway (-1.65 .. 1.65)
    const wallZ = bounds.halfZ;
    const wasInside = this.playerPos.z < wallZ;
    const nowInside = next.z < wallZ;
    if (wasInside !== nowInside && Math.abs(next.x) > 1.55) {
      next.z = wasInside ? wallZ - 0.35 : wallZ + 0.35;
    }
    if (nowInside) {
      next.x = Math.max(-bounds.halfX + 0.55, Math.min(bounds.halfX - 0.55, next.x));
    }

    this.playerPos.copy(next);
  }

  screenToGrid(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hitPoint = new THREE.Vector3();
    if (this.raycaster.ray.intersectPlane(this.groundPlane, hitPoint)) {
      const bounds = getStoreBounds(this.state.storeTier);
      const snap = (n) => Math.round(n * 10) / 10;
      const gx = Math.max(-bounds.halfX - 1.5, Math.min(bounds.halfX + 1.5, snap(hitPoint.x)));
      const gz = Math.max(-bounds.halfZ - 0.4, Math.min(bounds.halfZ + 7.2, snap(hitPoint.z)));
      return { gx, gz, raw: hitPoint };
    }
    return null;
  }

  pickFixtureAtScreen(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.fixtureGroup.children, true);
    for (const h of hits) {
      let cur = h.object;
      while (cur && !cur.userData.fixtureId) {
        cur = cur.parent;
      }
      if (cur && cur.userData.fixtureId) {
        return cur.userData.fixtureId;
      }
    }
    return null;
  }

  isCachedTexture(tex) {
    if (!tex) return false;
    for (const v of this.labelTextureCache.values()) {
      if (v === tex) return true;
    }
    return false;
  }

  disposeObject(root) {
    if (!root || !root.traverse) return;
    root.traverse((node) => {
      if (node.geometry) node.geometry.dispose();
      const mats = !node.material ? [] : Array.isArray(node.material) ? node.material : [node.material];
      for (const m of mats) {
        if (m.map && !this.isCachedTexture(m.map)) m.map.dispose();
        if (typeof m.dispose === 'function') m.dispose();
      }
    });
  }

  clearGroup(group) {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      this.disposeObject(child);
    }
  }

  cullLabels() {
    const showAll = this.layoutMode;
    const fx = -Math.sin(this.playerYaw);
    const fz = -Math.cos(this.playerYaw);
    const apply = (mesh, x, z, limit) => {
      const badge = mesh.getObjectByName('badge');
      if (!badge) return;
      const dx = x - this.playerPos.x;
      const dz = z - this.playerPos.z;
      const dist = Math.hypot(dx, dz);
      const ahead = dx * fx + dz * fz;
      badge.visible = showAll || (dist > 2.6 && dist < limit && ahead > 0.2);
      if (!badge.visible) return;
      const s = showAll ? 0.7 : Math.min(0.72, 0.34 + dist * 0.05);
      badge.scale.set(s * 0.85, s * 0.32, 1);
    };
    for (const [id, mesh] of this.fixtureMeshes) {
      const fix = this.state.fixtures.find((f) => f.id === id);
      if (fix) apply(mesh, fix.gx, fix.gz, 6.2);
    }
    for (const [id, mesh] of this.messMeshes) {
      const m = this.state.messes.find((x) => x.id === id);
      if (m) apply(mesh, m.x, m.z, 7);
    }
    for (const [id, mesh] of this.boxMeshes) {
      const b = this.state.looseBoxes.find((x) => x.id === id);
      if (b) apply(mesh, b.x, b.z, 8);
    }
  }

  render() {
    this.updateDayNightLighting();
    this.cullLabels();
    if (this.targetRing.visible) {
      const s = 1 + Math.sin(performance.now() * 0.008) * 0.08;
      this.targetRing.scale.set(s, s, s);
    }
    this.playerMarker.visible = this.layoutMode || this.state.settings.cameraMode === 'iso';
    this.playerMarker.position.x = this.playerPos.x;
    this.playerMarker.position.z = this.playerPos.z;
    this.playerMarker.rotation.y = this.playerYaw;
    this.gridHelperGroup.visible = this.layoutMode;
    this.carriedBoxGroup.visible = !this.layoutMode && this.state.settings.cameraMode === 'walk';

    if (this.layoutMode || this.state.settings.cameraMode === 'iso') {
      const zoom = this.layoutMode ? this.layoutZoom : 15;
      const cx = this.layoutMode ? this.layoutPan.x : this.playerPos.x * 0.35;
      const cz = this.layoutMode ? this.layoutPan.y : this.playerPos.z * 0.35;
      this.camera.position.set(cx, zoom, cz + zoom * 0.62);
      this.camera.lookAt(cx, 0, cz);
    } else {
      this.camera.position.copy(this.playerPos);
      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.y = this.playerYaw;
      this.camera.rotation.x = this.playerPitch;
      this.camera.rotation.z = 0;
    }

    this.renderer.render(this.scene, this.camera);
  }
}
