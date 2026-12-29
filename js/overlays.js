// Draped line layers: roads, the railroad and rivers.
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { KM } from './geo.js';

export const LINE_STYLES = {
  light: {
    interstate: { color: '#c2452d', casing: '#5c1f14', width: 3.4, hidden: '#7d3fb0' },
    us: { color: '#e0962f', casing: '#6b4313', width: 2.8, hidden: '#7d3fb0' },
    state: { color: '#fbf3df', casing: '#5b5142', width: 2.2, hidden: '#7d3fb0' },
    rail: { color: '#4a4d55', dash: '#e9e6de', width: 1.3, hidden: '#3a6ea5' },
    plain: { motorway: ['#fdfcf8', '#8d8a80', 2.6], trunk: ['#fdfcf8', '#9a978d', 2.0], primary: ['#f6f4ee', '#aaa79d', 1.4] },
    river: { color: '#4f86ad', width: 1.25, opacity: 0.85 },
  },
  dark: {
    interstate: { color: '#ff7a5c', casing: '#1a0d0a', width: 3.4, hidden: '#d6a6ff' },
    us: { color: '#ffc061', casing: '#1c1408', width: 2.8, hidden: '#d6a6ff' },
    state: { color: '#e9e4d6', casing: '#12151a', width: 2.2, hidden: '#d6a6ff' },
    rail: { color: '#1a1f26', dash: '#7d9ab5', width: 1.3, hidden: '#7fb6ea' },
    plain: { motorway: ['#6f7b87', '#0a0e12', 2.6], trunk: ['#5d6873', '#0a0e12', 2.0], primary: ['#4a545e', '#0a0e12', 1.4] },
    river: { color: '#3d6f96', width: 1.25, opacity: 0.9 },
  },
};

// Turn a flat [x0, y0, x1, y1, ...] list of map metres into world points that sit on the mesh.
export function drape(flat, mesh, lift, spacing) {
  const out = [];
  for (let i = 0; i < flat.length - 2; i += 2) {
    const ax = flat[i] * KM, az = -flat[i + 1] * KM, bx = flat[i + 2] * KM, bz = -flat[i + 3] * KM;
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / spacing));
    for (let k = i === 0 ? 0 : 1; k <= n; k++) {
      const t = k / n, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
      out.push(x, mesh.at(x, z) + lift, z);
    }
  }
  return out;
}

function toSegments(points, into) {
  for (let i = 0; i < points.length - 3; i += 3) into.push(points[i], points[i + 1], points[i + 2], points[i + 3], points[i + 4], points[i + 5]);
}

const modelEdge = { half: new THREE.Vector2(1, 1), fade: 0.4 };   // the model's own lines stop at its rim
const wideEdge = { half: new THREE.Vector2(1, 1), fade: 38 };     // the surrounding map's lines melt away with it

function lineMaterial(opts) {
  const m = new LineMaterial({ color: opts.color, linewidth: opts.width, transparent: true, opacity: opts.opacity ?? 1, fog: true, dashed: !!opts.dashed });
  if (opts.dashed) { m.dashSize = opts.dashSize; m.gapSize = opts.gapSize; }
  m.depthWrite = false;      // lines are layered by draw order, so the cars on top of them are tested against the terrain only
  m.onBeforeCompile = (sh) => {
    const edge = opts.wide ? wideEdge : modelEdge;
    sh.uniforms.uHalf = { value: edge.half }; sh.uniforms.uFade = { value: edge.fade };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform vec2 uHalf; uniform float uFade; varying float vEdgeFade;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvec3 ip = ( position.y < 0.5 ) ? instanceStart : instanceEnd; vec2 ed = uHalf - abs( ip.xz ); vEdgeFade = smoothstep( 0.0, uFade, min( ed.x, ed.y ) );');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vEdgeFade;')
      .replace('gl_FragColor = vec4( diffuseColor.rgb, alpha );', 'gl_FragColor = vec4( diffuseColor.rgb, alpha * vEdgeFade * vEdgeFade );');
  };
  if (opts.hidden) {       // drawn only where terrain is in front: the road or track behind a mountain
    m.depthFunc = THREE.GreaterDepth; m.depthWrite = false;
    return m;
  }
  m.polygonOffset = true; m.polygonOffsetFactor = -3 - (opts.order || 0); m.polygonOffsetUnits = -30 - (opts.order || 0) * 6;
  return m;
}

export class Overlays {
  constructor(vectors) {
    this.vectors = vectors;
    this.group = new THREE.Group();
    this.layers = { roads: new THREE.Group(), rail: new THREE.Group(), rivers: new THREE.Group(), plain: new THREE.Group() };
    for (const g of Object.values(this.layers)) this.group.add(g);
    this.materials = [];
    this.widthScale = 1;
  }

