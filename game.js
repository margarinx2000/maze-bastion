'use strict';
/* ============================================================
   MAZE BASTION — a 3D tower-defense where you build the maze.
   Hand-written vanilla JS + vendored Three.js. No network calls.
   ============================================================ */

// ---------------- Constants ----------------
var COLS = 14, ROWS = 10;
var SPAWNS = [{ c: 0, r: 2 }, { c: 0, r: 7 }];
var BASES  = [{ c: 13, r: 4 }, { c: 13, r: 5 }];
var START_GOLD = 220, START_HP = 20, FINAL_WAVE = 20;
var WALL_COST = 10;

var TOWER_DEFS = {
  arrow:  { name: 'Arrow Tower',  cost: 50,  range: 2.7, dmg: 11, rate: 2.2,  projSpeed: 15, splash: 0,    slowPct: 0,    slowDur: 0 },
  cannon: { name: 'Cannon Tower', cost: 110, range: 2.5, dmg: 34, rate: 0.55, projSpeed: 11, splash: 1.15, slowPct: 0,    slowDur: 0 },
  frost:  { name: 'Frost Tower',  cost: 80,  range: 2.4, dmg: 4,  rate: 1.4,  projSpeed: 12, splash: 0,    slowPct: 0.45, slowDur: 1.6 }
};
var ENEMY_DEFS = {
  grunt:  { hp: 30,  speed: 1.05, reward: 7,  dmg: 1, scale: 1.0 },
  runner: { hp: 18,  speed: 1.95, reward: 6,  dmg: 1, scale: 0.78 },
  tank:   { hp: 260, speed: 0.52, reward: 26, dmg: 2, scale: 1.45 },
  boss:   { hp: 650, speed: 0.42, reward: 120, dmg: 5, scale: 2.6 }
};
var BOSS_SMASH_COOLDOWN = 6.5;   // seconds between wall smashes
var BOSS_SMASH_MIN_PATH = 13;    // boss only smashes when its remaining path is at least this long
var BOSS_SMASH_MIN_GAIN = 4;     // ...and the shortcut must save at least this many tiles

function cellKey(c, r) { return c + ',' + r; }
function isSpawn(c, r) { for (var i = 0; i < SPAWNS.length; i++) if (SPAWNS[i].c === c && SPAWNS[i].r === r) return true; return false; }
function isBase(c, r)  { for (var i = 0; i < BASES.length; i++)  if (BASES[i].c === c && BASES[i].r === r)  return true; return false; }
function isSpecial(c, r) { return isSpawn(c, r) || isBase(c, r); }
function cellToWorld(c, r) { return { x: c - (COLS - 1) / 2, z: r - (ROWS - 1) / 2 }; }
function worldToCell(x, z) {
  var c = Math.round(x + (COLS - 1) / 2), r = Math.round(z + (ROWS - 1) / 2);
  if (c < 0 || c >= COLS || r < 0 || r >= ROWS) return null;
  return { c: c, r: r };
}
function upgradeCost(tw) { var base = TOWER_DEFS[tw.type].cost; return tw.level === 1 ? Math.round(base * 0.8) : Math.round(base * 1.4); }
function towerStats(tw) {
  var d = TOWER_DEFS[tw.type], lvl = tw.level;
  var s = {
    range: d.range + 0.12 * (lvl - 1),
    dmg: d.dmg * Math.pow(1.7, lvl - 1),
    rate: d.rate * Math.pow(1.1, lvl - 1),
    projSpeed: d.projSpeed, splash: d.splash,
    slowPct: d.slowPct, slowDur: d.slowDur
  };
  if (tw.type === 'frost') { s.slowPct = [0, 0.45, 0.55, 0.65][lvl]; s.slowDur = [0, 1.6, 1.9, 2.2][lvl]; }
  return s;
}

// ---------------- Game state ----------------
var G = null;
function newState() {
  var grid = [];
  for (var r = 0; r < ROWS; r++) { var row = []; for (var c = 0; c < COLS; c++) row.push(0); grid.push(row); }
  return {
    grid: grid,               // 0 empty, 1 wall, 2 tower
    towers: {},               // key -> tower
    enemies: [], projectiles: [],
    gold: START_GOLD, baseHp: START_HP, wave: 0,
    phase: 'title',           // title | build | wave | over | victory | endless-build...
    endless: false, paused: false,
    speedUI: 1, testScale: 1,
    spawnQueue: [], spawnTimer: 0, spawnInterval: 0.8, spawnFlip: 0,
    time: 0, shake: 0, kills: 0,
    combo: 0, comboTimer: 0, slowmo: 0,
    selected: null,           // tower object or null
    placeKind: null,          // 'wall' | 'arrow' | 'cannon' | 'frost' | null
    hoverCell: null,
    pathCache: null,
    muted: false,
    best: loadBest()
  };
}
function loadBest() { try { var v = parseInt(localStorage.getItem('mazeBastionBest') || '0', 10); return isNaN(v) ? 0 : v; } catch (e) { return 0; } }
function saveBest() { try { localStorage.setItem('mazeBastionBest', String(G.best)); } catch (e) {} }

// ---------------- Audio (synthesized) ----------------
var AC = null, noiseBuf = null;
function audioInit() {
  if (AC) { if (AC.state === 'suspended') AC.resume(); return; }
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    noiseBuf = AC.createBuffer(1, AC.sampleRate * 0.5, AC.sampleRate);
    var d = noiseBuf.getChannelData(0);
    for (var i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  } catch (e) { AC = null; }
}
function tone(freqA, freqB, dur, type, vol, delay) {
  if (!AC || (G && G.muted)) return;
  var t0 = AC.currentTime + (delay || 0);
  var o = AC.createOscillator(), g = AC.createGain();
  o.type = type; o.frequency.setValueAtTime(freqA, t0);
  o.frequency.exponentialRampToValueAtTime(Math.max(30, freqB), t0 + dur);
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  o.connect(g); g.connect(AC.destination);
  o.start(t0); o.stop(t0 + dur + 0.02);
}
function noiseHit(dur, vol, freq, delay) {
  if (!AC || (G && G.muted)) return;
  var t0 = AC.currentTime + (delay || 0);
  var src = AC.createBufferSource(); src.buffer = noiseBuf;
  var f = AC.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq || 1200;
  var g = AC.createGain();
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  src.connect(f); f.connect(g); g.connect(AC.destination);
  src.start(t0); src.stop(t0 + dur + 0.02);
}
var SFX = {
  arrow:  function () { tone(920, 420, 0.07, 'square', 0.07); },
  cannon: function () { tone(170, 55, 0.2, 'sawtooth', 0.16); noiseHit(0.16, 0.12, 700); },
  frost:  function () { tone(1250, 1900, 0.09, 'sine', 0.08); },
  hit:    function () { noiseHit(0.05, 0.05, 2000); },
  die:    function () { noiseHit(0.14, 0.12, 900); tone(320, 70, 0.14, 'square', 0.06); },
  coin:   function () { tone(990, 990, 0.06, 'sine', 0.07); tone(1480, 1480, 0.09, 'sine', 0.07, 0.055); },
  place:  function () { tone(300, 220, 0.06, 'triangle', 0.14); noiseHit(0.04, 0.06, 1500); },
  error:  function () { tone(150, 110, 0.16, 'sawtooth', 0.12); },
  leak:   function () { tone(110, 45, 0.32, 'sawtooth', 0.22); noiseHit(0.25, 0.14, 500); },
  clear:  function () { tone(660, 660, 0.09, 'sine', 0.1); tone(880, 880, 0.09, 'sine', 0.1, 0.09); tone(1100, 1100, 0.14, 'sine', 0.1, 0.18); },
  victory:function () { var n = [523, 659, 784, 1046, 784, 1046]; for (var i = 0; i < n.length; i++) tone(n[i], n[i], 0.16, 'triangle', 0.12, i * 0.13); },
  over:   function () { var n = [392, 330, 262, 196]; for (var i = 0; i < n.length; i++) tone(n[i], n[i] * 0.94, 0.22, 'triangle', 0.12, i * 0.17); }
};

// ---------------- Three.js setup ----------------
var renderer, scene, camera, raycaster, groundPlane;
var sunLight = null, hemiLight = null, emberTimer = 0;
var camTheta = 0, camPhi = 0.98, camRadius = 20.5, camTarget = null;
var tileMeshes = [], hoverMesh, ringMesh, ghostMesh = null;
var crystalMesh, portalMeshes = [];
var particlePool = [], popupPool = [];
var clockTime = 0;

function mat(color, opts) {
  var o = { color: color };
  if (opts) for (var k in opts) o[k] = opts[k];
  return new THREE.MeshStandardMaterial(o);
}

function initThree() {
  var canvas = document.getElementById('game-canvas');
  renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xf6cf92);
  scene.fog = new THREE.Fog(0xf6cf92, 34, 62);

  camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
  camTarget = new THREE.Vector3(0, 0, 0.4);
  raycaster = new THREE.Raycaster();
  groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.19);

  var hemi = new THREE.HemisphereLight(0xcfe4ff, 0x9a7a4e, 0.95);
  scene.add(hemi);
  hemiLight = hemi;
  var sun = new THREE.DirectionalLight(0xffe2b0, 2.4);
  sunLight = sun;
  sun.position.set(11, 17, 7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -13; sun.shadow.camera.right = 13;
  sun.shadow.camera.top = 12; sun.shadow.camera.bottom = -12;
  sun.shadow.camera.far = 50;
  sun.shadow.bias = -0.0006;
  scene.add(sun);
  var fill = new THREE.DirectionalLight(0xffd9c0, 0.35);
  fill.position.set(-8, 6, -10);
  scene.add(fill);

  buildArena();
  buildParticles();
  buildPopups();
  onResize();
  updateCamera(0);
}

