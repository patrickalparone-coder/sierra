// Terrain: a chunked height mesh shaded as stylized relief.
import * as THREE from 'three';

const CHUNK = 128; // cells per chunk side

// The plain map look used around the model and blended in at its edges: paper colour, soft relief
// shading from the same measured terrain, lakes. Nothing else.
export const MAP_STYLE = /* glsl */`
  uniform vec3 uPaper, uMapWater, uMapShadow, uMapLight;
  uniform float uMapShade;
  vec3 mapStyle(vec2 n2, float ao, float water, vec3 sun) {
    float nz = sqrt(max(0.0, 1.0 - dot(n2, n2)));
    vec3 N = normalize(vec3(n2 * uMapShade, nz));
    float lit = dot(N, sun) - sun.z;
    vec3 c = uPaper;
    c = mix(c, c * uMapShadow, clamp(-lit * 1.5, 0.0, 1.0));
    c = mix(c, uMapLight, clamp(lit * 1.3, 0.0, 1.0) * 0.5);
    c *= mix(0.90, 1.05, smoothstep(0.1, 0.9, ao));
    return mix(c, uMapWater, water);
  }
`;
export function mapStyleUniforms() {
  return { uPaper: { value: new THREE.Color() }, uMapWater: { value: new THREE.Color() }, uMapShadow: { value: new THREE.Color() }, uMapLight: { value: new THREE.Color() }, uMapShade: { value: 1.5 } };
}
export function setMapStyle(u, t) {
  const raw = (c, hex) => c.set(hex).convertLinearToSRGB();
  raw(u.uPaper.value, t.paper); raw(u.uMapWater.value, t.mapWater); raw(u.uMapShadow.value, t.mapShadow); raw(u.uMapLight.value, t.mapLight);
}
export function sunVector([azDeg, altDeg], rot = 0) {
  const az = (azDeg + rot) * Math.PI / 180, alt = altDeg * Math.PI / 180;
  return new THREE.Vector3(Math.sin(az) * Math.cos(alt), Math.cos(az) * Math.cos(alt), Math.sin(alt));
}

