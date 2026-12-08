import * as THREE from 'three';
import { PRODUCTS, COSMETIC_THEMES } from './data.js';
import { getStoreBounds } from './state.js';

export class StoreWorld3D {
  constructor(canvas, state) {
    this.canvas = canvas;
    this.state = state;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: window.devicePixelRatio < 2,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = false;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x88b9e6);
    this.scene.fog = new THREE.Fog(0x88b9e6, 26, 56);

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
    this.ambientLight = new THREE.AmbientLight(0xfff8ed, 0.72);
    this.sunLight = new THREE.DirectionalLight(0xfff4d6, 1.05);
    this.sunLight.position.set(10, 22, 14);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 48;
    this.sunLight.shadow.camera.left = -16;
    this.sunLight.shadow.camera.right = 16;
    this.sunLight.shadow.camera.top = 16;
    this.sunLight.shadow.camera.bottom = -16;

    this.storeInteriorLight = new THREE.PointLight(0xfff7e6, 0.85, 24);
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

  makeScreenTexture() {
    const key = 'pc-screen-v2';
    if (this.labelTextureCache.has(key)) return this.labelTextureCache.get(key);
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 304;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#12110f';
    ctx.fillRect(0, 0, 512, 304);
    ctx.fillStyle = '#1c1a17';
    ctx.fillRect(0, 0, 512, 44);
    ctx.fillStyle = '#e7c27a';
    ctx.font = '600 22px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText('MarketOS', 20, 23);
    ctx.fillStyle = '#d7f08a';
    ctx.beginPath();
    ctx.arc(478, 22, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#b7ad9f';
    ctx.font = '500 15px system-ui, sans-serif';
    ctx.fillText(this.state.lang === 'en' ? 'Orders' : 'Закупки', 20, 76);
    ctx.fillText(this.state.lang === 'en' ? 'Prices' : 'Цены', 140, 76);
    ctx.fillText(this.state.lang === 'en' ? 'Staff' : 'Персонал', 240, 76);
    ctx.strokeStyle = 'rgba(231,194,122,0.5)';
    ctx.lineWidth = 2;
    ctx.strokeRect(18, 58, 100, 32);
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = '#221f1b';
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(20 + i * 160, 112, 144, 84, 10);
      else ctx.rect(20 + i * 160, 112, 144, 84);
      ctx.fill();
      ctx.fillStyle = '#b7ad9f';
      ctx.fillRect(34 + i * 160, 128, 88, 8);
      ctx.fillStyle = '#d7f08a';
      ctx.fillRect(34 + i * 160, 148, 52 + i * 18, 8);
      ctx.fillStyle = 'rgba(231,194,122,0.55)';
      ctx.fillRect(34 + i * 160, 170, 70, 8);
    }
    ctx.strokeStyle = 'rgba(215,240,138,0.6)';
    ctx.beginPath();
    ctx.moveTo(24, 268);
    for (let x = 24; x <= 488; x += 22) {
      ctx.lineTo(x, 250 - Math.abs(Math.sin(x * 0.09)) * 34);
    }
    ctx.stroke();
    const tex = new THREE.CanvasTexture(c);
    if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    this.labelTextureCache.set(key, tex);
    return tex;
  }

  setTarget(x, z, visible) {
    this.targetRing.visible = !!visible;
    if (visible) this.targetRing.position.set(x, 0.045, z);
  }

  makeBadgeTexture(text, subText = '', bgColor = '#1e293b', borderColor = '#38bdf8') {
    const key = `${text}|${subText}|${bgColor}|${borderColor}`;
    if (this.labelTextureCache.has(key)) return this.labelTextureCache.get(key);

    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 96;
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgba(18, 16, 14, 0.92)';
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 3;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(6, 10, 244, 76, 22);
    } else {
      ctx.rect(6, 10, 244, 76);
    }
    ctx.fill();
    ctx.stroke();