function buildArena() {
  // Ground slab under everything
  var ground = new THREE.Mesh(
    new THREE.BoxGeometry(COLS + 7, 0.5, ROWS + 7),
    mat(0xb08b57, { roughness: 1 })
  );
  ground.position.y = -0.26;
  ground.receiveShadow = true;
  scene.add(ground);

  // Tiles
  var tileGeoA = new THREE.BoxGeometry(0.96, 0.18, 0.96);
  var tileMatA = mat(0xdbb47e, { roughness: 0.95 });
  var tileMatB = mat(0xd0a96e, { roughness: 0.95 });
  for (var r = 0; r < ROWS; r++) {
    for (var c = 0; c < COLS; c++) {
      var w = cellToWorld(c, r);
      var t = new THREE.Mesh(tileGeoA, ((c + r) % 2 === 0) ? tileMatA : tileMatB);
      t.position.set(w.x, 0.09, w.z);
      t.receiveShadow = true;
      scene.add(t); tileMeshes.push(t);
    }
  }

  // Border frame
  var frameMat = mat(0x8a6b42, { roughness: 1 });
  var mkBar = function (x, z, sx, sz) {
    var b = new THREE.Mesh(new THREE.BoxGeometry(sx, 0.5, sz), frameMat);
    b.position.set(x, 0.1, z); b.castShadow = true; b.receiveShadow = true; scene.add(b);
  };
  mkBar(0, -(ROWS / 2) - 0.55, COLS + 1.4, 0.5);
  mkBar(0,  (ROWS / 2) + 0.55, COLS + 1.4, 0.5);
  mkBar(-(COLS / 2) - 0.55, 0, 0.5, ROWS + 1.4);
  mkBar( (COLS / 2) + 0.55, 0, 0.5, ROWS + 1.4);

  // Decorative rocks + tufts outside the arena (procedural, no textures)
  var rockMat = mat(0x9c8d78, { roughness: 1 });
  var tuftMat = mat(0x7d9b4e, { roughness: 1 });
  var seed = 7;
  function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
  for (var i = 0; i < 26; i++) {
    var side = i % 4;
    var px = (rnd() - 0.5) * (COLS + 6), pz = (rnd() - 0.5) * (ROWS + 6);
    if (side === 0) pz = -(ROWS / 2 + 1.2 + rnd() * 1.8);
    if (side === 1) pz =  (ROWS / 2 + 1.2 + rnd() * 1.8);
    if (side === 2) px = -(COLS / 2 + 1.2 + rnd() * 1.8);
    if (side === 3) px =  (COLS / 2 + 1.2 + rnd() * 1.8);
    if (i % 2 === 0) {
      var rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.22 + rnd() * 0.3), rockMat);
      rock.position.set(px, 0.12, pz);
      rock.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
      rock.castShadow = true;
      scene.add(rock);
    } else {
      var tuft = new THREE.Mesh(new THREE.ConeGeometry(0.2 + rnd() * 0.14, 0.5 + rnd() * 0.3, 6), tuftMat);
      tuft.position.set(px, 0.22, pz);
      tuft.castShadow = true;
      scene.add(tuft);
    }
  }

  // Spawn portals
  portalMeshes = [];
  for (var s = 0; s < SPAWNS.length; s++) {
    var sw = cellToWorld(SPAWNS[s].c, SPAWNS[s].r);
    var grp = new THREE.Group();
    var ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.42, 0.09, 10, 22),
      mat(0xff7a2a, { emissive: 0xd94f04, emissiveIntensity: 0.9, roughness: 0.4 })
    );
    ring.position.y = 0.55; ring.rotation.y = Math.PI / 2;
    ring.castShadow = true;
    grp.add(ring);
    var disc = new THREE.Mesh(
      new THREE.CircleGeometry(0.38, 22),
      new THREE.MeshBasicMaterial({ color: 0xffb066, transparent: true, opacity: 0.75, side: THREE.DoubleSide })
    );
    disc.position.y = 0.55; disc.rotation.y = Math.PI / 2;
    grp.add(disc);
    var post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.35, 0.9), mat(0x6e5136, { roughness: 1 }));
    post.position.y = 0.1;
    grp.add(post);
    grp.position.set(sw.x - 0.15, 0.18, sw.z);
    scene.add(grp);
    portalMeshes.push(ring);
  }

  // Base crystal (spans the two base cells)
  var bw = cellToWorld(BASES[0].c, (BASES[0].r + BASES[1].r) / 2);
  var pedestal = new THREE.Mesh(
    new THREE.CylinderGeometry(0.55, 0.72, 0.3, 8),
    mat(0x7c6a52, { roughness: 0.9 })
  );
  pedestal.position.set(bw.x, 0.32, bw.z);
  pedestal.castShadow = true; pedestal.receiveShadow = true;
  scene.add(pedestal);
  crystalMesh = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.52),
    mat(0x39d5e8, { emissive: 0x1899b8, emissiveIntensity: 0.85, roughness: 0.15, metalness: 0.1 })
  );
  crystalMesh.position.set(bw.x, 1.0, bw.z);
  crystalMesh.castShadow = true;
  scene.add(crystalMesh);

  // Hover highlight
  hoverMesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.98, 0.24, 0.98),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthWrite: false })
  );
  hoverMesh.visible = false;
  scene.add(hoverMesh);

  // Range ring
  ringMesh = new THREE.Mesh(
    new THREE.RingGeometry(0.96, 1.0, 48),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false })
  );
  ringMesh.rotation.x = -Math.PI / 2;
  ringMesh.visible = false;
  scene.add(ringMesh);
}

function showRangeRing(c, r, range) {
  var w = cellToWorld(c, r);
  ringMesh.position.set(w.x, 0.21, w.z);
  ringMesh.scale.set(range, range, 1);
  ringMesh.visible = true;
}
function hideRangeRing() { ringMesh.visible = false; }

// ---------------- Lighting mood: day -> dusk -> night as waves climb ----------------
var LIGHT_KEYS = [
  { wave: 1,  bg: 0xf6cf92, sun: 2.4,  sunCol: 0xffe2b0, hemi: 0.95 },
  { wave: 8,  bg: 0xf0b877, sun: 2.1,  sunCol: 0xffc98a, hemi: 0.85 },
  { wave: 13, bg: 0xc98a72, sun: 1.7,  sunCol: 0xff9a66, hemi: 0.7 },
  { wave: 17, bg: 0x6a639a, sun: 1.25, sunCol: 0xbfc8ff, hemi: 0.55 },
  { wave: 21, bg: 0x40466e, sun: 1.0,  sunCol: 0xaebaff, hemi: 0.45 }
];
var _lcA = null, _lcB = null;
function lightTarget(wave) {
  var w = Math.max(1, wave);
  var a = LIGHT_KEYS[0], b = LIGHT_KEYS[LIGHT_KEYS.length - 1];
  for (var i = 0; i < LIGHT_KEYS.length - 1; i++) {
    if (w >= LIGHT_KEYS[i].wave && w <= LIGHT_KEYS[i + 1].wave) { a = LIGHT_KEYS[i]; b = LIGHT_KEYS[i + 1]; break; }
  }
  if (w >= LIGHT_KEYS[LIGHT_KEYS.length - 1].wave) { a = b = LIGHT_KEYS[LIGHT_KEYS.length - 1]; }
  var f = (b.wave === a.wave) ? 0 : (w - a.wave) / (b.wave - a.wave);
  if (!_lcA) { _lcA = new THREE.Color(); _lcB = new THREE.Color(); }
  _lcA.setHex(a.bg); _lcB.setHex(b.bg);
  var bg = _lcA.clone().lerp(_lcB, f);
  _lcA.setHex(a.sunCol); _lcB.setHex(b.sunCol);
  var sunCol = _lcA.clone().lerp(_lcB, f);
  return { bg: bg, sunCol: sunCol, sun: a.sun + (b.sun - a.sun) * f, hemi: a.hemi + (b.hemi - a.hemi) * f };
}
function updateLighting(dt) {
  if (!sunLight) return;
  var t = lightTarget(G ? G.wave : 1);
  var k = Math.min(1, dt * 1.1);
  scene.background.lerp(t.bg, k);
  scene.fog.color.copy(scene.background);
  sunLight.color.lerp(t.sunCol, k);
  sunLight.intensity += (t.sun - sunLight.intensity) * k;
  hemiLight.intensity += (t.hemi - hemiLight.intensity) * k;
}

