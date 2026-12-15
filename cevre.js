// OSM çevresi (binalar, yollar, ağaçlar) ve OSM dış hattına oturan stat modeli.
// Koordinatlar stat merkezine göre metre (harita çerçevesi: +x doğu, +z güney); yükseklikler mutlak.
import * as THREE from 'three';

const clamp = THREE.MathUtils.clamp, lerp = THREE.MathUtils.lerp;
// gece: 0 gündüz, 1 gece. Şehir/stat malzemeleri bu tek değeri okur.
export const NIGHT = { value: 1 };
const nightHooks = [];
export function setNight(v) { NIGHT.value = v; for (const f of nightHooks) f(v); }
const onNight = (f) => { nightHooks.push(f); f(NIGHT.value); };
const hash = (a, b = 0) => { let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

// ------------------------------------------------------------------ bina malzemesi: kat bantlarında pencere şeridi
const WALLS = ['#e9e3d7', '#ddd5c6', '#f0ebe2', '#cfc9be', '#e6d7c1', '#d9d0c8', '#c3c8ca', '#e8dccb', '#d6cdbd', '#f2efe8'].map((c) => new THREE.Color(c));
const ROOF_FLAT = ['#8e8a84', '#9e9990', '#7d7a76', '#a7a39b'].map((c) => new THREE.Color(c));
const ROOF_TILE = ['#b0573c', '#a04a33', '#bb6346', '#94432f'].map((c) => new THREE.Color(c));
const ROOF_METAL = ['#a9b0b4', '#98a0a5', '#c2c6c4'].map((c) => new THREE.Color(c));

let bldMat = null;
function buildingMaterial() {
  if (bldMat) return bldMat;
  bldMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.0, side: THREE.DoubleSide });
  bldMat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = NIGHT;
    sh.vertexShader = 'attribute vec4 aP;\nvarying vec4 vP;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vP = aP;');
    sh.fragmentShader = 'uniform float uNight;\nvarying vec4 vP;\nfloat winLit = 0.0;\n' + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      if (vP.x > 0.5) {
        float fy = fract(vP.z / 3.1), fx = fract(vP.y / 3.4);
        float win = step(0.36, fy) * step(fy, 0.82) * step(0.18, fx) * step(fx, 0.82) * step(2.2, vP.z) * step(vP.z, (vP.x - 0.5) * 100.0 - 0.8);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.19, 0.22), win * 0.82);
        diffuseColor.rgb *= 0.9 + 0.1 * step(0.9, fy);
        float r = fract(sin(dot(vec3(floor(vP.y / 3.4), floor(vP.z / 3.1), vP.w * 97.0), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        winLit = win * step(0.58, r) * (0.55 + 0.45 * fract(r * 13.7));
      }`).replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      totalEmissiveRadiance += uNight * winLit * mix(vec3(1.0, 0.72, 0.38), vec3(0.85, 0.9, 1.0), step(0.85, fract(vP.w * 31.0))) * 1.6;`);
  };
  return bldMat;
}

let _glow = null;
export function glowTex() {
  if (_glow) return _glow;
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.18, 'rgba(255,255,255,0.75)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.12)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  _glow = new THREE.CanvasTexture(c); return _glow;
}

