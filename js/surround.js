// The flat regional map the model sits in: shaded relief, lakes, main roads and towns. No snow,
// no passes, no contours. Its shading comes from the same measured elevation data, at 120 m.
import * as THREE from 'three';
import { MAP_STYLE, mapStyleUniforms, setMapStyle, sunVector } from './terrain.js';

const VERT = /* glsl */`
  uniform vec2 uHalf;
  varying vec2 vUv;
  varying float vDist;
  void main() {
    vUv = (position.xz + uHalf) / (2.0 * uHalf);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vDist = length(mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;
const FRAG = /* glsl */`
  precision highp float;
  ${MAP_STYLE}
  uniform sampler2D tRelief, tWater, tRadar, tNames;
  uniform float uRadar, uNames;
  uniform vec3 uInk;
  uniform vec3 uSun, uFogColor;
  uniform float uFogDensity, uFade;
  uniform vec2 uHalfF;
  varying vec2 vUv;
  varying float vDist;
  void main() {
    vec3 r = texture2D(tRelief, vUv).rgb;
    vec3 col = mapStyle(r.rg * 2.0 - 1.0, r.b, smoothstep(0.4, 0.6, texture2D(tWater, vUv).r), uSun);
    if (uNames > 0.0) col = mix(col, uInk, texture2D(tNames, vUv).r * 0.88 * uNames);   // town and lake names, printed on the map
    if (uRadar > 0.0) { vec4 rd = texture2D(tRadar, vUv); col = mix(col, mix(rd.rgb, vec3(dot(rd.rgb, vec3(0.3, 0.59, 0.11))), 0.35), rd.a * 0.34 * uRadar); }
    col = pow(max(col, 0.0), vec3(2.2));
    float fog = 1.0 - exp(-uFogDensity * uFogDensity * vDist * vDist);
    vec2 e = uHalfF * (1.0 - abs(vUv * 2.0 - 1.0));           // km in from the outer edge
    float rim = 1.0 - smoothstep(0.0, uFade, min(e.x, e.y));          // the outer rim melts into the background
    col = mix(col, uFogColor, max(fog, rim * rim * (3.0 - 2.0 * rim)));
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

export class Surround {
  constructor(data, textures, rot = 0) {
    this.data = data; this.rot = rot;
    this.halfW = data.halfW / 1000; this.halfH = data.halfH / 1000;
    this.uniforms = {
      tRelief: { value: textures.relief }, tWater: { value: textures.water }, uHalf: { value: new THREE.Vector2(this.halfW, this.halfH) }, uHalfF: { value: new THREE.Vector2(this.halfW, this.halfH) },
      uSun: { value: new THREE.Vector3() }, uFogColor: { value: new THREE.Color() }, uFogDensity: { value: 0.001 }, uFade: { value: 38 }, tRadar: { value: null }, uRadar: { value: 0 }, tNames: { value: null }, uNames: { value: 0 }, uInk: { value: new THREE.Color() }, ...mapStyleUniforms(),
    };
    const g = new THREE.PlaneGeometry(this.halfW * 2, this.halfH * 2).rotateX(-Math.PI / 2);
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG }));
    this.mesh.position.y = -0.04; this.mesh.renderOrder = -5;
  }

  // Print place names flat on the map. items: [{ x, y (map metres), name, size (px at 120 m per px), style, dot }].
  // angle: degrees clockwise from the map's x axis that the text runs along.
  printNames(items, angle, maxTex) {
    const scale = Math.min(1, (maxTex || 4096) / Math.max(this.data.w, this.data.h)), cv = document.createElement('canvas');
    cv.width = Math.round(this.data.w * scale); cv.height = Math.round(this.data.h * scale);
    const cx = cv.getContext('2d'), a = angle * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a), boxes = [];
    cx.fillStyle = '#000'; cx.fillRect(0, 0, cv.width, cv.height); cx.fillStyle = '#fff'; cx.strokeStyle = '#fff'; cx.textBaseline = 'middle';
    for (const it of items) {
      const px = (it.x + this.data.halfW) / this.data.cell * scale, py = (this.data.halfH - it.y) / this.data.cell * scale, size = it.size * scale;
      cx.font = `${it.style || ''} ${size}px ${it.serif ? "Spectral, Georgia, serif" : "Barlow, 'Helvetica Neue', Arial, sans-serif"}`;
      if ('letterSpacing' in cx) cx.letterSpacing = (it.track || 0) * size + 'px';
      const w = cx.measureText(it.name).width, gap = it.dot ? size * 0.55 : -w / 2;
      // keep names from printing over each other: compare boxes in the text's own turned frame
      const u = px * ca + py * sa, v = -px * sa + py * ca, box = [u + gap - 6, v - size * 0.75, u + gap + w + 6, v + size * 0.75];
      if (boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      boxes.push(box);
      cx.save(); cx.translate(px, py); cx.rotate(a);
      if (it.dot) { cx.lineWidth = Math.max(1.5, size * 0.09); cx.beginPath(); cx.arc(0, 0, size * 0.2, 0, Math.PI * 2); cx.stroke(); }
      cx.fillText(it.name, gap, 0); cx.restore();
    }
    const t = new THREE.CanvasTexture(cv); t.flipY = false; t.colorSpace = THREE.NoColorSpace; t.anisotropy = 8;
    this.uniforms.tNames.value?.dispose?.(); this.uniforms.tNames.value = t; this.uniforms.uNames.value = 1;
  }

  setTheme(t) {
    setMapStyle(this.uniforms, t);
    this.uniforms.uInk.value.set(t.ink).convertLinearToSRGB();
    this.uniforms.uSun.value.copy(sunVector(t.sun, this.rot));
    this.uniforms.uFogColor.value.set(t.fog); this.uniforms.uFogDensity.value = t.fogDensity;
  }
}
