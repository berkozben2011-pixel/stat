import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { buildCity, buildStadium, NIGHT, setNight, glowTex } from './cevre.js?v=4';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

// Dünya çerçevesi: metre, +X doğu, -Z kuzey, Y yükseklik (generator/ortak.py ile aynı)
const V = '34';
const $ = (id) => document.getElementById(id);
const clamp = THREE.MathUtils.clamp, lerp = THREE.MathUtils.lerp;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const DEBUG = location.search.includes('debug');

// ------------------------------------------------------------------ renderer / sahne
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', logarithmicDepthBuffer: true });
const MOBILE = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 820;
const HINT = MOBILE
  ? { map: 'Bir stada dokun · iki parmakla yakınlaş', block: 'Bloktan bir koltuğa dokun · başka bloğa dokunarak değiştir', seat: 'Parmağınla etrafa bak · başka koltuğa dokunarak geç' }
  : { map: 'Haritadan bir stat seç · tekerlekle yakınlaş, sürükleyerek kaydır', block: 'Bloktan bir koltuğa tıkla · başka bloğa tıklayarak değiştir · Esc geri', seat: 'Sürükleyerek etrafa bak · tekerlekle yakınlaş · başka koltuğa tıklayarak geç · Esc geri' };
const DPR_MAX = Math.min(window.devicePixelRatio, MOBILE ? 1.5 : 1.75);
let dpr = Math.min(DPR_MAX, MOBILE ? 1 : 1.25);
renderer.setPixelRatio(dpr);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = false;   // hep gece: ay ışığı gölgesi görünmüyor, tam sahne gölge geçişine değmez
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const MAX_ANISO = renderer.capabilities.getMaxAnisotropy();

const scene = new THREE.Scene();
scene.background = new THREE.Color('#04060c');
const camera = new THREE.PerspectiveCamera(50, 1, 1, 3e7);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.47;
controls.minDistance = 60;
controls.maxDistance = 4000;
controls.autoRotateSpeed = 0.35;
controls.enabled = false;