// ---------------- Particles ----------------
var PARTICLE_COLORS = [0xffd23e, 0xff7a2a, 0x39d5e8, 0xe84c3d, 0xa8e6a1, 0xffffff];
function buildParticles() {
  var geo = new THREE.BoxGeometry(0.09, 0.09, 0.09);
  for (var i = 0; i < 240; i++) {
    var m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xffffff }));
    m.visible = false;
    scene.add(m);
    particlePool.push({ mesh: m, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 1 });
  }
}
function spawnParticles(x, y, z, color, count, speed, up, life, grav) {
  var n = 0;
  for (var i = 0; i < particlePool.length && n < count; i++) {
    var p = particlePool[i];
    if (p.life > 0) continue;
    p.grav = (grav === undefined) ? 1 : grav;
    p.life = p.maxLife = life * (0.6 + Math.random() * 0.7);
    p.mesh.material.color.setHex(color);
    p.mesh.position.set(x, y, z);
    var a = Math.random() * Math.PI * 2, s = speed * (0.4 + Math.random() * 0.8);
    p.vx = Math.cos(a) * s; p.vz = Math.sin(a) * s;
    p.vy = up * (0.5 + Math.random() * 0.9);
    var sc = 0.7 + Math.random() * 0.9;
    p.mesh.scale.set(sc, sc, sc);
    p.mesh.visible = true;
    n++;
  }
}
function updateParticles(dt) {
  for (var i = 0; i < particlePool.length; i++) {
    var p = particlePool[i];
    if (p.life <= 0) continue;
    p.life -= dt;
    if (p.life <= 0) { p.mesh.visible = false; continue; }
    p.vy -= 5.5 * (p.grav === undefined ? 1 : p.grav) * dt;
    p.mesh.position.x += p.vx * dt;
    p.mesh.position.y += p.vy * dt;
    p.mesh.position.z += p.vz * dt;
    if (p.grav !== 0 && (p.grav === undefined || p.grav > 0.4) && p.mesh.position.y < 0.05) { p.mesh.position.y = 0.05; p.vy *= -0.35; }
    var f = p.life / p.maxLife;
    p.mesh.scale.setScalar(Math.max(0.05, f) * 1.1);
  }
}

// ---------------- Floating popups (DOM) ----------------
function buildPopups() {
  var wrap = document.getElementById('popups');
  for (var i = 0; i < 12; i++) {
    var d = document.createElement('div');
    d.className = 'popup';
    d.style.display = 'none';
    wrap.appendChild(d);
    popupPool.push({ el: d, x: 0, y: 0, z: 0, life: 0 });
  }
}
var _pv = null;
function spawnPopup(x, y, z, text, color) {
  for (var i = 0; i < popupPool.length; i++) {
    var p = popupPool[i];
    if (p.life > 0) continue;
    p.x = x; p.y = y; p.z = z; p.life = 0.9;
    p.el.textContent = text;
    p.el.style.color = color || '#ffd23e';
    p.el.style.display = 'block';
    return;
  }
}
function updatePopups(dt) {
  if (!_pv) _pv = new THREE.Vector3();
  var w = window.innerWidth, h = window.innerHeight;
  for (var i = 0; i < popupPool.length; i++) {
    var p = popupPool[i];
    if (p.life <= 0) continue;
    p.life -= dt; p.y += dt * 0.9;
    if (p.life <= 0) { p.el.style.display = 'none'; continue; }
    _pv.set(p.x, p.y, p.z).project(camera);
    p.el.style.left = ((_pv.x * 0.5 + 0.5) * w) + 'px';
    p.el.style.top = ((-_pv.y * 0.5 + 0.5) * h) + 'px';
    p.el.style.opacity = String(Math.min(1, p.life / 0.45));
  }
}

// ---------------- Pathfinding (A*) ----------------
function findPath(sc, sr) {
  // Returns array of cells from spawn (exclusive) to a base cell (inclusive), or null.
  var open = [{ c: sc, r: sr, g: 0, f: 0, parent: null }];
  var seen = {};
  seen[cellKey(sc, sr)] = open[0];
  function h(c, r) {
    var best = 1e9;
    for (var i = 0; i < BASES.length; i++) best = Math.min(best, Math.abs(BASES[i].c - c) + Math.abs(BASES[i].r - r));
    return best;
  }
  var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  while (open.length) {
    var bi = 0;
    for (var i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i;
    var cur = open.splice(bi, 1)[0];
    if (isBase(cur.c, cur.r)) {
      var path = [], n = cur;
      while (n.parent) { path.push({ c: n.c, r: n.r }); n = n.parent; }
      path.reverse();
      return path;
    }
    for (var d = 0; d < 4; d++) {
      var nc = cur.c + dirs[d][0], nr = cur.r + dirs[d][1];
      if (nc < 0 || nc >= COLS || nr < 0 || nr >= ROWS) continue;
      if (G.grid[nr][nc] !== 0 && !isBase(nc, nr) && !isSpawn(nc, nr)) continue;
      var key = cellKey(nc, nr), ng = cur.g + 1;
      var ex = seen[key];
      if (ex && ex.g <= ng) continue;
      var node = { c: nc, r: nr, g: ng, f: ng + h(nc, nr), parent: cur };
      seen[key] = node;
      open.push(node);
    }
  }
  return null;
}
function computePath() {
  // Shortest path among spawns (used for display + coverage heuristics)
  var best = null;
  for (var i = 0; i < SPAWNS.length; i++) {
    var p = findPath(SPAWNS[i].c, SPAWNS[i].r);
    if (p && (!best || p.length < best.length)) best = p;
  }
  return best;
}
function pathLength() { var p = computePath(); return p ? p.length : -1; }

// ---------------- Meshes: walls, towers, enemies, projectiles ----------------
function makeWallMesh() {
  var g = new THREE.Group();
  var base = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.62, 0.94), mat(0x8d8577, { roughness: 0.95 }));
  base.position.y = 0.31; base.castShadow = true; base.receiveShadow = true;
  g.add(base);
  var cap = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.12, 1.0), mat(0x7a7264, { roughness: 0.95 }));
  cap.position.y = 0.68; cap.castShadow = true;
  g.add(cap);
  return g;
}

function makeTowerMesh(type, level) {
  var g = new THREE.Group();
  var stone = mat(0x9a8d76, { roughness: 0.9 });
  var base = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.44, 0.5, 8), stone);
  base.position.y = 0.25; base.castShadow = true; base.receiveShadow = true;
  g.add(base);
  var head = new THREE.Group();
  head.position.y = 0.62;
  g.add(head);
  if (type === 'arrow') {
    var wood = mat(0xa06a34, { roughness: 0.8 });
    var post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.42, 0.16), wood);
    post.position.y = 0.1; post.castShadow = true; head.add(post);
    var bow = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.05, 8, 14, Math.PI), mat(0x7a4d16, { roughness: 0.7 }));
    bow.position.set(0, 0.32, 0.1); bow.rotation.z = Math.PI; bow.castShadow = true; head.add(bow);
    var tip = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.3, 6), mat(0xffd23e, { emissive: 0xa87b00, emissiveIntensity: 0.5 }));
    tip.position.set(0, 0.34, 0.1); tip.rotation.x = Math.PI / 2; head.add(tip);
  } else if (type === 'cannon') {
    var iron = mat(0x4c4c55, { roughness: 0.45, metalness: 0.65 });
    var body = new THREE.Mesh(new THREE.SphereGeometry(0.3, 14, 10), iron);
    body.position.y = 0.12; body.castShadow = true; head.add(body);
    var barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 0.52, 10), iron);
    barrel.rotation.x = Math.PI / 2; barrel.position.set(0, 0.16, 0.3); barrel.castShadow = true; head.add(barrel);
    var rim = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.035, 8, 14), mat(0xd98a2b, { roughness: 0.4, metalness: 0.6 }));
    rim.position.set(0, 0.16, 0.56); head.add(rim);
  } else { // frost
    var crys = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.3),
      mat(0x7fe7f7, { emissive: 0x2aa7c4, emissiveIntensity: 0.8, roughness: 0.15 })
    );
    crys.position.y = 0.28; crys.castShadow = true; head.add(crys);
    var prongs = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.04, 8, 18), mat(0xbfeef7, { roughness: 0.3 }));
    prongs.rotation.x = Math.PI / 2; prongs.position.y = 0.05; head.add(prongs);
  }
  // Level pips
  for (var i = 0; i < level; i++) {
    var pip = new THREE.Mesh(
      new THREE.SphereGeometry(0.055, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xffd23e })
    );
    pip.position.set(-0.16 + i * 0.16, 0.56, 0.4);
    g.add(pip);
  }
  return { group: g, head: head };
}

function refreshTowerMesh(tw) {
  if (tw.mesh) scene.remove(tw.mesh);
  var built = makeTowerMesh(tw.type, tw.level);
  var w = cellToWorld(tw.c, tw.r);
  built.group.position.set(w.x, 0.18, w.z);
  scene.add(built.group);
  tw.mesh = built.group; tw.head = built.head;
}