// ------------------------------------------------------------------ şehir
function pip(x, z, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [x1, z1] = poly[j], [x2, z2] = poly[i];
    if ((z1 > z) !== (z2 > z) && x < (x2 - x1) * (z - z1) / (z2 - z1) + x1) c = !c;
  }
  return c;
}
export function buildCity(data, s, heightAt, { skipR = 0, avoid = null } = {}) {
  const grp = new THREE.Group(); grp.name = 'Cevre_' + s.id;
  const H = (x, z) => heightAt(s.x + x, s.z + z);
  // stat dış hattını 12 m genişlet; içine düşen her şey atılır
  let blocked = () => false;
  if (avoid && avoid.length > 3) {
    const mx = avoid.reduce((a, p) => a + p[0], 0) / avoid.length, mz = avoid.reduce((a, p) => a + p[1], 0) / avoid.length;
    const ex = avoid.map(([x, z]) => { const d = Math.hypot(x - mx, z - mz) || 1; return [mx + (x - mx) * (d + 12) / d, mz + (z - mz) * (d + 12) / d]; });
    blocked = (x, z) => pip(x, z, ex);
  }

  // --- binalar
  const pos = [], col = [], par = [], idx = [];
  let vbase = 0;
  const c = new THREE.Color();
  data.buildings.forEach((b, bi) => {
    const ring = b[0], h = b[1], kind = b[2], minh = b[3] || 0, holes = b[4] || [];
    let cx = 0, cz = 0; for (const p of ring) { cx += p[0]; cz += p[1]; } cx /= ring.length; cz /= ring.length;
    if (skipR && Math.hypot(cx, cz) < skipR) return;
    if (blocked(cx, cz) || ring.some((p) => blocked(p[0], p[1]))) return;
    let base = Infinity; for (const p of ring) base = Math.min(base, H(p[0], p[1]));
    base -= 0.6;
    const y0 = base + minh, y1 = base + 0.6 + h;
    const r = hash(bi, 7);
    const wall = WALLS[(r * WALLS.length) | 0];
    const roof = kind === 1 || (kind === 0 && h < 7.5) ? ROOF_TILE[(hash(bi, 3) * 4) | 0] : kind === 3 ? ROOF_METAL[(hash(bi, 5) * 3) | 0] : ROOF_FLAT[(hash(bi, 9) * 4) | 0];
    const winOK = kind === 3 || kind === 2 || kind === 4 ? 0 : (h + 0.6) / 100;   // aP.x: pencere üst sınırı (yükseklik/100); 0 = penceresiz
    // duvarlar
    const rings = [ring, ...holes];
    for (const rg of rings) {
      let u = 0;
      for (let k = 0; k < rg.length; k++) {
        const a = rg[k], bb = rg[(k + 1) % rg.length];
        const L = Math.hypot(bb[0] - a[0], bb[1] - a[1]);
        pos.push(a[0], y0, a[1], bb[0], y0, bb[1], bb[0], y1, bb[1], a[0], y1, a[1]);
        const shade = 0.86 + 0.14 * Math.abs(Math.cos(Math.atan2(bb[1] - a[1], bb[0] - a[0]) - 0.6));
        c.copy(wall).multiplyScalar(shade);
        for (let q = 0; q < 4; q++) col.push(c.r, c.g, c.b);
        const wv = winOK > 0 ? 0.5 + winOK : 0;
        const sd = hash(bi, 23);
        par.push(wv, u, minh, sd, wv, u + L, minh, sd, wv, u + L, y1 - base, sd, wv, u, y1 - base, sd);
        idx.push(vbase, vbase + 1, vbase + 2, vbase, vbase + 2, vbase + 3);
        vbase += 4; u += L;
      }
    }
    // çatı (deliklerle üçgenleme)
    const contour = ring.map((p) => new THREE.Vector2(p[0], p[1]));
    const hv = holes.map((hh) => hh.map((p) => new THREE.Vector2(p[0], p[1])));
    let tris;
    try { tris = THREE.ShapeUtils.triangulateShape(contour, hv); } catch { tris = []; }
    const all = [...contour, ...hv.flat()];
    for (const p of all) { pos.push(p.x, y1, p.y); col.push(roof.r, roof.g, roof.b); par.push(0, 0, 0, 0); }
    for (const t of tris) idx.push(vbase + t[0], vbase + t[2], vbase + t[1]);
    vbase += all.length;
  });
  if (pos.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('aP', new THREE.Float32BufferAttribute(par, 4));
    g.setIndex(vbase > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
    g.computeVertexNormals();
    // duvarlar paylaşılmayan köşelerle düz gölgelenir; çatı normalleri yukarı
    const m = new THREE.Mesh(g, buildingMaterial());
    m.castShadow = true; m.receiveShadow = true; m.name = 'Binalar';
    grp.add(m);
  }

  // --- yollar: araziye oturan şeritler (≤ 20 m alt bölümlerle)
  {
    const P = [], C = [], I = [], lamps = []; let vb = 0;
    const kinds = data.roadKinds;
    const asph = new THREE.Color('#47494b'), path = new THREE.Color('#9b968c'), major = new THREE.Color('#3c3e40');
    for (const [pts0, w, ki, bridge] of data.roads) {
      const kind = kinds[ki];
      const isPath = /footway|path|steps|cycleway|track|pedestrian/.test(kind);
      const cc = isPath ? path : /motorway|trunk|primary/.test(kind) ? major : asph;
      // alt bölümle
      const pts = [];
      for (let k = 0; k < pts0.length - 1; k++) {
        const a = pts0[k], b = pts0[k + 1], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 20));
        for (let q = 0; q < n; q++) pts.push([lerp(a[0], b[0], q / n), lerp(a[1], b[1], q / n)]);
      }
      pts.push(pts0[pts0.length - 1]);
      const lift = (isPath ? 0.35 : 0.5) + (bridge ? 6 : 0);
      const runs = []; let run = [];
      for (const p of pts) {
        const bad = blocked(p[0], p[1]) || (skipR && Math.hypot(p[0], p[1]) < skipR);
        if (bad) { if (run.length > 1) runs.push(run); run = []; } else run.push(p);
      }
      if (run.length > 1) runs.push(run);
      for (const pts of runs) {
      // sokak lambaları (araç yollarında ~32 m arayla, iki yana)
      if (!isPath) {
        let acc = 0;
        for (let k = 1; k < pts.length; k++) {
          const a = pts[k - 1], b = pts[k], L = Math.hypot(b[0] - a[0], b[1] - a[1]); acc += L;
          if (acc > 32) { acc = 0; const side = (k % 2 ? 1 : -1) * (w / 2 + 0.8), nx = -(b[1] - a[1]) / L * side, nz = (b[0] - a[0]) / L * side; lamps.push(b[0] + nx, H(b[0], b[1]) + lift + 8, b[1] + nz); }
        }
      }
      for (let k = 0; k < pts.length; k++) {
        const a = pts[Math.max(0, k - 1)], b = pts[Math.min(pts.length - 1, k + 1)];
        let dx = b[0] - a[0], dz = b[1] - a[1]; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
        const nx = -dz * w / 2, nz = dx * w / 2, p = pts[k];
        const y = H(p[0], p[1]) + lift;
        P.push(p[0] + nx, y, p[1] + nz, p[0] - nx, y, p[1] - nz);
        for (let q = 0; q < 2; q++) C.push(cc.r, cc.g, cc.b);
        if (k > 0) I.push(vb - 2, vb, vb - 1, vb - 1, vb, vb + 1);
        vb += 2;
      }
      }
    }
    if (P.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
      g.setIndex(new THREE.Uint32BufferAttribute(I, 1));
      g.computeVertexNormals();
      const rm = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, emissive: '#d8893a' });
      onNight((v) => { rm.emissiveIntensity = 0.16 * v; });
      const m = new THREE.Mesh(g, rm);
      m.receiveShadow = true; m.name = 'Yollar';
      grp.add(m);
    }
    if (lamps.length) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(lamps, 3));
      const pm = new THREE.PointsMaterial({ map: glowTex(), size: 9, sizeAttenuation: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, color: new THREE.Color(3.2, 2.0, 0.9) });
      const pts = new THREE.Points(g, pm); pts.name = 'SokakLambalari'; pts.frustumCulled = false;
      onNight((v) => { pm.opacity = v; pts.visible = v > 0.02; });
      grp.add(pts);
    }
  }

  // --- ağaçlar (instanced): gövde + iki katmanlı taç
  if (data.trees.length) {
    const crown = new THREE.IcosahedronGeometry(1, 0); crown.scale(2.6, 3.0, 2.6); crown.translate(0, 5.4, 0);
    const trunk = new THREE.CylinderGeometry(0.22, 0.3, 3.2, 5); trunk.translate(0, 1.6, 0);
    const n = data.trees.length;
    const mc = new THREE.InstancedMesh(crown, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, flatShading: true }), n);
    const mt = new THREE.InstancedMesh(trunk, new THREE.MeshStandardMaterial({ color: '#5a4636', roughness: 1 }), n);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    const greens = ['#4d6b33', '#5b7a3a', '#3f5e2d', '#6a8443', '#56713b'].map((x) => new THREE.Color(x));
    let k = 0;
    data.trees.forEach(([x, z], i) => {
      if (skipR && Math.hypot(x, z) < skipR) return;
      if (blocked(x, z)) return;
      const s0 = 0.7 + hash(i, 11) * 0.7;
      p.set(x, H(x, z) - 0.3, z); q.setFromAxisAngle(up, hash(i, 13) * 6.28); sc.set(s0, s0 * (0.85 + hash(i, 17) * 0.4), s0);
      m4.compose(p, q, sc); mc.setMatrixAt(k, m4); mt.setMatrixAt(k, m4);
      mc.setColorAt(k, greens[(hash(i, 19) * greens.length) | 0]);
      k++;
    });
    mc.count = mt.count = k;
    mc.castShadow = true; mc.receiveShadow = true;
    grp.add(mc, mt);
  }
  return grp;
}