// gökyüzü: kameraya yapışık kubbe, her şeyin arkasında çizilir
const skyMat = new THREE.ShaderMaterial({
  uniforms: { uZen: { value: new THREE.Color('#4f86c6') }, uHor: { value: new THREE.Color('#dbe6ef') }, uHigh: { value: 0 } },
  vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform vec3 uZen, uHor; uniform float uHigh; varying vec3 vD;
    void main(){ float y = max(vD.y, 0.0); vec3 c = mix(uHor, uZen, pow(y, 0.5));
      c = mix(c, vec3(0.02, 0.04, 0.09), uHigh * smoothstep(-0.2, 0.6, vD.y)); gl_FragColor = vec4(c, 1.0); }`,
  side: THREE.BackSide, depthTest: false, depthWrite: false,
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), skyMat);
sky.renderOrder = -10; sky.frustumCulled = false;
scene.add(sky);

const SUN_DIR = new THREE.Vector3(-0.5, 0.72, 0.42).normalize();
{
  const pm = new THREE.PMREMGenerator(renderer), es = new THREE.Scene();
  const g = new THREE.SphereGeometry(100, 32, 16), p = g.attributes.position, col = [];
  const zen = new THREE.Color('#5d8fc9'), hor = new THREE.Color('#dfe9f1'), gr = new THREE.Color('#77745f'), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) { const y = p.getY(i) / 100; if (y >= 0) c.copy(hor).lerp(zen, Math.pow(y, 0.55)); else c.copy(hor).lerp(gr, Math.min(1, -y * 6)); col.push(c.r, c.g, c.b); }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  es.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
  const ball = new THREE.Mesh(new THREE.SphereGeometry(7, 16, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(30, 27, 22) }));
  ball.position.copy(SUN_DIR).multiplyScalar(90); es.add(ball);
  scene.environment = pm.fromScene(es, 0.03).texture;
  scene.environmentIntensity = 0.75;
}
const hemi = new THREE.HemisphereLight('#dfeefe', '#5b5a4f', 0.55);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff4e2', 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
Object.assign(sun.shadow.camera, { left: -420, right: 420, top: 420, bottom: -420, near: 10, far: 3000 });
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.8;
scene.add(sun, sun.target);

// ------------------------------------------------------------------ yükleme
const fill = $('ld-fill'), sub = $('ld-sub');
const prog = {};
const setProg = (k, v) => { prog[k] = v; const a = Object.values(prog); fill.style.width = `${Math.round(a.reduce((s, x) => s + x, 0) / 4 * 100)}%`; };
function fetchBuf(url, key) {
  return fetch(url).then(async (r) => {
    const tot = +r.headers.get('content-length') || 0, rd = r.body.getReader(), parts = []; let got = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; if (key && tot) setProg(key, got / tot); }
    if (key) setProg(key, 1);
    const out = new Uint8Array(got); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    // .gz: sunucu sıkıştırmadığı ikili veriyi biz gzip'leyip gönderiyoruz
    if (/\.gz(\?|$)/.test(url)) return new Response(new Blob([out]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    return out.buffer;
  });
}
const texLoader = new THREE.TextureLoader();
const loadTex = (url) => new Promise((res, rej) => texLoader.load(url, (t) => {
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = MAX_ANISO; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; res(t);
}, undefined, rej));

const [META, ILLER, natDemBuf, natTex, YAPI, nightTex] = await Promise.all([
  fetch('data/harita.json?v=' + V).then((r) => r.json()).then((j) => { setProg('meta', 1); return j; }),
  fetch('data/iller.json?v=' + V).then((r) => r.json()),
  fetchBuf(`data/turkiye_dem${MOBILE ? '_m' : ''}.bin${'DecompressionStream' in window ? '.gz' : ''}?v=` + V, 'dem'),
  loadTex(`data/turkiye_uydu${MOBILE ? '_m' : ''}.jpg?v=` + V).then((t) => { setProg('uydu', 1); return t; }),
  fetch('data/stat_yapilari.json?v=' + V).then((r) => r.json()),
  loadTex(`data/turkiye_gece${MOBILE ? '_m' : ''}.jpg?v=` + V),
]);
setProg('il', 1);
sub.textContent = 'arazi kuruluyor';
const S = META.statlar;
S.forEach((s, i) => { s.i = i; s.H = s.yukseklik; });

// ------------------------------------------------------------------ arazi malzemesi
// Uydu dokusu dünya XZ'sinden örneklenir; daha ayrıntılı yamanın altında kalan kısım atılır (discard).
const FOG = { col: { value: new THREE.Color('#c9d6e2') }, den: { value: 1 / 20000 } };
const CITYK = { value: 1 };
const HOLE = { rect: { value: new THREE.Vector4() }, rot: { value: 0 }, on: { value: 0 } };
function terrainMat(tex, b) {
  return new THREE.ShaderMaterial({
    uniforms: {
      map: { value: tex }, uB: { value: new THREE.Vector4(...b) },
      uCut: { value: new THREE.Vector4() }, uCutOn: { value: 0 },
      uHole: HOLE.rect, uHoleRot: HOLE.rot, uHoleOn: HOLE.on,
      uSun: { value: SUN_DIR }, uFogCol: FOG.col, uFogDen: FOG.den,
      uNight: NIGHT, uCityK: CITYK, nightMap: { value: nightTex }, uNB: { value: new THREE.Vector4(...META.ulusal.bounds) },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vW; varying vec3 vN;
      void main() {
        vW = (modelMatrix * vec4(position, 1.0)).xyz;
        vN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform sampler2D map; uniform vec4 uB, uCut, uHole; uniform float uCutOn, uHoleRot, uHoleOn;
      uniform vec3 uSun, uFogCol; uniform float uFogDen, uNight, uCityK; uniform sampler2D nightMap; uniform vec4 uNB;
      varying vec3 vW; varying vec3 vN;
      void main() {
        #include <logdepthbuf_fragment>
        if (uCutOn > 0.5 && vW.x > uCut.x && vW.x < uCut.z && vW.z > uCut.y && vW.z < uCut.w) discard;
        if (uHoleOn > 0.5) {
          vec2 d = vW.xz - uHole.xy; float c = cos(uHoleRot), s = sin(uHoleRot);
          vec2 l = vec2(c * d.x - s * d.y, s * d.x + c * d.y);
          if (abs(l.x) < uHole.z && abs(l.y) < uHole.w) discard;
        }
        vec2 uv = vec2((vW.x - uB.x) / (uB.z - uB.x), 1.0 - (vW.z - uB.y) / (uB.w - uB.y));
        vec3 col = texture2D(map, uv).rgb * 1.32;
        float ndl = max(dot(normalize(vN), uSun), 0.0);
        col *= 0.78 + 0.32 * ndl;
        if (uNight > 0.001) {
          // gece: ay ışığında soğuk zemin + NASA Black Marble kent ışıkları
          vec2 nuv = vec2((vW.x - uNB.x) / (uNB.z - uNB.x), 1.0 - (vW.z - uNB.y) / (uNB.w - uNB.y));
          vec3 L = texture2D(nightMap, nuv).rgb;
          float lit = max(max(L.r, L.g) - 0.10, 0.0);
          vec3 moon = col * vec3(0.075, 0.09, 0.15) * (0.6 + 0.6 * ndl);
          vec3 city = vec3(1.0, 0.62, 0.28) * pow(lit, 1.5) * 2.2 * uCityK;
          col = mix(col, moon + city, uNight);
        }
        float dist = length(vW - cameraPosition);
        float f = 1.0 - exp(-dist * uFogDen);
        col = mix(col, uFogCol, f * 0.9);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
}

// ------------------------------------------------------------------ ulusal arazi
const NB = META.ulusal.bounds, [DW, DH] = META.ulusal.dem.map((n) => MOBILE ? n / 2 : n);
const natH = new Int16Array(natDemBuf);
function natHeight(x, z) {
  const u = clamp((x - NB[0]) / (NB[2] - NB[0]) * DW - 0.5, 0, DW - 1.001), v = clamp((z - NB[1]) / (NB[3] - NB[1]) * DH - 0.5, 0, DH - 1.001);
  const i = u | 0, j = v | 0, fu = u - i, fv = v - j, k = j * DW + i;
  const h = (natH[k] * (1 - fu) + natH[k + 1] * fu) * (1 - fv) + (natH[k + DW] * (1 - fu) + natH[k + DW + 1] * fu) * fv;
  return Math.max(h, 0);
}
const natMat = terrainMat(natTex, NB);
{
  const pos = new Float32Array(DW * DH * 3);
  for (let j = 0; j < DH; j++) for (let i = 0; i < DW; i++) {
    const k = j * DW + i;
    pos[k * 3] = NB[0] + (i + 0.5) / DW * (NB[2] - NB[0]);
    pos[k * 3 + 1] = Math.max(natH[k], 0);
    pos[k * 3 + 2] = NB[1] + (j + 0.5) / DH * (NB[3] - NB[1]);
  }
  const idx = new Uint32Array((DW - 1) * (DH - 1) * 6); let o = 0;
  for (let j = 0; j < DH - 1; j++) for (let i = 0; i < DW - 1; i++) {
    const a = j * DW + i, b = a + 1, c = a + DW, d = c + 1;
    idx[o++] = a; idx[o++] = c; idx[o++] = b; idx[o++] = b; idx[o++] = c; idx[o++] = d;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  const m = new THREE.Mesh(g, natMat); m.frustumCulled = false; m.renderOrder = -5;
  scene.add(m);
}

// ------------------------------------------------------------------ il sınırları (haritadan bakınca)
const borderMat = new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0, depthTest: false, depthWrite: false });
{
  const v = [];
  for (const il of ILLER) for (const r of il.r) for (let k = 1; k < r.length; k++) v.push(r[k - 1][0] * 1000, 0, r[k - 1][1] * 1000, r[k][0] * 1000, 0, r[k][1] * 1000);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  const l = new THREE.LineSegments(g, borderMat); l.renderOrder = 5; l.frustumCulled = false;
  scene.add(l);
}

// ------------------------------------------------------------------ stat yamaları (bölge ~60 km + yakın ~11 km)
function patchMesh(s, key, N, heights, tex) {
  const b = s[key], cx = (b[0] + b[2]) / 2, cz = (b[1] + b[3]) / 2, M = N + 2;
  const pos = new Float32Array(M * M * 3);
  for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
    const ii = clamp(i - 1, 0, N - 1), jj = clamp(j - 1, 0, N - 1), k = (j * M + i) * 3;
    pos[k] = b[0] + (b[2] - b[0]) * ii / (N - 1) - cx;
    pos[k + 2] = b[1] + (b[3] - b[1]) * jj / (N - 1) - cz;
    const edge = i === 0 || j === 0 || i === M - 1 || j === M - 1;
    pos[k + 1] = heights[jj * N + ii] - (edge ? 250 : 0);
  }
  const idx = new Uint32Array((M - 1) * (M - 1) * 6); let o = 0;
  for (let j = 0; j < M - 1; j++) for (let i = 0; i < M - 1; i++) {
    const a = j * M + i, bb = a + 1, c = a + M, d = c + 1;
    idx[o++] = a; idx[o++] = c; idx[o++] = bb; idx[o++] = bb; idx[o++] = c; idx[o++] = d;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals(); g.computeBoundingSphere();
  const m = new THREE.Mesh(g, terrainMat(tex, b));
  m.position.set(cx, 0, cz); m.renderOrder = key === 'bolge' ? -4 : -3;
  return m;
}
// stadın oturduğu zemini düzle (merkez yüksekliğine), dışa doğru yumuşakça araziye bağla
function flatten(s, key, N, h, H0, r1) {
  const b = s[key], r2 = r1 + 260;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = b[0] + (b[2] - b[0]) * i / (N - 1), z = b[1] + (b[3] - b[1]) * j / (N - 1);
    const r = Math.hypot(x - s.x, z - s.z);
    if (r < r2) h[j * N + i] = lerp(H0, h[j * N + i], smooth(r1, r2, r));
  }
}
const patchCache = new Map();
function loadPatch(s) {
  if (patchCache.has(s.id)) return patchCache.get(s.id);
  const p = (async () => {
    const [yb, bb, yt, bt] = await Promise.all([
      fetchBuf(`data/stat/${s.id}_yakin_dem.bin?v=${V}`), fetchBuf(`data/stat/${s.id}_bolge_dem.bin?v=${V}`),
      loadTex(`data/stat/${s.id}_yakin.jpg?v=${V}`), loadTex(`data/stat/${s.id}_bolge.jpg?v=${V}`),
    ]);
    const NY = META.patchN, NBo = META.bolgeN;
    const yh = Float32Array.from(new Int16Array(yb)), bh = Float32Array.from(new Int16Array(bb));
    // stat zemini: merkezin 300 m çevresindeki yüksekliklerin ortancası (DEM'in kıyı/yamaç gürültüsüne karşı)
    const near = [];
    const yk = s.yakin;
    for (let j = 0; j < NY; j++) for (let i = 0; i < NY; i++) {
      const x = yk[0] + (yk[2] - yk[0]) * i / (NY - 1), z = yk[1] + (yk[3] - yk[1]) * j / (NY - 1);
      if (Math.hypot(x - s.x, z - s.z) < 300) near.push(yh[j * NY + i]);
    }
    near.sort((a, b) => a - b);
    const H0 = Math.max(1, near[near.length >> 1] ?? s.yukseklik);
    const r1 = s.detay ? detOf(s.detay).flatR : s.pist ? 300 : 250;
    flatten(s, 'yakin', NY, yh, H0, r1);
    flatten(s, 'bolge', NBo, bh, H0, r1);
    for (let k = 0; k < bh.length; k++) bh[k] = Math.max(bh[k], 0);
    for (let k = 0; k < yh.length; k++) yh[k] = Math.max(yh[k], 0);
    const bolge = patchMesh(s, 'bolge', NBo, bh, bt), yakin = patchMesh(s, 'yakin', NY, yh, yt);
    bolge.material.uniforms.uCut.value.set(...s.yakin); bolge.material.uniforms.uCutOn.value = 1;
    return { bolge, yakin, H0, yh, bh };
  })();
  patchCache.set(s.id, p);
  return p;
}
function gridHeight(b, N, h, x, z) {
  const u = (x - b[0]) / (b[2] - b[0]) * (N - 1), v = (z - b[1]) / (b[3] - b[1]) * (N - 1);
  if (u < 0 || v < 0 || u > N - 1 || v > N - 1) return null;
  const i = Math.min(u | 0, N - 2), j = Math.min(v | 0, N - 2), fu = u - i, fv = v - j, k = j * N + i;
  return (h[k] * (1 - fu) + h[k + 1] * fu) * (1 - fv) + (h[k + N] * (1 - fu) + h[k + N + 1] * fu) * fv;
}

// ------------------------------------------------------------------ genel stat modeli (OSM sınırından)
function pitchTexture() {
  const c = document.createElement('canvas'); c.width = 1160; c.height = 780;
  const g = c.getContext('2d'), sx = 10;   // 1 m = 10 px; saha 116 x 78 m (105 x 68 + kenar)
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
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = MAX_ANISO;
  return t;
}
const PITCH_TEX = pitchTexture();
const sPt = (a, b, n, phi) => { const c = Math.cos(phi), s = Math.sin(phi); return [a * Math.sign(c) * Math.pow(Math.abs(c), 2 / n), b * Math.sign(s) * Math.pow(Math.abs(s), 2 / n)]; };

function genericStadium(s) {
  // sınır poligonunun ana ekseni (PCA) -> statın uzun ekseni
  let th = 0, obbL = 0, obbW = 0;
  if (s.sinir && s.sinir.length > 3) {
    const P = s.sinir.map(([x, z]) => [x - s.x, z - s.z]);
    const mx = P.reduce((a, p) => a + p[0], 0) / P.length, mz = P.reduce((a, p) => a + p[1], 0) / P.length;
    let cxx = 0, czz = 0, cxz = 0;
    for (const [x, z] of P) { cxx += (x - mx) ** 2; czz += (z - mz) ** 2; cxz += (x - mx) * (z - mz); }
    th = 0.5 * Math.atan2(2 * cxz, cxx - czz);
    for (const [x, z] of P) { const a = (x - mx) * Math.cos(th) + (z - mz) * Math.sin(th), b = -(x - mx) * Math.sin(th) + (z - mz) * Math.cos(th); obbL = Math.max(obbL, Math.abs(a)); obbW = Math.max(obbW, Math.abs(b)); }
  }
  const cap = s.kapasite || 20000;
  const pist = !!s.pist;
  const L0 = pist ? 92 : 60, W0 = pist ? 60 : 41;
  let d = clamp(10 + cap / 1500, 15, pist ? 46 : 42);
  // OSM sınırı makul büyüklükteyse dış hatta sığdır
  if (obbL > 80 && obbL < 260) d = clamp(Math.min(d, obbL - L0, obbW - W0 + 6), 12, 48);
  const L1 = L0 + d, W1 = W0 + d, H = 7 + d * 0.62;
  const c1 = new THREE.Color(s.renk[0]), c2 = new THREE.Color(s.renk[1]);
  const lum = (c) => 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;
  const NSEG = 128, ROWS = 14;
  const grp = new THREE.Group(); grp.name = 'Genel_' + s.id;

  // tribün: içten dışa eğimli yüzey, satır bantlarıyla renk deseni
  const pos = [], col = [];
  const inner = (phi) => sPt(L0, W0, 5, phi), outer = (phi) => sPt(L1, W1, 4, phi);
  const prof = (f) => (f < 0.47 ? 1.6 + f / 0.47 * (H * 0.46) : f < 0.53 ? 1.6 + H * 0.46 + (f - 0.47) / 0.06 * 3.2 : 4.8 + H * 0.46 + (f - 0.53) / 0.47 * (H * 0.54 - 3.2));
  const dark = new THREE.Color('#25282b'), conc = new THREE.Color('#8d918f');
  const pick = (k, r) => {
    if (r === 0) return conc;
    if (r === Math.round(ROWS * 0.5)) return dark;        // loca camı
    const sector = Math.floor(k / 6);
    if (r < ROWS * 0.5) return sector % 5 === 2 ? c2 : c1;
    return (sector % 2 === 0) ? c1 : c2;
  };
  for (let k = 0; k < NSEG; k++) {
    const p0 = (k / NSEG) * Math.PI * 2, p1 = ((k + 1) / NSEG) * Math.PI * 2;
    const i0 = inner(p0), i1 = inner(p1), o0 = outer(p0), o1 = outer(p1);
    for (let r = 0; r < ROWS; r++) {
      const f0 = r / ROWS, f1 = (r + 1) / ROWS;
      const A = [lerp(i0[0], o0[0], f0), prof(f0), lerp(i0[1], o0[1], f0)], B = [lerp(i1[0], o1[0], f0), prof(f0), lerp(i1[1], o1[1], f0)];
      const C = [lerp(i0[0], o0[0], f1), prof(f1), lerp(i0[1], o0[1], f1)], D = [lerp(i1[0], o1[0], f1), prof(f1), lerp(i1[1], o1[1], f1)];
      pos.push(...A, ...C, ...B, ...B, ...C, ...D);
      const cc = pick(k, r);
      const shade = 0.82 + 0.18 * ((r % 2) ? 1 : 0.85);
      for (let q = 0; q < 6; q++) col.push(cc.r * shade, cc.g * shade, cc.b * shade);
    }
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  sg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  sg.computeVertexNormals();
  const stands = new THREE.Mesh(sg, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, side: THREE.DoubleSide }));
  stands.castShadow = stands.receiveShadow = true;
  grp.add(stands);

  // dış cephe (kaideyle birlikte araziye gömülür) + çatı halkası + saha önü duvarı
  const ring = (fn, y0, y1, close = true) => {
    const v = [];
    for (let k = 0; k < NSEG; k++) {
      const a = fn((k / NSEG) * Math.PI * 2), b = fn(((k + 1) / NSEG) * Math.PI * 2);
      v.push(a[0], y0, a[1], a[0], y1, a[1], b[0], y0, b[1], b[0], y0, b[1], a[0], y1, a[1], b[0], y1, b[1]);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.computeVertexNormals(); return g;
  };
  const facadeCol = lum(c1) < 0.08 ? new THREE.Color('#d9dbd8') : new THREE.Color('#d4d6d3');
  const facade = new THREE.Mesh(ring(outer, -40, H + 6), new THREE.MeshStandardMaterial({ color: facadeCol, roughness: 0.6, metalness: 0.15, side: THREE.DoubleSide }));
  facade.castShadow = facade.receiveShadow = true;
  const band = new THREE.Mesh(ring((p) => { const o = outer(p); return [o[0] * 1.004, o[1] * 1.004]; }, H + 2.2, H + 6), new THREE.MeshStandardMaterial({ color: c1, roughness: 0.5, side: THREE.DoubleSide }));
  const front = new THREE.Mesh(ring(inner, 0, 1.6), new THREE.MeshStandardMaterial({ color: '#2b2e30', roughness: 0.8, side: THREE.DoubleSide }));
  grp.add(facade, band, front);
  {
    const v = [], rIn = 0.28;
    for (let k = 0; k < NSEG; k++) {
      const p0 = (k / NSEG) * Math.PI * 2, p1 = ((k + 1) / NSEG) * Math.PI * 2;
      const o0 = outer(p0), o1 = outer(p1), i0 = inner(p0), i1 = inner(p1);
      const q0 = [lerp(i0[0], o0[0], rIn), lerp(i0[1], o0[1], rIn)], q1 = [lerp(i1[0], o1[0], rIn), lerp(i1[1], o1[1], rIn)];
      v.push(o0[0], H + 6, o0[1], q0[0], H + 3.5, q0[1], o1[0], H + 6, o1[1], o1[0], H + 6, o1[1], q0[0], H + 3.5, q0[1], q1[0], H + 3.5, q1[1]);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.computeVertexNormals();
    const roof = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#eef0ee', roughness: 0.35, metalness: 0.1, side: THREE.DoubleSide, emissive: '#ffffff', emissiveIntensity: 0.06 }));
    roof.castShadow = roof.receiveShadow = true;
    grp.add(roof);
  }
  // saha + (Olimpiyat'ta) atletizm pisti + zemin kaidesi
  if (pist) {
    const tg = new THREE.ShapeGeometry(new THREE.Shape(Array.from({ length: 96 }, (_, k) => new THREE.Vector2(...sPt(L0 - 1, W0 - 1, 5, (k / 96) * Math.PI * 2)))));
    tg.rotateX(Math.PI / 2);
    const track = new THREE.Mesh(tg, new THREE.MeshStandardMaterial({ color: '#b5492e', roughness: 0.9, side: THREE.DoubleSide }));
    track.position.y = 0.45; track.receiveShadow = true; grp.add(track);
  }
  {
    const bg = new THREE.ShapeGeometry(new THREE.Shape(Array.from({ length: 96 }, (_, k) => new THREE.Vector2(...sPt(L0 + 0.5, W0 + 0.5, 5, (k / 96) * Math.PI * 2)))));
    bg.rotateX(Math.PI / 2);
    const base = new THREE.Mesh(bg, new THREE.MeshStandardMaterial({ color: '#3d7a33', roughness: 0.95, side: THREE.DoubleSide }));
    base.position.y = 0.35; base.receiveShadow = true; grp.add(base);
  }
  const pg = new THREE.PlaneGeometry(116, 78); pg.rotateX(-Math.PI / 2);
  const pitch = new THREE.Mesh(pg, new THREE.MeshStandardMaterial({ map: PITCH_TEX, roughness: 0.9 }));
  pitch.position.y = 0.55; pitch.receiveShadow = true; grp.add(pitch);

  grp.rotation.y = -th;
  grp.userData.radius = Math.hypot(L1, W1);
  return grp;
}

// ------------------------------------------------------------------ ayrıntılı modeller (Konya, Tüpraş)
const DET = {
  // Konya: stilize kent dokusu yerine gerçek uydu zemini; stat + meydan (Cevre) düzlenmiş arazinin 0.3 m üstünde
  konya: { dir: 'modeller/konya/', rot: 0, city: null, hide: /^(Tepeler|Arazi|Binalar|Sokaklar|KentAgaclari|Cevre|Araclar|Agaclar|YayaKoprusu|AydinlatmaDirekleri)$/, env: null, lift: 0.3, flatR: 250 },
  // Tüpraş: eski stilize Boğaz modeli yerine diğer statlar gibi OSM çevresi + uydu zemini
  tupras: { dir: 'modeller/tupras/', rot: THREE.MathUtils.degToRad(360 - 322.1), city: null, env: null, lift: 0.3, flatR: 230 },
};
// diğer statlar: alt ajanların ürettiği modeller (Blender +Y = kuzey, orijin santra; döndürme yok)
// meydanı saha kotunun altında olan modeller: model tabanı araziye otursun (saha yükseltilmiş)
const LIFT = { goztepe: 6.7 + 0.3, samsunspor: 4.0 + 0.3, karagumruk: 0.3 - 12 };
// Atatürk Olimpiyat: saha meydanın 12 m altında; alt kase arazide açılan delikten görünür (pist eksenine hizalı)
const HOLES = { karagumruk: { hole: [79, 121], holeRot: THREE.MathUtils.degToRad(-14.05) } };
const detOf = (k) => DET[k] || (DET[k] = { ...HOLES[k], lift: LIFT[k] ?? 0.3, dir: `modeller/${k}/`, rot: 0, city: null, env: null, flatR: k === 'karagumruk' ? 300 : 250 });
const gltfLoader = new GLTFLoader().setDRACOLoader(new DRACOLoader().setDecoderPath('vendor/addons/libs/draco/'));
const detCache = new Map();
function fixMaterials(root) {
  const mats = {};
  root.traverse((o) => { if (o.isMesh) for (const m of [o.material].flat()) mats[m.name] = m; });
  for (const n of ['Membrane', 'Cushion', 'Net', 'Glass', 'Stone', 'Recess', 'Polycarbonate', 'Tunnel', 'Flag']) if (mats[n]) mats[n].side = THREE.DoubleSide;
  if (mats.Glass) Object.assign(mats.Glass, { roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.55, depthWrite: false });
  if (mats.Membrane) { mats.Membrane.emissive = new THREE.Color('#fffaf0'); mats.Membrane.emissiveIntensity = 0.18; }
  if (mats.FacadeTranslucent) Object.assign(mats.FacadeTranslucent, { transparent: true, opacity: 0.6, depthWrite: false });
  if (mats.Polycarbonate) Object.assign(mats.Polycarbonate, { transparent: true, opacity: 0.28, depthWrite: false });
  if (mats.Net) Object.assign(mats.Net, { transparent: true, opacity: 0.35, depthWrite: false });
  if (mats.Line) Object.assign(mats.Line, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  if (mats.Pitch?.map) mats.Pitch.map.anisotropy = MAX_ANISO;
}
function loadDetailed(s) {
  if (detCache.has(s.detay)) return detCache.get(s.detay);
  const D = detOf(s.detay);
  const p = (async () => {
    const [g, meta, seatBuf, seatLo, city] = await Promise.all([
      gltfLoader.loadAsync(D.dir + 'stadium.glb?v=' + V),
      fetch(D.dir + 'seats.json?v=' + V).then((r) => r.json()),
      fetchBuf(D.dir + 'seats.bin?v=' + V),
      gltfLoader.loadAsync(D.dir + 'seat_lo.glb?v=' + V),
      D.city ? gltfLoader.loadAsync(D.dir + D.city + '?v=' + V) : null,
    ]);
    const root = new THREE.Group(); root.name = 'Detay_' + s.detay;
    const core = g.scene, env = new THREE.Group();
    // aynı adlı malzemeleri birleştir (şehir dosyası stadyumunkileri kullansın)
    if (city) {
      const by = {}; core.traverse((o) => { if (o.isMesh) for (const m of [o.material].flat()) by[m.name] = m; });
      city.scene.traverse((o) => { if (o.isMesh && !Array.isArray(o.material)) o.material = by[o.material.name] || (by[o.material.name] = o.material); });
      const bog = city.scene.getObjectByName('Bogaz');
      if (bog) bog.scale.set(D.hole[0] / 30000, 1, D.hole[1] / 30000);
      env.add(city.scene);
    }
    for (const o of [...core.children]) {
      if (D.hide && D.hide.test(o.name)) { core.remove(o); continue; }
      if (D.env && D.env.test(o.name)) env.add(o);
    }
    fixMaterials(core); fixMaterials(env);
    core.traverse((o) => { if (o.isMesh) { o.receiveShadow = true; o.castShadow = /Cati|Cephe|Tribun|Skorbord|Kale|Yedek/.test(o.name + (o.parent?.name || '')); } });
    env.traverse((o) => { if (o.isMesh) o.receiveShadow = true; });
    // koltuklar (düşük detay, instanced, fotoğraflardaki renk desenleriyle)
    let seatGeo = null;
    seatLo.scene.traverse((o) => { if (o.isMesh && /^Seat(_|Green|White)/.test(o.material.name) && !seatGeo) { seatGeo = o.geometry.clone(); o.updateWorldMatrix(true, false); seatGeo.applyMatrix4(o.matrixWorld); } });
    if (seatGeo) {
      seatGeo.rotateY(Math.PI);
      const sd = new Float32Array(seatBuf), N = sd.length / 4;
      const seats = new THREE.InstancedMesh(seatGeo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.4, side: THREE.DoubleSide }), N);
      const PAL = meta.palette.map((h) => new THREE.Color(h)), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), p3 = new THREE.Vector3();
      for (let i = 0; i < N; i++) {
        q.setFromAxisAngle(up, sd[i * 4 + 3]); p3.set(sd[i * 4], sd[i * 4 + 1], sd[i * 4 + 2]);
        seats.setMatrixAt(i, m4.compose(p3, q, one)); seats.setColorAt(i, PAL[+meta.colors[i]]);
      }
      seats.receiveShadow = true; seats.name = 'Koltuklar';
      seats.raycast = () => {};   // koltuklar ışınla değil kendi seçicimizle bulunur
      core.add(seats); root.userData.seats = seats; root.userData.sd = sd;
    }
    root.add(core, env);
    root.rotation.y = D.rot;
    root.scale.setScalar(s.olcek);
    root.userData = { ...root.userData, core, env, D, radius: 260, meta };
    env.visible = false;
    return root;
  })();
  detCache.set(s.detay, p);
  return p;
}

// ------------------------------------------------------------------ stat nesneleri
S.forEach((s) => { if (s.id === 'karagumruk') s.pist = true; });
const objs = new Map();      // id -> Object3D (genel ya da ayrıntılı)
for (const s of S) {
  const g = buildStadium(s, YAPI[s.id]);
  g.position.set(s.x, natHeight(s.x, s.z), s.z);
  scene.add(g);
  objs.set(s.id, g);
}

let active = null;           // { s, patch, det }
const raycaster = new THREE.Raycaster();
function heightAt(x, z) {
  if (active) {
    const { s, patch, det } = active;
    if (det && det.userData.env.visible && HOLE.on.value) {
      raycaster.set(new THREE.Vector3(x, 5000, z), new THREE.Vector3(0, -1, 0));
      const hit = raycaster.intersectObject(det.userData.env, true)[0];
      if (hit) return hit.point.y;
    }
    const a = gridHeight(s.yakin, META.patchN, patch.yh, x, z); if (a !== null) return a;
    const b = gridHeight(s.bolge, META.bolgeN, patch.bh, x, z); if (b !== null) return b;
  }
  return natHeight(x, z);
}
function placeAll() {
  for (const s of S) {
    const o = objs.get(s.id);
    if (active && active.s === s) {
      s.H = active.patch.H0;
      const D = o.userData.D;
      o.position.set(s.x, D && D.y !== undefined ? D.y : s.H + (D?.lift || 0), s.z);
      if (D && D.y !== undefined) s.H = D.y;
    } else {
      s.H = heightAt(s.x, s.z);
      o.position.set(s.x, s.H, s.z);
    }
  }
}
const cityData = new Map(), cityMesh = new Map();
function loadCity(s) {
  if (!cityData.has(s.id)) cityData.set(s.id, fetch(`data/cevre/${s.id}.json?v=${V}`).then((r) => r.json()).catch(() => null));
  return cityData.get(s.id);
}
function ensureAssets(s) {
  return Promise.all([loadPatch(s), s.detay ? loadDetailed(s).catch((e) => { console.warn(e); return null; }) : null, loadCity(s)]);
}
async function activate(s) {
  const [patch, det, cdata] = await ensureAssets(s);
  if (active) {
    scene.remove(active.patch.bolge, active.patch.yakin);
    const oc = cityMesh.get(active.s.id); if (oc) oc.visible = false;
    if (active.det) {
      active.det.userData.env.visible = false;
      const low = active.det.userData.low;     // uzaktan ayrıntılı model (on binlerce koltuk) gereksiz
      if (low && active.s !== s) { scene.remove(active.det); scene.add(low); objs.set(active.s.id, low); }
    }
  }
  scene.add(patch.bolge, patch.yakin);
  natMat.uniforms.uCut.value.set(...s.bolge); natMat.uniforms.uCutOn.value = 1;
  if (det) {
    // genel modeli ayrıntılısıyla değiştir
    const old = objs.get(s.id);
    if (old !== det) { det.userData.outer = old.userData.outer; det.userData.low = old; scene.remove(old); scene.add(det); objs.set(s.id, det); }
    det.userData.env.visible = true;
    const D = det.userData.D;
    if (D.hole) { HOLE.rect.value.set(s.x, s.z, D.hole[0] * s.olcek, D.hole[1] * s.olcek); HOLE.rot.value = D.holeRot ?? D.rot; HOLE.on.value = 1; }
    else HOLE.on.value = 0;
  } else HOLE.on.value = 0;
  active = { s, patch, det }; dirty = true;
  placeAll();
  // OSM çevresi: ilk ziyarette kurulur (arazi yamasına oturur), sonra önbellekten
  if (cdata) {
    let city = cityMesh.get(s.id);
    if (!city) {
      const t0 = performance.now();
      city = buildCity(cdata, s, heightAt, { skipR: 0, avoid: objs.get(s.id).userData.outer });
      city.position.set(s.x, 0, s.z);
      scene.add(city); cityMesh.set(s.id, city);
      if (DEBUG) console.log('şehir', s.id, Math.round(performance.now() - t0), 'ms');
    }
    city.visible = true;
  }
  placeFlood(s);
  // gölge ışığı aktif statı izler
  sun.target.position.set(s.x, s.H, s.z);
  sun.position.copy(sun.target.position).addScaledVector(SUN_DIR, 1200);
  sun.target.updateMatrixWorld();
}

// aktif statın projektörleri (gece)
const flood = new THREE.Group();
for (let k = 0; k < 6; k++) {
  const l = new THREE.SpotLight('#f4f8ff', 0, 420, Math.PI / 3.2, 0.6, 1.2);
  flood.add(l, l.target);
}
scene.add(flood);
function placeFlood(s) {
  const o = objs.get(s.id), c = o.userData.center || [0, 0], R = o.userData.radius || 150, top = (o.userData.top || 40);
  flood.children.filter((x) => x.isSpotLight).forEach((l, k) => {
    const a = (k / 6) * Math.PI * 2 + 0.3;
    l.position.set(s.x + c[0] + Math.cos(a) * R * 0.55, s.H + top + 6, s.z + c[1] + Math.sin(a) * R * 0.55);
    l.target.position.set(s.x + c[0] + Math.cos(a) * 18, s.H, s.z + c[1] + Math.sin(a) * 12);
    l.target.updateMatrixWorld();
  });
}

// ------------------------------------------------------------------ son işlem: GTA geçiş filtresi
const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 2 });
const composer = new EffectComposer(renderer, rt);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.75, 0.5, 0.88);
composer.addPass(bloom);
const fx = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uSwitch: { value: 0 }, uBlur: { value: 0 }, uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uSwitch, uBlur, uTime; uniform vec2 uRes; varying vec2 vUv;
    void main(){
      vec2 c = vec2(0.5), d = vUv - c; vec4 col;
      if (uBlur > 0.002) { col = vec4(0.0); for (int i = 0; i < 16; i++) { float k = 1.0 - uBlur * float(i) / 15.0; col += texture2D(tDiffuse, c + d * k); } col /= 16.0; }
      else col = texture2D(tDiffuse, vUv);
      vec3 g = col.rgb;
      float l = dot(g, vec3(0.299, 0.587, 0.114));
      g = mix(g, vec3(l), 0.82 * uSwitch);
      g = mix(g, g * vec3(0.84, 0.95, 1.12) + vec3(0.0, 0.006, 0.02), uSwitch);
      g = mix(g, (g - 0.18) * 1.12 + 0.18, uSwitch);
      float v = smoothstep(0.95, 0.25, length(d * vec2(1.0, 0.85)));
      g *= mix(0.86 + 0.14 * v, 0.42 + 0.58 * v, uSwitch);
      float n = fract(sin(dot(floor(vUv * uRes) + floor(uTime * 24.0), vec2(12.9898, 78.233))) * 43758.5453);
      g += (n - 0.5) * 0.035 * uSwitch;
      gl_FragColor = vec4(g, col.a);
    }`,
});
composer.addPass(fx);
composer.addPass(new OutputPass());

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(w, h);
  fx.uniforms.uRes.value.set(w * renderer.getPixelRatio(), h * renderer.getPixelRatio());
  camera.aspect = w / h; camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// ------------------------------------------------------------------ ses (WebAudio ile sentezlenir)
