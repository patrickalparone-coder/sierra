// Labels: DOM elements pinned to points on the terrain, with priority-based decluttering
// and hiding behind ridges.
import * as THREE from 'three';

const v = new THREE.Vector3();

export class Labels {
  constructor(root, field) {
    this.root = root; this.field = field;
    this.items = []; this.keepOut = []; this.enabled = {}; this.minimal = false; this.frame = 0; this.rangeScale = 1; this.ex = 1;
  }

  // kind: layer name used for toggling. x, z: world km. range: camera distance (km) within which it may show.
  add({ kind, x, z, html, cls = '', priority = 0, range = Infinity, lift = 0, anchor = 'stem', stem = 14, minimal = false, zoom = Infinity, edgeFade = false }) {
    const el = document.createElement('div');
    el.className = `lb lb-${kind} ${cls} a-${anchor}`;
    el.innerHTML = anchor === 'stem' ? `<div class="lb-t">${html}</div><i class="lb-s"></i><b class="lb-d"></b>` : `<div class="lb-t">${html}</div>`;
    if (anchor === 'stem') el.style.setProperty('--stem', stem + 'px');
    this.root.appendChild(el);
    const it = { minimal, zoom, edgeFade, kind, x, z, y: this.field.inside(x, z) ? this.field.at(x, z) : 0, lift, el, priority, range, anchor, stem: anchor === 'stem' ? stem : 0, w: 0, h: 0, shown: false, changed: -1e9, occluded: false, sx: 0, sy: 0 };
    this.items.push(it);
    return it;
  }

  // Take every label of one kind off the map.
  remove(kind) {
    this.items = this.items.filter((it) => { if (it.kind !== kind) return true; it.el.remove(); return false; });
  }

  move(it, x, z) { it.x = x; it.z = z; it.y = this.field.inside(x, z) ? this.field.at(x, z) : 0; }

  measure() {
    for (const it of this.items) { const t = it.el.firstElementChild; it.w = t.offsetWidth; it.h = t.offsetHeight; it.full = it.h + it.stem + 3; }
    this.items.sort((a, b) => b.priority - a.priority);
  }

  setEnabled(kind, on) { this.enabled[kind] = on; }

  // zoomDist: how far the camera is from the point it is looking at (km). A label shows only once the
  // view is closer than the label's own `zoom` distance, so the wide view stays clear of signs.
  update(camera, width, height, now = performance.now(), zoomDist = 0) {
    if (!this.items.length) return;
    if (this.items.some((it) => !it.w) && this.items[0].el.firstElementChild.offsetWidth) this.measure();
    this.frame++;
    const cam = camera.position, ex = this.ex, boxes = this.keepOut.slice(), recheck = this.frame % 5;
    let n = 0;
    // Two passes: labels already on screen keep their place first, so nothing flickers as the view turns.
    for (let pass = 0; pass < 2; pass++) for (const it of this.items) {
      if ((it.shown || it.priority >= 110) !== (pass === 0)) continue;   // the big names always get first pick
      let show = this.enabled[it.kind] !== false && !it.hidden && (!this.minimal || it.minimal) && zoomDist < it.zoom * (it.shown ? 1.08 : 1), dist = 0;
      if (show) {
        const y = it.y * ex + it.lift;
        dist = Math.hypot(cam.x - it.x, cam.y - y, cam.z - it.z);
        show = dist < it.range * this.rangeScale * (it.shown ? 1.12 : 1);
        if (show) {
          v.set(it.x, y, it.z).project(camera);
          show = v.z < 1 && v.z > -1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.1;
          if (show) { it.sx = (v.x * 0.5 + 0.5) * width; it.sy = (-v.y * 0.5 + 0.5) * height; }
        }
      }
      if (show) {
        // test a few labels per frame against the terrain between the camera and the point
        if ((n++ % 5) === recheck) it.occluded = this.blocked(cam, it.x, it.y * ex + it.lift, it.z, dist, ex);
        show = !it.occluded;
      }
      if (show) {
        const pad = it.shown ? 1 : 9, hw = it.w / 2 + pad;
        const top = (it.anchor === 'stem' ? it.sy - it.full : it.sy - it.h / 2) - pad, bot = (it.anchor === 'stem' ? it.sy - it.full + it.h : it.sy + it.h / 2) + pad;
        const l = it.sx - hw, r = it.sx + hw;
        for (const b of boxes) if (l < b[2] && r > b[0] && top < b[3] && bot > b[1]) { show = false; break; }
        if (show) boxes.push([l, top, r, bot]);
      }
      if (show && it.shown) {
        it.el.style.transform = `translate3d(${it.sx.toFixed(1)}px,${it.sy.toFixed(1)}px,0)`;
        if (it.edgeFade) {       // fade out towards the edge of the screen
          // solid across the middle of the screen, then a long fade to nothing at the edge
          const d = Math.max(Math.abs(it.sx / width - 0.5), Math.abs(it.sy / height - 0.5)) * 2;
          const k = Math.min(1, Math.max(0, (0.97 - d) / 0.47));
          it.el.style.opacity = (k * k * (3 - 2 * k)).toFixed(2);
        }
      }
      if (show !== it.shown && now - it.changed > (show ? 450 : 250)) {
        it.shown = show; it.changed = now; it.el.classList.toggle('on', show);
        if (it.edgeFade) it.el.style.opacity = show ? '0' : '';
        if (show) it.el.style.transform = `translate3d(${it.sx.toFixed(1)}px,${it.sy.toFixed(1)}px,0)`;
      }
    }
  }

  blocked(cam, x, y, z, dist, ex) {
    const steps = Math.min(40, Math.max(8, Math.round(dist / 2.5)));
    for (let i = 1; i < steps; i++) {
      const t = i / steps * 0.985, px = cam.x + (x - cam.x) * t, pz = cam.z + (z - cam.z) * t;
      if (!this.field.inside(px, pz)) continue;
      if (this.field.at(px, pz) * ex > cam.y + (y - cam.y) * t + 0.03) return true;
    }
    return false;
  }
}