// ------------------------------------------------------------------ stat modeli: OSM dış hattı + saha
function pca(P) {
  const mx = P.reduce((a, p) => a + p[0], 0) / P.length, mz = P.reduce((a, p) => a + p[1], 0) / P.length;
  let cxx = 0, czz = 0, cxz = 0;
  for (const [x, z] of P) { cxx += (x - mx) ** 2; czz += (z - mz) ** 2; cxz += (x - mx) * (z - mz); }
  const th = 0.5 * Math.atan2(2 * cxz, cxx - czz);
  let L = 0, W = 0;
  for (const [x, z] of P) { const a = (x - mx) * Math.cos(th) + (z - mz) * Math.sin(th), b = -(x - mx) * Math.sin(th) + (z - mz) * Math.cos(th); L = Math.max(L, Math.abs(a)); W = Math.max(W, Math.abs(b)); }
  return { mx, mz, th, L, W };
}
// merkezden çıkan ışının çokgenle en uzak kesişimi
function rayHit(poly, ox, oz, dx, dz, minT = 0) {
  let best = null;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % poly.length];
    const ex = x2 - x1, ez = z2 - z1, den = dx * ez - dz * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((x1 - ox) * ez - (z1 - oz) * ex) / den, u = ((x1 - ox) * dz - (z1 - oz) * dx) / den;
    if (t > minT && u >= 0 && u <= 1 && (best === null || t < best)) best = t;
  }
  return best;
}
const sPt = (a, b, n, phi) => { const c = Math.cos(phi), s = Math.sin(phi); return [a * Math.sign(c) * Math.pow(Math.abs(c), 2 / n), b * Math.sign(s) * Math.pow(Math.abs(s), 2 / n)]; };