let AC = null, noiseBuf = null;
function audio() {
  if (!AC) {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    noiseBuf = AC.createBuffer(1, AC.sampleRate * 2, AC.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (AC.state === 'suspended') AC.resume();
  return AC;
}
function whoosh(dur, up = true, gain = 0.32) {
  window.__sfx?.(['w', dur, up, gain]);
  if (!AC) return;
  const t = AC.currentTime, src = AC.createBufferSource(), f = AC.createBiquadFilter(), g = AC.createGain();
  src.buffer = noiseBuf; f.type = 'bandpass'; f.Q.value = 1.4;
  f.frequency.setValueAtTime(up ? 260 : 2600, t); f.frequency.exponentialRampToValueAtTime(up ? 2400 : 300, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + dur * 0.8); g.gain.exponentialRampToValueAtTime(0.0001, t + dur * 1.05);
  src.connect(f).connect(g).connect(AC.destination); src.start(t); src.stop(t + dur * 1.1);
}
function thump(gain = 0.7) {
  window.__sfx?.(['t', gain]);
  if (!AC) return;
  const t = AC.currentTime, o = AC.createOscillator(), g = AC.createGain();
  o.type = 'sine'; o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(38, t + 0.32);
  g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
  o.connect(g).connect(AC.destination); o.start(t); o.stop(t + 0.45);
  const n = AC.createBufferSource(), lp = AC.createBiquadFilter(), ng = AC.createGain();
  n.buffer = noiseBuf; lp.type = 'lowpass'; lp.frequency.value = 900;
  ng.gain.setValueAtTime(gain * 0.5, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
  n.connect(lp).connect(ng).connect(AC.destination); n.start(t); n.stop(t + 0.15);
}

// ------------------------------------------------------------------ kamera pozları + animasyon
const Q_DOWN = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
const tmpM = new THREE.Matrix4();
const lookQ = (pos, tgt) => new THREE.Quaternion().setFromRotationMatrix(tmpM.lookAt(pos, tgt, camera.up));
function stadiumPose(s) {
  const o = objs.get(s.id), R = (o.userData.radius || 200), c = o.userData.center || [0, 0];
  const tgt = new THREE.Vector3(s.x + c[0], s.H + 12, s.z + c[1]);
  const D = R * 1.35 + 110;   // koltuk seçilebilecek kadar yakın
  const pos = tgt.clone().add(new THREE.Vector3(-0.52, 0.58, 0.63).normalize().multiplyScalar(D));
  return { pos, q: lookQ(pos, tgt), tgt };
}
const above = (x, z, base, h) => ({ pos: new THREE.Vector3(x, base + h, z), q: Q_DOWN.clone() });

const tweens = new Set();
function tween(dur, fn) {
  return new Promise((res) => { tweens.add({ t0: performance.now(), dur: dur * 1000, fn, res }); });
}
const wait = (s) => tween(s, () => {});
const ease4 = (t) => (t < 0.5 ? 8 * t ** 4 : 1 - 8 * (1 - t) ** 4);
const ease3 = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - 4 * (1 - t) ** 3);

let switchTarget = 0;
// GTA "karakter değiştirme" adımı: hızlı, sert duruşlu dikey sıçrama + bulanıklık + ses
async function step(to, dur, { base = 0, up = true, final = false } = {}) {
  const p0 = camera.position.clone(), q0 = camera.quaternion.clone();
  const a0 = Math.max(p0.y - base, 1), a1 = Math.max(to.pos.y - base, 1);
  whoosh(dur * 0.95, up, final ? 0.26 : 0.32);
  await tween(dur, (t) => {
    const e = ease4(t);
    camera.position.x = lerp(p0.x, to.pos.x, e);
    camera.position.z = lerp(p0.z, to.pos.z, e);
    camera.position.y = base + a0 * Math.pow(a1 / a0, e);
    camera.quaternion.slerpQuaternions(q0, to.q, final ? ease3(t) : Math.min(1, e * 1.4));
    fx.uniforms.uBlur.value = 0.3 * Math.pow(Math.sin(Math.PI * t), 1.5);
  });
  fx.uniforms.uBlur.value = 0;
  thump(final ? 0.85 : 0.6);
  flash(final ? 0.2 : 0.09);
}
async function pan(x, z, alt, dur) {
  const p0 = camera.position.clone(), q0 = camera.quaternion.clone();
  whoosh(dur, true, 0.12);
  await tween(dur, (t) => {
    const e = ease3(t);
    camera.position.set(lerp(p0.x, x, e), lerp(p0.y, alt, e) * (1 + 0.12 * Math.sin(Math.PI * t)), lerp(p0.z, z, e));
    camera.quaternion.slerpQuaternions(q0, Q_DOWN, Math.min(1, t * 3));
  });
}
function flash(a) {
  const f = $('flash');
  f.style.transition = 'none'; f.style.opacity = a;
  requestAnimationFrame(() => { f.style.transition = 'opacity .45s ease-out'; f.style.opacity = 0; });
}
async function holdDrift(s, alt) {
  // asılı kalırken çok hafif kayma (GTA'daki "nefes")
  const p0 = camera.position.clone();
  await tween(s, (t) => { camera.position.y = p0.y + alt * 0.012 * t; });
}

// ------------------------------------------------------------------ durum + akış
let mode = 'map', cur = -1, busy = false;
function turkeyView() {
  const vfov = THREE.MathUtils.degToRad(camera.fov), hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
  // Türkiye'yi sığdır ama ulusal dokunun dışına taşma
  const fit = Math.max(1700e3 / (2 * Math.tan(hfov / 2)), 760e3 / (2 * Math.tan(vfov / 2)));
  const cap = Math.min((NB[2] - NB[0]) * 0.97 / (2 * Math.tan(hfov / 2)), (NB[3] - NB[1]) * 0.97 / (2 * Math.tan(vfov / 2)));
  // dikey ekranda Türkiye'nin eni sığmaz: statların çoğunun olduğu batıyı ortala, doğu sürükleyerek
  return { x: camera.aspect < 0.8 ? -440e3 : 20e3, z: (NB[1] + NB[3]) / 2 + 15e3, alt: Math.min(fit, cap) };
}
function setBusy(b) { busy = b; document.body.classList.toggle('busy', b); }
function fxTo(v, dur) { const a = fx.uniforms.uSwitch.value; return tween(dur, (t) => { fx.uniforms.uSwitch.value = lerp(a, v, ease3(t)); }); }

async function goTo(i) {
  if (seatView && i === cur && mode === 'stadium') { exitSeat(); return; }
  if (busy || i === cur && mode === 'stadium') return;
  if (seatView) exitSeat(true);
  clearSel(); blockHome = null; seatBox.hidden = true;
  audio(); crowdStop(); sesBtn.hidden = true;
  setBusy(true);
  const B = S[i];
  const assets = ensureAssets(B);
  hideCard(); hidePlan(); setHint(null);
  controls.enabled = false; controls.autoRotate = false;
  fxTo(1, 0.35);
  const h1 = 280;
  let top;
  if (mode === 'stadium' && cur >= 0) {
    const A = S[cur];
    const dist = Math.hypot(B.x - A.x, B.z - A.z);
    top = clamp(dist * 1.15, 7000, 1.2e6);
    const h2 = Math.sqrt(h1 * top);
    await step(above(A.x, A.z, A.H, h1), 0.55, { base: A.H }); await holdDrift(0.28, h1);
    await step(above(A.x, A.z, A.H, h2), 0.55, { base: A.H }); await holdDrift(0.28, h2);
    await step(above(A.x, A.z, A.H, top), 0.6, { base: A.H }); await holdDrift(0.22, top);
  } else top = camera.position.y;
  mode = 'transit';
  const d = Math.hypot(B.x - camera.position.x, B.z - camera.position.z);
  await pan(B.x, B.z, top, clamp(0.7 + d / 450e3, 0.9, 2.6));
  // akış: hedefin yamaları/modeli gelmediyse tepede bekle (GTA'daki gibi)
  let shown = false; const tm = setTimeout(() => { shown = true; $('stream').hidden = false; }, 200);
  await assets; clearTimeout(tm); if (shown) $('stream').hidden = true;
  await activate(B);
  cur = i; markList();
  const h2 = Math.sqrt(h1 * top);
  await step(above(B.x, B.z, B.H, h2), 0.6, { base: B.H, up: false }); await holdDrift(0.26, h2);
  await step(above(B.x, B.z, B.H, h1), 0.55, { base: B.H, up: false }); await holdDrift(0.26, h1);
  const pose = stadiumPose(B);
  fxTo(0, 0.55);
  await step(pose, 0.8, { base: B.H, up: false, final: true });
  controls.target.copy(pose.tgt);
  controls.update();
  controls.enabled = true;
  mode = 'stadium';
  showCard(B); showPlan(); crowdPlay(B);
  setBusy(false);
  idleT = performance.now();
}

async function openMap() {
  if (busy || mode === 'map') return;
  if (seatView) exitSeat(true);
  clearSel(); blockHome = null; seatBox.hidden = true;
  audio(); crowdStop(); sesBtn.hidden = true;
  setBusy(true); hideCard(); hidePlan();
  controls.enabled = false; controls.autoRotate = false;
  fxTo(1, 0.35);
  const A = S[cur], tv = turkeyView();
  await step(above(A.x, A.z, A.H, 280), 0.55, { base: A.H }); await holdDrift(0.28, 280);
  await step(above(A.x, A.z, A.H, 18000), 0.55, { base: A.H }); await holdDrift(0.28, 18000);
  await step(above(A.x, A.z, A.H, tv.alt), 0.6, { base: A.H });
  mode = 'map';
  await pan(tv.x, tv.z, tv.alt, 1.0);
  fxTo(0.35, 0.5);
  setHint(HINT.map);
  setBusy(false);
}

// ------------------------------------------------------------------ harita modu: kaydır / yakınlaş
function keepInMap() {           // görüş alanı ulusal dokunun içinde kalsın
  const vfov = THREE.MathUtils.degToRad(camera.fov), hh = camera.position.y * Math.tan(vfov / 2), hw = hh * camera.aspect;
  const cx = (NB[0] + NB[2]) / 2, cz = (NB[1] + NB[3]) / 2;
  const ex = Math.max(0, (NB[2] - NB[0]) / 2 - hw), ez = Math.max(0, (NB[3] - NB[1]) / 2 - hh);
  camera.position.x = clamp(camera.position.x, cx - ex, cx + ex); camera.position.z = clamp(camera.position.z, cz - ez, cz + ez);
}
{
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => { if (mode === 'map' && !busy) { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); } });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const k = 2 * camera.position.y * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / window.innerHeight;
    camera.position.x -= (e.clientX - drag.x) * k; camera.position.z -= (e.clientY - drag.y) * k;
    drag = { x: e.clientX, y: e.clientY }; keepInMap();
  });
  const end = () => { drag = null; };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('wheel', (e) => {
    if (mode !== 'map' || busy) return;
    e.preventDefault();
    camera.position.y = clamp(camera.position.y * Math.exp(e.deltaY * 0.0015), 25e3, turkeyView().alt); keepInMap();
  }, { passive: false });
}