  // mesh: the HeightField the terrain mesh was built from. ui: 'light' or 'dark'.
  build(mesh, ui) {
    for (const g of Object.values(this.layers)) for (const c of [...g.children]) { g.remove(c); c.geometry.dispose(); c.material.dispose(); }
    this.materials = [];
    modelEdge.half.set(mesh.halfW, mesh.halfH);
    const S = LINE_STYLES[ui], spacing = mesh.cellKm * 0.5;
    const add = (layer, obj, order) => { obj.renderOrder = order; obj.frustumCulled = false; layer.add(obj); this.materials.push(obj.material); obj.material.userData.base = obj.material.linewidth; };

    // rivers
    const rv = [];
    for (const r of this.vectors.rivers) for (const l of r.lines) toSegments(drape(l, mesh, 0.012, spacing), rv);
    add(this.layers.rivers, new LineSegments2(new LineSegmentsGeometry().setPositions(rv), lineMaterial({ ...S.river, order: 0 })), 1);

    // roads: a dark casing under a coloured fill, state routes first so the interstate sits on top
    const order = { state: 0, us: 1, interstate: 2 };
    const byClass = { state: [], us: [], interstate: [] };
    this.roadPaths = {};
    for (const r of this.vectors.roads) {
      this.roadPaths[r.id] = [];
      for (const l of r.lines) { const p = drape(l, mesh, 0.04 + mesh.cellKm * 0.06, spacing); toSegments(p, byClass[r.cls]); this.roadPaths[r.id].push(p); }
    }
    for (const cls of ['state', 'us', 'interstate']) {
      const geo = new LineSegmentsGeometry().setPositions(byClass[cls]), s = S[cls];
      add(this.layers.roads, new LineSegments2(geo.clone(), lineMaterial({ color: s.hidden, width: Math.max(1.6, s.width - 0.8), opacity: 0.62, hidden: true })), 5 + order[cls]);
      add(this.layers.roads, new LineSegments2(geo, lineMaterial({ color: s.casing, width: s.width + 2.2, order: 1 + order[cls] })), 10 + order[cls] * 2);
      add(this.layers.roads, new LineSegments2(geo.clone(), lineMaterial({ color: s.color, width: s.width, order: 2 + order[cls] })), 11 + order[cls] * 2);
    }

    // railroad: a solid line with light dashes, the classic map symbol
    const path = drape(this.vectors.rail.lines[0], mesh, 0.045 + mesh.cellKm * 0.06, spacing);
    this.railPath = path;
    const base = new Line2(new LineGeometry().setPositions(path), lineMaterial({ color: S.rail.color, width: S.rail.width + 0.9, opacity: 0.85, order: 6 }));
    const dash = new Line2(new LineGeometry().setPositions(path), lineMaterial({ color: S.rail.dash, width: Math.max(0.7, S.rail.width - 0.5), opacity: 0.85, dashed: true, dashSize: 0.7, gapSize: 0.9, order: 7 }));
    dash.computeLineDistances();
    const ghost = new Line2(new LineGeometry().setPositions(path), lineMaterial({ color: S.rail.hidden, width: 1.1, opacity: 0.5, hidden: true, dashed: true, dashSize: 0.9, gapSize: 0.5 }));
    ghost.computeLineDistances();
    add(this.layers.rail, ghost, 8); add(this.layers.rail, base, 20); add(this.layers.rail, dash, 21);
    // the surrounding map's main roads: flat, neutral, no route colours
    if (this.surround) {
      wideEdge.half.set(this.surround.halfW / 1000, this.surround.halfH / 1000);
      for (const cls of ['primary', 'trunk', 'motorway']) {
        const seg = [], [fill, casing, width] = S.plain[cls];
        for (const l of this.surround.roads[cls] || []) for (let i = 0; i < l.length - 2; i += 2) seg.push(l[i] * KM, 0.03, -l[i + 1] * KM, l[i + 2] * KM, 0.03, -l[i + 3] * KM);
        if (!seg.length) continue;
        const geo = new LineSegmentsGeometry().setPositions(seg);
        add(this.layers.plain, new LineSegments2(geo, lineMaterial({ color: casing, width: width + 1.6, wide: true, order: 0 })), 2);
        add(this.layers.plain, new LineSegments2(geo.clone(), lineMaterial({ color: fill, width, wide: true, order: 1 })), 3);
      }
    }
    this.setWidthScale(this.widthScale);
  }

  setWidthScale(k) { this.widthScale = k; for (const m of this.materials) m.linewidth = m.userData.base * k; }

  setResolution(w, h) { for (const m of this.materials) m.resolution.set(w, h); }
}

// Cumulative length along a draped path, for placing things by distance.
export function measure(path) {
  const d = new Float32Array(path.length / 3);
  for (let i = 1; i < d.length; i++) d[i] = d[i - 1] + Math.hypot(path[i * 3] - path[i * 3 - 3], path[i * 3 + 2] - path[i * 3 - 1]);
  return d;
}

export function pointAt(path, dist, s) {
  let lo = 0, hi = dist.length - 1;
  s = Math.min(Math.max(s, 0), dist[hi]);
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (dist[m] <= s) lo = m; else hi = m; }
  const t = (s - dist[lo]) / Math.max(dist[hi] - dist[lo], 1e-9), a = lo * 3, b = hi * 3;
  return [path[a] + (path[b] - path[a]) * t, path[a + 1] + (path[b + 1] - path[a + 1]) * t, path[a + 2] + (path[b + 2] - path[a + 2]) * t];
}

export function nearestOnPath(path, dist, x, z) {
  let best = Infinity, s = 0;
  for (let i = 0; i < dist.length; i++) { const d = (path[i * 3] - x) ** 2 + (path[i * 3 + 2] - z) ** 2; if (d < best) { best = d; s = dist[i]; } }
  return s;
}