// statların gerçek görünüşünden kabaca kararlar (cephe rengi, çatı kapsamı)
const STYLE = {
  galatasaray: { facade: '#d9dcdb', fin: 0, roof: 1 },
  fenerbahce: { facade: '#c9ced6', fin: 1, roof: 1 },
  trabzonspor: { facade: 'stripe', fin: 0, roof: 1 },
  basaksehir: { facade: '#e3e0d8', fin: 1, roof: 1 },
  samsunspor: { facade: '#e5e3df', fin: 1, roof: 1 },
  goztepe: { facade: '#2b2b2d', fin: 1, roof: 1, box: true },
  kasimpasa: { facade: '#dad8d2', fin: 0, roof: 0.55 },
  antalyaspor: { facade: '#f1f1ee', fin: 0, roof: 1 },
  alanyaspor: { facade: '#d8d4cc', fin: 1, roof: 0.7 },
  kayserispor: { facade: 'stripe', fin: 0, roof: 1 },
  gaziantep: { facade: '#c23a30', fin: 1, roof: 1 },
  rizespor: { facade: '#e6e6e2', fin: 1, roof: 1 },
  genclerbirligi: { facade: '#c7c9c8', fin: 1, roof: 1 },
  kocaelispor: { facade: '#2e3a30', fin: 1, roof: 1 },
  karagumruk: { facade: '#d1cfc8', fin: 0, roof: 0, track: true },
};

