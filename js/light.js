// Light that follows the real sun: where it is in the sky for the map's location, and a look
// blended from the day, dusk and night themes to match.

// Sun azimuth (degrees clockwise from north) and altitude (degrees above the horizon).
export function sunPosition(date, lat, lon) {
  const rad = Math.PI / 180, d = date.getTime() / 86400000 + 2440587.5 - 2451545.0;
  const g = (357.529 + 0.98560028 * d) * rad, q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad, e = (23.439 - 0.00000036 * d) * rad;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = (18.697374558 + 24.06570982441908 * d) * 15, ha = (gmst + lon) * rad - ra, la = lat * rad;
  const alt = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(la) - Math.sin(la) * Math.cos(ha));
  return { az: (az / rad + 360) % 360, alt: alt / rad };
}

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mixHex = (a, b, k) => '#' + hex(a).map((v, i) => Math.round(v + (hex(b)[i] - v) * k).toString(16).padStart(2, '0')).join('');

export function mixTheme(a, b, k) {
  if (k <= 0) return a; if (k >= 1) return b;
  const out = { ...a, ui: k < 0.5 ? a.ui : b.ui };
  for (const key of Object.keys(a)) {
    if (typeof a[key] === 'string' && a[key][0] === '#') out[key] = mixHex(a[key], b[key], k);
    else if (typeof a[key] === 'number') out[key] = a[key] + (b[key] - a[key]) * k;
    else if (key === 'ramp') out.ramp = a.ramp.map((c, i) => mixHex(c, b.ramp[i], k));
  }
  return out;
}

// The look for this moment. Shading always comes from the true sun direction; its height is held at
// 16 degrees or more so the relief stays readable at sunrise and sunset. After dark the night theme's
// fixed moonlight takes over.
export function liveTheme(themes, date, lat, lon) {
  const s = sunPosition(date, lat, lon), smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
  let t;
  if (s.alt >= 3) t = mixTheme(themes.dusk, themes.day, smooth((s.alt - 3) / 9));
  else t = mixTheme(themes.night, themes.dusk, smooth((s.alt + 8) / 11));
  const night = smooth((-2 - s.alt) / 6);                // 0 while the sun still lights the terrain, 1 in full night
  const sun = night >= 1 ? themes.night.sun : [s.az + (themes.night.sun[0] - s.az) * 0, Math.max(16, s.alt)];
  return { ...t, sun: night >= 1 ? themes.night.sun : sun, sunTrue: s, label: 'Live' };
}
