// Sierra 3D base map: boot, scene, camera, interface.
import * as THREE from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { Projection, HeightField, fmtElev, fmtDepth, KM } from './geo.js';
import { Terrain, THEMES } from './terrain.js';
import { Overlays, measure, pointAt, nearestOnPath } from './overlays.js';
import { Labels } from './labels.js';
import { Surround } from './surround.js';
import { liveTheme } from './light.js';
import { Floater } from './float.js';
import { Traffic } from './traffic.js';
import { Weather } from './weather.js';

const $ = (s) => document.querySelector(s);
const DATA = 'data/';
// Live conditions sit beside the page at home. On GitHub Pages they come from the repository's "live" branch,
// which the Mac at home refreshes every few minutes without rebuilding the whole site.
const GH = location.hostname.endsWith('.github.io') ? location.hostname.split('.')[0] + '/' + location.pathname.split('/')[1] : null;
const LIVE = GH ? `https://raw.githubusercontent.com/${GH}/live/` : DATA + 'live/';
const QUALITY = {            // mesh step (height samples per cell side) and relief texture width
  low: { step: 4, relief: 1200, label: 'Low' },
  medium: { step: 2, relief: 2400, label: 'Medium' },
  high: { step: 1, relief: 2400, label: 'High' },
  ultra: { step: 1, relief: 4800, label: 'Ultra' },
};
const LAYERS = [
  ['snow', 'Snowpack'], ['conditions', 'Road conditions'], ['traffic', 'Traffic flow'], ['radar', 'Weather (radar, falling snow)'], ['roads', 'Roads'], ['shields', 'Route numbers'], ['passes', 'Passes'], ['rail', 'California Zephyr'],
  ['places', 'Towns'], ['peaks', 'Peaks'], ['lakes', 'Lake names'], ['rivers', 'Rivers'], ['resorts', 'Ski areas'], ['contours', 'Contour lines'],
];
const VIEWS = [  // name, route shield, lat, lon, distance km, compass bearing from the target to the camera, tilt
  ['Overview', null, 38.56, -120.02, 345, 220, 50],
  ['Donner', ['interstate', '80'], 39.325, -120.36, 40, 262, 63],
  ['Tahoe', null, 39.06, -120.04, 84, 205, 56],
  ['Echo', ['us', '50'], 38.815, -120.06, 34, 258, 63],
  ['Carson', ['state', '88'], 38.70, -120.0, 32, 255, 62],
  ['Ebbetts', ['state', '4'], 38.545, -119.83, 34, 250, 62],
  ['Sonora', ['state', '108'], 38.33, -119.66, 34, 255, 62],
  ['Tioga', ['state', '120'], 37.90, -119.33, 44, 262, 60],
  ['Yosemite', null, 37.74, -119.60, 30, 258, 62],
  ['Gold Country', ['state', '49'], 38.35, -120.70, 130, 240, 50],
  ['Eastern Sierra', ['us', '395'], 38.2, -119.25, 120, 70, 54],
];

// ---------- settings ----------
const KEY = 'sierra3d.v4';
const hot = window.claude?.hot;
const state = { layers: Object.fromEntries(LAYERS.map(([k]) => [k, true])), units: 'ft', ex: 2.2, peak: 0.45, theme: 'live', quality: 'auto' };
try { const s = hot?.data?.state || JSON.parse(localStorage.getItem(KEY) || 'null'); if (s) { Object.assign(state.layers, s.layers); for (const k of ['units', 'ex', 'peak', 'theme', 'quality']) if (s[k] !== undefined) state[k] = s[k]; } } catch (e) { /* first visit or storage unavailable */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* ignore */ } };
hot?.snapshot?.(() => ({ state }));
const saver = location.hash === '#screensaver' || location.hash === '#kiosk';   // opened as a screensaver: float straight away
const kiosk = saver;

// ---------- loading ----------
const progress = { total: 0, done: 0 };
function tick(label) { progress.done++; $('#load-bar i').style.width = Math.round(progress.done / progress.total * 100) + '%'; if (label) $('#load-msg').textContent = label; }
async function loadBitmap(file) {
  const blob = await (await fetch(/^https?:/.test(file) ? file : DATA + file)).blob();
  return createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}
async function loadTexture(file, { mip = true } = {}) {
  const bmp = await loadBitmap(file), t = new THREE.Texture(bmp);
  t.flipY = false; t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = mip;
  t.minFilter = mip ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter; t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.needsUpdate = true;
  return t;
}
async function loadHeights(meta) {
  const bmp = await loadBitmap(meta.file), cv = document.createElement('canvas');
  cv.width = meta.w; cv.height = meta.h;
  const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(bmp, 0, 0);
  const px = cx.getImageData(0, 0, meta.w, meta.h).data, out = new Float32Array(meta.w * meta.h);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = (px[j] * 256 + px[j + 1]) * meta.scale + meta.offset;
  cv.width = cv.height = 0;
  return out;
}

// ---------- renderer ----------
const canvas = $('#map');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
const gl = renderer.getContext();
const coarse = matchMedia('(pointer: coarse)').matches;
const small = Math.min(screen.width, screen.height) < 820;
const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
const device = { coarse, small, maxTex, mem: navigator.deviceMemory || (coarse ? 4 : 8) };
function autoQuality() {
  if (maxTex < 8192 || device.mem <= 2) return 'low';
  if ((coarse && small) || (navigator.hardwareConcurrency || 4) < 8) return 'medium';
  return 'high';
}
// the largest relief texture this device can hold, up to the one asked for
const reliefFor = (want) => [...meta.relief].sort((a, b) => b.w - a.w).find((r) => r.w <= want && r.h <= maxTex) || meta.relief[0];
let quality = state.quality === 'auto' ? autoQuality() : state.quality;
let pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
renderer.setPixelRatio(pixelRatio);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(coarse && small ? 42 : 36, 1, 0.5, 4000);
const controls = new MapControls(camera, canvas);
Object.assign(controls, { enableDamping: true, dampingFactor: 0.07, zoomToCursor: true, minDistance: 4, maxDistance: 560, maxPolarAngle: THREE.MathUtils.degToRad(80), rotateSpeed: 0.55, zoomSpeed: 1.1 });