let pitchTex = null;
function pitchTexture() {
  if (pitchTex) return pitchTex;
  const cv = document.createElement('canvas'); cv.width = 1160; cv.height = 780;
  const g = cv.getContext('2d'), sx = 10;
  for (let k = 0; k < 20; k++) { g.fillStyle = k % 2 ? '#3f8a35' : '#4a9a3d'; g.fillRect(k * 58, 0, 58, 780); }
  g.strokeStyle = 'rgba(255,255,255,0.92)'; g.lineWidth = 1.3; const X = (m) => (m + 58) * sx, Y = (m) => (m + 39) * sx;
  g.strokeRect(X(-52.5), Y(-34), 1050, 680);
  g.beginPath(); g.moveTo(X(0), Y(-34)); g.lineTo(X(0), Y(34)); g.stroke();
  g.beginPath(); g.arc(X(0), Y(0), 91.5, 0, Math.PI * 2); g.stroke();
  for (const sgn of [-1, 1]) {
    const gx = X(sgn * 52.5);
    g.strokeRect(sgn < 0 ? gx : gx - 165, Y(-20.16), 165, 403.2);
    g.strokeRect(sgn < 0 ? gx : gx - 55, Y(-9.16), 55, 183.2);
    g.beginPath(); g.arc(X(sgn * 41.5), Y(0), 91.5, sgn < 0 ? -0.93 : Math.PI - 0.93, sgn < 0 ? 0.93 : Math.PI + 0.93); g.stroke();
  }
  pitchTex = new THREE.CanvasTexture(cv); pitchTex.colorSpace = THREE.SRGBColorSpace; pitchTex.anisotropy = 8;
  return pitchTex;
}

