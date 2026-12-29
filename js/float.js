// Screensaver camera: one slow, steady drift along the range from far enough out to take in its
// whole sweep, looking northeast. Nothing else.
import * as THREE from 'three';

export class Floater {
  // proj: Projection. height(x, z): ground height in world km. bearingToTheta: compass bearing -> orbit angle.
  constructor(proj, height, bearingToTheta) {
    this.height = height; this.bearingToTheta = bearingToTheta;
    // a long, narrow oval in the map frame: up the crest one way, back along the west slope the other
    const pts = []; for (let i = 0; i < 48; i++) { const a = i / 48 * Math.PI * 2; pts.push(new THREE.Vector3(29 + 8 * Math.cos(a), 0, 96 * Math.sin(a))); }   // hugging the crest
    const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal');
    this.path = curve.getSpacedPoints(900); this.length = curve.getLength();
    this.s = 0; this.t = 0; this.pose = null; this.focus = null; this.speed = 0.3;    // km per second along the route
    this.bearing = 205;                                                                 // camera to the south-southwest: the view faces north-northeast
    this.wide = 1;                                                                      // set above 1 on tall screens to keep the range in frame
  }

  // Start from wherever the camera is now, at the nearest point of the route.
  begin(pose, snap = false) {
    let best = Infinity, bi = 0;
    this.path.forEach((p, i) => { const d = (p.x - pose.x) ** 2 + (p.z - pose.z) ** 2; if (d < best) { best = d; bi = i; } });
    this.s = bi / (this.path.length - 1) * this.length;
    this.pose = { ...pose }; this.focus = null;
    if (snap) {                      // opened as a screensaver: start already in the floating view, no long glide in
      const [x, z] = this.at(this.s);
      this.pose = { x, z, y: this.height(x, z), dist: 104 * this.wide, theta: this.bearingToTheta(this.bearing), phi: THREE.MathUtils.degToRad(57) };
    }
  }

  at(s) {
    const f = ((s % this.length) + this.length) % this.length / this.length * (this.path.length - 1), i = Math.floor(f), a = this.path[i], b = this.path[Math.min(i + 1, this.path.length - 1)];
    return [a.x + (b.x - a.x) * (f - i), a.z + (b.z - a.z) * (f - i)];
  }

  // Ease over to a point of interest for a while. target: { x, z, dist?, seconds? }
  lookAt(target) { this.focus = { ...target, until: this.t + (target.seconds || 38) }; }

  step(dt) {
    dt = Math.min(dt, 0.1); this.t += dt;
    if (this.focus && this.t > this.focus.until) this.focus = null;
    if (!this.focus) this.s += this.speed * dt;
    const t = this.t, [px, pz] = this.at(this.s), f = this.focus;
    const want = {
      x: f ? f.x : px, z: f ? f.z : pz,
      dist: (104 + 8 * Math.sin(t / 97)) * this.wide,
      theta: this.bearingToTheta(this.bearing + 3 * Math.sin(t / 71)),   // where the camera sits, as a compass bearing from what it looks at
      phi: THREE.MathUtils.degToRad(57 + 3 * Math.sin(t / 113)),
    };
    want.y = this.height(want.x, want.z);
    const p = this.pose, k = (tau) => 1 - Math.exp(-dt / tau);
    p.x += (want.x - p.x) * k(8); p.z += (want.z - p.z) * k(8);
    p.y += (want.y - p.y) * k(20); p.dist += (want.dist - p.dist) * k(9); p.phi += (want.phi - p.phi) * k(9);
    let d = want.theta - p.theta; d = Math.atan2(Math.sin(d), Math.cos(d)); p.theta += d * k(8);
    return p;
  }
}