// sky: a dome that fades from the haze colour at the horizon to the sky colour overhead
const sky = new THREE.Mesh(new THREE.SphereGeometry(3000, 32, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { uHorizon: { value: new THREE.Color() }, uZenith: { value: new THREE.Color() } },
  vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform vec3 uHorizon, uZenith; varying vec3 vDir; void main(){ float t = smoothstep(-0.02, 0.42, normalize(vDir).y); gl_FragColor = vec4(mix(uHorizon, uZenith, t), 1.0);\n#include <colorspace_fragment>\n}',
}));
sky.renderOrder = -10; scene.add(sky);
scene.fog = new THREE.FogExp2(0xffffff, 0.001);

let meta, vectors, proj, field, shaped, terrain, overlays, labels, mesh, surround = null;
const FLOAT_BEARING = 205;   // where the floating camera sits relative to what it looks at (compass degrees): the view faces north-northeast
const TAPER = 16;   // km over which the model's height eases down to the flat map at its rim
// The one deliberate cheat: a vertical curve that stretches high ground more than low ground, so the
// crest stands clear of the foothills. It only rescales true elevation; no shape is invented.
const curve = (h) => h * (1 + state.peak * Math.min(Math.max(h, 0), 4200) / 3000);
const reliefCache = {};
const world = new THREE.Group(); scene.add(world);   // scaled vertically by the relief setting

async function boot() {
  meta = await (await fetch(DATA + 'meta.json')).json();
  proj = new Projection(meta.proj);
  const rel = reliefFor(QUALITY[quality].relief), wat = meta.water.find((w) => w.w * 2 <= maxTex && w.w >= 2000) || meta.water[0];
  progress.total = 7;
  const [heights, relief, water, vec, snowData, wide] = await Promise.all([
    loadHeights(meta.height).then((r) => (tick('Shaping terrain'), r)),
    loadTexture(rel.file).then((r) => (tick(), r)),
    loadTexture(wat.file).then((r) => (tick(), r)),
    fetch(DATA + 'vectors.json').then((r) => r.json()).then((r) => (tick(), r)),
    loadSnow().then((r) => (tick(), r)),
    loadSurround().then((r) => (tick(), r)),
  ]);
  vectors = vec; reliefCache[rel.w] = relief;
  relief.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  field = new HeightField(heights, meta.height.w, meta.height.h, meta.height.cell, meta.proj.halfW, meta.proj.halfH);
  terrain = new Terrain(field, { relief, water }, meta.proj.rot || 0);
  if (snowData) buildSnow(snowData);
  overlays = new Overlays(vectors);
  world.add(terrain.group, overlays.group, weather.points, trainModels);
  if (wide) {
    surround = new Surround(wide.data, wide, meta.proj.rot || 0); scene.add(surround.mesh); overlays.surround = wide.data;
    // Names beyond the model are printed on the map itself, running across the screen as the float sees it.
    const names = [];
    for (const p of wide.data.places) { const big = p.kind === 'city' && p.pop >= 90000; names.push({ x: p.x, y: p.y, name: big ? p.name.toUpperCase() : p.name, dot: true, size: big ? 35 : p.kind === 'city' ? 29 : p.kind === 'town' ? 24 : 19, style: p.kind === 'village' ? '500' : '600', track: big ? 0.12 : 0.02 }); }
    for (const l of wide.data.lakes) names.push({ x: l.x, y: l.y, name: l.name, serif: true, style: 'italic 500', size: l.area > 60 ? 30 : 21, track: 0.06 });
    const print = () => surround.printNames(names, FLOAT_BEARING - 180 + (meta.proj.rot || 0), maxTex);
    print(); document.fonts?.ready?.then(print);
  }
  labels = new Labels($('#labels'), field);
  buildMesh();
  buildLabels();
  prepareTrains();
  applyTheme(); applyLayers(); applyUnits(); applyRelief();
  buildUI();
  resize();
  const v0 = VIEWS[0]; setView(viewPose(v0), true);
  tick();
  document.body.classList.add('ready');
  if (document.fonts?.ready) document.fonts.ready.then(() => labels.measure());
  renderer.setAnimationLoop(frame);
  floater = new Floater(proj, (x, z) => (mesh.inside(x, z) ? mesh.at(x, z) : 0) * state.ex, bearingToTheta);
  floater.bearing = FLOAT_BEARING;
  updateStatus(); refreshConditions(); setInterval(refreshConditions, 120000);
  setInterval(() => { if (state.theme === 'live') applyTheme(); updateStatus(); }, 60000);
  window.__sierraDbg = () => ({ theta: controls.getAzimuthalAngle() * 180 / Math.PI, want: bearingToTheta(floater.bearing) * 180 / Math.PI, pose: floater.pose, rot: meta.proj.rot, trains: trains.map((t) => [t.sched.train, t.on, t.model.visible, t.x, t.z]), flakes: weather.p.filter((q) => q.life > 0).length, wet: weather.grid ? weather.grid.data.reduce((a, b) => a + (b > 0), 0) / weather.grid.data.length : null });
  if (saver) startFloat();
  // pick up a fresh snow analysis without a reload (the updater on the host rewrites the file daily)
  setInterval(async () => { const s = await loadSnow(); if (s && (!snow || s.info.date !== snow.date)) { buildSnow(s); applyLayers(); } }, 3 * 3600 * 1000);
}

function buildMesh() {
  // Shape the mesh from true elevation: apply the vertical curve, and ease the height down to zero over
  // the last few km so the model settles into the flat map around it instead of ending in a wall.
  const { w, h, data, cellKm } = field, out = new Float32Array(w * h), ease = surround ? TAPER : 0;
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const d = (Math.min(c, w - 1 - c, r, h - 1 - r) + 0.5) * cellKm, t = ease ? Math.min(1, d / ease) : 1, v = data[r * w + c];
    out[r * w + c] = (state.peak > 0 ? curve(v) : v) * t * t * (3 - 2 * t);
  }
  shaped = new HeightField(out, w, h, cellKm / KM, field.halfW / KM, field.halfH / KM);
  mesh = terrain.build(QUALITY[quality].step, shaped);
  if (labels) { labels.field = shaped; for (const it of labels.items) it.y = shaped.inside(it.x, it.z) ? shaped.at(it.x, it.z) : 0; }
  overlays.build(mesh, currentTheme().ui);
  overlays.setResolution(canvas.clientWidth, canvas.clientHeight);
  traffic.build(overlays.group, vectors.roads, overlays.roadPaths);
  railDist = measure(overlays.railPath);
  prepareTrains();
}