// ------------------------------------------------------------------ arayüz
const list = $('list'), pinsEl = $('pins');
for (const s of S) {
  const b = document.createElement('button');
  const logo = `data/logo/${s.id}.png?v=${V}`;
  b.innerHTML = `<img class="lg" src="${logo}" alt="">${s.takim}`;
  b.style.setProperty('--c1', s.renk[0]); b.style.setProperty('--c2', s.renk[1]);
  b.onclick = () => goTo(s.i);
  list.appendChild(b); s.btn = b;
  const p = document.createElement('div');
  p.className = 'pin';
  p.innerHTML = `<div class="lb">${s.takim}<em>${s.sehir}</em></div><div class="st"></div><img class="bl" src="${logo}" alt="${s.takim}">`;
  p.style.setProperty('--c1', s.renk[0]); p.style.setProperty('--c2', s.renk[1]);
  p.title = `${s.takim} · ${s.stat}`;
  p.onclick = () => goTo(s.i);
  pinsEl.appendChild(p); s.pin = p;
}
function markList() {
  for (const s of S) { s.btn.classList.toggle('on', s.i === cur); s.pin.classList.toggle('here', s.i === cur); }
  S[cur]?.btn.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
}
const card = $('card');
function showCard(s) {
  $('cd-logo').src = `data/logo/${s.id}.png?v=${V}`; $('cd-logo').alt = s.takim;
  $('cd-city').textContent = s.sehir;
  $('cd-team').textContent = s.takim;
  $('cd-stat').textContent = s.stat;
  $('cd-cap').textContent = s.kapasite ? `${s.kapasite.toLocaleString('tr-TR')} kişilik` : '';
  card.hidden = false; card.classList.remove('out');
}
function hideCard() { card.classList.add('out'); }
// ------------------------------------------------------------------ tribün sesi (gerçek kayıtlar, CC BY; kaynak kartta)
let SES = null, sesOn = localStorage.getItem('ses') !== '0', crowd = null;
const sesBtn = $('ses-btn');
function sesUI() { sesBtn.classList.toggle('off', !sesOn); sesBtn.querySelector('span').textContent = sesOn ? 'Ses' : 'Sessiz'; }
sesUI();
async function crowdPlay(s) {
  crowdStop();
  if (!SES) SES = await fetch(`data/ses/kaynaklar.json?v=${V}`).then((r) => r.json()).catch(() => ({}));
  const src = SES[s.id], a = $('cd-ses');
  sesBtn.hidden = !src; a.hidden = !src;
  if (!src || mode !== 'stadium' || S[cur] !== s) return;
  a.href = src.url; a.textContent = `${src.genel ? 'Genel tribün sesi' : 'Tribün sesi'}: ${src.kanal} · YouTube (${src.lisans})`;
  const ac = audio(), el = new Audio(`data/ses/${s.id}.m4a?v=${V}`);
  el.loop = true; el.crossOrigin = 'anonymous'; el.preload = 'auto';
  const g = ac.createGain(); g.gain.value = 0.0001;
  ac.createMediaElementSource(el).connect(g).connect(ac.destination);   // iOS ses düzeyini yalnız WebAudio'dan kabul ediyor
  crowd = { el, g, s };
  el.play().catch(() => {});
  crowdLevel();
}
function crowdLevel(t = 1.2) {
  if (!crowd || !AC) return;
  const v = !sesOn ? 0.0001 : seatView ? 1 : 0.5, now = AC.currentTime;
  crowd.g.gain.cancelScheduledValues(now); crowd.g.gain.setValueAtTime(Math.max(crowd.g.gain.value, 0.0001), now);
  crowd.g.gain.exponentialRampToValueAtTime(v, now + t);
}
function crowdStop() {
  if (!crowd) return;
  const c = crowd; crowd = null;
  const now = AC.currentTime; c.g.gain.cancelScheduledValues(now); c.g.gain.setValueAtTime(Math.max(c.g.gain.value, 0.0001), now); c.g.gain.exponentialRampToValueAtTime(0.0001, now + 0.8);
  setTimeout(() => { c.el.pause(); c.el.src = ''; c.g.disconnect(); }, 900);
}
sesBtn.onclick = () => { sesOn = !sesOn; localStorage.setItem('ses', sesOn ? '1' : '0'); sesUI(); crowdLevel(0.4); };
function setHint(t) { const h = $('hint'); if (t) { h.textContent = t; h.classList.remove('out'); } else h.classList.add('out'); }
$('map-btn').onclick = () => openMap();
$('prev').onclick = () => goTo(((cur < 0 ? 0 : cur) - 1 + S.length) % S.length);
$('next').onclick = () => goTo(((cur < 0 ? -1 : cur) + 1) % S.length);
window.addEventListener('keydown', (e) => {
  if (mode === 'intro') return;
  if (e.key === 'm' || e.key === 'M') openMap();
  else if (e.key === 'ArrowRight') $('next').click();
  else if (e.key === 'ArrowLeft') $('prev').click();
  else if (e.key === 'Escape' && planOpen()) closePlan();
  else if (e.key === 'Escape' && seatView) exitSeat();
  else if (e.key === 'Escape' && selBlock && mode === 'stadium') clearBlock();
  else if ((e.key === 'p' || e.key === 'P') && mode === 'stadium') $('plan-btn').click();
  else if ((e.key === 's' || e.key === 'S') && !sesBtn.hidden) sesBtn.click();
  else if (e.key === 'Escape' && mode === 'map' && cur >= 0) goTo(cur === -1 ? 0 : cur, true);
});
canvas.addEventListener('pointerdown', () => { idleT = performance.now(); controls.autoRotate = false; });