var enemyMats = {
  grunt:  { body: 0x6f9e3f, head: 0xd9c9a3 },
  runner: { body: 0xe07b2a, head: 0xf2ddba },
  tank:   { body: 0xa83232, head: 0x5c4a3a }
};
function makeEnemyMesh(type) {
  var def = ENEMY_DEFS[type], s = def.scale, m = enemyMats[type];
  var g = new THREE.Group();
  if (type === 'boss') return makeBossMesh(g, s);
  var body = new THREE.Mesh(new THREE.BoxGeometry(0.52 * s, 0.55 * s, 0.4 * s), mat(m.body, { roughness: 0.8 }));
  body.position.y = 0.42 * s; body.castShadow = true;
  g.add(body);
  var head = new THREE.Mesh(new THREE.SphereGeometry(0.21 * s, 12, 9), mat(m.head, { roughness: 0.7 }));
  head.position.y = 0.88 * s; head.castShadow = true;
  g.add(head);
  if (type === 'tank') {
    var plate = new THREE.Mesh(new THREE.BoxGeometry(0.66 * s, 0.16 * s, 0.54 * s), mat(0x6e2a2a, { roughness: 0.6, metalness: 0.3 }));
    plate.position.y = 0.78 * s; plate.castShadow = true; g.add(plate);
    var hornL = new THREE.Mesh(new THREE.ConeGeometry(0.08 * s, 0.3 * s, 6), mat(0xd9c9a3, { roughness: 0.6 }));
    hornL.position.set(-0.24 * s, 1.02 * s, 0); hornL.rotation.z = 0.5; g.add(hornL);
    var hornR = hornL.clone(); hornR.position.x = 0.24 * s; hornR.rotation.z = -0.5; g.add(hornR);
  }
  if (type === 'runner') {
    var fin = new THREE.Mesh(new THREE.ConeGeometry(0.1 * s, 0.42 * s, 5), mat(0xb85a16, { roughness: 0.7 }));
    fin.position.set(0, 0.62 * s, -0.26 * s); fin.rotation.x = -0.5; g.add(fin);
  }
  // HP bar sprites
  var bg = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x2b1d12, depthWrite: false }));
  bg.scale.set(0.66, 0.09, 1); bg.position.y = 1.18 * s;
  g.add(bg);
  var fg = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x7ee85a, depthWrite: false }));
  fg.scale.set(0.62, 0.06, 1); fg.position.y = 1.18 * s;
  g.add(fg);
  return { group: g, hpFg: fg, barW: 0.62 };
}

// The GOLEM: a giant rock brute, far bigger than any normal enemy.
function makeBossMesh(g, s) {
  var rock = mat(0x6e5a49, { roughness: 1 });
  var rockDark = mat(0x54432f, { roughness: 1 });
  function add(geo, material, x, y, z, rz) {
    var mesh = new THREE.Mesh(geo, material);
    mesh.position.set(x, y, z);
    if (rz) mesh.rotation.z = rz;
    mesh.castShadow = true;
    g.add(mesh);
    return mesh;
  }
  // Legs
  add(new THREE.BoxGeometry(0.34, 0.5, 0.4), rockDark, -0.3, 0.25, 0);
  add(new THREE.BoxGeometry(0.34, 0.5, 0.4), rockDark, 0.3, 0.25, 0);
  // Torso: one huge slab
  add(new THREE.BoxGeometry(1.25, 1.05, 0.85), rock, 0, 1.0, 0);
  // Shoulder boulders
  var shL = add(new THREE.DodecahedronGeometry(0.34), rockDark, -0.82, 1.45, 0);
  shL.rotation.set(1, 2, 0.5);
  var shR = add(new THREE.DodecahedronGeometry(0.34), rockDark, 0.82, 1.45, 0);
  shR.rotation.set(0.4, 1, 2);
  // Arms hanging low
  add(new THREE.BoxGeometry(0.3, 1.0, 0.34), rock, -0.85, 0.85, 0, 0.12);
  add(new THREE.BoxGeometry(0.3, 1.0, 0.34), rock, 0.85, 0.85, 0, -0.12);
  // Fists
  add(new THREE.DodecahedronGeometry(0.24), rockDark, -0.92, 0.28, 0);
  add(new THREE.DodecahedronGeometry(0.24), rockDark, 0.92, 0.28, 0);
  // Head with glowing eyes
  add(new THREE.BoxGeometry(0.55, 0.42, 0.5), rockDark, 0, 1.78, 0);
  var eyeMat = new THREE.MeshBasicMaterial({ color: 0xffa726 });
  var eL = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), eyeMat);
  eL.position.set(-0.13, 1.8, 0.26); g.add(eL);
  var eR = eL.clone(); eR.position.x = 0.13; g.add(eR);
  // Burning core in the chest
  var core = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.2),
    mat(0xff7a2a, { emissive: 0xe64f04, emissiveIntensity: 1.6, roughness: 0.3 })
  );
  core.position.set(0, 1.05, 0.45);
  g.add(core);
  // Back spikes
  for (var i = 0; i < 3; i++) {
    var spike = add(new THREE.ConeGeometry(0.11, 0.42, 5), rockDark, -0.3 + i * 0.3, 1.68, -0.3);
    spike.rotation.x = -0.4;
  }
  // Big HP bar
  var bg = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x1a0d06, depthWrite: false }));
  bg.scale.set(1.78, 0.15, 1); bg.position.y = 2.25;
  g.add(bg);
  var fg = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0xff5a3c, depthWrite: false }));
  fg.scale.set(1.7, 0.11, 1); fg.position.y = 2.25;
  g.add(fg);
  return { group: g, hpFg: fg, barW: 1.7 };
}

var projGeos = {
  arrow: new THREE.ConeGeometry(0.07, 0.34, 6),
  cannon: new THREE.SphereGeometry(0.13, 10, 8),
  frost: new THREE.OctahedronGeometry(0.11)
};
var projMats = {
  arrow: null, cannon: null, frost: null
};
function projMat(type) {
  if (!projMats[type]) {
    if (type === 'arrow') projMats[type] = mat(0xffc44d, { emissive: 0xcc7d00, emissiveIntensity: 1.2 });
    if (type === 'cannon') projMats[type] = mat(0x3a3a42, { emissive: 0xff5a00, emissiveIntensity: 0.7, roughness: 0.4, metalness: 0.5 });
    if (type === 'frost') projMats[type] = mat(0xaef2ff, { emissive: 0x3fc4e8, emissiveIntensity: 1.2 });
  }
  return projMats[type];
}
var flashMesh = null;
function muzzleFlash(x, y, z, color) {
  if (!flashMesh) {
    flashMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.16, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 })
    );
    scene.add(flashMesh);
  }
  flashMesh.material.color.setHex(color);
  flashMesh.position.set(x, y, z);
  flashMesh.scale.setScalar(1);
  flashMesh.visible = true;
  flashLife = 0.06;
}
var flashLife = 0;

// ---------------- Placement ----------------
function placementError(c, r, kind) {
  if (c < 0 || c >= COLS || r < 0 || r >= ROWS) return 'Outside the arena';
  if (isSpecial(c, r)) return 'Cannot build there';
  if (G.grid[r][c] !== 0) return 'Tile occupied';
  var cost = kind === 'wall' ? WALL_COST : TOWER_DEFS[kind].cost;
  if (G.gold < cost) return 'Not enough gold';
  // Path must survive
  G.grid[r][c] = 1;
  var ok = true;
  for (var i = 0; i < SPAWNS.length; i++) {
    if (!findPath(SPAWNS[i].c, SPAWNS[i].r)) { ok = false; break; }
  }
  G.grid[r][c] = 0;
  if (!ok) return 'That would seal the road!';
  return null;
}

function place(c, r, kind) {
  var err = placementError(c, r, kind);
  if (err) return err;
  var cost = kind === 'wall' ? WALL_COST : TOWER_DEFS[kind].cost;
  G.gold -= cost;
  var w = cellToWorld(c, r);
  if (kind === 'wall') {
    G.grid[r][c] = 1;
    var wm = makeWallMesh();
    wm.position.set(w.x, 0.18, w.z);
    scene.add(wm);
    if (!G.wallMeshes) G.wallMeshes = {};
    G.wallMeshes[cellKey(c, r)] = wm;
  } else {
    G.grid[r][c] = 2;
    var tw = { c: c, r: r, type: kind, level: 1, cooldown: 0, invested: cost, mesh: null, head: null, angle: -Math.PI / 2 };
    G.towers[cellKey(c, r)] = tw;
    refreshTowerMesh(tw);
  }
  spawnParticles(w.x, 0.5, w.z, 0xd9c9a3, 6, 1.2, 1.6, 0.4);
  SFX.place();
  recomputeEnemyPaths();
  updateHUD();
  return null;
}

function sellSelected() {
  var tw = G.selected;
  if (!tw) return;
  var refund = Math.floor(tw.invested * 0.7);
  G.gold += refund;
  var w = cellToWorld(tw.c, tw.r);
  spawnPopup(w.x, 1.2, w.z, '+' + refund + 'g', '#ffd23e');
  if (tw.mesh) scene.remove(tw.mesh);
  delete G.towers[cellKey(tw.c, tw.r)];
  G.grid[tw.r][tw.c] = 0;
  selectTower(null);
  recomputeEnemyPaths();
  SFX.coin();
  updateHUD();
}

function upgradeSelected() {
  var tw = G.selected;
  if (!tw || tw.level >= 3) return;
  var cost = upgradeCost(tw);
  if (G.gold < cost) { toast('Not enough gold'); SFX.error(); return; }
  G.gold -= cost;
  tw.level++; tw.invested += cost;
  refreshTowerMesh(tw);
  var w = cellToWorld(tw.c, tw.r);
  spawnParticles(w.x, 0.9, w.z, 0xffd23e, 12, 1.4, 2.2, 0.55);
  SFX.clear();
  showTowerPanel(tw);
  updateHUD();
}