// ---------- the flat map around the model ----------
async function loadSurround() {
  try {
    const data = await (await fetch(DATA + 'surround.json')).json();
    const [relief, water] = await Promise.all([loadTexture(data.relief), loadTexture(data.water)]);
    return { data, relief, water };
  } catch (e) { return null; }
}

// ---------- snow: NOAA's daily snow depth analysis, resampled onto the map ----------
let snow = null;   // { date, w, h, depth: Float32Array of metres on a map-aligned grid }
async function loadSnow() {
  try {
    const info = await (await fetch(DATA + 'snow.json', { cache: 'no-cache' })).json();
    const blob = await (await fetch(DATA + info.file, { cache: 'no-cache' })).blob();
    const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }), cv = document.createElement('canvas');
    cv.width = info.cols; cv.height = info.rows;
    const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(bmp, 0, 0);
    const px = cx.getImageData(0, 0, info.cols, info.rows).data, grid = new Int16Array(info.cols * info.rows);
    const gain = new Uint8Array(grid.length);
    for (let i = 0, j = 0; i < grid.length; i++, j += 4) { grid[i] = px[j] * 256 + px[j + 1]; gain[i] = px[j + 2]; }   // depth in mm; gain since yesterday in cm
    return { info, grid, gain };
  } catch (e) { return null; }           // no snow file yet: the layer simply stays off
}
function buildSnow({ info, grid, gain }) {
  const cell = 0.3, w = Math.round(field.halfW * 2 / cell), h = Math.round(field.halfH * 2 / cell);   // 300 m map grid
  const depth = new Float32Array(w * h), tex = new Uint8Array(w * h * 2), { cols, rows } = info;
  const at = (c, r) => { const v = grid[Math.min(Math.max(r, 0), rows - 1) * cols + Math.min(Math.max(c, 0), cols - 1)]; return v > 0 ? v : 0; };
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const [lat, lon] = proj.inverse(((i + 0.5) * cell - field.halfW) / KM, (field.halfH - (j + 0.5) * cell) / KM);
    const gc = (lon - info.west) / info.cell - 0.5, gr = (info.north - lat) / info.cell - 0.5, c = Math.floor(gc), r = Math.floor(gr), fx = gc - c, fy = gr - r;
    const d = ((at(c, r) * (1 - fx) + at(c + 1, r) * fx) * (1 - fy) + (at(c, r + 1) * (1 - fx) + at(c + 1, r + 1) * fx) * fy) / 1000;
    depth[j * w + i] = d; tex[(j * w + i) * 2] = Math.round(Math.sqrt(Math.min(d, 4) / 4) * 255);
    if (gain) tex[(j * w + i) * 2 + 1] = Math.min(255, gain[Math.min(Math.max(Math.round(gr), 0), rows - 1) * cols + Math.min(Math.max(Math.round(gc), 0), cols - 1)] / 60 * 255);
  }
  const t = new THREE.DataTexture(tex, w, h, THREE.RGFormat, THREE.UnsignedByteType);
  t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
  terrain.uniforms.tSnow.value = t;
  snow = { date: info.date, w, h, cell, depth, fresh: null, max: (info.stats?.depth?.max || 0) / 1000 };
  if (info.fresh && gain) {             // where the most new snow fell inside the model
    let best = 0, bi = -1;
    for (let i = 0; i < gain.length; i++) if (gain[i] > best) { const [x, z] = proj.toWorld(info.north - (Math.floor(i / info.cols) + 0.5) * info.cell, info.west + (i % info.cols + 0.5) * info.cell); if (field.inside(x, z, 12)) { best = gain[i]; bi = i; } }
    if (best >= 5) { const [x, z] = proj.toWorld(info.north - (Math.floor(bi / info.cols) + 0.5) * info.cell, info.west + (bi % info.cols + 0.5) * info.cell); snow.fresh = { x, z, gain: best / 100 }; }
  }
}
function snowAt(x, z) {
  if (!snow) return 0;
  const i = Math.min(Math.max(Math.floor((x + field.halfW) / snow.cell), 0), snow.w - 1), j = Math.min(Math.max(Math.floor((z + field.halfH) / snow.cell), 0), snow.h - 1);
  return snow.depth[j * snow.w + i];
}

// ---------- labels ----------
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const elev = (m) => `<span class="el" data-m="${m}"></span>`;
let trains = [], railDist = null;

function buildLabels() {
  const L = vectors.labels, w = (p) => [p.x * KM, -p.y * KM];
  for (const p of L.passes) {
    const [x, z] = w(p);
    labels.add({ kind: 'passes', x, z, minimal: true, zoom: p.major ? 78 : 55, cls: p.major ? 'major' : '', priority: p.major ? 120 : 90, range: p.major ? Infinity : 300, stem: p.major ? 34 : 24, html: `<span class="nm">${esc(p.name)}</span>${elev(p.ele)}` });
  }
  for (const p of L.peaks) {
    const [x, z] = w(p);
    labels.add({ kind: 'peaks', x, z, zoom: 46, priority: 28 + p.iso / 2500 + p.ele / 400, range: 55 + p.iso * 0.0062, stem: 13, html: `<span class="nm">${esc(p.name)}</span>${elev(p.ele)}` });
  }
  for (const p of L.lakes) {
    const [x, z] = w(p), a = p.area;
    labels.add({ kind: 'lakes', x, z, minimal: a > 8, zoom: a > 100 ? 160 : a > 8 ? 70 : 42, anchor: 'center', cls: a > 100 ? 'big' : a > 8 ? 'mid' : '', priority: 62 + Math.log(a + 1) * 9, range: a > 100 ? Infinity : a > 20 ? 430 : a > 5 ? 250 : a > 1 ? 120 : 65, lift: 0.02, html: `<span class="nm">${esc(p.name)}</span>` });
  }
  const pr = { city: [96, 1000], town: [58, 900], village: [38, 300], hamlet: [30, 160] };
  for (const p of L.places) {
    const [x, z] = w(p), [pri, range] = pr[p.kind];
    labels.add({ kind: 'places', x, z, minimal: p.kind !== 'hamlet', zoom: { city: Infinity, town: Infinity, village: Infinity, hamlet: 80 }[p.kind], anchor: 'center', edgeFade: true, lift: 0.05, cls: p.kind, priority: pri + Math.log10(p.pop + 10) * 3, range, stem: 9, html: `<span class="nm">${esc(p.name)}</span>` });
  }
  for (const p of L.resorts) {
    const [x, z] = w(p);
    labels.add({ kind: 'resorts', x, z, zoom: 42, priority: 46, range: 190, stem: 18, html: `<span class="nm">${esc(p.name)}</span>` });
  }
  for (const s of vectors.rail.stations) {
    labels.add({ kind: 'rail', x: s.x * KM, z: -s.y * KM, zoom: 55, cls: 'station', priority: 72, range: 520, stem: 16, html: `<span class="nm">${esc(s.name.replace(' Amtrak', ''))}</span><span class="el">Amtrak ${s.code}</span>` });
  }
  // route numbers, spaced along each road
  for (const r of vectors.roads) {
    let along = 22;
    for (const l of r.lines) {
      for (let i = 2; i < l.length; i += 2) {
        along += Math.hypot(l[i] - l[i - 2], l[i + 1] - l[i - 1]) * KM;
        if (along >= 58) { along = 0; labels.add({ kind: 'shields', x: l[i] * KM, z: -l[i + 1] * KM, minimal: true, anchor: 'center', lift: 0.05, priority: 52 + (r.cls === 'interstate' ? 6 : r.cls === 'us' ? 3 : 0), range: 900, html: `<span class="sh sh-${r.cls}">${r.shield}</span>` }); }
      }
    }
  }
  for (const s of vectors.rail.schedule) {
    const it = labels.add({ kind: 'rail', x: 0, z: 0, minimal: true, zoom: 60, cls: 'train', priority: 300, range: Infinity, stem: 30, html: `<span class="nm">Zephyr ${s.train}</span><span class="el">${s.train === '5' ? 'westbound' : 'eastbound'} · scheduled</span>` });
    it.hidden = true; trains.push({ sched: s, item: it, model: makeTrain() });
  }
}