// iğneleri ekrana yansıt; üst üste binen etiketleri küçült
const pv = new THREE.Vector3();
function updatePins() {
  const alt = camera.position.y;
  const show = mode === 'map' || (mode === 'transit' && alt > 4000);
  pinsEl.classList.toggle('off', !show);
  if (!show) return;
  const W = window.innerWidth, H = window.innerHeight, placed = [], vis = [];
  const order = [...S].sort((a, b) => (b.i === cur) - (a.i === cur) || (b.kapasite || 0) - (a.kapasite || 0));
  for (const s of order) {
    pv.set(s.x, s.H + 40, s.z).project(camera);
    const x = (pv.x * 0.5 + 0.5) * W, y = (-pv.y * 0.5 + 0.5) * H;
    const v = pv.z < 1 && x > -50 && x < W + 50 && y > -50 && y < H + 50;
    const disp = v ? '' : 'none'; if (s._d !== disp) s.pin.style.display = s._d = disp;
    if (!v) continue;
    const xr = Math.round(x), yr = Math.round(y);
    if (s._x !== xr || s._y !== yr) { s.pin.style.left = xr + 'px'; s.pin.style.top = yr + 'px'; s._x = xr; s._y = yr; }
    vis.push([s, x, y]); placed.push([x - 15, y - 30, x + 15, y]);      // logolar da engel
  }
  // etiket: üstte → altta → sağda → solda; hiçbiri sığmazsa yalnız logo
  const hits = (r) => placed.some((q) => !(r[2] < q[0] || r[0] > q[2] || r[3] < q[1] || r[1] > q[3]));
  for (const [s, x, y] of vis) {
    const w = 18 + (s.takim.length + s.sehir.length) * 6.6;
    const opts = [['', [x - w / 2, y - 66, x + w / 2, y - 42]], ['below', [x - w / 2, y + 4, x + w / 2, y + 28]],
      ['right', [x + 19, y - 27, x + 19 + w, y - 3]], ['left', [x - 19 - w, y - 27, x - 19, y - 3]]];
    const o = opts.find(([, r]) => !hits(r));
    const cls = o ? o[0] : 'compact';
    if (s._c !== cls) { s.pin.classList.remove('below', 'right', 'left', 'compact'); if (cls) s.pin.classList.add(cls); s._c = cls; }
    if (o) placed.push(o[1]);
  }
}