export function buildStadium(s, st) {
  const sty = STYLE[s.id] || { facade: '#d4d6d3', fin: 1, roof: 1 };
  const grp = new THREE.Group(); grp.name = 'Stat_' + s.id;
  // merkez ve eksen: saha varsa sahadan, yoksa dış hattan
  const outline = st?.outline ? st.outline.slice(0, -1) : (s.sinir || []).map(([x, z]) => [x - s.x, z - s.z]);
  const pp = st?.pitch && st.pitch.length > 3 ? pca(st.pitch) : null;
  const po = outline.length > 3 ? pca(outline) : { mx: 0, mz: 0, th: 0, L: 110, W: 90 };
  const cx = pp ? pp.mx : po.mx, cz = pp ? pp.mz : po.mz;
  let th = pp ? pp.th : po.th;
  // saha uzun ekseni: PCA sahayı bazen kısa kenardan alır (kareye yakın elips) — dış hatla doğrula
  if (pp && pp.L < pp.W) th += Math.PI / 2;
  const ct = Math.cos(th), sn = Math.sin(th);
  const toW = (a, b) => [cx + a * ct - b * sn, cz + a * sn + b * ct];      // yerel (a: uzun eksen) -> stat çerçevesi
  const track = !!sty.track;
  const Li = track ? 92 : 59, Wi = track ? 61 : 40;
  const cap = s.kapasite || 20000;

  // dış hat yarıçapları: iç halkadaki her açı için dış hatta ışın
  const N = 176, inner = [], outer = [];
  let depthSum = 0;
  for (let k = 0; k < N; k++) {
    const phi = (k / N) * Math.PI * 2;
    const [a, b] = sPt(Li, Wi, 6, phi);
    const [ix, iz] = toW(a, b);
    let dx = ix - cx, dz = iz - cz; const dl = Math.hypot(dx, dz); dx /= dl; dz /= dl;
    let t = outline.length > 3 ? rayHit(outline, cx, cz, dx, dz, dl + 6) : null;
    const fallback = dl + clamp(10 + cap / 1500, 16, 42);
    if (outline.length > 3) {
      // dış hat sahaya çok yakınsa (sıkışık statlar) taşırma: en dar tribünle yetin
      if (t === null) { const any = rayHit(outline, cx, cz, dx, dz, 0); t = any !== null ? Math.max(any, dl + 9) : fallback; }
      if (t > dl + 70) t = dl + 70;
    } else if (t === null) t = fallback;
    t -= 1.5;
    inner.push([ix, iz]); outer.push([cx + dx * t, cz + dz * t]);
    depthSum += t - dl;
  }
  const dAvg = depthSum / N;
  const Hs = st?.height && st.height > 12 && st.height < 70 ? st.height - 6 : clamp(5 + dAvg * 0.66, 14, 44);

  const c1 = new THREE.Color(s.renk[0]), c2 = new THREE.Color(s.renk[1]);
  const dark = new THREE.Color('#25282b'), conc = new THREE.Color('#8d918f');
  // tribün profili: alt kat, loca bandı, üst kat (derinliğe göre)
  const two = dAvg > 26;
  const prof = (f) => {
    if (!two) return 1.4 + f * (Hs - 1.4);
    if (f < 0.46) return 1.4 + f / 0.46 * (Hs * 0.42);
    if (f < 0.54) return 1.4 + Hs * 0.42 + (f - 0.46) / 0.08 * 3.6;
    return 5.0 + Hs * 0.42 + (f - 0.54) / 0.46 * (Hs * 0.58 - 3.6);
  };
  const ROWS = 18;
  const pick = (k, r) => {
    if (r === 0) return conc;
    if (two && (r === Math.round(ROWS * 0.5) || r === Math.round(ROWS * 0.5) - 1)) return dark;
    const sector = Math.floor(k / 8);
    if (s.id === 'besiktas' || s.id === 'karagumruk' || s.id === 'genclerbirligi' || s.id === 'gaziantep') return (sector + (r > ROWS / 2)) % 3 === 0 ? c2 : c1;
    if (r < ROWS * 0.5) return sector % 6 === 3 ? c2 : c1;
    return sector % 2 === 0 ? c1 : c2;
  };
  {
    const pos = [], col = [];
    for (let k = 0; k < N; k++) {
      const k2 = (k + 1) % N, i0 = inner[k], i1 = inner[k2], o0 = outer[k], o1 = outer[k2];
      for (let r = 0; r < ROWS; r++) {
        const f0 = r / ROWS, f1 = (r + 1) / ROWS;
        const A = [lerp(i0[0], o0[0], f0), prof(f0), lerp(i0[1], o0[1], f0)], B = [lerp(i1[0], o1[0], f0), prof(f0), lerp(i1[1], o1[1], f0)];
        const C = [lerp(i0[0], o0[0], f1), prof(f1), lerp(i0[1], o0[1], f1)], D = [lerp(i1[0], o1[0], f1), prof(f1), lerp(i1[1], o1[1], f1)];
        pos.push(...A, ...C, ...B, ...B, ...C, ...D);
        const cc = pick(k, r), sh = r % 2 ? 1 : 0.88;
        for (let q = 0; q < 6; q++) col.push(cc.r * sh, cc.g * sh, cc.b * sh);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, side: THREE.DoubleSide }));
    m.castShadow = m.receiveShadow = true; grp.add(m);
  }
  // dış cephe: düşey paneller (kanat/şerit deseni)
  const top = Hs + 6;
  {
    const pos = [], col = [];
    const base = sty.facade === 'stripe' ? null : new THREE.Color(sty.facade);
    const finC = c1.clone().lerp(new THREE.Color('#ffffff'), 0.1);
    for (let k = 0; k < N; k++) {
      const a = outer[k], b = outer[(k + 1) % N];
      pos.push(a[0], -40, a[1], a[0], top, a[1], b[0], -40, b[1], b[0], -40, b[1], a[0], top, a[1], b[0], top, b[1]);
      let cc;
      if (!base) cc = Math.floor(k / 3) % 2 ? c1 : c2;                         // şeritli cephe (Trabzon, Kayseri)
      else cc = sty.fin && k % 4 === 0 ? finC : base;
      const sh = 0.92 + 0.08 * (k % 2);
      for (let q = 0; q < 6; q++) col.push(cc.r * sh, cc.g * sh, cc.b * sh);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.2, side: THREE.DoubleSide }));
    m.castShadow = m.receiveShadow = true; grp.add(m);
  }
  // çatı: dış kenardan içe doğru (kapsam oranı), alt yüzde ışık şeridi
  if (sty.roof > 0) {
    const pos = [], rIn = 1 - sty.roof * 0.86;
    const glow = [];
    for (let k = 0; k < N; k++) {
      const k2 = (k + 1) % N;
      const q0 = [lerp(inner[k][0], outer[k][0], rIn), lerp(inner[k][1], outer[k][1], rIn)];
      const q1 = [lerp(inner[k2][0], outer[k2][0], rIn), lerp(inner[k2][1], outer[k2][1], rIn)];
      pos.push(outer[k][0], top, outer[k][1], q0[0], top - 2.5, q0[1], outer[k2][0], top, outer[k2][1],
        outer[k2][0], top, outer[k2][1], q0[0], top - 2.5, q0[1], q1[0], top - 2.5, q1[1]);
      glow.push(q0[0], top - 2.7, q0[1], q1[0], top - 2.7, q1[1]);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals();
    const roof = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#eceeec', roughness: 0.35, metalness: 0.15, side: THREE.DoubleSide, emissive: '#ffffff', emissiveIntensity: 0.05 }));
    roof.castShadow = roof.receiveShadow = true; grp.add(roof);
    const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(glow, 3));
    const lm = new THREE.LineBasicMaterial({ color: '#fdfcf4' });
    onNight((v) => lm.color.setRGB(1 + 9 * v, 1 + 8.6 * v, 1 + 7.8 * v));
    grp.add(new THREE.LineSegments(lg, lm));
    // projektör noktaları: çatı iç kenarı boyunca
    const lp = []; for (let k = 0; k < glow.length; k += 6 * 5) lp.push(glow[k], glow[k + 1] - 0.4, glow[k + 2]);
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    const pmat = new THREE.PointsMaterial({ map: glowTex(), size: 16, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, color: new THREE.Color(4, 4, 3.6) });
    const pp = new THREE.Points(pg, pmat); grp.add(pp);
    onNight((v) => { pmat.opacity = v; pp.visible = v > 0.02; });
  }
  // saha önü duvarı
  {
    const v = [];
    for (let k = 0; k < N; k++) { const a = inner[k], b = inner[(k + 1) % N]; v.push(a[0], 0, a[1], a[0], 1.4, a[1], b[0], 0, b[1], b[0], 0, b[1], a[0], 1.4, a[1], b[0], 1.4, b[1]); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.computeVertexNormals();
    grp.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#2b2e30', roughness: 0.8, side: THREE.DoubleSide })));
  }
  // zemin: iç halka çimi (ya da pist), saha, kaleler
  const flat = (pts, y, color) => {
    const sh = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
    const g = new THREE.ShapeGeometry(sh); g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color, roughness: 0.95, side: THREE.DoubleSide }));
    m.position.y = y; m.receiveShadow = true; return m;
  };
  grp.add(flat(inner, 0.32, track ? '#b5492e' : '#3d7a33'));
  if (track) grp.add(flat(Array.from({ length: 96 }, (_, k) => toW(...sPt(Li - 10, Wi - 9, 5, (k / 96) * Math.PI * 2))), 0.42, '#3d7a33'));
  {
    const pg = new THREE.PlaneGeometry(116, 78); pg.rotateX(-Math.PI / 2);
    const pmM = new THREE.MeshStandardMaterial({ map: pitchTexture(), roughness: 0.9, emissive: '#ffffff', emissiveMap: pitchTexture() });
    onNight((v) => { pmM.emissiveIntensity = 0.55 * v; });
    const m = new THREE.Mesh(pg, pmM);
    m.position.set(cx, 0.55, cz); m.rotation.y = -th; m.receiveShadow = true; grp.add(m);
    const postM = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.4 });
    for (const sg of [-1, 1]) {
      const goal = new THREE.Group();
      const post = new THREE.CylinderGeometry(0.06, 0.06, 2.44, 6);
      for (const w of [-3.66, 3.66]) { const p = new THREE.Mesh(post, postM); p.position.set(0, 1.22 + 0.55, w); goal.add(p); }
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 7.32, 6), postM); bar.rotation.x = Math.PI / 2; bar.position.set(0, 2.44 + 0.55, 0); goal.add(bar);
      const [gx, gz] = toW(sg * 52.5, 0); goal.position.set(gx, 0, gz); goal.rotation.y = -th; grp.add(goal);
    }
  }
  // skorbordlar: iki kale arkasında çatı altı
  {
    const sbM = new THREE.MeshStandardMaterial({ color: '#0d0f10', emissive: '#203040', emissiveIntensity: 0.6, roughness: 0.3 });
    for (const sg of [-1, 1]) {
      const k = sg < 0 ? N / 2 : 0;
      const [ox, oz] = outer[k], [ix, iz] = inner[k];
      const b = new THREE.Mesh(new THREE.BoxGeometry(1.2, 7, 18), sbM);
      b.position.set(lerp(ix, ox, 0.55), top - 7, lerp(iz, oz, 0.55)); b.rotation.y = -th;
      if (sty.roof > 0.5) grp.add(b);
    }
  }
  grp.userData.radius = Math.max(...outer.map(([x, z]) => Math.hypot(x, z)));
  grp.userData.center = [cx, cz];
  grp.userData.outer = outer;
  grp.userData.top = top;
  return grp;
}