const VERT = /* glsl */`
  uniform vec2 uHalf;
  varying vec2 vUv;
  varying float vDist;
  varying float vEdge;
  void main() {
    vUv = (position.xz + uHalf) / (2.0 * uHalf);
    vec2 e = uHalf - abs(position.xz); vEdge = min(e.x, e.y);     // km in from the map edge
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vDist = length(mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAG = /* glsl */`
  precision highp float;
  precision highp sampler2D;
  ${MAP_STYLE}
  uniform sampler2D tHeight;   // metres, one float per texel
  uniform sampler2D tRelief;   // rg: surface normal east/north, b: ambient occlusion
  uniform sampler2D tWater;
  uniform vec2 uHSize;
  uniform vec3 uSun;           // direction to the sun in map space (east, north, up)
  uniform float uShade;        // relief strength for shading
  uniform vec3 uRamp[7];
  uniform float uStops[7];
  uniform vec3 uRock, uShadowTint, uLightTint, uWater, uWaterEdge, uContour;
  uniform float uContours;     // 0 off, 1 on
  uniform float uInterval;     // contour interval in metres
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform sampler2D tSnow;     // red: snow depth as sqrt(metres / 4). green: depth gained since yesterday, metres / 0.6
  uniform float uTime;
  uniform vec3 uSnowThin;
  uniform sampler2D tRadar;    // weather radar, laid out over the whole surrounding map
  uniform float uRadar;
  uniform vec2 uHalf, uWideHalf;
  uniform float uSnow;         // 0 off, 1 on
  uniform vec3 uSnowColor;
  uniform float uFade;         // km over which the model settles into the flat map around it
  varying vec2 vUv;
  varying float vDist;
  varying float vEdge;

  float heightAt(vec2 uv) {
    vec2 p = uv * uHSize - 0.5;
    ivec2 i = ivec2(floor(p)); vec2 f = fract(p);
    ivec2 mx = ivec2(uHSize) - 1;
    float a = texelFetch(tHeight, clamp(i, ivec2(0), mx), 0).r;
    float b = texelFetch(tHeight, clamp(i + ivec2(1, 0), ivec2(0), mx), 0).r;
    float c = texelFetch(tHeight, clamp(i + ivec2(0, 1), ivec2(0), mx), 0).r;
    float d = texelFetch(tHeight, clamp(i + ivec2(1, 1), ivec2(0), mx), 0).r;
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  vec3 ramp(float h) {
    vec3 c = uRamp[0];
    for (int i = 1; i < 7; i++) c = mix(c, uRamp[i], smoothstep(uStops[i - 1], uStops[i], h));
    return c;
  }

  void main() {
    float edge = smoothstep(0.0, uFade, vEdge);      // 0 at the rim, 1 inside the model
    float h = heightAt(vUv);
    vec3 r = texture2D(tRelief, vUv).rgb;
    vec2 n2 = r.rg * 2.0 - 1.0;
    float nz = sqrt(max(0.0, 1.0 - dot(n2, n2)));
    vec3 N = normalize(vec3(n2 * uShade, nz));
    float slope = length(n2) / max(nz, 0.05);

    vec3 col = ramp(h);
    col = mix(col, uRock, smoothstep(0.55, 1.5, slope) * 0.55);

    float snowDepth = 0.0;
    if (uSnow > 0.0) {
      vec2 sv = texture2D(tSnow, vUv).rg;
      snowDepth = sv.r * sv.r * 4.0;                       // metres
      float cover = smoothstep(0.03, 0.30, snowDepth);   // thin snow fades in; coverage comes from the data alone
      float deep = smoothstep(0.25, 1.5, snowDepth);
      vec3 pack = mix(uSnowThin, uSnowColor, deep);      // thin snow reads icy blue, deep snow bright white
      // a slow shimmer across the pack, and a brighter pulse rolling over ground that gained snow since yesterday
      vec2 cell = floor(vUv * vec2(1300.0, 2700.0));
      float glint = step(0.9965, fract(sin(dot(cell + floor(uTime * 1.5), vec2(12.9898, 78.233))) * 43758.5453));
      float fresh = smoothstep(0.05, 0.45, sv.g) * (0.5 + 0.5 * sin(uTime * 1.3 - h * 0.0045));
      pack += vec3(0.05, 0.05, 0.06) * glint * deep + vec3(-0.06, 0.01, 0.06) * fresh;
      col = mix(col, pack, cover * uSnow * (0.82 + 0.16 * deep));
    }

    float lit = dot(N, uSun) - uSun.z;                // above zero: facing the sun, below: turned away
    col = mix(col, col * uShadowTint, clamp(-lit * 1.9, 0.0, 1.0));
    col = mix(col, uLightTint, clamp(lit * 1.5, 0.0, 1.0) * 0.42);
    col *= mix(0.70, 1.14, smoothstep(0.08, 0.92, r.b));

    if (uContours > 0.0) {
      float f = h / uInterval, w = fwidth(f);
      float minor = 1.0 - smoothstep(0.5, 1.25, abs(fract(f - 0.5) - 0.5) / max(w, 1e-5));
      float f5 = f / 5.0, w5 = fwidth(f5);
      float major = 1.0 - smoothstep(0.9, 1.9, abs(fract(f5 - 0.5) - 0.5) / max(w5, 1e-5));
      float k = minor * 0.13 * (1.0 - smoothstep(0.18, 0.45, w)) + major * 0.26 * (1.0 - smoothstep(0.18, 0.45, w5));
      col = mix(col, uContour, k * uContours);
    }

    float wm = texture2D(tWater, vUv).r;
    float water = smoothstep(0.42, 0.58, wm);
    vec3 wc = mix(uWaterEdge, uWater, smoothstep(0.5, 1.0, wm));
    col = mix(col, wc, water);
    col = mix(mapStyle(n2, r.b, water, uSun), col, edge);   // towards the rim, hand over to the plain map
    if (uRadar > 0.0) {
      vec4 rd = texture2D(tRadar, ((vUv * 2.0 - 1.0) * uHalf + uWideHalf) / (2.0 * uWideHalf));
      vec3 soft = mix(rd.rgb, vec3(dot(rd.rgb, vec3(0.3, 0.59, 0.11))), 0.35);   // radar, toned down so it reads as weather over the land
      col = mix(col, soft, rd.a * 0.34 * uRadar);
    }

    col = pow(max(col, 0.0), vec3(2.2));              // display space to linear
    float fog = 1.0 - exp(-uFogDensity * uFogDensity * vDist * vDist);
    col = mix(col, uFogColor, fog);
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

export const THEMES = {
  day: {
    label: 'Day',
    stops: [0, 250, 900, 1700, 2400, 3000, 3700],
    ramp: ['#d3d7b6', '#c2cc9f', '#9db483', '#86a47c', '#a9a78c', '#b9b2a2', '#c9c3b8'], snow: '#fdfeff', snowThin: '#bcd3e6', ink: '#4a4f57', paper: '#e6e4da', mapWater: '#a9c6d8', mapShadow: '#9aa0b0', mapLight: '#fbfaf5',
    rock: '#a9a59c', shadowTint: '#5a6486', lightTint: '#fff8e6', water: '#6d9fc0', waterEdge: '#8fb8d0', contour: '#4b4636',
    sun: [315, 38], shade: 2.6, sky: '#b9cfe0', fog: '#dfe6ea', fogDensity: 0.00115,
    wall: '#3c4046', ui: 'light',
  },
  dusk: {
    label: 'Dusk',
    stops: [0, 250, 900, 1700, 2400, 3000, 3700],
    ramp: ['#d6c9a4', '#c5bb8f', '#a3a479', '#8d9675', '#ad9d84', '#bda994', '#cdb8a4'], snow: '#fff3e8', snowThin: '#c9c3d6', ink: '#54493f', paper: '#e8dcc8', mapWater: '#a9b8cf', mapShadow: '#8f8fae', mapLight: '#fff1dc',
    rock: '#ab9c8f', shadowTint: '#4a4a7c', lightTint: '#ffe3b8', water: '#7790b4', waterEdge: '#a3a9c0', contour: '#4a3b33',
    sun: [262, 18], shade: 1.9, sky: '#8d9cc4', fog: '#efd2bb', fogDensity: 0.0013,
    wall: '#3a3940', ui: 'light',
  },
  night: {
    label: 'Night',
    stops: [0, 250, 900, 1700, 2400, 3000, 3700],
    ramp: ['#1f2a33', '#22313a', '#263a42', '#2c434a', '#374850', '#43535d', '#50606b'], snow: '#c4d3e3', snowThin: '#5f7b98', ink: '#a7b3c0', paper: '#161d24', mapWater: '#0d1722', mapShadow: '#5a6480', mapLight: '#27323d',
    rock: '#46535c', shadowTint: '#3b4468', lightTint: '#9fb6d6', water: '#0f1b29', waterEdge: '#1c2e42', contour: '#0c1218',
    sun: [300, 34], shade: 2.7, sky: '#05080d', fog: '#0c1219', fogDensity: 0.0012,
    wall: '#0a0d11', ui: 'dark',
  },
};

export class Terrain {
  constructor(field, textures, rot = 0) {
    this.rot = rot;                     // degrees the map frame is turned west of north
    this.field = field;                 // full-resolution HeightField
    this.group = new THREE.Group();
    this.mesh = null;                   // HeightField the visible mesh was built from
    const hTex = new THREE.DataTexture(field.data, field.w, field.h, THREE.RedFormat, THREE.FloatType);
    hTex.minFilter = hTex.magFilter = THREE.NearestFilter; hTex.needsUpdate = true;
    this.uniforms = {
      tHeight: { value: hTex }, tRelief: { value: textures.relief }, tWater: { value: textures.water },
      uHSize: { value: new THREE.Vector2(field.w, field.h) }, uHalf: { value: new THREE.Vector2(field.halfW, field.halfH) },
      uSun: { value: new THREE.Vector3() }, uShade: { value: 2 },
      uRamp: { value: Array.from({ length: 7 }, () => new THREE.Color()) }, uStops: { value: new Array(7).fill(0) },
      uRock: { value: new THREE.Color() }, uShadowTint: { value: new THREE.Color() }, uLightTint: { value: new THREE.Color() },
      uWater: { value: new THREE.Color() }, uWaterEdge: { value: new THREE.Color() }, uContour: { value: new THREE.Color() },
      uContours: { value: 1 }, uInterval: { value: 100 },
      uFogColor: { value: new THREE.Color() }, uFogDensity: { value: 0.001 },
      uFade: { value: 16 }, tRadar: { value: null }, uRadar: { value: 0 }, uWideHalf: { value: new THREE.Vector2(1, 1) }, ...mapStyleUniforms(), tSnow: { value: null }, uSnow: { value: 0 }, uTime: { value: 0 }, uSnowThin: { value: new THREE.Color() }, uSnowColor: { value: new THREE.Color() },
    };
    this.material = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG });
    this.wallMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, fog: true });
    this.wallColor = new THREE.Color('#3c4046');
  }

  setTheme(t) {
    const u = this.uniforms, raw = (c, hex) => c.set(hex).convertLinearToSRGB(); // keep display-space values as typed
    t.ramp.forEach((hex, i) => raw(u.uRamp.value[i], hex));
    u.uStops.value = t.stops.slice();
    raw(u.uRock.value, t.rock); raw(u.uShadowTint.value, t.shadowTint); raw(u.uLightTint.value, t.lightTint);
    raw(u.uSnowColor.value, t.snow); raw(u.uSnowThin.value, t.snowThin); raw(u.uWater.value, t.water); raw(u.uWaterEdge.value, t.waterEdge); raw(u.uContour.value, t.contour);
    setMapStyle(u, t);
    u.uSun.value.copy(sunVector(t.sun, this.rot)); u.uShade.value = t.shade;
    u.uFogColor.value.set(t.fog); u.uFogDensity.value = t.fogDensity;
    this.wallColor = new THREE.Color(t.wall);
  }

  // Build (or rebuild) the mesh. step: how many height samples per mesh cell side (1, 2, 4 or 8).
  // source: the height field to shape the mesh from (the true one, or one with the vertical curve applied).
  build(step, source = this.field) {
    for (const c of [...this.group.children]) { this.group.remove(c); c.geometry.dispose(); }
    const m = this.mesh = source.downsample(step), { w, h, data } = m, cell = m.cellKm;
    const x0 = -m.halfW + cell / 2, z0 = -m.halfH + cell / 2, indexCache = new Map();
    let tris = 0;
    for (let r0 = 0; r0 < h - 1; r0 += CHUNK) for (let c0 = 0; c0 < w - 1; c0 += CHUNK) {
      const nc = Math.min(CHUNK, w - 1 - c0) + 1, nr = Math.min(CHUNK, h - 1 - r0) + 1;
      const pos = new Float32Array(nc * nr * 3);
      let k = 0, lo = Infinity, hi = -Infinity;
      for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
        const y = data[(r0 + r) * w + c0 + c] * 0.001;
        pos[k++] = x0 + (c0 + c) * cell; pos[k++] = y; pos[k++] = z0 + (r0 + r) * cell;
        if (y < lo) lo = y; if (y > hi) hi = y;
      }
      const key = nc + 'x' + nr;
      if (!indexCache.has(key)) {
        const idx = new Uint16Array((nc - 1) * (nr - 1) * 6); let q = 0;
        for (let r = 0; r < nr - 1; r++) for (let c = 0; c < nc - 1; c++) {
          const a = r * nc + c, b = a + 1, d = a + nc, e = d + 1;
          idx[q++] = a; idx[q++] = d; idx[q++] = b; idx[q++] = b; idx[q++] = d; idx[q++] = e;
        }
        indexCache.set(key, new THREE.BufferAttribute(idx, 1));
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(indexCache.get(key));
      g.boundingBox = new THREE.Box3(new THREE.Vector3(pos[0], lo, pos[2]), new THREE.Vector3(pos[k - 3], hi, pos[k - 1]));
      g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
      tris += (nc - 1) * (nr - 1) * 2;
      this.group.add(new THREE.Mesh(g, this.material));
    }
    this.triangles = tris;
    return m;
  }

  // Side walls so the map reads as a solid block.
  buildWalls(m, x0, z0, cell) {
    const { w, h, data } = m, base = -0.9, ring = [];
    for (let c = 0; c < w; c++) ring.push([c, 0]);
    for (let r = 1; r < h; r++) ring.push([w - 1, r]);
    for (let c = w - 2; c >= 0; c--) ring.push([c, h - 1]);
    for (let r = h - 2; r >= 0; r--) ring.push([0, r]);
    const n = ring.length, pos = new Float32Array(n * 6), idx = new Uint32Array(n * 6);
    ring.forEach(([c, r], i) => {
      const x = x0 + c * cell, z = z0 + r * cell, y = data[r * w + c] * 0.001;
      pos.set([x, y, z, x, base, z], i * 6);
      const a = i * 2, b = ((i + 1) % n) * 2;
      idx.set([a, b, a + 1, b, b + 1, a + 1], i * 6);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 6), 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    this.walls = new THREE.Mesh(g, this.wallMaterial);
    this.walls.material.side = THREE.DoubleSide;
    this.group.add(this.walls);
    this.paintWalls();
  }

  paintWalls() {
    const col = this.walls.geometry.getAttribute('color'), pos = this.walls.geometry.getAttribute('position'), c = this.wallColor;
    for (let i = 0; i < col.count; i++) {
      const top = i % 2 === 0, k = top ? 1.0 + Math.min(pos.getY(i), 3.5) * 0.09 : 0.62;
      col.setXYZ(i, c.r * k, c.g * k, c.b * k);
    }
    col.needsUpdate = true;
  }
}