// ------------------------------------------------------------------ gece / gündüz
const C = (h) => new THREE.Color(h);
const DN = {
  fog: [C('#c9d6e2'), C('#6f86a3'), C('#0e1322'), C('#04060c')],
  zen: [C('#4f86c6'), C('#02030a')], hor: [C('#dbe6ef'), C('#1f1b36')],
  sun: [C('#fff4e2'), C('#9fb4ff')],
};
let nightV = 1;
function applyNight(hi) {
  const v = nightV;
  FOG.col.value.copy(DN.fog[0]).lerp(DN.fog[1], hi).lerp(DN.fog[2].clone().lerp(DN.fog[3], hi), v);
  skyMat.uniforms.uZen.value.copy(DN.zen[0]).lerp(DN.zen[1], v);
  skyMat.uniforms.uHor.value.copy(DN.hor[0]).lerp(DN.hor[1], v);
  sun.intensity = lerp(2.6, 0.32, v); sun.color.copy(DN.sun[0]).lerp(DN.sun[1], v);
  hemi.intensity = lerp(0.55, 0.08, v);
  scene.environmentIntensity = lerp(0.75, 0.1, v);
  bloom.enabled = v > 0.01; bloom.strength = 0.6 * v;
  // yere yaklaştıkça uydu ışık lekesini kıs (sokak lambaları ve pencereler devralır)
  CITYK.value = lerp(0.03, 1, smooth(1200, 45000, camera.position.y - (active ? active.s.H : 0)));
  for (const l of flood.children) if (l.isSpotLight) l.intensity = 260 * v * (mode === 'stadium' || mode === 'transit' ? 1 : 0);
}
setNight(nightV);