function recomputeEnemyPaths() {
  for (var i = 0; i < G.enemies.length; i++) {
    var e = G.enemies[i];
    if (!e.alive) continue;
    var cell = worldToCell(e.x, e.z);
    if (!cell) continue;
    var p = findPath(cell.c, cell.r);
    if (!p) continue; // cannot happen: placements keep a path open
    e.waypoints = pathToWaypoints(p, e);
    e.wp = 0;
  }
  G.pathCache = computePath();
}
function removeWallAt(c, r) {
  if (G.grid[r][c] !== 1) return;
  G.grid[r][c] = 0;
  var key = cellKey(c, r);
  if (G.wallMeshes && G.wallMeshes[key]) { scene.remove(G.wallMeshes[key]); delete G.wallMeshes[key]; }
}
// The golem refuses a long polite road: if removing one nearby wall would
// shorten its remaining path a lot, it smashes through that wall.
function tryBossSmash(e) {
  var cell = worldToCell(e.x, e.z);
  if (!cell) return;
  var cur = findPath(cell.c, cell.r);
  if (!cur || cur.length < BOSS_SMASH_MIN_PATH) return;
  var bestGain = BOSS_SMASH_MIN_GAIN - 1, bestCell = null;
  for (var r = 0; r < ROWS; r++) {
    for (var c = 0; c < COLS; c++) {
      if (G.grid[r][c] !== 1) continue;
      if (Math.max(Math.abs(c - cell.c), Math.abs(r - cell.r)) > 3) continue;
      G.grid[r][c] = 0;
      var alt = findPath(cell.c, cell.r);
      G.grid[r][c] = 1;
      if (!alt) continue;
      var gain = cur.length - alt.length;
      if (gain > bestGain) { bestGain = gain; bestCell = { c: c, r: r }; }
    }
  }
  if (!bestCell) return;
  removeWallAt(bestCell.c, bestCell.r);
  var w = cellToWorld(bestCell.c, bestCell.r);
  spawnParticles(w.x, 0.6, w.z, 0x8d8577, 30, 2.6, 3.2, 0.8);
  spawnParticles(w.x, 0.6, w.z, 0xff7a2a, 12, 1.8, 2.2, 0.6);
  spawnPopup(w.x, 1.4, w.z, '💥 SMASH!', '#ffb3a0');
  G.shake = Math.min(0.55, G.shake + 0.4);
  tone(90, 35, 0.4, 'sawtooth', 0.28);
  noiseHit(0.35, 0.22, 500);
  toast('🗿 The golem smashed through a wall!', false);
  recomputeEnemyPaths();
}
function pathToWaypoints(cells, e) {
  var pts = [];
  for (var i = 0; i < cells.length; i++) {
    var w = cellToWorld(cells[i].c, cells[i].r);
    var last = (i === cells.length - 1);
    pts.push({ x: w.x + (last ? 0 : e.ox), z: w.z + (last ? 0 : e.oz) });
  }
  return pts;
}

// ---------------- Waves ----------------
function hpMul(n) {
  var m = 1 + (n - 1) * 0.30;
  if (n > FINAL_WAVE) m *= Math.pow(1.18, n - FINAL_WAVE);
  return m;
}
function speedMul(n) {
  var m = 1 + Math.min(0.35, (n - 1) * 0.012);
  if (n > FINAL_WAVE) m = Math.min(1.8, m + (n - FINAL_WAVE) * 0.015);
  return m;
}
function comboMult() { return Math.min(5, 1 + Math.floor(G.combo / 5)); }
function buildWave(n) {
  var grunts = 6 + n * 2;
  var runners = n >= 3 ? (n - 2) * 2 : 0;
  var tanks = n >= 6 ? Math.floor((n - 3) / 2) : 0;
  var list = [], gi = 0, ri = 0, ti = 0, step = 0;
  var total = grunts + runners + tanks;
  while (list.length < total) {
    if (ti < tanks && list.length > 0 && list.length % 9 === 8) { list.push('tank'); ti++; continue; }
    if (ri < runners && step % 3 === 2) { list.push('runner'); ri++; step++; continue; }
    if (gi < grunts) { list.push('grunt'); gi++; step++; continue; }
    if (ri < runners) { list.push('runner'); ri++; continue; }
    if (ti < tanks) { list.push('tank'); ti++; continue; }
    break;
  }
  if (n % 5 === 0) list.push('boss'); // golem closes every 5th wave
  return list;
}
function startWave() {
  if (G.phase !== 'build') return;
  G.wave++;
  G.spawnQueue = buildWave(G.wave);
  G.spawnInterval = Math.max(0.3, 0.85 - G.wave * 0.025);
  G.spawnTimer = 0.6;
  G.phase = 'wave';
  toast('Wave ' + G.wave + ' incoming!', true);
  updateHUD();
}
function waveCleared() {
  var bonus = 25 + G.wave * 5;
  G.gold += bonus;
  if (G.wave > G.best) { G.best = G.wave; saveBest(); }
  if (G.wave === FINAL_WAVE && !G.endless) {
    G.phase = 'victory';
    SFX.victory();
    showEndScreen(true);
  } else {
    G.phase = 'build';
    SFX.clear();
    toast('Wave ' + G.wave + ' cleared!  +' + bonus + 'g bonus', true);
  }
  updateHUD();
}
function gameOver() {
  G.phase = 'over';
  G.baseHp = 0;
  if (G.wave - 1 > G.best) { G.best = G.wave - 1; saveBest(); }
  SFX.over();
  spawnParticles(cellToWorld(13, 4.5).x, 1.2, cellToWorld(13, 4.5).z, 0x39d5e8, 40, 3, 3.5, 0.9);
  showEndScreen(false);
  updateHUD();
}

// ---------------- Enemies ----------------
function spawnEnemy(type) {
  var def = ENEMY_DEFS[type];
  var sp = SPAWNS[G.spawnFlip % SPAWNS.length];
  G.spawnFlip++;
  var path = findPath(sp.c, sp.r);
  if (!path) return;
  var sw = cellToWorld(sp.c, sp.r);
  var isBoss = (type === 'boss');
  var bossTier = Math.max(1, Math.round(G.wave / 5));
  var hp = isBoss ? def.hp * Math.pow(2.05, bossTier - 1) : def.hp * hpMul(G.wave);
  var e = {
    type: type, alive: true,
    hp: hp, maxHp: hp,
    speed: def.speed * (isBoss ? (1 + (bossTier - 1) * 0.04) : speedMul(G.wave)),
    reward: isBoss ? def.reward * bossTier : def.reward, dmg: def.dmg,
    x: sw.x - 0.5, z: sw.z,
    ox: isBoss ? 0 : (Math.random() - 0.5) * 0.34, oz: isBoss ? 0 : (Math.random() - 0.5) * 0.34,
    waypoints: [], wp: 0, traveled: 0,
    slowPct: 0, slowUntil: 0,
    smashCd: BOSS_SMASH_COOLDOWN * 0.6,
    bob: Math.random() * Math.PI * 2,
    mesh: null, hpFg: null, barW: 0.62
  };
  e.waypoints = pathToWaypoints(path, e);
  var built = makeEnemyMesh(type);
  built.group.position.set(e.x, 0.18, e.z);
  scene.add(built.group);
  e.mesh = built.group; e.hpFg = built.hpFg; e.barW = built.barW || 0.62;
  if (isBoss) {
    toast('🗿 A GOLEM approaches!', false);
    tone(80, 40, 0.7, 'sawtooth', 0.25);
    G.shake = Math.min(0.5, G.shake + 0.25);
  }
  G.enemies.push(e);
}
function damageEnemy(e, dmg, slowPct, slowDur) {
  if (!e.alive) return;
  e.hp -= dmg;
  if (slowPct > 0) {
    if (e.type === 'boss') slowPct *= 0.5; // golems shrug off half the chill
    if (G.time >= e.slowUntil || slowPct >= e.slowPct) e.slowPct = slowPct;
    e.slowUntil = Math.max(e.slowUntil, G.time + slowDur);
  }
  if (e.hp <= 0) killEnemy(e);
}
function killEnemy(e) {
  e.alive = false;
  G.kills++;
  // Combo: chain kills to raise the gold multiplier (x1..x5)
  G.combo++;
  G.comboTimer = 2.5;
  var mult = comboMult();
  var award = e.reward * mult;
  G.gold += award;
  var col = e.type === 'boss' ? 0xff7a2a : (e.type === 'tank' ? 0xe84c3d : (e.type === 'runner' ? 0xff7a2a : 0xa8e6a1));
  var big = (e.type === 'tank' || e.type === 'boss');
  spawnParticles(e.x, 0.6, e.z, col, e.type === 'boss' ? 46 : (big ? 22 : 12), big ? 2.6 : 1.8, 2.4, big ? 0.8 : 0.55);
  spawnPopup(e.x, e.type === 'boss' ? 2.6 : 1.3, e.z, '+' + award + 'g' + (mult > 1 ? ' x' + mult : ''), mult > 1 ? '#ffe95e' : '#ffd23e');
  SFX.die();
  if (big) SFX.coin();
  if (e.type === 'boss') {
    G.shake = Math.min(0.5, G.shake + 0.3);
    toast('🗿 GOLEM DOWN! +' + award + 'g', true);
  }
  if (e.mesh) scene.remove(e.mesh);
  updateHUD();
}
function leakEnemy(e) {
  e.alive = false;
  G.baseHp -= e.dmg;
  if (e.mesh) scene.remove(e.mesh);
  var bw = cellToWorld(BASES[0].c, 4.5);
  spawnParticles(bw.x, 1.1, bw.z, 0xe84c3d, 16, 2, 2.6, 0.6);
  spawnPopup(bw.x, 1.7, bw.z, '-' + e.dmg + ' HP', '#ff8a7a');
  G.shake = Math.min(0.5, G.shake + 0.3);
  G.slowmo = 0.4; // brief slow-motion sting when the base is hit
  var v = document.getElementById('vignette');
  v.classList.add('flash');
  setTimeout(function () { v.classList.remove('flash'); }, 180);
  SFX.leak();
  if (G.baseHp <= 0) { updateHUD(); gameOver(); return; }
  updateHUD();
}
function updateEnemies(dt) {
  var anyDead = false;
  for (var i = 0; i < G.enemies.length; i++) {
    var e = G.enemies[i];
    if (!e.alive) { anyDead = true; continue; }
    var target = e.waypoints[e.wp];
    if (!target) { leakEnemy(e); anyDead = true; continue; }
    var dx = target.x - e.x, dz = target.z - e.z;
    var dist = Math.sqrt(dx * dx + dz * dz);
    var slowed = G.time < e.slowUntil;
    var sp = e.speed * (slowed ? (1 - e.slowPct) : 1);
    var step = sp * dt;
    if (dist <= step) {
      e.x = target.x; e.z = target.z;
      e.traveled += dist;
      e.wp++;
      if (e.wp >= e.waypoints.length) { leakEnemy(e); anyDead = true; continue; }
    } else {
      e.x += dx / dist * step;
      e.z += dz / dist * step;
      e.traveled += step;
    }
    e.bob += dt * 7;
    e.mesh.position.set(e.x, 0.18 + Math.abs(Math.sin(e.bob)) * 0.045, e.z);
    if (dist > 0.01) e.mesh.rotation.y = Math.atan2(dx, dz);
    // HP bar
    var frac = Math.max(0, e.hp / e.maxHp);
    e.hpFg.scale.x = e.barW * frac;
    e.hpFg.position.x = -(e.barW / 2) * (1 - frac);
    if (e.type !== 'boss') e.hpFg.material.color.setHex(frac > 0.5 ? 0x7ee85a : (frac > 0.25 ? 0xffd23e : 0xff5a3c));
    // Frost tint
    e.mesh.traverse(function (ch) { if (ch.isMesh && ch.material && ch.material.emissive) ch.material.emissive.setHex(slowed ? 0x1a4a5e : 0x000000); });
    // Boss: consider smashing a wall to shortcut a long road
    if (e.type === 'boss') {
      e.smashCd -= dt;
      if (e.smashCd <= 0) { tryBossSmash(e); e.smashCd = BOSS_SMASH_COOLDOWN; }
      e.mesh.position.y = 0.18 + Math.abs(Math.sin(e.bob * 0.45)) * 0.03; // heavy trudge, less bounce
    }
  }
  if (anyDead) G.enemies = G.enemies.filter(function (e) { return e.alive; });
}