// A little train for each Zephyr: a locomotive and three cars that follow the curve of the track.
const trainModels = new THREE.Group();
function makeTrain() {
  const g = new THREE.Group(), parts = [['#27457a', 1.0], ['#d5dbe2', 1.15], ['#d5dbe2', 1.15], ['#d5dbe2', 1.15]];
  for (const [color, len] of parts) {
    const car = new THREE.Group();
    car.add(new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.17, len), new THREE.MeshBasicMaterial({ color, fog: false })));
    const roof = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.035, len * 0.92), new THREE.MeshBasicMaterial({ color: color === '#27457a' ? '#c8453a' : '#8f9aa6', fog: false })); roof.position.y = 0.1; car.add(roof);
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.04, len * 1.04), new THREE.MeshBasicMaterial({ color: '#14181d', fog: false })); base.position.y = -0.1; car.add(base);
    g.add(car);
  }
  g.visible = false; trainModels.add(g); return g;
}
// Put a train's cars along the track, head at distance s, trailing behind in the direction it came from.
function placeTrain(model, s, dir) {
  const path = overlays.railPath, total = railDist[railDist.length - 1];
  model.children.forEach((car, i) => {
    const sc = Math.min(Math.max(s - dir * i * 1.3, 0), total), a = pointAt(path, railDist, sc), b = pointAt(path, railDist, Math.min(Math.max(sc + dir * 0.6, 0), total));
    car.position.set(a[0], a[1] + 0.22, a[2]); car.rotation.y = Math.atan2(b[0] - a[0], b[2] - a[2]);
  });
  model.visible = true;
}

// ---------- California Zephyr: scheduled position from Amtrak's published timetable ----------
function prepareTrains() {
  if (!trains.length || !railDist) return;
  const path = overlays.railPath, total = railDist[railDist.length - 1];
  for (const t of trains) {
    t.stops = t.sched.stops.map((s) => {
      const x = s.x * KM, z = -s.y * KM;
      if (field.inside(x, z)) return { ...s, s: nearestOnPath(path, railDist, x, z) };
      // a stop beyond the map edge: place it past the end of the track by its straight-line distance
      const dE = Math.hypot(path[0] - x, path[2] - z), dW = Math.hypot(path[path.length - 3] - x, path[path.length - 1] - z);
      return { ...s, s: dE < dW ? -dE : total + dW };
    });
  }
}
const tzFmt = {};
function secondsOfDay(tz) {
  tzFmt[tz] ||= new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(tzFmt[tz].formatToParts(new Date()).map((x) => [x.type, +x.value]));
  return p.hour * 3600 + p.minute * 60 + p.second;
}
function updateTrains() {
  if (!railDist) return;
  const now = window.__sierraClock ?? secondsOfDay(vectors.rail.tz), total = railDist[railDist.length - 1];
  for (const t of trains) {
    const live = liveTrains[t.sched.train], note = t.item.el.querySelector('.el'), dir = t.sched.train === '5' ? 'westbound' : 'eastbound';
    if (live) {                                           // a real position from the tracker
      t.item.hidden = false; labels.move(t.item, live.x, live.z); t.x = live.x; t.z = live.z; t.on = true;
      const sLive = nearestOnPath(overlays.railPath, railDist, live.x, live.z), pl = pointAt(overlays.railPath, railDist, sLive);
      if (Math.hypot(pl[0] - live.x, pl[2] - live.z) < 4) placeTrain(t.model, sLive, t.sched.train === '5' ? 1 : -1); else t.model.visible = false;   // off the mapped track: label only
      const txt = `${dir} · live${live.mph ? ' · ' + live.mph + ' mph' : ''}`; if (note.textContent !== txt) note.textContent = txt;
      continue;
    }
    let s = null;
    for (let d = 0; d < 4 && s === null; d++) {       // the train on the map may have left its origin up to three days ago
      const time = now + d * 86400, st = t.stops;
      for (let i = 0; i < st.length; i++) {
        if (time >= st[i].arr && time <= st[i].dep) { s = st[i].s; break; }
        if (i < st.length - 1 && time > st[i].dep && time < st[i + 1].arr) { s = st[i].s + (st[i + 1].s - st[i].s) * (time - st[i].dep) / (st[i + 1].arr - st[i].dep); break; }
      }
    }
    const on = s !== null && s >= 0 && s <= total;
    t.item.hidden = !on; t.on = on; t.model.visible = false;
    if (on) { const p = pointAt(overlays.railPath, railDist, s); labels.move(t.item, p[0], p[2]); t.x = p[0]; t.z = p[2]; placeTrain(t.model, s, t.sched.train === '5' ? 1 : -1); const txt = `${dir} · scheduled`; if (note.textContent !== txt) note.textContent = txt; }
  }
}