// ------------------------------------------------------------------ koltuk seçimi
// Statın üstüne tıkla: önce blok seçilir (kamera bloğa yaklaşır), sonra o bloktan koltuk. Koltuk görünümündeyken
// başka bir koltuğa tıklamak oraya geçirir. Aynı seçim "Oturma planı" penceresinden de yapılabilir (P).
let seatView = null;                     // { s, id, prev: {pos, tgt, fov} }
const seatBox = $('seat'), planEl = $('plan'), plBody = $('pl-body');
const SVGNS = 'http://www.w3.org/2000/svg';
const seatCache = new WeakMap();
function seatData(det) {                 // dünya konumları + sahaya bakış (kamera için)
  if (seatCache.has(det)) return seatCache.get(det);
  const im = det.userData.seats; if (!im) return null;
  im.updateWorldMatrix(true, false);
  const N = im.count, P = new Float32Array(N * 3), F = new Float32Array(N * 2), m = new THREE.Matrix4(), v = new THREE.Vector3(), f = new THREE.Vector3();
  for (let i = 0; i < N; i++) {
    im.getMatrixAt(i, m); m.premultiply(im.matrixWorld);
    v.setFromMatrixPosition(m); P.set([v.x, v.y, v.z], i * 3);
    const c = det.position; f.set(c.x - v.x, 0, c.z - v.z).normalize(); F.set([f.x, f.z], i * 2);
  }
  const d = { P, F }; seatCache.set(det, d); return d;
}
function blockOf(meta, id) { return meta.blocks.find((b) => id >= b.first && id < b.first + b.count); }
function seatInfo(det, id) {
  const meta = det.userData.meta, b = blockOf(meta, id);
  if (!b) return { title: `Koltuk ${id + 1}`, sub: '' };
  const r = b.rows.find((r) => id >= r[1] && id < r[1] + r[2]);
  return { title: `Blok ${b.name}${r ? ` · Sıra ${r[0]} · No ${id - r[1] + 1}` : ''}`, sub: standName(b) };
}
const standName = (b) => { const s = [b.stand, b.tier && b.tier !== 'Tek' ? b.tier : ''].filter(Boolean).join(' '); return s ? s + ' tribünü' : ''; };
// --- 3B boyama: koltuk rengi paletten geri yüklenir
const C_HOV = new THREE.Color('#ffffff'), C_SEL = new THREE.Color('#7fe0a8'), C_SEAT = new THREE.Color('#b6ffd2'), tmpC = new THREE.Color();
function baseCol(det, id) { const m = det.userData.meta; return tmpC.set(m.palette[+m.colors[id]] || '#888'); }
function paintRange(b, fn) {
  const det = active?.det, im = det?.userData.seats; if (!im || !b) return;
  for (let id = b.first; id < b.first + b.count; id++) im.setColorAt(id, fn(det, id));
  im.instanceColor.needsUpdate = true; dirty = true;
}
const blockState = new Map();            // blok -> 'hov' | 'sel'
function repaintBlock(b) {
  const st = blockState.get(b);
  paintRange(b, (det, id) => { const c = baseCol(det, id); return st === 'sel' ? c.lerp(C_SEL, 0.55) : st === 'hov' ? c.lerp(C_HOV, 0.45) : c; });
}
let selBlock = null, hovBlock = null, selSeat = -1, hovSeat = -1;
function setBlockState(b, st) { if (!b) return; if (st) blockState.set(b, st); else blockState.delete(b); repaintBlock(b); }
function paintSeat(id, on) {
  const det = active?.det, im = det?.userData.seats; if (!im || id < 0) return;
  const b = blockOf(det.userData.meta, id), st = blockState.get(b);
  const c = baseCol(det, id); if (on) c.copy(C_SEAT); else if (st === 'sel') c.lerp(C_SEL, 0.55); else if (st === 'hov') c.lerp(C_HOV, 0.45);
  im.setColorAt(id, c); im.instanceColor.needsUpdate = true; dirty = true;
}
function markSeat(id) { const o = selSeat; selSeat = id; if (o >= 0) paintSeat(o, false); if (id >= 0) paintSeat(id, true); }
function clearSel() {
  if (hovBlock) { setBlockState(hovBlock, null); hovBlock = null; }
  if (selBlock) { setBlockState(selBlock, null); selBlock = null; }
  selSeat = -1; hovSeat = -1; seatTip.hidden = true;
}
// --- ışın: imlecin altındaki en öndeki koltuk
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
function pickSeat(e) {
  if (mode !== 'stadium' || busy || !active?.det) return -1;
  const sd = seatData(active.det); if (!sd) return -1;
  ndc.set(e.clientX / window.innerWidth * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const o = ray.ray.origin, d = ray.ray.direction, P = sd.P, N = P.length / 3, k = active.s.olcek;
  let best = -1, bt = Infinity;
  for (let i = 0; i < N; i++) {
    const x = P[i * 3] - o.x, y = P[i * 3 + 1] + 0.45 * k - o.y, z = P[i * 3 + 2] - o.z;
    const t = x * d.x + y * d.y + z * d.z; if (t <= 0.8 || t >= bt) continue;
    const tol = 0.32 * k + t * 0.004;                       // uzaktayken biraz daha toleranslı
    if (x * x + y * y + z * z - t * t < tol * tol) { bt = t; best = i; }
  }
  return best;
}
const seatTip = $('seat-tip');
function tip(e, html) { if (!html) { seatTip.hidden = true; return; } seatTip.innerHTML = html; seatTip.style.left = e.clientX + 'px'; seatTip.style.top = e.clientY + 'px'; seatTip.hidden = false; }
let moveRaf = 0, downAt = null;
canvas.addEventListener('pointerdown', (e) => { downAt = { x: e.clientX, y: e.clientY }; });
canvas.addEventListener('pointermove', (e) => {
  if (moveRaf || mode !== 'stadium') return;
  moveRaf = requestAnimationFrame(() => {
    moveRaf = 0;
    if (e.buttons || busy) { tip(e, null); return; }
    const id = pickSeat(e), det = active?.det;
    const b = id >= 0 ? blockOf(det.userData.meta, id) : null;
    canvas.style.cursor = id >= 0 ? 'pointer' : '';
    // blok seçili değilse ya da başka bloğun üstündeysek: blok vurgusu
    const showSeat = b && (b === selBlock || seatView);
    const nh = showSeat ? null : b;
    if (nh !== hovBlock) { if (hovBlock && hovBlock !== selBlock) setBlockState(hovBlock, null); hovBlock = nh; if (nh && nh !== selBlock) setBlockState(nh, 'hov'); }
    const ns = showSeat ? id : -1;
    if (ns !== hovSeat) { if (hovSeat >= 0 && hovSeat !== selSeat) paintSeat(hovSeat, false); hovSeat = ns; if (ns >= 0) paintSeat(ns, true); }
    if (!b) return tip(e, null);
    if (showSeat) { const inf = seatInfo(det, id); tip(e, `<b>${inf.title}</b><em>Tıkla · koltuktan bak</em>`); }
    else tip(e, `<b>Blok ${b.name}</b><span>${[standName(b), b.count.toLocaleString('tr-TR') + ' koltuk'].filter(Boolean).join(' · ')}</span><em>Tıkla · bloğu seç</em>`);
  });
});
canvas.addEventListener('pointerleave', () => { tip(null, null); if (hovSeat >= 0 && hovSeat !== selSeat) paintSeat(hovSeat, false); hovSeat = -1; if (hovBlock && hovBlock !== selBlock) setBlockState(hovBlock, null); hovBlock = null; });
canvas.addEventListener('click', (e) => {
  if (mode !== 'stadium' || busy || !downAt || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 5) return;
  const id = pickSeat(e); if (id < 0) return;
  const b = blockOf(active.det.userData.meta, id);
  tip(e, null);
  if (seatView || b === selBlock) selectSeat(id);
  else selectBlock(b);
});
// --- blok seçimi: kamera bloğun önüne, sahanın üstüne gelir
async function selectBlock(b, fly = true) {
  if (!b || busy) return;
  if (hovBlock === b) hovBlock = null;
  if (selBlock && selBlock !== b) setBlockState(selBlock, null);
  selBlock = b; setBlockState(b, 'sel');
  if (selSeat >= 0 && blockOf(active.det.userData.meta, selSeat) !== b) markSeat(-1);
  $('seat-t').textContent = `Blok ${b.name}`; $('seat-s').textContent = standName(b); $('seat-k').textContent = 'Seçili blok';
  card.classList.add('out'); seatBox.hidden = false;
  setHint(HINT.block);
  if (!fly) return;
  const s = active.s, sd = seatData(active.det), k = s.olcek;
  let cx = 0, cy = 0, cz = 0, n = 0;
  for (let id = b.first; id < b.first + b.count; id += 3) { cx += sd.P[id * 3]; cy += sd.P[id * 3 + 1]; cz += sd.P[id * 3 + 2]; n++; }
  const bc = new THREE.Vector3(cx / n, cy / n, cz / n);
  const dir = new THREE.Vector3(s.x - bc.x, 0, s.z - bc.z).normalize();
  // sahanın üstünden, bloğun hemen üst hizasından bak (çatı altına girmesin)
  const tgt = bc.clone(), pos = bc.clone().addScaledVector(dir, 58 * k); pos.y = Math.max(bc.y + 3 * k, s.H + 12 * k);
  if (!blockHome) blockHome = { pos: camera.position.clone(), tgt: controls.target.clone() };
  await flyTo(pos, tgt, 1.2);
}
let blockHome = null;
async function flyTo(pos, tgt, dur) {
  setBusy(true); controls.enabled = false; controls.autoRotate = false;
  const p0 = camera.position.clone(), t0 = controls.target.clone(), tt = new THREE.Vector3();
  await tween(dur, (t) => { const e = ease3(t); camera.position.lerpVectors(p0, pos, e); tt.lerpVectors(t0, tgt, e); camera.lookAt(tt); });
  controls.target.copy(tgt); controls.update(); controls.enabled = true; setBusy(false); idleT = performance.now();
}
async function clearBlock() {
  const home = blockHome; blockHome = null;
  clearSel(); seatBox.hidden = true; setHint(null); card.classList.remove('out');
  if (home) await flyTo(home.pos, home.tgt, 1.1);
}
function selectSeat(id) {
  if (busy) return;
  const b = blockOf(active.det.userData.meta, id);
  if (b !== selBlock) selectBlock(b, false);
  markSeat(id);
  enterSeat(id);
}
// --- oturma planı penceresi (P)
// --- plan geometrisi: koltuk konumlarından blok kabukları, saha yatay olacak şekilde
const planCache = new WeakMap();
function hull(pts) {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
function planGeo(det) {
  if (planCache.has(det)) return planCache.get(det);
  const sd = det.userData.sd, meta = det.userData.meta, N = sd.length / 4;
  // ana eksen (PCA): uzun kenar yatay
  let sxx = 0, szz = 0, sxz = 0;
  for (let i = 0; i < N; i++) { const x = sd[i * 4], z = sd[i * 4 + 2]; sxx += x * x; szz += z * z; sxz += x * z; }
  let a = 0.5 * Math.atan2(2 * sxz, sxx - szz);
  const ca = Math.cos(a), sa = Math.sin(a);
  const loc = (i) => [sd[i * 4] * ca + sd[i * 4 + 2] * sa, -sd[i * 4] * sa + sd[i * 4 + 2] * ca];
  const blocks = meta.blocks.map((b) => {
    const pts = []; const step = Math.max(1, Math.floor(b.count / 400));
    for (let i = b.first; i < b.first + b.count; i += step) pts.push(loc(i));
    for (const r of b.rows) { pts.push(loc(r[1])); pts.push(loc(r[1] + r[2] - 1)); }
    const h = hull(pts); let cx = 0, cy = 0; for (const p of h) { cx += p[0]; cy += p[1]; }
    return { b, h, c: [cx / h.length, cy / h.length] };
  });
  let mx = 0, my = 0; for (const k of blocks) for (const p of k.h) { mx = Math.max(mx, Math.abs(p[0])); my = Math.max(my, Math.abs(p[1])); }
  const g = { blocks, mx, my }; planCache.set(det, g); return g;
}
const palOf = (meta, key) => meta.palette[Math.max(0, (meta.paletteKeys || []).indexOf(key))] || '#888';
function el(tag, attrs, parent) { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent?.appendChild(e); return e; }
let planBlock = null;
function drawOverview() {
  planBlock = null;
  const det = active.det, meta = det.userData.meta, g = planGeo(det);
  $('pl-back').hidden = true; $('pl-title').textContent = 'Oturma planı'; $('pl-sub').textContent = `${active.s.stat} · bir blok seç`;
  plBody.innerHTML = '';
  const pad = 6, W = g.mx + pad, H = g.my + pad;
  const svg = el('svg', { viewBox: `${-W} ${-H} ${2 * W} ${2 * H}`, class: 'pl-map' }, plBody);
  const pl = meta.pitch || { length: 105, width: 68 };
  el('rect', { x: -pl.length / 2, y: -pl.width / 2, width: pl.length, height: pl.width, rx: 1.5, class: 'pl-pitch' }, svg);
  el('line', { x1: 0, y1: -pl.width / 2, x2: 0, y2: pl.width / 2, class: 'pl-pline' }, svg);
  el('circle', { cx: 0, cy: 0, r: 9.15, class: 'pl-pline' }, svg);
  const selB = selBlock || (selSeat >= 0 ? blockOf(meta, selSeat) : null);
  for (const k of g.blocks) {
    const poly = el('polygon', { points: k.h.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' '), class: 'pl-blk' + (k.b === selB ? ' sel' : '') }, svg);
    poly.style.setProperty('--f', palOf(meta, k.b.color));
    el('title', {}, poly).textContent = `Blok ${k.b.name} · ${standName(k.b)} · ${k.b.count} koltuk`;
    poly.onclick = () => { drawBlock(k.b); if (k.b !== selBlock) selectBlock(k.b); };
    if (k.h.length && g.blocks.length <= 100) {
      const tx = el('text', { x: k.c[0], y: k.c[1], class: 'pl-lbl' }, svg); tx.textContent = k.b.name;
    }
  }
}
function drawBlock(b) {
  planBlock = b;
  const det = active.det, meta = det.userData.meta, PAL = meta.palette;
  $('pl-back').hidden = false; $('pl-title').textContent = `Blok ${b.name}`;
  $('pl-sub').textContent = [standName(b), `${b.count.toLocaleString('tr-TR')} koltuk`].filter(Boolean).join(' · ');
  plBody.innerHTML = '';
  const rows = [...b.rows].sort((x, y) => y[0] - x[0]);          // arka sıralar üstte, saha altta
  const maxN = Math.max(...rows.map((r) => r[2])), cell = 7, lw = 22;
  const W = lw + maxN * cell + 4, H = rows.length * cell + 18;
  const wrap = document.createElement('div'); wrap.className = 'pl-grid'; plBody.appendChild(wrap);
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'pl-seats' }, wrap);
  svg.style.width = Math.min(Math.max(W, 316), W * 2.4) + 'px';      // küçük blok büyür, büyük blok yatay kayar
  rows.forEach((r, j) => {
    const y = j * cell + 2;
    const t = el('text', { x: lw - 5, y: y + cell * 0.72, class: 'pl-row' }, svg); t.textContent = r[0];
    const x0 = lw + (maxN - r[2]) * cell / 2;
    for (let k = 0; k < r[2]; k++) {
      const id = r[1] + k;
      const c = el('rect', { x: x0 + k * cell + 0.6, y: y + 0.6, width: cell - 1.2, height: cell - 1.2, rx: 1.4, class: 'pl-seat' + (id === selSeat ? ' sel' : '') }, svg);
      c.style.setProperty('--f', PAL[+meta.colors[id]] || '#888');
      c.dataset.id = id;
    }
  });
  const f = el('text', { x: lw + maxN * cell / 2, y: H - 4, class: 'pl-saha' }, svg); f.textContent = 'SAHA';
  svg.onclick = (e) => { const id = e.target.dataset?.id; if (id !== undefined) { closePlan(); selectSeat(+id); } };
  svg.onmousemove = (e) => {
    const id = e.target.dataset?.id; const tip = $('pl-tip');
    if (id === undefined) { tip.textContent = 'Koltuğa tıkla, oradan bak'; return; }
    const inf = seatInfo(det, +id); tip.textContent = inf.title;
  };
  const tip = document.createElement('div'); tip.id = 'pl-tip'; tip.textContent = 'Koltuğa tıkla, oradan bak'; plBody.appendChild(tip);
}
$('pl-back').onclick = () => drawOverview();
function openPlan() {
  if (mode !== 'stadium' || !active?.det?.userData.meta?.blocks?.length) return;
  planEl.hidden = false; requestAnimationFrame(() => planEl.classList.add('on'));
  selBlock ? drawBlock(selBlock) : drawOverview();
}
function closePlan() { planEl.classList.remove('on'); setTimeout(() => { if (!planEl.classList.contains('on')) planEl.hidden = true; }, 250); }
const planOpen = () => planEl.classList.contains('on');
$('plan-btn').onclick = () => planOpen() ? closePlan() : openPlan();
$('pl-x').onclick = closePlan;
planEl.addEventListener('click', (e) => { if (e.target === planEl) closePlan(); });
function showPlan() { $('plan-btn').hidden = !active?.det?.userData.meta?.blocks?.length; }
function hidePlan() { $('plan-btn').hidden = true; closePlan(); }
// koltuk görünümü: sürükleyerek etrafa bak, tekerlekle yakınlaş
let look = null;
async function enterSeat(id) {
  const s = active.s, det = active.det, sd = seatData(det);
  const k = s.olcek, px = sd.P[id * 3], py = sd.P[id * 3 + 1], pz = sd.P[id * 3 + 2], fx_ = sd.F[id * 2], fz = sd.F[id * 2 + 1];
  const eye = new THREE.Vector3(px - fx_ * 0.12 * k, py + 1.18 * k, pz - fz * 0.12 * k);
  const tgt = new THREE.Vector3(s.x, s.H + 2 * k, s.z);          // santra
  // göz hizası bir yüzeyin içinde/arkasında kalıyorsa (arka sıralarda çatı altı) biraz öne ve aşağı al
  { const rc = new THREE.Raycaster(), dir = new THREE.Vector3();
    for (let n = 0; n < 6; n++) {
      dir.subVectors(tgt, eye).normalize(); rc.set(eye, dir); rc.far = 8 * k;
      if (!rc.intersectObject(det.userData.core, true).length) break;
      eye.addScaledVector(dir, 0.7 * k); eye.y -= 0.2 * k;
    } }
  const was = !!seatView;
  if (!was) seatView = { s, id, prev: { pos: camera.position.clone(), tgt: controls.target.clone(), fov: camera.fov } };
  else seatView.id = id;
  crowdLevel(1.6);
  controls.enabled = false; controls.autoRotate = false;
  const inf = seatInfo(det, id);
  $('seat-t').textContent = inf.title; $('seat-s').textContent = inf.sub; $('seat-k').textContent = 'Koltuktan görünüm';
  card.classList.add('out'); seatBox.hidden = false; setHint(HINT.seat);
  setBusy(true);
  const p0 = camera.position.clone(), q0 = camera.quaternion.clone(), f0 = camera.fov, f1 = was ? f0 : camera.fov;
  const m = new THREE.Matrix4().lookAt(eye, tgt, new THREE.Vector3(0, 1, 0)), q1 = new THREE.Quaternion().setFromRotationMatrix(m);
  const mid = p0.clone().lerp(eye, 0.5); mid.y = Math.max(p0.y, eye.y) + (was ? 12 : 30) * k;
  await tween(was ? 1.0 : 1.4, (t) => {
    const e = ease3(t), a = p0.clone().lerp(mid, e), b = mid.clone().lerp(eye, e);
    camera.position.copy(a.lerp(b, e)); camera.quaternion.slerpQuaternions(q0, q1, e);
    camera.fov = lerp(f0, f1, e); camera.updateProjectionMatrix();
  });
  const dir = tgt.clone().sub(eye).normalize();
  look = { yaw: Math.atan2(-dir.x, -dir.z), pitch: Math.asin(dir.y) };
  setBusy(false);
}
function applyLook() { camera.quaternion.setFromEuler(new THREE.Euler(look.pitch, look.yaw, 0, 'YXZ')); }
async function exitSeat(instant) {
  if (!seatView) return;
  const { prev } = seatView; seatView = null; look = null;
  crowdLevel(1);
  if (instant) { camera.fov = prev.fov; camera.updateProjectionMatrix(); return; }
  if (selBlock) selectBlock(selBlock, false); else { seatBox.hidden = true; setHint(null); }
  setBusy(true);
  const p0 = camera.position.clone(), f0 = camera.fov;
  await tween(1.1, (t) => {
    const e = ease3(t);
    camera.position.lerpVectors(p0, prev.pos, e); camera.fov = lerp(f0, prev.fov, e); camera.updateProjectionMatrix();
    camera.lookAt(prev.tgt);
  });
  controls.target.copy(prev.tgt); controls.update(); controls.enabled = true;
  if (!selBlock) card.classList.remove('out'); setBusy(false); idleT = performance.now();
}
$('seat-x').onclick = () => seatView ? exitSeat() : clearBlock();
{
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => { if (seatView && look && !busy) { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); } });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || !look) return;
    const k = THREE.MathUtils.degToRad(camera.fov) / window.innerHeight;
    look.yaw += (e.clientX - drag.x) * k; look.pitch = clamp(look.pitch + (e.clientY - drag.y) * k, -1.2, 1.2);
    drag = { x: e.clientX, y: e.clientY }; applyLook();
  });
  const end = () => { drag = null; };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('wheel', (e) => {
    if (!seatView || busy) return;
    e.preventDefault();
    camera.fov = clamp(camera.fov * Math.exp(e.deltaY * 0.001), 12, 75); camera.updateProjectionMatrix();
  }, { passive: false });
}