// ---------------- Towers & projectiles ----------------
function updateTowers(dt) {
  for (var key in G.towers) {
    var tw = G.towers[key];
    var st = towerStats(tw);
    tw.cooldown -= dt;
    var w = cellToWorld(tw.c, tw.r);
    var best = null, bestProg = -1;
    for (var i = 0; i < G.enemies.length; i++) {
      var e = G.enemies[i];
      if (!e.alive) continue;
      var dx = e.x - w.x, dz = e.z - w.z;
      if (dx * dx + dz * dz <= st.range * st.range && e.traveled > bestProg) { bestProg = e.traveled; best = e; }
    }
    if (best) {
      var ang = Math.atan2(best.x - w.x, best.z - w.z);
      var diff = ang - tw.angle;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      tw.angle += diff * Math.min(1, dt * 12);
      if (tw.head) tw.head.rotation.y = tw.angle;
      if (tw.cooldown <= 0 && Math.abs(diff) < 0.4) {
        tw.cooldown = 1 / st.rate;
        fireProjectile(tw, st, best, w);
      }
    } else if (tw.head) {
      tw.head.rotation.y = tw.angle;
    }
  }
  if (flashLife > 0) {
    flashLife -= dt;
    if (flashMesh) {
      flashMesh.scale.setScalar(Math.max(0.1, flashLife / 0.06));
      if (flashLife <= 0) flashMesh.visible = false;
    }
  }
}
function fireProjectile(tw, st, target, w) {
  var mesh = new THREE.Mesh(projGeos[tw.type], projMat(tw.type));
  var hx = w.x + Math.sin(tw.angle) * 0.45, hz = w.z + Math.cos(tw.angle) * 0.45;
  mesh.position.set(hx, 0.95, hz);
  scene.add(mesh);
  G.projectiles.push({
    type: tw.type, target: target,
    x: hx, y: 0.95, z: hz,
    lastX: target.x, lastZ: target.z,
    speed: st.projSpeed, dmg: st.dmg, splash: st.splash,
    slowPct: st.slowPct, slowDur: st.slowDur,
    mesh: mesh, trail: 0
  });
  muzzleFlash(hx, 0.95, hz, tw.type === 'frost' ? 0xaef2ff : 0xffd23e);
  if (tw.type === 'arrow') SFX.arrow(); else if (tw.type === 'cannon') SFX.cannon(); else SFX.frost();
}
function updateProjectiles(dt) {
  var keep = [];
  for (var i = 0; i < G.projectiles.length; i++) {
    var p = G.projectiles[i];
    if (p.target && p.target.alive) { p.lastX = p.target.x; p.lastZ = p.target.z; }
    var dx = p.lastX - p.x, dy = 0.55 - p.y, dz = p.lastZ - p.z;
    var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    var step = p.speed * dt;
    p.trail -= dt;
    if (p.trail <= 0) {
      p.trail = 0.03;
      spawnParticles(p.x, p.y, p.z, p.type === 'frost' ? 0x7fe7f7 : (p.type === 'cannon' ? 0xff7a2a : 0xffd23e), 1, 0.05, 0.05, 0.22);
    }
    if (dist <= step + 0.1) {
      applyHit(p);
      scene.remove(p.mesh);
      continue;
    }
    p.x += dx / dist * step; p.y += dy / dist * step; p.z += dz / dist * step;
    p.mesh.position.set(p.x, p.y, p.z);
    p.mesh.lookAt(p.lastX, 0.55, p.lastZ);
    if (p.type === 'arrow') p.mesh.rotateX(Math.PI / 2);
    keep.push(p);
  }
  G.projectiles = keep;
}
function applyHit(p) {
  spawnParticles(p.lastX, 0.55, p.lastZ, p.type === 'frost' ? 0x7fe7f7 : 0xffd23e, p.splash > 0 ? 10 : 3, 1.1, 1.4, 0.3);
  SFX.hit();
  if (p.splash > 0) {
    var victims = G.enemies.slice();
    for (var i = 0; i < victims.length; i++) {
      var e = victims[i];
      if (!e.alive) continue;
      var dx = e.x - p.lastX, dz = e.z - p.lastZ;
      if (dx * dx + dz * dz <= p.splash * p.splash) damageEnemy(e, p.dmg, 0, 0);
    }
  } else if (p.target && p.target.alive) {
    damageEnemy(p.target, p.dmg, p.slowPct, p.slowDur);
  }
}

// ---------------- HUD ----------------
var toastTimer = null;
function toast(msg, good) {
  var t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'show' + (good ? ' good' : '');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { t.className = ''; }, 1700);
}
function updateHUD() {
  document.getElementById('gold-val').textContent = String(Math.floor(G.gold));
  document.getElementById('hp-val').textContent = String(Math.max(0, G.baseHp));
  document.getElementById('stat-hp').classList.toggle('low', G.baseHp <= 6);
  document.getElementById('wave-val').textContent = String(Math.max(1, G.wave)) + (G.endless ? ' ∞' : '');
  var left = (G.phase === 'wave') ? (G.spawnQueue.length + G.enemies.length) : 0;
  document.getElementById('left-val').textContent = String(left);
  var btn = document.getElementById('btn-start-wave');
  btn.disabled = (G.phase !== 'build');
  document.getElementById('next-wave-label').textContent = String(G.wave + 1);
  var kinds = ['wall', 'arrow', 'cannon', 'frost'];
  for (var i = 0; i < kinds.length; i++) {
    var cost = kinds[i] === 'wall' ? WALL_COST : TOWER_DEFS[kinds[i]].cost;
    document.getElementById('card-' + kinds[i]).classList.toggle('cant-afford', G.gold < cost);
    document.getElementById('card-' + kinds[i]).classList.toggle('selected', G.placeKind === kinds[i]);
  }
  if (G.selected) showTowerPanel(G.selected);
}
function selectTower(tw) {
  G.selected = tw;
  if (tw) {
    showTowerPanel(tw);
    showRangeRing(tw.c, tw.r, towerStats(tw).range);
  } else {
    document.getElementById('tower-panel').classList.add('hidden');
    if (!G.placeKind) hideRangeRing();
  }
}
function showTowerPanel(tw) {
  var st = towerStats(tw);
  document.getElementById('tower-panel').classList.remove('hidden');
  document.getElementById('tp-title').textContent = TOWER_DEFS[tw.type].name + ' — Lv ' + tw.level;
  var lines = 'Damage: <b>' + Math.round(st.dmg) + '</b> &nbsp; Rate: <b>' + st.rate.toFixed(1) + '/s</b><br>' +
              'Range: <b>' + st.range.toFixed(1) + '</b>';
  if (tw.type === 'cannon') lines += ' &nbsp; Splash: <b>' + st.splash.toFixed(1) + '</b>';
  if (tw.type === 'frost') lines += '<br>Slow: <b>' + Math.round(st.slowPct * 100) + '%</b> for <b>' + st.slowDur.toFixed(1) + 's</b>';
  lines += '<br>Invested: <b>' + tw.invested + 'g</b>';
  document.getElementById('tp-stats').innerHTML = lines;
  var up = document.getElementById('btn-upgrade');
  if (tw.level >= 3) { up.textContent = '⬆ MAX'; up.disabled = true; }
  else { up.textContent = '⬆ Upgrade (' + upgradeCost(tw) + 'g)'; up.disabled = G.gold < upgradeCost(tw); }
  document.getElementById('btn-sell').textContent = '💰 Sell (+' + Math.floor(tw.invested * 0.7) + 'g)';
}
function showEndScreen(won) {
  var es = document.getElementById('end-screen');
  es.classList.remove('hidden');
  document.getElementById('end-title').textContent = won ? '🏆 Victory! The Bastion Stands' : '💀 The Bastion Has Fallen';
  document.getElementById('end-text').innerHTML = won
    ? 'All ' + FINAL_WAVE + ' waves repelled with <b>' + G.baseHp + ' HP</b> to spare and <b>' + G.kills + '</b> kills.<br>Best wave ever: <b>' + Math.max(G.best, G.wave) + '</b>'
    : 'The horde broke through on <b>wave ' + G.wave + '</b> after <b>' + G.kills + '</b> kills.<br>Best wave ever: <b>' + G.best + '</b><br><br>Tip: longer mazes and a Frost tower before the crystal work wonders.';
  document.getElementById('btn-endless').classList.toggle('hidden', !won);
}

