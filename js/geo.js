// Map geometry: projection between latitude/longitude and map coordinates, and the height field.
// Map coordinates are metres from the map centre: x across the range, y along it. The frame is turned
// so that map-up points `rot` degrees west of north. World units are kilometres:
// world X = map x, world Y = up, world Z = -map y.

export const KM = 0.001;

export class Projection {
  // Ellipsoidal Transverse Mercator. Parameters come from data/meta.json so the page and the
  // build pipeline always agree.
  constructor(p) { Object.assign(this, p); this.rad = Math.PI / 180; this.cr = Math.cos((p.rot || 0) * this.rad); this.sr = Math.sin((p.rot || 0) * this.rad); }

  forward(lat, lon) {
    const { alpha, c, A, N0, lon0, rad } = this;
    const s = Math.sin(lat * rad), lam = (lon - lon0) * rad;
    const t = Math.sinh(Math.atanh(s) - c * Math.atanh(c * s));
    const xi = Math.atan2(t, Math.cos(lam)), eta = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
    let E = eta, N = xi;
    for (let j = 1; j <= 3; j++) {
      E += alpha[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
      N += alpha[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    }
    const e = A * E, n = A * N - N0;           // true east and north, then turned into the map frame
    return [e * this.cr + n * this.sr, -e * this.sr + n * this.cr];
  }

  inverse(x, y) {
    const { beta, delta, A, N0, lon0, rad } = this;
    const e = x * this.cr - y * this.sr, n = x * this.sr + y * this.cr;
    const xi = (n + N0) / A, eta = e / A;
    let xi1 = xi, eta1 = eta;
    for (let j = 1; j <= 3; j++) {
      xi1 -= beta[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
      eta1 -= beta[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
    }
    const chi = Math.asin(Math.sin(xi1) / Math.cosh(eta1));
    let phi = chi;
    for (let j = 1; j <= 3; j++) phi += delta[j - 1] * Math.sin(2 * j * chi);
    return [phi / rad, lon0 + Math.atan2(Math.sinh(eta1), Math.cos(xi1)) / rad];
  }

  // lat/lon straight to world kilometres (x, z)
  toWorld(lat, lon) { const [x, y] = this.forward(lat, lon); return [x * KM, -y * KM]; }
}

export class HeightField {
  // data: Float32Array of metres, row 0 at the north edge. cell: metres per sample.
  constructor(data, w, h, cell, halfW, halfH) {
    this.data = data; this.w = w; this.h = h;
    this.cellKm = cell * KM; this.halfW = halfW * KM; this.halfH = halfH * KM;
  }

  // Height in kilometres at world (x, z), bilinear.
  at(x, z) {
    const { w, h, data } = this;
    let gx = (x + this.halfW) / this.cellKm - 0.5, gz = (z + this.halfH) / this.cellKm - 0.5;
    gx = Math.min(Math.max(gx, 0), w - 1.001); gz = Math.min(Math.max(gz, 0), h - 1.001);
    const c = gx | 0, r = gz | 0, fx = gx - c, fz = gz - r, i = r * w + c;
    return ((data[i] * (1 - fx) + data[i + 1] * fx) * (1 - fz) + (data[i + w] * (1 - fx) + data[i + w + 1] * fx) * fz) * KM;
  }

  // A copy with every height passed through fn (metres in, metres out).
  map(fn) { const out = new Float32Array(this.data.length); for (let i = 0; i < out.length; i++) out[i] = fn(this.data[i]); return new HeightField(out, this.w, this.h, this.cellKm / KM, this.halfW / KM, this.halfH / KM); }

  inside(x, z, margin = 0) { return Math.abs(x) <= this.halfW - margin && Math.abs(z) <= this.halfH - margin; }

  // A coarser copy: each sample is the mean of a step x step block.
  downsample(step) {
    if (step === 1) return this;
    const w = Math.floor(this.w / step), h = Math.floor(this.h / step), out = new Float32Array(w * h), src = this.data, W = this.w;
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
      let s = 0;
      for (let j = 0; j < step; j++) { const o = (r * step + j) * W + c * step; for (let i = 0; i < step; i++) s += src[o + i]; }
      out[r * w + c] = s / (step * step);
    }
    return new HeightField(out, w, h, this.cellKm / KM * step, this.halfW / KM, this.halfH / KM);
  }

  // First point where a ray meets the surface (heights scaled by ex). Returns [x, y, z] or null.
  raycast(ox, oy, oz, dx, dy, dz, ex, maxDist = 900) {
    let t = 0, step = 0.6, prev = 0;
    while (t < maxDist) {
      const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t;
      if (this.inside(x, z)) {
        const hgt = this.at(x, z) * ex;
        if (y <= hgt) {
          let a = prev, b = t;                 // bisect between the last point above and this one
          for (let k = 0; k < 14; k++) {
            const m = (a + b) / 2;
            if (oy + dy * m <= this.at(ox + dx * m, oz + dz * m) * ex) b = m; else a = m;
          }
          return [ox + dx * b, oy + dy * b, oz + dz * b];
        }
        step = Math.max(0.12, (y - hgt) * 0.35);
      } else {
        if (y < -2 && dy <= 0) return null;
        step = 2;
      }
      prev = t; t += step;
    }
    return null;
  }
}

export function fmtDepth(metres, units) {
  return units === 'm' ? (metres < 1 ? Math.round(metres * 100) + ' cm' : metres.toFixed(1) + ' m') : Math.round(metres * 39.3701) + ' in';
}

export function fmtElev(metres, units) {
  return units === 'm' ? Math.round(metres).toLocaleString('en-US') + ' m' : Math.round(metres * 3.28084).toLocaleString('en-US') + ' ft';
}