// ---------- live conditions: chain controls, closures, alerts, incidents, radar, the train ----------
let conditions = null, liveTrains = {}, actions = [];
const traffic = new Traffic();
const weather = new Weather();
const STATUS = { CLOSED: [5, 'Closed', 'closed'], 'R-3': [4, 'R3 chains', 'r3'], 'R-2': [3, 'R2 chains', 'r2'], 'R-1': [2, 'R1 chains', 'r1'], TS: [1, 'Truck check', 'ts'] };
const ROUTES = [['I-80', 'interstate', '80'], ['US-50', 'us', '50'], ['SR-88', 'state', '88'], ['SR-4', 'state', '4'], ['SR-108', 'state', '108'], ['SR-120', 'state', '120'], ['SR-89', 'state', '89'], ['SR-49', 'state', '49'], ['US-395', 'us', '395']];
const tidy = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\b(Sr|Us|Jct|Nb|Sb|Eb|Wb|Jso|Jno|Jeo|Jwo)\b/g, (c) => c.toUpperCase());
const when = (iso) => { try { return new Date(iso).toLocaleString('en-US', { weekday: 'short', hour: 'numeric' }); } catch (e) { return ''; } };

async function refreshConditions() {
  let doc = null;
  try { doc = await (await fetch(LIVE + 'conditions.json', { cache: 'no-cache' })).json(); } catch (e) { /* no live feed here */ }
  if (!doc || (conditions && doc.updated === conditions.updated)) return;
  conditions = doc;
  labels.remove('conditions'); labels.remove('incidents');
  actions = [];
  const half = surround ? [surround.halfW, surround.halfH] : [field.halfW, field.halfH], onMap = (x, z) => Math.abs(x) < half[0] - 6 && Math.abs(z) < half[1] - 6;
  // chain controls and closure gates
  for (const c of doc.chain) {
    const [x, z] = proj.toWorld(c.lat, c.lon), st = STATUS[c.status]; if (!st || !onMap(x, z)) continue;
    const route = c.route.replace('SR-', 'Hwy ');
    labels.add({ kind: 'conditions', x, z, minimal: true, zoom: 72, cls: st[2], priority: 130 + st[0] * 6, range: 150 + st[0] * 40, stem: 20, html: `<span class="cc">${st[1]}</span><span class="el">${esc(route)} · ${esc((c.name.includes(' - ') ? c.name.split(' - ').pop() : c.name).split(' / ')[0])}</span>` });
    if (field.inside(x, z, 8)) actions.push({ x, z, weight: c.status === 'CLOSED' ? 1.6 : st[0], key: c.route + c.status, text: `${st[1]} · ${route} at ${c.name}` });
  }
  // incidents inside the model
  for (const i of doc.incidents) {
    const [x, z] = proj.toWorld(i.lat, i.lon); if (!field.inside(x, z, 4)) continue;
    const kind = /collision/i.test(i.type) ? 'Collision' : /hazard/i.test(i.type) ? 'Hazard' : /clos/i.test(i.type) ? 'Closure' : /fire/i.test(i.type) ? 'Fire' : null; if (!kind) continue;
    labels.add({ kind: 'incidents', x, z, zoom: 40, priority: 60, range: 110, stem: 12, html: `<span class="nm">${kind}</span><span class="el">${esc(tidy(i.area || i.road))}</span>` });
    actions.push({ x, z, weight: 1.4, key: 'inc' + i.lat, text: `${kind} · ${tidy(i.road)}${i.area ? ', ' + tidy(i.area) : ''}` });
  }
  // weather alerts: one stop per area, the most severe first
  const seenArea = new Set();
  for (const a of doc.alerts) {
    if (seenArea.has(a.area) || !['Extreme', 'Severe'].includes(a.severity)) continue; seenArea.add(a.area);
    const [x, z] = proj.toWorld(a.lat, a.lon); if (!field.inside(x, z)) continue;
    actions.push({ x, z, dist: 62, weight: a.severity === 'Extreme' ? 3.5 : 2.2, key: 'al' + a.area, text: `${a.event} · ${a.area}${a.ends ? ' · until ' + when(a.ends) : ''}` });
  }
  // the train
  liveTrains = {};
  for (const t of doc.trains) { const [x, z] = proj.toWorld(t.lat, t.lon); if (onMap(x, z)) liveTrains[t.num] = { x, z, mph: t.mph }; }
  updateTrains();
  // fresh snow
  if (snow?.fresh) actions.push({ x: snow.fresh.x, z: snow.fresh.z, dist: 48, weight: 2.6, key: 'fresh', text: `Fresh snow · ${fmtDepth(snow.fresh.gain, state.units)} since yesterday` });
  // one stop per road and status, heaviest first
  const seen = new Set(); actions = actions.sort((a, b) => b.weight - a.weight).filter((a) => !seen.has(a.key) && seen.add(a.key)).slice(0, 12);
  requestAnimationFrame(() => labels.measure());
  traffic.setConditions(doc.chain, doc.speeds || [], (la, lo) => proj.toWorld(la, lo));
  buildRadar(doc.radar); updateStatus(); applyLayers();
}

async function buildRadar(radar) {
  if (!radar || !radar.tiles.length) { terrain.uniforms.uRadar.value = 0; return; }
  const tiles = {};
  await Promise.all(radar.tiles.map(async ([x, y, file]) => {
    try {
      const bmp = await loadBitmap((GH ? LIVE : 'live/') + file), cv = document.createElement('canvas'); cv.width = cv.height = 256;
      const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(bmp, 0, 0); tiles[x + '/' + y] = cx.getImageData(0, 0, 256, 256).data;
    } catch (e) { /* a missing tile is simply clear sky */ }
  }));
  const hw = surround ? surround.halfW : field.halfW, hh = surround ? surround.halfH : field.halfH, cell = 0.6, w = Math.round(hw * 2 / cell), h = Math.round(hh * 2 / cell);
  const px = new Uint8Array(w * h * 4), n = 2 ** radar.z * 256, wet = new Uint8Array(w * h); let any = 0;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const [lat, lon] = proj.inverse(((i + 0.5) * cell - hw) / KM, (hh - (j + 0.5) * cell) / KM);
    const gx = (lon + 180) / 360 * n, gy = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * n;
    const t = tiles[Math.floor(gx / 256) + '/' + Math.floor(gy / 256)]; if (!t) continue;
    const s = ((Math.floor(gy) & 255) * 256 + (Math.floor(gx) & 255)) * 4, o = (j * w + i) * 4;
    if (t[s + 3] > 8) { px[o] = t[s]; px[o + 1] = t[s + 1]; px[o + 2] = t[s + 2]; px[o + 3] = t[s + 3]; any++; wet[j * w + i] = t[s] > 170 ? 2 : 1; }   // yellow and red echoes count as heavy
  }
  const tex = new THREE.DataTexture(px, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.needsUpdate = true;
  terrain.uniforms.tRadar.value?.dispose?.();
  terrain.uniforms.tRadar.value = tex; terrain.uniforms.uWideHalf.value.set(hw, hh);
  if (surround) surround.uniforms.tRadar.value = tex;
  weather.setRadar({ w, h, cell, halfW: hw, halfH: hh, data: wet });
  radarReady = any > 0; applyLayers();
}
let radarReady = false;