// ---------------- Per-frame HUD extras: combo meter + boss bar ----------------
var _lastComboShown = -1, _lastMultShown = -1;
function updateComboHUD() {
  var mult = comboMult();
  var stat = document.getElementById('stat-combo');
  if (mult !== _lastMultShown) {
    _lastMultShown = mult;
    document.getElementById('combo-val').textContent = 'x' + mult + (G.combo >= 1 ? ' (' + Math.floor(G.combo) + ')' : '');
    stat.classList.toggle('hot', mult >= 2);
  } else if (Math.floor(G.combo) !== _lastComboShown) {
    _lastComboShown = Math.floor(G.combo);
    document.getElementById('combo-val').textContent = 'x' + mult + (G.combo >= 1 ? ' (' + Math.floor(G.combo) + ')' : '');
  }
  var pct = G.comboTimer > 0 ? (G.comboTimer / 2.5) * 100 : Math.max(0, 100 - (5 - Math.min(5, G.combo)) * 20);
  document.getElementById('combo-fill').style.width = (G.combo > 0 ? pct : 0) + '%';
}
function updateBossBar() {
  var bar = document.getElementById('boss-bar');
  var boss = null;
  for (var i = 0; i < G.enemies.length; i++) if (G.enemies[i].type === 'boss' && G.enemies[i].alive) { boss = G.enemies[i]; break; }
  if (!boss) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  document.getElementById('boss-fill').style.width = Math.max(0, (boss.hp / boss.maxHp) * 100) + '%';
}

// ---------------- Flow control ----------------
function clearBoardMeshes() {
  for (var k in G.towers) if (G.towers[k].mesh) scene.remove(G.towers[k].mesh);
  if (G.wallMeshes) for (var w in G.wallMeshes) scene.remove(G.wallMeshes[w]);
  for (var i = 0; i < G.enemies.length; i++) if (G.enemies[i].mesh) scene.remove(G.enemies[i].mesh);
  for (var j = 0; j < G.projectiles.length; j++) scene.remove(G.projectiles[j].mesh);
}
function resetBoard() {
  clearBoardMeshes();
  var muted = G ? G.muted : false;
  var best = G ? G.best : loadBest();
  G = newState();
  G.muted = muted; G.best = best;
  G.wallMeshes = {};
  G.pathCache = computePath();
  selectTower(null);
  hideRangeRing();
  hoverMesh.visible = false;
}
function startGame() {
  audioInit();
  resetBoard();
  G.phase = 'build';
  document.getElementById('title-screen').classList.add('hidden');
  document.getElementById('end-screen').classList.add('hidden');
  document.getElementById('btn-pause').textContent = '⏸';
  toast('Build your maze, then start Wave 1!', true);
  updateHUD();
}
function continueEndless() {
  G.endless = true;
  G.phase = 'build';
  document.getElementById('end-screen').classList.add('hidden');
  toast('Endless mode: how far can you get?', true);
  updateHUD();
}

// ---------------- Input: orbit, zoom, tap-to-build (mouse + touch) ----------------
var pointers = new Map();
var dragDist = 0, pinchDist = 0, lastPX = 0, lastPY = 0;
function setupInput() {
  var canvas = renderer.domElement;
  canvas.addEventListener('pointerdown', function (ev) {
    audioInit();
    canvas.setPointerCapture(ev.pointerId);
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    dragDist = 0;
    lastPX = ev.clientX; lastPY = ev.clientY;
    if (pointers.size === 2) {
      var pts = Array.from(pointers.values());
      pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }
  });
  canvas.addEventListener('pointermove', function (ev) {
    updateHover(ev.clientX, ev.clientY);
    if (!pointers.has(ev.pointerId)) return;
    var prev = pointers.get(ev.pointerId);
    var dx = ev.clientX - prev.x, dy = ev.clientY - prev.y;
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pointers.size === 2) {
      var pts = Array.from(pointers.values());
      var nd = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (pinchDist > 0) camRadius = clamp(camRadius * (pinchDist / nd), 11, 34);
      pinchDist = nd;
      dragDist = 99; // pinch never counts as a tap
      return;
    }
    dragDist += Math.abs(dx) + Math.abs(dy);
    if (dragDist > 7) {
      camTheta = clamp(camTheta - dx * 0.005, -1.35, 1.35);
      camPhi = clamp(camPhi - dy * 0.004, 0.55, 1.32);
    }
  });
  function endPointer(ev) {
    var wasTap = pointers.has(ev.pointerId) && dragDist <= 7 && pointers.size === 1;
    pointers.delete(ev.pointerId);
    if (pointers.size < 2) pinchDist = 0;
    if (wasTap) handleTap(ev.clientX, ev.clientY);
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', function (ev) { pointers.delete(ev.pointerId); });
  canvas.addEventListener('wheel', function (ev) {
    ev.preventDefault();
    camRadius = clamp(camRadius * (1 + ev.deltaY * 0.001), 11, 34);
  }, { passive: false });
  canvas.addEventListener('contextmenu', function (ev) { ev.preventDefault(); setPlaceKind(null); });

  window.addEventListener('keydown', function (ev) {
    if (ev.repeat) return;
    var k = ev.code;
    if (k === 'Digit1') setPlaceKind('wall');
    else if (k === 'Digit2') setPlaceKind('arrow');
    else if (k === 'Digit3') setPlaceKind('cannon');
    else if (k === 'Digit4') setPlaceKind('frost');
    else if (k === 'Escape') { setPlaceKind(null); selectTower(null); }
    else if (k === 'Space') { ev.preventDefault(); if (G.phase === 'build') startWave(); }
    else if (k === 'KeyP') togglePause();
    else if (k === 'KeyM') toggleMute();
  });
  window.addEventListener('resize', onResize);
}
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

