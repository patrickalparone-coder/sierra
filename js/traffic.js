// Traffic: little cars flowing along the featured roads. Each dot is a symbol, not a counted vehicle.
// Its pace and colour come from real data where there is some: Caltrans travel times (live speed),
// chain controls (25 to 30 mph limits) and closure gates (no cars). Elsewhere cars move at the
// road's usual speed. Motion is sped up so it reads from far away.
import * as THREE from 'three';
import { measure } from './overlays.js';

const USUAL = { interstate: 65, us: 55, state: 45 };   // mph when nothing says otherwise
const SPACING = 3.0;                                    // km between cars in each direction
const TIME_SCALE = 11;                                  // how much faster than life the cars move
const CHAIN_MPH = { 'R-1': 30, 'R-2': 28, 'R-3': 25 };  // Caltrans chain-control speed limits

export class Traffic {
  constructor() {
    this.points = null; this.paths = []; this.cars = [];
    const cv = document.createElement('canvas'); cv.width = cv.height = 32;
    const cx = cv.getContext('2d'), g = cx.createRadialGradient(16, 16, 0, 16, 16, 16);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.42, 'rgba(255,255,255,1)'); g.addColorStop(0.5, 'rgba(0,0,0,0.9)'); g.addColorStop(0.8, 'rgba(0,0,0,0.75)'); g.addColorStop(1, 'rgba(0,0,0,0)');   // bright core, dark rim, so a car shows on snow and at night
    cx.fillStyle = g; cx.fillRect(0, 0, 32, 32);
    this.material = new THREE.PointsMaterial({ size: 5.5, opacity: 0.6, sizeAttenuation: false, vertexColors: true, map: new THREE.CanvasTexture(cv), transparent: true, alphaTest: 0.15, depthWrite: false, fog: false });
    this.palette = { free: new THREE.Color('#ffffff'), slow: new THREE.Color('#ffb43d'), crawl: new THREE.Color('#ff4a3d') };
  }

  // roads: [{ id, cls, lines }] from the map data. roadPaths: { id: [draped point arrays] } from Overlays.
  build(group, roads, roadPaths) {
    if (this.points) { group.remove(this.points); this.points.geometry.dispose(); }
    this.paths = []; this.cars = [];
    for (const r of roads) for (const p of roadPaths[r.id] || []) {
      const dist = measure(p), len = dist[dist.length - 1]; if (len < 3) continue;
      const path = { route: r.id.replace('CA-', 'SR-'), cls: r.cls, p, dist, len, fwd: new Float32Array(dist.length).fill(USUAL[r.cls]), rev: new Float32Array(dist.length).fill(USUAL[r.cls]) };
      this.paths.push(path);
      const n = Math.max(1, Math.floor(len / SPACING));
      for (const dir of [1, -1]) for (let i = 0; i < n; i++) this.cars.push({ path, dir, s: (i + Math.random()) / n * len });
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.cars.length * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.cars.length * 3), 3));
    this.points = new THREE.Points(g, this.material); this.points.frustumCulled = false; this.points.renderOrder = 30;
    group.add(this.points);
    if (this.last) this.setConditions(this.last.chain, this.last.speeds, this.last.toWorld);
  }

  nearest(path, x, z) {
    let best = Infinity, bi = 0; const p = path.p;
    for (let i = 0; i < path.dist.length; i++) { const d = (p[i * 3] - x) ** 2 + (p[i * 3 + 2] - z) ** 2; if (d < best) { best = d; bi = i; } }
    return [bi, Math.sqrt(best)];
  }

  // chain: Caltrans chain-control and closure points. speeds: live segments [{ route, blat, blon, elat, elon, mph }].
  setConditions(chain, speeds, toWorld) {
    this.last = { chain, speeds, toWorld };
    for (const path of this.paths) { path.fwd.fill(USUAL[path.cls]); path.rev.fill(USUAL[path.cls]); path.live = false; }
    // live speeds: each segment covers the road between its two ends, in its direction of travel
    for (const s of speeds || []) {
      const [bx, bz] = toWorld(s.blat, s.blon), [ex, ez] = toWorld(s.elat, s.elon);
      for (const path of this.paths) {
        if (path.route !== s.route) continue;
        const [a, da] = this.nearest(path, bx, bz), [b, db] = this.nearest(path, ex, ez);
        if (da > 1.5 || db > 1.5 || a === b) continue;
        const arr = b > a ? path.fwd : path.rev, lo = Math.min(a, b), hi = Math.max(a, b), span = path.dist[hi] - path.dist[lo];
        for (let i = lo; i <= hi; i++) if (!arr.span || !arr.span[i] || span < arr.span[i]) { arr[i] = s.mph; (arr.span ||= new Float32Array(arr.length))[i] = span; }   // the shortest segment wins
        path.live = true;
      }
    }
    for (const path of this.paths) { if (path.fwd.span) path.fwd.span = null; if (path.rev.span) path.rev.span = null; }
    // chain controls slow the road for a few km either side of the checkpoint; closure gates empty it
    const closed = {};
    for (const c of chain || []) {
      const [x, z] = toWorld(c.lat, c.lon);
      for (const path of this.paths) {
        if (path.route !== c.route) continue;
        const [i, d] = this.nearest(path, x, z); if (d > 2.5) continue;
        if (c.status === 'CLOSED') { (closed[path.route] ||= []).push([path, path.dist[i]]); continue; }
        const mph = CHAIN_MPH[c.status]; if (!mph) continue;
        for (let k = 0; k < path.dist.length; k++) if (Math.abs(path.dist[k] - path.dist[i]) < 8) { path.fwd[k] = Math.min(path.fwd[k], mph); path.rev[k] = Math.min(path.rev[k], mph); }
      }
    }
    for (const list of Object.values(closed)) {
      // two gates on the same stretch of road close everything between them; a lone gate closes 10 km around it
      const byPath = new Map(); for (const [path, s] of list) (byPath.get(path) || byPath.set(path, []).get(path)).push(s);
      for (const [path, ss] of byPath) {
        const lo = ss.length > 1 ? Math.min(...ss) : ss[0] - 10, hi = ss.length > 1 ? Math.max(...ss) : ss[0] + 10;
        for (let k = 0; k < path.dist.length; k++) if (path.dist[k] >= lo && path.dist[k] <= hi) { path.fwd[k] = 0; path.rev[k] = 0; }
      }
    }
  }

  step(dt) {
    if (!this.points || !this.points.visible) return;
    dt = Math.min(dt, 0.1);
    const pos = this.points.geometry.getAttribute('position'), col = this.points.geometry.getAttribute('color'), { free, slow, crawl } = this.palette, c = new THREE.Color();
    for (let n = 0; n < this.cars.length; n++) {
      const car = this.cars[n], path = car.path, { p, dist, len } = path;
      let lo = 0, hi = dist.length - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (dist[m] <= car.s) lo = m; else hi = m; }
      const mph = (car.dir > 0 ? path.fwd : path.rev)[lo];
      if (mph <= 0) {            // closed: this car does not exist here; move it along so it reappears beyond the closure
        car.s += car.dir * 60 * dt; if (car.s > len) car.s -= len; if (car.s < 0) car.s += len;
        pos.setXYZ(n, 0, -50, 0); continue;
      }
      car.s += car.dir * mph * 1.609 / 3600 * TIME_SCALE * dt;
      if (car.s > len) car.s -= len; if (car.s < 0) car.s += len;
      const t = (car.s - dist[lo]) / Math.max(dist[hi] - dist[lo], 1e-6), a = lo * 3, b = hi * 3;
      const tx = p[b] - p[a], tz = p[b + 2] - p[a + 2], tl = Math.hypot(tx, tz) || 1, off = 0.16 * car.dir;   // keep right
      pos.setXYZ(n, p[a] + tx * t - tz / tl * off, p[a + 1] + (p[b + 1] - p[a + 1]) * t + 0.05, p[a + 2] + tz * t + tx / tl * off);
      const k = mph / USUAL[path.cls];
      c.copy(k > 0.8 ? free : k > 0.45 ? slow : crawl); col.setXYZ(n, c.r, c.g, c.b);
    }
    pos.needsUpdate = true; col.needsUpdate = true;
  }
}