// ------------------------------------------------------------------ döngü
let idleT = performance.now();
// çizim yalnız bir şey değişince: kamera, ara animasyon, imleç/klavye ya da yeni yüklenen içerik
const lastCam = new Float32Array(16); let lastFov = 0, lastNear = 0, lastDraw = 0, dirty = true;
const camEq = (a, b) => { for (let i = 0; i < 16; i++) if (Math.abs(a[i] - b[i]) > 1e-4 * (1 + Math.abs(a[i]))) return false; return true; };
const markDirty = () => { dirty = true; };
for (const ev of ['pointermove', 'pointerdown', 'pointerup', 'wheel', 'keydown', 'resize']) window.addEventListener(ev, markDirty, { passive: true });
// uyarlanır çözünürlük: hareket sırasında kare süresine bakıp piksel yoğunluğunu ayarla
let adT = 0, adN = 0, adLast = 0;
function adapt(now, active) {
  if (!active) { adLast = 0; return; }
  if (adLast) { adT += now - adLast; adN++; }
  adLast = now;
  if (adN < 45) return;
  const ms = adT / adN; adT = adN = 0;
  const nd = ms > 26 ? Math.max(0.75, dpr - 0.25) : ms < 17.5 ? Math.min(DPR_MAX, dpr + 0.125) : dpr;
  if (nd !== dpr) { dpr = nd; renderer.setPixelRatio(dpr); resize(); }
}
const clock = new THREE.Clock();
function frame(now) {
  if (mode === 'intro') { const p = introPose(now); camera.position.copy(p.pos); camera.quaternion.copy(p.q); }
  for (const tw of [...tweens]) {
    const t = Math.min(1, (now - tw.t0) / tw.dur);
    tw.fn(t);
    if (t >= 1) { tweens.delete(tw); tw.res(); }
  }
  if (mode === 'stadium' && controls.enabled && !seatView) {
    if (!controls.autoRotate && now - idleT > 9000) controls.autoRotate = true;
    controls.update();
  }
  const alt = Math.max(camera.position.y - (active ? active.s.H : 0), 1);
  // pus ve gökyüzü irtifaya göre: yerde ufuk puslu, uzayda berrak
  FOG.den.value = 1 / Math.max(camera.position.y * 7, 9000);
  const hi = smooth(20e3, 400e3, camera.position.y);
  skyMat.uniforms.uHigh.value = hi;
  applyNight(hi);
  borderMat.opacity = 0.42 * smooth(60e3, 220e3, camera.position.y);
  sky.position.copy(camera.position); sky.scale.setScalar(Math.max(1, camera.near * 4));
  // yakın düzlem: yükseldikçe derinlik hassasiyeti için büyüt
  const nearP = clamp(alt * 0.002, 0.5, 2000);
  if (Math.abs(camera.near - nearP) / camera.near > 0.2) { camera.near = nearP; camera.updateProjectionMatrix(); }
  camera.updateMatrixWorld();
  const moved = !camEq(camera.matrixWorld.elements, lastCam) || camera.fov !== lastFov || camera.near !== lastNear;
  if (moved || dirty || tweens.size || now - lastDraw > 500) {
    lastCam.set(camera.matrixWorld.elements); lastFov = camera.fov; lastNear = camera.near; dirty = false;
    fx.uniforms.uTime.value = clock.getElapsedTime();
    updatePins();
    composer.render();
    adapt(now, moved || tweens.size > 0);
    lastDraw = now;
  }
  requestAnimationFrame(frame);
}

// başlangıç: sinematik açılış — gece Türkiye'nin üstünde yavaş bir süzülüş, sonra "Keşfet" ile haritaya
const INTRO = { t0: performance.now() };
function introPose(now) {
  // dik açılı (≈55°) süzülüş: haritanın uzak kenarı hiç kadraja girmez
  const tv = turkeyView(), u = ((now - INTRO.t0) / 1000) / 70;
  const ang = Math.sin(u * Math.PI * 2) * 0.42;                           // güneyden iki yana salınım
  const h = 430e3, off = h / Math.tan(THREE.MathUtils.degToRad(56));
  const tgt = new THREE.Vector3(tv.x + Math.sin(u * Math.PI * 2 + 1) * 90e3, 0, tv.z + 20e3);
  const pos = new THREE.Vector3(tgt.x + Math.sin(ang) * off, h, tgt.z + Math.cos(ang) * off);
  return { pos, q: lookQ(pos, tgt) };
}
mode = 'intro';
{
  const p = introPose(performance.now());
  camera.position.copy(p.pos); camera.quaternion.copy(p.q);
  fx.uniforms.uSwitch.value = 0.2;
}
{
  const box = $('in-logos');
  S.forEach((s, i) => { const im = new Image(); im.src = `data/logo/${s.id}.png?v=${V}`; im.alt = s.takim; im.style.transitionDelay = `${0.4 + i * 0.06}s`; box.appendChild(im); });
}
async function startMap() {
  if (mode !== 'intro') return;
  mode = 'transit'; audio();
  const intro = $('intro'); intro.classList.add('leave');
  const p0 = camera.position.clone(), q0 = camera.quaternion.clone(), tv = turkeyView();
  const p1 = new THREE.Vector3(tv.x, tv.alt, tv.z);
  await tween(2.6, (t) => {
    const e = ease3(t);
    camera.position.lerpVectors(p0, p1, e); camera.position.y = lerp(p0.y, p1.y, e) + Math.sin(e * Math.PI) * 120e3;
    camera.quaternion.slerpQuaternions(q0, Q_DOWN, ease3(Math.min(1, t * 1.15)));
    fx.uniforms.uSwitch.value = lerp(0.2, 0.35, e);
  });
  mode = 'map';
  document.body.classList.remove('intro');
  setTimeout(() => loadPatch(S.find((s) => s.detay === 'konya')), 1500);   // ilk statı arka planda ısıt
  setHint(HINT.map);
  setTimeout(() => { intro.hidden = true; }, 1000);
}
$('in-go').onclick = startMap;
window.addEventListener('keydown', (e) => { if (mode === 'intro' && (e.key === 'Enter' || e.key === ' ')) startMap(); });
requestAnimationFrame(frame);
$('intro').classList.add('ready');

if (DEBUG) window.__dbg = { THREE, scene, camera, renderer, get dpr() { return dpr; }, S, goTo, openMap, objs, get active() { return active; }, controls, fx, selectSeat: (id) => selectSeat(id), selectBlock: (b) => selectBlock(b), ensureAssets: (s) => ensureAssets(s), get tw() { return tweens.size; }, get busy() { return busy; }, get seatView() { return !!seatView; }, get mode() { return mode; } };