var _ndc = null, _hitP = null;
function pickCell(clientX, clientY) {
  if (!_ndc) { _ndc = new THREE.Vector2(); _hitP = new THREE.Vector3(); }
  _ndc.set((clientX / window.innerWidth) * 2 - 1, -(clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(_ndc, camera);
  var hit = raycaster.ray.intersectPlane(groundPlane, _hitP);
  if (!hit) return null;
  return worldToCell(_hitP.x, _hitP.z);
}
function updateHover(clientX, clientY) {
  if (G.phase === 'title' || G.phase === 'over' || G.phase === 'victory') { hoverMesh.visible = false; return; }
  var cell = pickCell(clientX, clientY);
  G.hoverCell = cell;
  if (!cell) { hoverMesh.visible = false; return; }
  var w = cellToWorld(cell.c, cell.r);
  hoverMesh.position.set(w.x, 0.2, w.z);
  hoverMesh.visible = true;
  if (G.placeKind) {
    var err = placementError(cell.c, cell.r, G.placeKind);
    hoverMesh.material.color.setHex(err ? 0xff5040 : 0x7ee85a);
    if (G.placeKind !== 'wall') showRangeRing(cell.c, cell.r, TOWER_DEFS[G.placeKind].range);
    else if (!G.selected) hideRangeRing();
  } else {
    hoverMesh.material.color.setHex(0xffffff);
    if (!G.selected) hideRangeRing();
  }
}
function handleTap(clientX, clientY) {
  if (G.phase === 'title' || G.phase === 'over' || G.phase === 'victory') return;
  var cell = pickCell(clientX, clientY);
  if (!cell) return;
  if (G.placeKind) {
    var err = place(cell.c, cell.r, G.placeKind);
    if (err) { toast(err); SFX.error(); }
    else if (G.placeKind !== 'wall') setPlaceKind(null);
    return;
  }
  var tw = G.towers[cellKey(cell.c, cell.r)];
  selectTower(tw || null);
}
function setPlaceKind(kind) {
  if (kind && G.phase !== 'build' && G.phase !== 'wave') return;
  G.placeKind = kind;
  if (kind) selectTower(null);
  if (!kind) hideRangeRing();
  updateHUD();
}

// ---------------- UI wiring ----------------
function togglePause() {
  if (G.phase !== 'build' && G.phase !== 'wave') return;
  G.paused = !G.paused;
  document.getElementById('btn-pause').textContent = G.paused ? '▶' : '⏸';
  toast(G.paused ? 'Paused' : 'Resumed', true);
}
function toggleMute() {
  G.muted = !G.muted;
  document.getElementById('btn-mute').textContent = G.muted ? '🔇' : '🔊';
}
function setupUI() {
  document.getElementById('btn-play').addEventListener('click', startGame);
  document.getElementById('btn-again').addEventListener('click', startGame);
  document.getElementById('btn-endless').addEventListener('click', continueEndless);
  document.getElementById('btn-start-wave').addEventListener('click', function () { audioInit(); startWave(); });
  document.getElementById('btn-speed').addEventListener('click', function () {
    G.speedUI = G.speedUI === 1 ? 2 : 1;
    this.textContent = '⏩ ' + G.speedUI + 'x';
    this.classList.toggle('active', G.speedUI === 2);
  });
  document.getElementById('btn-pause').addEventListener('click', togglePause);
  document.getElementById('btn-mute').addEventListener('click', toggleMute);
  document.getElementById('btn-restart').addEventListener('click', startGame);
  document.getElementById('btn-upgrade').addEventListener('click', upgradeSelected);
  document.getElementById('btn-sell').addEventListener('click', sellSelected);
  document.getElementById('btn-close-panel').addEventListener('click', function () { selectTower(null); });
  var cards = document.querySelectorAll('.shop-card');
  for (var i = 0; i < cards.length; i++) {
    (function (card) {
      card.addEventListener('click', function () {
        audioInit();
        var kind = card.getAttribute('data-kind');
        setPlaceKind(G.placeKind === kind ? null : kind);
      });
    })(cards[i]);
  }
  var best = loadBest();
  document.getElementById('best-line').textContent = best > 0 ? '🏅 Best wave so far: ' + best : '';
}

// ---------------- Main loop ----------------
function stepSim(dt) {
  G.time += dt;
  // Combo decay: the window holds for 2.5s, then the chain drains away
  if (G.comboTimer > 0) G.comboTimer -= dt;
  else if (G.combo > 0) { G.combo = Math.max(0, G.combo - 8 * dt); if (G.combo === 0) updateHUD(); }
  if (G.phase === 'wave' && G.spawnQueue.length) {
    G.spawnTimer -= dt;
    if (G.spawnTimer <= 0) {
      spawnEnemy(G.spawnQueue.shift());
      G.spawnTimer = G.spawnInterval;
      updateHUD();
    }
  }
  updateEnemies(dt);
  updateTowers(dt);
  updateProjectiles(dt);
  if (G.phase === 'wave' && G.spawnQueue.length === 0 && G.enemies.length === 0) waveCleared();
}
function updateCamera() {
  var sp = Math.sin(camPhi);
  camera.position.set(
    camTarget.x + camRadius * sp * Math.sin(camTheta),
    camTarget.y + camRadius * Math.cos(camPhi),
    camTarget.z + camRadius * sp * Math.cos(camTheta)
  );
  if (G && G.shake > 0.003) {
    camera.position.x += (Math.random() - 0.5) * G.shake * 0.45;
    camera.position.y += (Math.random() - 0.5) * G.shake * 0.3;
  }
  camera.lookAt(camTarget);
}
function onResize() {
  if (!renderer) return;
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
var lastT = 0;
function animate(now) {
  requestAnimationFrame(animate);
  if (!lastT) lastT = now;
  var rawDt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;
  clockTime += rawDt;
  if (!G.paused && (G.phase === 'wave' || G.phase === 'build')) {
    if (G.slowmo > 0) G.slowmo -= rawDt;
    var slowFactor = G.slowmo > 0 ? 0.35 : 1;
    var remaining = rawDt * G.speedUI * G.testScale * slowFactor;
    var guard = 0;
    while (remaining > 0.0001 && guard++ < 200) {
      var step = Math.min(remaining, 0.04);
      stepSim(step);
      remaining -= step;
      if (G.phase !== 'wave' && G.phase !== 'build') break;
    }
  }
  if (G.phase === 'title') camTheta += rawDt * 0.045;
  if (G.shake > 0) G.shake = Math.max(0, G.shake - rawDt * 1.4);
  // Idle animation: crystal spin/bob, portal spin
  if (crystalMesh) {
    crystalMesh.rotation.y += rawDt * 0.9;
    crystalMesh.position.y = 1.0 + Math.sin(clockTime * 1.7) * 0.07;
  }
  for (var i = 0; i < portalMeshes.length; i++) portalMeshes[i].rotation.x += rawDt * 1.4;
  updateLighting(rawDt);
  // Ember drift in the late waves
  if (G.wave >= 12 && G.phase === 'wave') {
    emberTimer -= rawDt;
    if (emberTimer <= 0) {
      emberTimer = 0.13;
      spawnParticles((Math.random() - 0.5) * (COLS - 1), 0.25, (Math.random() - 0.5) * (ROWS - 1), 0xff8a3c, 1, 0.12, 0.55, 2.4, -0.12);
    }
  }
  updateComboHUD();
  updateBossBar();
  updateParticles(rawDt);
  updatePopups(rawDt);
  updateCamera();
  renderer.render(scene, camera);
}

// ---------------- Boot ----------------
G = newState();
G.wallMeshes = {};
initThree();
G.pathCache = computePath();
setupInput();
setupUI();
updateHUD();
requestAnimationFrame(animate);

// ---------------- Test / debug API (used by automated verification) ----------------
function countWalls() {
  var n = 0;
  for (var r = 0; r < ROWS; r++) for (var c = 0; c < COLS; c++) if (G.grid[r][c] === 1) n++;
  return n;
}
window.MB = {
  version: '1.0',
  state: function () {
    return {
      gold: Math.floor(G.gold), baseHp: G.baseHp, wave: G.wave, phase: G.phase,
      endless: G.endless, enemies: G.enemies.length, queued: G.spawnQueue.length,
      towers: Object.keys(G.towers).length, walls: countWalls(),
      kills: G.kills, pathLen: pathLength(), best: G.best,
      combo: Math.floor(G.combo), comboMult: comboMult()
    };
  },
  bossInfo: function () {
    for (var i = 0; i < G.enemies.length; i++) {
      var e = G.enemies[i];
      if (e.type === 'boss' && e.alive) return { hp: Math.ceil(e.hp), maxHp: Math.ceil(e.maxHp), x: e.x, z: e.z };
    }
    return null;
  },
  setWave: function (n) { G.wave = n - 1; updateHUD(); },
  place: function (c, r, kind) { var e = place(c, r, kind); return e === null ? true : e; },
  canPlace: function (c, r, kind) { return placementError(c, r, kind); },
  path: function () { return computePath(); },
  pathFrom: function (c, r) { return findPath(c, r); },
  startWave: function () { startWave(); },
  startGame: function () { startGame(); },
  reset: function () { startGame(); },
  continueEndless: function () { continueEndless(); },
  setTimeScale: function (n) { G.testScale = n; },
  addGold: function (n) { G.gold += n; updateHUD(); },
  setHp: function (n) { G.baseHp = n; updateHUD(); },
  towerAt: function (c, r) { var tw = G.towers[cellKey(c, r)]; return tw ? { type: tw.type, level: tw.level, invested: tw.invested } : null; },
  upgrade: function (c, r) {
    var tw = G.towers[cellKey(c, r)];
    if (!tw || tw.level >= 3 || G.gold < upgradeCost(tw)) return false;
    G.selected = tw; upgradeSelected(); return true;
  },
  sell: function (c, r) {
    var tw = G.towers[cellKey(c, r)];
    if (!tw) return false;
    G.selected = tw; sellSelected(); return true;
  },
  cellEmpty: function (c, r) { return c >= 0 && c < COLS && r >= 0 && r < ROWS && G.grid[r][c] === 0 && !isSpecial(c, r); },
  coverage: function (c, r, range) {
    var w = cellToWorld(c, r), cells = {}, n = 0, i, p;
    for (i = 0; i < SPAWNS.length; i++) {
      p = findPath(SPAWNS[i].c, SPAWNS[i].r) || [];
      cells[cellKey(SPAWNS[i].c, SPAWNS[i].r)] = SPAWNS[i];
      for (var j = 0; j < p.length; j++) cells[cellKey(p[j].c, p[j].r)] = p[j];
    }
    for (var k in cells) {
      var cw = cellToWorld(cells[k].c, cells[k].r);
      var dx = cw.x - w.x, dz = cw.z - w.z;
      if (dx * dx + dz * dz <= range * range) n++;
    }
    return n;
  },
  grid: function () { return G.grid.map(function (row) { return row.slice(); }); }
};
