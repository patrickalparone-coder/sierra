// Falling snow and rain, drawn only where the radar shows precipitation right now.
// Each flake is a symbol: where it falls is real (radar), how it falls is animation.
import * as THREE from 'three';

const COUNT = 2800;                   // particles

export class Weather {
  constructor() {
    const cv = document.createElement('canvas'); cv.width = cv.height = 32;
    const cx = cv.getContext('2d'), g = cx.createRadialGradient(16, 16, 0, 16, 16, 16);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.42, 'rgba(255,255,255,1)'); g.addColorStop(0.56, 'rgba(22,40,78,0.95)'); g.addColorStop(0.82, 'rgba(22,40,78,0.8)'); g.addColorStop(1, 'rgba(22,40,78,0)');
    cx.fillStyle = g; cx.fillRect(0, 0, 32, 32);
    this.material = new THREE.PointsMaterial({ size: 6, opacity: 1, sizeAttenuation: false, vertexColors: true, map: new THREE.CanvasTexture(cv), transparent: true, alphaTest: 0.05, depthWrite: false, fog: false });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(COUNT * 3).fill(-999), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(COUNT * 3).fill(1), 3));
    this.points = new THREE.Points(geo, this.material); this.points.frustumCulled = false; this.points.renderOrder = 40; this.points.visible = false;
    this.p = Array.from({ length: COUNT }, () => ({ life: 0 }));
    this.grid = null; this.t = 0; this.reach = 120;   // km around the view centre that flakes can occupy
  }

  // grid: { w, h, cell, halfW, halfH, data: Uint8Array } where data is 0 (clear), 1 (light) or 2 (heavy), row 0 at the map's top.
  setRadar(grid) { this.grid = grid; for (const q of this.p) q.life = 0; }

  intensity(x, z) {
    const g = this.grid; if (!g) return 0;
    const i = Math.floor((x + g.halfW) / g.cell), j = Math.floor((z + g.halfH) / g.cell);
    return i < 0 || j < 0 || i >= g.w || j >= g.h ? 0 : g.data[j * g.w + i];
  }

  // centre: [x, z] the view is looking at. ground(x, z): surface height km. snowy(x, z): true where it falls as snow.
  step(dt, centre, ground, snowy) {
    if (!this.points.visible || !this.grid) return;
    dt = Math.min(dt, 0.1); this.t += dt;
    const pos = this.points.geometry.getAttribute('position'), col = this.points.geometry.getAttribute('color');
    let spawns = 140;                                   // cap the lookups per frame
    for (let n = 0; n < COUNT; n++) {
      const q = this.p[n];
      if (q.life <= 0) {
        if (spawns-- <= 0) continue;
        const x = centre[0] + (Math.random() * 2 - 1) * this.reach, z = centre[1] + (Math.random() * 2 - 1) * this.reach, k = this.intensity(x, z);
        if (!k || (k === 1 && Math.random() < 0.45)) { pos.setXYZ(n, 0, -999, 0); continue; }
        q.x = x; q.z = z; q.g = ground(x, z); q.snow = snowy(x, z);
        q.y = q.g + 0.4 + Math.random() * 2.6; q.life = 1; q.sway = Math.random() * 6.28;
        // white core inside a dark ring, so a flake reads over snow and over bare ground alike; rain is tinted blue
        if (q.snow) col.setXYZ(n, 1, 1, 1); else col.setXYZ(n, 0.5, 0.72, 1);
      }
      q.y -= (q.snow ? 0.34 : 1.5) * dt;               // snow drifts down, rain drops fast
      if (q.snow) q.x += Math.sin(this.t * 0.9 + q.sway) * 0.12 * dt;
      if (q.y <= q.g + 0.03 || Math.abs(q.x - centre[0]) > this.reach * 1.3 || Math.abs(q.z - centre[1]) > this.reach * 1.3) { q.life = 0; pos.setXYZ(n, 0, -999, 0); continue; }
      pos.setXYZ(n, q.x, q.y, q.z);
    }
    pos.needsUpdate = true; col.needsUpdate = true;
  }
}