function updateStatus() {
  const now = new Date();
  $('#st-time').innerHTML = `<b>${now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</b> ${now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}`;
  if (!conditions) { $('#st-routes').innerHTML = ''; $('#st-alert').textContent = ''; $('#st-meta').textContent = ''; return; }
  const worst = {};
  for (const c of conditions.chain) { const st = STATUS[c.status]; if (st && (!worst[c.route] || st[0] > worst[c.route][0])) worst[c.route] = st; }
  $('#st-routes').innerHTML = ROUTES.map(([id, cls, num]) => { const w = worst[id]; return `<span class="rt ${w ? w[2] : 'ok'}"><b class="sh sh-${cls}">${num}</b>${w ? w[1] : ''}</span>`; }).join('');
  const byEvent = new Map();
  for (const a of conditions.alerts) if (['Extreme', 'Severe'].includes(a.severity)) { if (!byEvent.has(a.event)) byEvent.set(a.event, { areas: [], ends: a.ends }); byEvent.get(a.event).areas.push(a.area); }
  $('#st-alert').innerHTML = [...byEvent].slice(0, 2).map(([ev, v]) => `<div><b>${esc(ev)}</b> ${esc([...new Set(v.areas)].join(', '))}${v.ends ? ' · until ' + when(v.ends) : ''}</div>`).join('');
  const up = new Date(conditions.updated), age = (now - up) / 60000;
  $('#st-key').innerHTML = (snow && state.layers.snow ? `<span><i class="k-snow"></i>Snowpack, thin to ${fmtDepth(snow.max, state.units)}</span>` + (snow.fresh ? '<span><i class="k-fresh"></i>New since yesterday</span>' : '') : '') + (radarReady && state.layers.radar ? '<span><i class="k-rad"></i>Falling now (radar)</span>' : '');
  $('#st-meta').textContent = `Roads and weather ${age > 90 ? 'as of ' + up.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : up.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` + (snow ? ` · Snow ${new Date(snow.date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : '');
  requestAnimationFrame(resize);     // the status block changed size: keep map labels clear of it
}

// ---------- appearance ----------
let lastUi = null;
function currentTheme() {
  if (state.theme !== 'live') return THEMES[state.theme];
  const [lat, lon] = [meta.proj.lat0, meta.proj.lon0];
  return liveTheme(THEMES, window.__sierraDate ? new Date(window.__sierraDate) : new Date(), lat, lon);
}
function applyTheme() {
  const t = currentTheme();
  terrain.setTheme(t); surround?.setTheme(t);
  sky.material.uniforms.uHorizon.value.set(t.fog); sky.material.uniforms.uZenith.value.set(t.sky);
  scene.fog.color.set(t.fog); scene.fog.density = t.fogDensity;
  renderer.setClearColor(t.fog);
  document.documentElement.dataset.ui = t.ui;
  if (overlays.materials.length && lastUi !== t.ui) { overlays.build(mesh, t.ui); overlays.setResolution(canvas.clientWidth, canvas.clientHeight); applyLayers(); }
  lastUi = t.ui;
}
function applyLayers() {
  const l = state.layers;
  overlays.layers.roads.visible = l.roads; overlays.layers.rail.visible = l.rail; overlays.layers.rivers.visible = l.rivers;
  terrain.uniforms.uContours.value = l.contours ? 1 : 0;
  terrain.uniforms.uSnow.value = l.snow && snow ? 1 : 0;
  weather.points.visible = l.radar && radarReady;
  const rd = l.radar && radarReady ? 1 : 0; terrain.uniforms.uRadar.value = rd; if (surround) surround.uniforms.uRadar.value = rd;
  if (traffic.points) traffic.points.visible = l.traffic && l.roads;
  labels.setEnabled('conditions', l.conditions); labels.setEnabled('incidents', l.conditions);
  $('#snow-note').textContent = l.snow && snow ? 'Snow depth, ' + new Date(snow.date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
  for (const k of ['passes', 'peaks', 'lakes', 'places', 'resorts', 'rail']) labels.setEnabled(k, l[k]);
  labels.setEnabled('shields', l.shields && l.roads);
}
function applyUnits() {
  terrain.uniforms.uInterval.value = state.units === 'm' ? 100 : 200 * 0.3048;
  for (const el of document.querySelectorAll('.el[data-m]')) el.textContent = fmtElev(+el.dataset.m, state.units);
  labels.items.length && requestAnimationFrame(() => labels.measure());
}
function applyRelief() { world.scale.y = state.ex; labels.ex = state.ex; }

// ---------- camera ----------
const ROT = () => (meta.proj.rot || 0);
// compass bearing (degrees clockwise from north) of the camera as seen from the target -> orbit angle
function bearingToTheta(deg) { const g = THREE.MathUtils.degToRad(deg + ROT()); return Math.atan2(Math.sin(g), -Math.cos(g)); }
function viewPose([, , lat, lon, dist, bearing, tilt]) {
  const [x, z] = proj.toWorld(lat, lon), portrait = canvas.clientWidth < canvas.clientHeight;
  const k = Math.max(1, (canvas.clientHeight / Math.max(canvas.clientWidth, 1)) * 0.82);
  return { x, z, dist: dist * (portrait ? Math.min(k, 1.4) : 1), theta: bearingToTheta(bearing), phi: THREE.MathUtils.degToRad(tilt) };
}
function currentPose() {
  return { x: controls.target.x, y: controls.target.y, z: controls.target.z, dist: camera.position.distanceTo(controls.target), theta: controls.getAzimuthalAngle(), phi: controls.getPolarAngle() };
}
function setPose(p) {
  const y = p.y ?? mesh.at(p.x, p.z) * state.ex;
  controls.target.set(p.x, y, p.z);
  const s = Math.sin(p.phi);
  camera.position.set(p.x + p.dist * s * Math.sin(p.theta), y + p.dist * Math.cos(p.phi), p.z + p.dist * s * Math.cos(p.theta));
  camera.lookAt(controls.target);
}
let flight = null;
function setView(pose, instant, seconds = 4.2) {
  if (instant) { setPose(pose); controls.update(); return; }
  const from = currentPose();
  let d = pose.theta - from.theta; d = Math.atan2(Math.sin(d), Math.cos(d));
  // the target height glides from start to finish instead of riding every ridge on the way
  flight = { from, to: { ...pose, y: mesh.at(pose.x, pose.z) * state.ex, theta: from.theta + d }, t0: performance.now(), dur: seconds * 1000 };
  controls.enabled = false;
}
const smooth = (k) => k * k * k * (k * (k * 6 - 15) + 10);     // eases in and out with no jolt at either end
function stepFlight(now) {
  const f = flight, k = Math.min(1, (now - f.t0) / f.dur), e = smooth(k), L = (a, b) => a + (b - a) * e;
  // rise a little mid-flight when the two views are far apart
  const far = Math.hypot(f.to.x - f.from.x, f.to.z - f.from.z), hump = Math.sin(Math.PI * e) * Math.min(1, Math.max(0, far - 40) / 160);
  setPose({ x: L(f.from.x, f.to.x), y: L(f.from.y, f.to.y), z: L(f.from.z, f.to.z), dist: Math.exp(L(Math.log(f.from.dist), Math.log(f.to.dist))) * (1 + hump * 0.7), theta: L(f.from.theta, f.to.theta), phi: L(f.from.phi, f.to.phi) });
  if (k >= 1) { flight = null; controls.enabled = true; controls.update(); }
}
function constrain() {
  const t = controls.target, hw = field.halfW, hh = field.halfH;
  const cx = Math.min(Math.max(t.x, -hw), hw), cz = Math.min(Math.max(t.z, -hh), hh);
  camera.position.x += cx - t.x; camera.position.z += cz - t.z; t.x = cx; t.z = cz;
  // follow the ground under the target slowly, so panning across ridges does not bounce the camera
  const dy = (mesh.at(t.x, t.z) * state.ex - t.y) * 0.035;
  t.y += dy; camera.position.y += dy;
  if (field.inside(camera.position.x, camera.position.z)) {
    const floor = mesh.at(camera.position.x, camera.position.z) * state.ex + 0.5;
    if (camera.position.y < floor) camera.position.y += (floor - camera.position.y) * 0.25;
  }
}

// ---------- floating: the screensaver ----------
let floatedOnce = false;
let floater = null, floating = false, lastInput = performance.now(), nextLook = 0, lookIndex = 0, wake = null;
const IDLE = saver ? 25000 : 150000;      // ms without input before the map starts floating by itself
function startFloat() {
  if (floating || !floater) return;
  flight = null; floater.begin(currentPose(), saver && !floatedOnce); floatedOnce = true; floating = true; controls.enabled = false;
  document.body.classList.add('floating'); labels.minimal = true; markView(-1); resize(); requestAnimationFrame(() => labels.measure());
  navigator.wakeLock?.request?.('screen').then((w) => { wake = w; }).catch(() => {});
}
function stopFloat() {
  if (!floating) return;
  floating = false; controls.enabled = true; controls.update(); floater.focus = null;
  document.body.classList.remove('floating'); labels.minimal = false; resize(); requestAnimationFrame(() => labels.measure());
  wake?.release?.().catch(() => {}); wake = null;
}
const startTour = startFloat, stopTour = stopFloat;
function markView(i) { document.querySelectorAll('#views button').forEach((b, j) => b.classList.toggle('on', j === i)); }

// ---------- interface ----------
function buildUI() {
  const lay = $('#layers');
  for (const [k, name] of LAYERS) {
    const id = 'ly-' + k, row = document.createElement('label');
    row.className = 'row'; row.htmlFor = id;
    row.innerHTML = `<span>${name}</span><input type="checkbox" id="${id}" ${state.layers[k] ? 'checked' : ''}><i></i>`;
    if (k === 'snow' && !snow) row.hidden = true;
    row.querySelector('input').addEventListener('change', (e) => { state.layers[k] = e.target.checked; applyLayers(); save(); });
    lay.appendChild(row);
  }
  const seg = (root, options, get, set) => {
    for (const [val, name] of options) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = name; b.classList.toggle('on', get() === val);
      b.addEventListener('click', () => { set(val); root.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); save(); });
      root.appendChild(b);
    }
  };
  seg($('#units'), [['ft', 'Feet'], ['m', 'Metres']], () => state.units, (v) => { state.units = v; applyUnits(); });
  seg($('#theme'), [['live', 'Live'], ...Object.entries(THEMES).map(([k, t]) => [k, t.label])], () => state.theme, (v) => { state.theme = v; applyTheme(); });
  seg($('#quality'), [['auto', 'Auto'], ...Object.entries(QUALITY).map(([k, q]) => [k, q.label])], () => state.quality, (v) => { state.quality = v; setQuality(v === 'auto' ? autoQuality() : v); });
  const ex = $('#ex'); ex.value = state.ex; $('#ex-v').textContent = (+state.ex).toFixed(1) + '×';
  ex.addEventListener('input', () => { state.ex = +ex.value; $('#ex-v').textContent = state.ex.toFixed(1) + '×'; applyRelief(); save(); });
  const pk = $('#peak'); pk.value = state.peak; $('#peak-v').textContent = Math.round(state.peak * 100) + '%';
  pk.addEventListener('input', () => { $('#peak-v').textContent = Math.round(pk.value * 100) + '%'; });
  pk.addEventListener('change', () => { state.peak = +pk.value; buildMesh(); applyLayers(); save(); });

  const views = $('#views');
  VIEWS.forEach((v, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.innerHTML = `<span>${v[0]}</span>` + (v[1] ? `<b class="sh sh-${v[1][0]}">${v[1][1]}</b>` : '');
    b.addEventListener('click', () => { stopTour(); setView(viewPose(v)); markView(i); });
    views.appendChild(b);
  });
  markView(0);
  $('#tour').addEventListener('click', (e) => { e.stopPropagation(); floating ? stopFloat() : startFloat(); });
  $('#panel-btn').addEventListener('click', () => document.body.classList.toggle('panel-open'));
  $('#panel-close').addEventListener('click', () => document.body.classList.remove('panel-open'));
  $('#compass').addEventListener('click', () => { stopTour(); setView({ ...currentPose(), y: undefined, theta: bearingToTheta(180) }, false, 1.4); });
  $('#zoom-in').addEventListener('click', () => { stopTour(); const p = currentPose(); setView({ ...p, dist: Math.max(controls.minDistance, p.dist * 0.6) }, false, 0.8); });
  $('#zoom-out').addEventListener('click', () => { stopTour(); const p = currentPose(); setView({ ...p, dist: Math.min(controls.maxDistance, p.dist / 0.6) }, false, 0.8); });
  $('#stats').textContent = describeDetail();

  const input = () => { lastInput = performance.now(); if (floating) stopFloat(); };
  window.addEventListener('pointerdown', input, true); window.addEventListener('wheel', input, { passive: true, capture: true }); window.addEventListener('keydown', input, true);
  canvas.addEventListener('pointerdown', () => markView(-1));
  canvas.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') { pointer = [e.offsetX, e.offsetY]; } });
  canvas.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') pointer = [e.offsetX, e.offsetY]; });
  canvas.addEventListener('pointerleave', () => { pointer = null; $('#readout').classList.remove('on'); });
  window.addEventListener('resize', resize);
}
function describeDetail() {
  const q = QUALITY[quality];
  return `${q.label} detail · ${(terrain.triangles / 1e6).toFixed(1)}M triangles · ${Math.round(mesh.cellKm * 1000)} m mesh · ${reliefFor(q.relief).cell} m relief`;
}
async function setQuality(q) {
  if (q === quality) return;
  quality = q;
  const rel = reliefFor(QUALITY[q].relief);
  if (!reliefCache[rel.w]) {
    reliefCache[rel.w] = await loadTexture(rel.file);
    reliefCache[rel.w].anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  }
  terrain.uniforms.tRelief.value = reliefCache[rel.w];
  buildMesh(); applyLayers();
  $('#stats').textContent = describeDetail();
}

let pointer = null, lastReadout = 0;
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
function updateReadout(now) {
  if (!pointer || now - lastReadout < 70) return;
  lastReadout = now;
  ndc.set(pointer[0] / canvas.clientWidth * 2 - 1, -(pointer[1] / canvas.clientHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const o = ray.ray.origin, d = ray.ray.direction, hit = mesh.raycast(o.x, o.y, o.z, d.x, d.y, d.z, state.ex);
  const el = $('#readout');
  if (!hit) { el.classList.remove('on'); return; }
  const [lat, lon] = proj.inverse(hit[0] / KM, -hit[2] / KM);
  const sd = state.layers.snow ? snowAt(hit[0], hit[2]) : 0;
  el.innerHTML = `<b>${fmtElev(field.at(hit[0], hit[2]) / KM, state.units)}</b>${sd > 0.02 ? `<em>${fmtDepth(sd, state.units)} snow</em>` : ''}<span>${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? 'N' : 'S'}  ${Math.abs(lon).toFixed(4)}° ${lon < 0 ? 'W' : 'E'}</span>`;
  el.classList.add('on');
}

function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  overlays?.setResolution(w, h);
  if (labels) {   // keep labels clear of the interface
    labels.keepOut = (floating ? ['#title'] : ['#title', '#panel-btn', '#views-bar', '#nav']).map((s) => { const r = $(s).getBoundingClientRect(); return [r.left - 6, r.top - 6, r.right + 6, r.bottom + 6]; });
  }
  baseWidth = w < 700 ? 0.85 : w > 2600 ? 1.5 : 1; lastDist = 0;
}

// ---------- frame loop ----------
let slow = 0, lastT = 0, lastTrain = 0, lastDist = 0, baseWidth = 1;
function frame(now) {
  const dt = now - lastT; lastT = now;
  terrain.uniforms.uTime.value = now / 1000;
  weather.reach = Math.min(150, Math.max(35, camera.position.distanceTo(controls.target) * 1.15));
  // flakes and drops scale with the view: 6 px at the float's distance, smaller as you pull back
  weather.material.size = Math.min(8, Math.max(1.2, 6 * 104 / camera.position.distanceTo(controls.target))) * Math.min(1.6, Math.max(1, canvas.clientWidth / 1500));
  weather.step(dt / 1000, [controls.target.x, controls.target.z], (x, z) => (shaped.inside(x, z) ? shaped.at(x, z) : 0), (x, z) => snowAt(x, z) > 0.02 || (field.inside(x, z) && field.at(x, z) > 1.7));
  traffic.material.size = 4.4 * Math.min(1.6, Math.max(1, canvas.clientWidth / 1500)); traffic.step(dt / 1000);
  if (floating) { floater.wide = canvas.clientWidth < canvas.clientHeight ? 1.5 : Math.max(1, 1.65 / (canvas.clientWidth / canvas.clientHeight)); setPose(floater.step(dt / 1000)); }
  else if (flight) stepFlight(now); else { controls.update(); constrain(); if (now - lastInput > IDLE) startFloat(); }
  sky.position.copy(camera.position);
  const cd = camera.position.distanceTo(controls.target);
  if (Math.abs(cd - lastDist) > lastDist * 0.03) { lastDist = cd; overlays.setWidthScale(baseWidth * Math.min(1.2, Math.max(0.62, 1.28 - cd / 620))); }
  if (now - lastTrain > 1000) { lastTrain = now; updateTrains(); }
  renderer.render(scene, camera);
  labels.update(camera, canvas.clientWidth, canvas.clientHeight, now, camera.position.distanceTo(controls.target));
  $('#needle').style.transform = `rotate(${controls.getAzimuthalAngle() + THREE.MathUtils.degToRad(ROT())}rad)`;
  updateReadout(now);
  // in Auto, ease off when the device cannot keep up
  if (state.quality === 'auto' && dt > 0 && dt < 500) {
    slow = dt > 30 ? slow + 1 : Math.max(0, slow - 2);
    if (slow > 90) {
      slow = 0;
      if (pixelRatio > 1) { pixelRatio = Math.max(1, pixelRatio - 0.5); renderer.setPixelRatio(pixelRatio); resize(); }
      else if (quality === 'high') setQuality('medium'); else if (quality === 'medium') setQuality('low');
      $('#stats').textContent = describeDetail();
    }
  }
}

boot().catch((e) => { console.error(e); $('#load-msg').textContent = 'The map could not load: ' + e.message; });