    const fit = (label, maxWidth, startSize, weight) => {
      let size = startSize;
      ctx.font = `${weight} ${size}px system-ui, sans-serif`;
      while (size > 14 && ctx.measureText(label).width > maxWidth) {
        size -= 2;
        ctx.font = `${weight} ${size}px system-ui, sans-serif`;
      }
      return size;
    };
    ctx.fillStyle = '#f6f1e8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    fit(text, 228, 28, 'bold');
    ctx.fillText(text, 128, subText ? 34 : 48);

    if (subText) {
      ctx.fillStyle = '#cbd5e1';
      fit(subText, 228, 20, '600');
      ctx.fillText(subText, 128, 68);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.needsUpdate = true;
    this.labelTextureCache.set(key, tex);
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
        map: this.makeBadgeTexture('📦 DROP', this.state.lang === 'en' ? 'Deliveries' : 'Разгрузка', '#292524', '#fbbf24')
      })
    );
    dropOff.scale.set(1.35, 0.48, 1);
    dropOff.position.set(-1.6, 1.15, frontZ + 1.7);
    this.envGroup.add(dropOff);

    // 4. Management PC Desk in backroom corner
    this.pcDeskPos = new THREE.Vector3(bounds.halfX - 1.4, 0, backZ + 1.0);
    const deskGroup = new THREE.Group();
    deskGroup.position.copy(this.pcDeskPos);

    const woodMat = new THREE.MeshLambertMaterial({ color: 0x6b4226 });
    const darkMat = new THREE.MeshLambertMaterial({ color: 0x1c1a17 });
    const deskTop = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.07, 0.8), woodMat);
    deskTop.position.y = 0.78;
    const legGeo = new THREE.BoxGeometry(0.07, 0.78, 0.07);
    for (const [lx, lz] of [[-0.78, -0.32], [0.78, -0.32], [-0.78, 0.32], [0.78, 0.32]]) {
      const leg = new THREE.Mesh(legGeo, darkMat);
      leg.position.set(lx, 0.39, lz);
      deskGroup.add(leg);
    }
    const backPanel = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.4, 0.04), woodMat);
    backPanel.position.set(0, 0.5, -0.36);

    // Monitor: dark bezel + glowing screen facing the player (into the store)
    const screenTex = this.makeScreenTexture();
    const monitor = new THREE.Group();
    monitor.position.set(0, 0.815, -0.2);
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.56, 0.05), darkMat);
    bezel.position.y = 0.62;
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.78, 0.46),
      new THREE.MeshBasicMaterial({ map: screenTex })
    );
    screen.position.set(0, 0.62, 0.028);
    const stand = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.34, 0.07), darkMat);
    stand.position.y = 0.17;
    const standBase = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.025, 0.24), darkMat);
    standBase.position.y = 0.012;
    monitor.add(bezel, screen, stand, standBase);
    monitor.rotation.x = -0.05;
    this.pcScreenMat = screen.material;

    // Keyboard + mouse + PC tower
    const keyboard = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.03, 0.2), darkMat);
    keyboard.position.set(0, 0.83, 0.16);
    const mouse = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), darkMat);
    mouse.scale.set(1, 0.62, 1.3);
    mouse.position.set(0.42, 0.83, 0.16);
    const tower = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.5, 0.48), darkMat);
    tower.position.set(0.64, 0.25, 0.08);
    const towerLed = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, 0.03, 0.012),
      new THREE.MeshBasicMaterial({ color: 0xd7f08a })
    );
    towerLed.position.set(0.64, 0.42, 0.33);

    deskGroup.add(deskTop, backPanel, monitor, keyboard, mouse, tower, towerLed);
    this.envGroup.add(deskGroup);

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

  buildFixtureMesh(fix) {
    const g = new THREE.Group();
    g.userData.fixtureId = fix.id;
    const isBroken = !!fix.broken;
    const isSelected = this.selectedFixtureId === fix.id;

    if (fix.type === 'shelf') {
      const frameColor = isBroken ? 0x6b4c3b : 0xe2e8f0;
      const back = new THREE.Mesh(
        new THREE.BoxGeometry(1.85, 1.85, 0.12),
        new THREE.MeshLambertMaterial({ color: frameColor })
      );
      back.position.set(0, 0.92, -0.35);
      back.castShadow = true;
      g.add(back);

      for (let tier = 0; tier < 4; tier++) {
        const plank = new THREE.Mesh(
          new THREE.BoxGeometry(1.85, 0.06, 0.78),
          new THREE.MeshLambertMaterial({ color: isBroken ? 0x57534e : 0x94a3b8 })
        );
        plank.position.set(0, 0.25 + tier * 0.45, 0);
        if (isBroken && tier === 2) plank.rotation.z = -0.18; // crooked broken shelf!
        g.add(plank);
      }
    } else if (fix.type === 'fridge') {
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(1.88, 2.05, 0.88),
        new THREE.MeshLambertMaterial({ color: isBroken ? 0x475569 : 0x0284c7 })
      );
      body.position.set(0, 1.02, 0);
      body.castShadow = true;
      const glassFront = new THREE.Mesh(
        new THREE.BoxGeometry(1.74, 1.72, 0.06),
        new THREE.MeshBasicMaterial({
          color: isBroken ? 0x334155 : 0xe0f2fe,
          transparent: true,
          opacity: 0.55
        })
      );
      glassFront.position.set(0, 1.05, 0.43);
      g.add(body, glassFront);
    } else if (fix.type === 'register') {
      // L-shaped Checkout Counter + Conveyor Belt + Scanner + POS Terminal + Drawer
      const counter = new THREE.Mesh(
        new THREE.BoxGeometry(1.85, 0.92, 0.9),
        new THREE.MeshLambertMaterial({ color: isBroken ? 0x57534e : 0x334155 })
      );
      counter.position.set(0, 0.46, 0);
      counter.castShadow = true;

      const belt = new THREE.Mesh(
        new THREE.BoxGeometry(1.25, 0.06, 0.62),
        new THREE.MeshLambertMaterial({ color: 0x111827 })
      );
      belt.position.set(-0.22, 0.94, 0);

      const scannerScreen = new THREE.Mesh(
        new THREE.BoxGeometry(0.36, 0.34, 0.28),
        new THREE.MeshLambertMaterial({ color: isBroken ? 0x7f1d1d : 0x22c55e })
      );
      scannerScreen.position.set(0.62, 1.1, -0.12);

      g.add(counter, belt, scannerScreen);
    } else if (fix.type === 'rack') {
      const rack = new THREE.Mesh(
        new THREE.BoxGeometry(1.85, 1.95, 0.85),
        new THREE.MeshLambertMaterial({ color: 0xb45309, wireframe: false })
      );
      rack.position.set(0, 0.97, 0);
      g.add(rack);
    } else if (fix.type === 'trashbin') {
      const bin = new THREE.Mesh(
        new THREE.CylinderGeometry(0.35, 0.28, 0.85, 10),
        new THREE.MeshLambertMaterial({ color: 0x0f766e })
      );
      bin.position.set(0, 0.42, 0);
      g.add(bin);
    }

    // Render stocked product items visually on shelf/fridge
    if ((fix.type === 'shelf' || fix.type === 'fridge') && fix.productId && fix.qty > 0 && !isBroken) {
      const prod = PRODUCTS.find((p) => p.id === fix.productId);
      if (prod) {
        const itemMat = new THREE.MeshLambertMaterial({ color: prod.color });
        const maxShown = Math.min(24, fix.qty);
        for (let i = 0; i < maxShown; i++) {
          const tier = Math.floor(i / 6);
          const col = i % 6;
          const itemMesh = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.26, 0.22), itemMat);
          itemMesh.position.set(-0.68 + col * 0.27, 0.41 + tier * 0.45, 0.12);
          g.add(itemMesh);
        }
      }
    }

    // Render stored boxes on storage rack
    if (fix.type === 'rack' && Array.isArray(fix.boxes)) {
      fix.boxes.forEach((b, idx) => {
        const boxM = new THREE.Mesh(
          new THREE.BoxGeometry(0.48, 0.36, 0.48),
          new THREE.MeshLambertMaterial({ color: 0xc89d66 })
        );
        boxM.position.set(-0.55 + (idx % 3) * 0.55, 0.35 + Math.floor(idx / 3) * 0.65, 0.08);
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
      badgeTitle = ru ? '🔧 СЛОМАНО' : '🔧 BROKEN';
      badgeSub = ru ? 'Удерживайте ремонт' : 'Hold to repair';
      bg = '#7f1d1d';
      border = '#f87171';
    } else if (fix.type === 'shelf' || fix.type === 'fridge') {
      if (fix.productId && fix.qty > 0) {
        const prod = PRODUCTS.find((p) => p.id === fix.productId);
        const price = this.state.prices[fix.productId] || prod?.marketPrice || 0;
        badgeTitle = `${prod?.icon || ''} ${fix.qty}/24`;
        badgeSub = `$${price.toFixed(2)}`;
        border = '#38bdf8';
      } else {
        badgeTitle = fix.type === 'fridge' ? (ru ? '❄️ Пусто' : '❄️ Empty') : ru ? '🗄️ Пусто' : '🗄️ Empty';
        badgeSub = ru ? 'Нужна выкладка' : 'Needs stock';
        border = '#94a3b8';
      }
    } else if (fix.type === 'register') {
      badgeTitle = ru ? '📠 КАССА' : '📠 REGISTER';
      badgeSub = ru ? 'Оплата' : 'Checkout';
      bg = '#0f172a';
      border = '#22c55e';
    } else if (fix.type === 'rack') {
      badgeTitle = `📦 Склад (${(fix.boxes || []).length}/6)`;
      border = '#f59e0b';
    }

    if (badgeTitle) {
      const sp = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.makeBadgeTexture(badgeTitle, badgeSub, bg, isSelected ? '#facc15' : border)
        })
      );
      sp.name = 'badge';
      sp.scale.set(1.05, 0.4, 1);
      sp.position.set(0, 2.15, 0);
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
        const carton = new THREE.Mesh(
          new THREE.BoxGeometry(0.44, 0.34, 0.44),
          new THREE.MeshLambertMaterial({ color: 0xc69760 })
        );
        carton.position.y = 0.17;
        carton.rotation.y = 0.35;
        const can = new THREE.Mesh(
          new THREE.CylinderGeometry(0.07, 0.07, 0.16, 8),
          new THREE.MeshLambertMaterial({ color: 0x94a3b8 })
        );
        can.position.set(0.32, 0.08, 0.1);
        const crumpled = new THREE.Mesh(
          new THREE.SphereGeometry(0.09, 7, 6),
          new THREE.MeshLambertMaterial({ color: 0xe7e5e4 })
        );
        crumpled.position.set(-0.3, 0.07, -0.06);
        g.add(carton, can, crumpled);
      } else if (m.kind === 'dirt') {
        const puddle = new THREE.Mesh(
          new THREE.CircleGeometry(0.68, 12),
          new THREE.MeshBasicMaterial({ color: 0x5c4033 })
        );
        puddle.rotation.x = -Math.PI / 2;
        puddle.position.y = 0.025;
        g.add(puddle);
      } else if (m.kind === 'cart') {
        const basket = new THREE.Mesh(
          new THREE.BoxGeometry(0.65, 0.5, 0.92),
          new THREE.MeshLambertMaterial({ color: 0xdc2626, wireframe: false })
        );
        basket.position.y = 0.52;
        basket.rotation.y = 0.4;
        g.add(basket);
      } else if (m.kind === 'window') {
        const shardMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });
        const shardA = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.045, 0.03), shardMat);
        shardA.position.y = 1.7;
        shardA.rotation.z = 0.7;
        const shardB = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.045, 0.03), shardMat);
        shardB.position.y = 1.7;
        shardB.rotation.z = -0.55;
        g.add(shardA, shardB);
      } else if (m.kind === 'light') {
        const bulb = new THREE.Mesh(
          new THREE.BoxGeometry(0.42, 0.08, 0.22),
          new THREE.MeshBasicMaterial({ color: 0xfbbf24 })
        );
        bulb.position.y = 3.25;
        g.add(bulb);
      }

      const tagMap = {
        trash: ['🗑️ Мусор', 'Убрать'],
        dirt: ['🧽 Грязь', 'Вымыть'],
        cart: ['🛒 Тележка', 'На базу'],
        window: ['🪟 Трещина окна', 'Починить'],
        light: ['💡 Лампа искрит', 'Починить']
      };
      const [t1, t2] = tagMap[m.kind] || ['!', ''];
      const sp = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.makeBadgeTexture(t1, t2, '#451a03', '#fb923c')
        })
      );
      sp.name = 'badge';
      sp.scale.set(0.95, 0.36, 1);
      sp.position.y = m.kind === 'light' ? 2.7 : 1.05;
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
            '#fbbf24'
          )
        })
      );
      sp.name = 'badge';
      sp.scale.set(1.05, 0.4, 1);
      sp.position.y = 0.78;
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

      const bubble = new THREE.Sprite(new THREE.SpriteMaterial());
      bubble.scale.set(1.25, 0.46, 1);
      bubble.position.y = 1.98;
      bubble.name = 'bubble';

      g.add(legs, torso, head, bubble);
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
    const skyDay = new THREE.Color(0x88b9e6);
    const skyNight = new THREE.Color(0x0f172a);
    const currentSky = skyDay.clone().lerp(skyNight, t);
    this.scene.background.copy(currentSky);
    this.scene.fog.color.copy(currentSky);

    this.sunLight.intensity = 1.05 * (1 - t * 0.82);
    this.ambientLight.intensity = 0.72 - t * 0.28;

    // Broken ceiling light flickers until repaired!
    const hasBrokenLight = this.state.messes.some((m) => m.kind === 'light');
    if (hasBrokenLight) {
      this.storeInteriorLight.intensity = Math.random() < 0.08 ? 0.2 : 0.82;
    } else {
      this.storeInteriorLight.intensity = 1.1;
    }
  }

  movePlayer(moveX, moveZ, dt, speedBoost = 1.0) {
    if (this.layoutMode) return;
    const len = Math.hypot(moveX, moveZ);
    if (len < 0.02) return;

    const speed = 5.4 * speedBoost * Math.min(1, len);
    const forward = new THREE.Vector3(-Math.sin(this.playerYaw), 0, -Math.cos(this.playerYaw));
    const right = new THREE.Vector3(Math.cos(this.playerYaw), 0, -Math.sin(this.playerYaw));

    const next = this.playerPos.clone();
    next.addScaledVector(right, (moveX / Math.max(1, len)) * speed * dt);
    next.addScaledVector(forward, (-moveZ / Math.max(1, len)) * speed * dt);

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
      const gx = Math.max(-bounds.halfX + 1, Math.min(bounds.halfX - 1, Math.round(hitPoint.x)));
      const gz = Math.max(-bounds.halfZ + 1, Math.min(bounds.halfZ - 1, Math.round(hitPoint.z)));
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
      badge.visible = showAll || (dist > 1.7 && dist < limit && ahead > 0.15);
      if (!badge.visible) return;
      const s = showAll ? 1 : Math.min(0.95, 0.42 + dist * 0.08);
      badge.scale.set(s * 1.2, s * 0.44, 1);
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
    if (this.pcScreenMat) {
      const p = 1 + Math.sin(performance.now() * 0.0016) * 0.08;
      this.pcScreenMat.color.setScalar(p);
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
