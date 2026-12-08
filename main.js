import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

/* ============================================================
   THE LAST GOLDEN HOUR — a living impressionist savanna
   Procedural geometry + custom painterly GLSL throughout.
   25-second seamless ambient loop (all motion is periodic).
   ============================================================ */

const LOOP = 25;
const TAU = Math.PI * 2;

/* ---------------- deterministic JS noise (placement / terrain) ---------------- */
function hash2(ix, iz) {
  let n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}
function vnoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}
function fbm2(x, z, oct = 4) {
  let v = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) { v += amp * vnoise(x * f, z * f); norm += amp; amp *= 0.5; f *= 2.03; }
  return v / norm;
}
// seeded rng for placement (deterministic, independent of render time)
let seed = 1234567;
function rnd() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }
function rr(a, b) { return a + rnd() * (b - a); }

/* ---------------- landscape layout curves ---------------- */
function pathX(z) { return Math.sin(z * 0.045) * 1.6 + Math.sin(z * 0.013) * 2.0; }
function riverX(z) { return -6 + (-z) * 0.18 + Math.sin(z * 0.06) * 2.5; }

function terrainH(x, z) {
  const distC = Math.hypot(x, z + 4);
  const amp = 0.25 + 0.75 * THREE.MathUtils.smoothstep(distC, 4, 30);
  let h = (fbm2(x * 0.02 + 7, z * 0.02 + 3) - 0.5) * 2.5 * amp
        + (fbm2(x * 0.09, z * 0.09) - 0.5) * 0.4 * amp;
  // flatten along the child's path
  const dp = Math.abs(x - pathX(z));
  const pf = THREE.MathUtils.smoothstep(dp, 0.6, 3.2);
  h = h * (0.25 + 0.75 * pf);
  // dry riverbed depression winding to the horizon
  const dr = Math.abs(x - riverX(z));
  const riverFade = THREE.MathUtils.smoothstep(z, 6, -6);
  h -= 0.55 * Math.exp(-(dr * dr) / 9) * riverFade;
  // gentle rise far away
  h += THREE.MathUtils.smoothstep(-z, 60, 150) * (fbm2(x * 0.01 + 40, z * 0.01) * 7);
  return h;
}

/* ---------------- renderer / scene / camera ---------------- */
const app = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.94;
renderer.outputColorSpace = THREE.SRGBColorSpace;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const HAZE = new THREE.Color(0xdfa678);
scene.fog = new THREE.Fog(HAZE.getHex(), 30, 190); // only affects basic mats (birds)

const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.1, 900);
const CAM_START = new THREE.Vector3(3.6, 3.0, 8.6);
const CAM_HOME = new THREE.Vector3(2.35, 1.85, 5.4);
const TARGET = new THREE.Vector3(-0.5, 1.25, -4.2);
camera.position.copy(CAM_START);
camera.lookAt(TARGET);

/* sun: low, ahead-left — child is rim-lit, shadows fall toward camera */
const SUN_DIR = new THREE.Vector3(-0.36, 0.15, -1).normalize();

const U = {
  uTime: { value: 0 },
  uSunDir: { value: SUN_DIR },
  uSunColor: { value: new THREE.Color(0xffc98f).multiplyScalar(1.15) },
  uHaze: { value: HAZE.clone() },
  uAmbientSky: { value: new THREE.Color(0x7e84ab).multiplyScalar(0.8) },
  uAmbientGnd: { value: new THREE.Color(0x8a5f38).multiplyScalar(0.62) },
};

/* ---------------- shared painterly GLSL ---------------- */
const PAINTER = /* glsl */`
  float phash(vec2 p){
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float pnoise(vec2 p){
    vec2 i=floor(p), f=fract(p);
    vec2 u=f*f*(3.0-2.0*f);
    return mix(mix(phash(i),phash(i+vec2(1,0)),u.x),
               mix(phash(i+vec2(0,1)),phash(i+vec2(1,1)),u.x),u.y);
  }
  float fbm(vec2 p){
    float v=0.0, a=0.5;
    for(int i=0;i<5;i++){ v+=a*pnoise(p); p = mat2(0.8,0.6,-0.6,0.8)*p*2.02; a*=0.5; }
    return v;
  }
  float fbm3(vec2 p){
    float v=0.0, a=0.5;
    for(int i=0;i<3;i++){ v+=a*pnoise(p); p = mat2(0.8,0.6,-0.6,0.8)*p*2.11; a*=0.5; }
    return v;
  }
  vec2 rot2(vec2 p, float a){ float c=cos(a), s=sin(a); return mat2(c,-s,s,c)*p; }
  /* directional oil-brushstroke height: elongated strokes along a rotated axis */
  float brushStroke(vec2 p, float scale, float seed){
    vec2 q = rot2(p, seed*1.7) * vec2(scale*0.45, scale*2.6);
    float n1 = fbm3(q + seed*13.7);
    float n2 = fbm3(q*2.9 - seed*7.3);
    float s = n1*0.68 + n2*0.32;
    float band = smoothstep(0.30, 0.72, s);
    return clamp(band*0.85 + (n2-0.5)*0.4, 0.0, 1.0);
  }
  /* palette-knife cells: flattened irregular dabs */
  float knifeCells(vec2 p, float scale, float seed){
    vec2 q = rot2(p, seed*2.3) * vec2(scale*0.7, scale*1.9);
    vec2 i = floor(q), f = fract(q);
    float d = 8.0;
    for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){
      vec2 g = vec2(float(x),float(y));
      vec2 o = vec2(phash(i+g+seed), phash(i+g-seed*1.3));
      vec2 r = g + o - f;
      d = min(d, dot(r,r));
    }
    return 1.0 - smoothstep(0.15, 0.85, sqrt(d));
  }
  vec3 aerial(vec3 col, vec3 wp, float density){
    float d = length(cameraPosition - wp);
    float f = 1.0 - exp(-d*density);
    vec3 hz = mix(uHaze, vec3(0.52,0.46,0.52), smoothstep(45.0, 170.0, d)*0.55);
    return mix(col, hz, clamp(f,0.0,1.0));
  }
`;

/* generic painterly-lit material factory.
   opts.body: GLSL snippet setting `base`, `imp` (impasto height 0..1)
   opts.vertexBody: snippet modifying `pos` / `nor` (declared before main) */
function painterMat(opts = {}) {
  const density = opts.atmoDensity ?? 0.011;
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: U.uTime, uSunDir: U.uSunDir, uSunColor: U.uSunColor, uHaze: U.uHaze,
      uAmbientSky: U.uAmbientSky, uAmbientGnd: U.uAmbientGnd,
      ...(opts.uniforms || {}),
    },
    side: opts.side ?? THREE.FrontSide,
    transparent: !!opts.transparent,
    vertexShader: /* glsl */`
      varying vec3 vObj; varying vec3 vWorld; varying vec3 vNormalW; varying vec2 vUv;
      uniform float uTime;
      ${opts.vertexHead || ''}
      void main(){
        vObj = position; vUv = uv;
        vec3 pos = position; vec3 nor = normal;
        ${opts.vertexBody || ''}
        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorld = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * nor);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vObj; varying vec3 vWorld; varying vec3 vNormalW; varying vec2 vUv;
      uniform float uTime; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uHaze;
      uniform vec3 uAmbientSky; uniform vec3 uAmbientGnd;
      ${PAINTER}
      ${opts.fragmentHead || ''}
      void main(){
        vec3 base = vec3(0.5);
        float imp = 0.5;
        ${opts.body || ''}
        vec3 N = normalize(vNormalW);
        vec3 V = normalize(cameraPosition - vWorld);
        float ndl = dot(N, uSunDir);
        float wrap = clamp((ndl + 0.45) / 1.45, 0.0, 1.0);
        vec3 amb = mix(uAmbientGnd, uAmbientSky, pow(N.y*0.5+0.5, 1.6));
        /* impasto: raised strokes catch light, hollows deepen */
        float impLight = 0.82 + imp*0.38;
        vec3 col = base * (amb + uSunColor * wrap) * impLight;
        float rim = pow(1.0 - max(dot(N,V),0.0), 3.0) * clamp(ndl*0.5+0.55, 0.0, 1.0);
        col += uSunColor * rim * 0.30;
        col = aerial(col, vWorld, ${density.toFixed(4)});
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
}

/* ---------------- geometry helpers ---------------- */
function displaceGeo(geo, fn) {
  const p = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i); fn(v, i);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}
function limbGeo(p1, p2, r1, r2, seg = 7) {
  const dir = new THREE.Vector3().subVectors(p2, p1);
  const len = dir.length();
  const g = new THREE.CylinderGeometry(r2, r1, len, seg, 1);
  g.translate(0, len / 2, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  g.applyQuaternion(q); g.translate(p1.x, p1.y, p1.z);
  return g;
}
/* tapered tube along a curve (trunks, tails, straps) */
function taperedTube(points, r0, r1, radial = 8, segs = 20) {
  const curve = new THREE.CatmullRomCurve3(points);
  const frames = curve.computeFrenetFrames(segs, false);
  const pos = [], nor = [], uv = [], idx = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const c = curve.getPointAt(t);
    const r = r0 + (r1 - r0) * t;
    const N = frames.normals[i], B = frames.binormals[i];
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * TAU;
      const d = new THREE.Vector3().addScaledVector(N, Math.cos(a)).addScaledVector(B, Math.sin(a));
      pos.push(c.x + d.x * r, c.y + d.y * r, c.z + d.z * r);
      nor.push(d.x, d.y, d.z);
      uv.push(j / radial, t);
    }
  }
  for (let i = 0; i < segs; i++) for (let j = 0; j < radial; j++) {
    const a = i * (radial + 1) + j, b = a + radial + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
function ellipsoid(r, sx, sy, sz, mat, detail = 20) {
  const g = new THREE.SphereGeometry(r, detail, Math.max(10, detail * 0.7 | 0));
  g.scale(sx, sy, sz);
  const m = new THREE.Mesh(g, mat);
  return m;
}

/* soft painted contact / cast shadows (elongated away from the sun) */
let shadowTex;
function blobShadow(w, l, opacity = 0.32) {
  if (!shadowTex) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
    grad.addColorStop(0, 'rgba(38,20,8,0.85)');
    grad.addColorStop(0.55, 'rgba(38,20,8,0.45)');
    grad.addColorStop(1, 'rgba(38,20,8,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
    shadowTex = new THREE.CanvasTexture(c);
  }
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(w, l),
    new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, opacity, depthWrite: false, fog: false })
  );
  m.rotation.x = -Math.PI / 2;
  m.rotation.z = Math.atan2(SUN_DIR.x, SUN_DIR.z); // long axis away from sun
  m.renderOrder = 1;
  return m;
}

/* ============================================================
   SKY — layered painterly sunset dome
   ============================================================ */
const skyMat = new THREE.ShaderMaterial({
  uniforms: { uTime: U.uTime, uSunDir: U.uSunDir, uHaze: U.uHaze },
  side: THREE.BackSide, depthWrite: false, fog: false,
  vertexShader: /* glsl */`
    varying vec3 vDir;
    void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: /* glsl */`
    varying vec3 vDir;
    uniform float uTime; uniform vec3 uSunDir; uniform vec3 uHaze;
    ${PAINTER}
    void main(){
      vec3 d = normalize(vDir);
      float h = clamp(d.y, -0.08, 1.0);
      float sunAmt = max(dot(d, uSunDir), 0.0);
      float loopT = sin(uTime * 6.28318 / 25.0);

      /* --- base atmospheric gradient: ivory horizon -> peach -> rose -> lavender-grey zenith --- */
      vec3 horizon = vec3(0.78, 0.40, 0.18);
      vec3 peach   = vec3(0.52, 0.26, 0.165);
      vec3 rose    = vec3(0.21, 0.125, 0.18);
      vec3 zenith  = vec3(0.09, 0.085, 0.155);
      vec3 col = mix(horizon, peach, smoothstep(0.0, 0.07, h));
      col = mix(col, rose, smoothstep(0.04, 0.16, h));
      col = mix(col, zenith, smoothstep(0.13, 0.34, h));
      /* warm glow pooling around the sun */
      col += vec3(0.55, 0.26, 0.06) * pow(sunAmt, 20.0) * 0.28;
      col += vec3(0.85, 0.48, 0.16) * pow(sunAmt, 120.0) * 0.8;
      col += vec3(1.0, 0.68, 0.32) * pow(sunAmt, 220.0) * 2.2;   /* soft disc */
      col += vec3(0.9, 0.5, 0.2) * pow(sunAmt, 14.0) * (1.0 - smoothstep(0.0, 0.3, h)) * 0.28;
      col += vec3(0.9, 0.55, 0.25) * pow(sunAmt, 3.0) * 0.18 * (1.0-smoothstep(0.0,0.35,h));

      /* --- painterly clouds: domain-warped fbm projected on a sky plane, stretched horizontally --- */
      vec2 cuv = d.xz / (abs(d.y) + 0.22);
      float cloudBand = smoothstep(0.015, 0.10, h) * (1.0 - smoothstep(0.55, 0.95, h)*0.7);
      vec2 warp = vec2(fbm3(cuv*0.7 + loopT*0.015), fbm3(cuv*0.7 + 4.7));
      vec2 cp = cuv * vec2(0.42, 1.8) + warp * 1.45;            /* broad horizontal strokes */
      float dens = fbm(cp * 1.35);
      float dens2 = fbm3(cp * 3.1 + 9.0);
      float densVal = dens*0.85 + dens2*0.40;
      float cover = smoothstep(0.38, 0.58, densVal) * cloudBand;
      /* brush-stroke texture inside the cloud mass */
      float stroke = brushStroke(cp*2.2, 1.4, 0.37);
      vec3 cloudShadow = vec3(0.055, 0.05, 0.095);                /* lavender-grey shadow */
      vec3 cloudMid    = vec3(0.17, 0.11, 0.13);
      vec3 cloudLit    = vec3(0.98, 0.54, 0.27);                /* amber lit edges */
      float edge = smoothstep(0.36, 0.55, densVal) * (1.0-cover);
      /* clouds silhouette dark against the glow; only thin rims catch amber light */
      float litAmt = clamp(pow(sunAmt,24.0)*0.55 + edge*1.9, 0.0, 1.0);
      vec3 cloudCol = mix(cloudShadow, cloudMid, clamp(dens*1.15,0.0,1.0));
      cloudCol = mix(cloudCol, cloudLit, litAmt*0.9);
      cloudCol *= 0.88 + stroke*0.28;                            /* impasto strokes */
      col = mix(col, cloudCol, cover*0.92);

      /* --- high thin streak clouds --- */
      vec2 sp = cuv * vec2(0.35, 3.4) + warp*0.8 + vec2(loopT*0.01, 0.0);
      float streak = smoothstep(0.58, 0.85, fbm(sp*1.6+31.0)) * smoothstep(0.18,0.4,h) * (1.0-smoothstep(0.6,1.0,h));
      col = mix(col, mix(vec3(0.10,0.085,0.14), vec3(1.0,0.60,0.34), litAmt), streak*0.55);

      /* horizon haze melts into the land */
      col = mix(uHaze*1.05, col, smoothstep(-0.01, 0.10, h));
      gl_FragColor = vec4(col, 1.0);
    }`,
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(420, 40, 20), skyMat);
scene.add(sky);

/* ============================================================
   TERRAIN — golden savanna floor, path, dry riverbed
   ============================================================ */
const terrainMat = painterMat({
  atmoDensity: 0.0075,
  body: /* glsl */`
    vec2 wp2 = vWorld.xz;
    vec2 warp = vec2(fbm(wp2*0.05), fbm(wp2*0.05+7.3)) - 0.5;
    vec2 sp = wp2 + warp*2.2;
    float dry = brushStroke(sp, 0.55, 0.11);          /* long wind-laid dry-brush along x */
    float knife = knifeCells(sp, 0.35, 0.83);
    float fine = fbm3(sp*3.5);
    /* golden dry earth with olive patches */
    vec3 gold   = vec3(0.29, 0.175, 0.068);
    vec3 straw  = vec3(0.41, 0.27, 0.11);
    vec3 olive  = vec3(0.105, 0.125, 0.048);
    vec3 shadowE= vec3(0.145, 0.088, 0.038);
    float patchM = smoothstep(0.52, 0.72, fbm(wp2*0.035+21.0));
    base = mix(gold, straw, dry*0.8);
    base = mix(base, olive, patchM*0.75);
    base = mix(base, shadowE, (1.0-dry)*0.4);
    base *= 0.76 + knife*0.32 + fine*0.24;
    imp = dry*0.7 + knife*0.3;
    /* the child's winding path — pale trodden earth */
    float dp = abs(wp2.x - (sin(wp2.y*0.045)*1.6 + sin(wp2.y*0.013)*2.0));
    float pathM = 1.0 - smoothstep(0.25, 0.78, dp);
    float pathStroke = brushStroke(vec2(wp2.y*0.4, wp2.x*2.2), 1.2, 0.51);
    base = mix(base, vec3(0.295,0.20,0.095)*(0.85+pathStroke*0.3), pathM*0.85);
    /* dry riverbed — pale sand with pebble dabs */
    float rx = -6.0 + (-wp2.y)*0.18 + sin(wp2.y*0.06)*2.5;
    float dr = abs(wp2.x - rx);
    float riverM = (1.0 - smoothstep(1.4, 3.4, dr)) * (1.0 - smoothstep(-4.0, 2.0, wp2.y));
    float peb = knifeCells(sp, 1.4, 0.29);
    base = mix(base, vec3(0.37,0.28,0.17)*(0.8+peb*0.35), riverM*0.9);
    imp = mix(imp, peb, riverM*0.7);
  `,
});
{
  const SIZE = 340, SEG = 150;
  const g = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG);
  g.rotateX(-Math.PI / 2);
  g.translate(0, 0, -60); // bake world offset: vertices now in world coords
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    p.setY(i, terrainH(x, z));
  }
  g.computeVertexNormals();
  scene.add(new THREE.Mesh(g, terrainMat));
}
const groundY = (x, z) => terrainH(x, z);

/* ============================================================
   GRASS — instanced tapered blades, wind in vertex shader
   ============================================================ */
function bladeClusterGeo() {
  const pos = [], nor = [], uvA = [], idx = [];
  let base = 0;
  const blades = [
    { a: 0.0, h: 0.82, lean: 0.13, ox: 0.0, oz: 0.0 },
    { a: 2.2, h: 0.66, lean: 0.09, ox: 0.05, oz: 0.03 },
    { a: 4.4, h: 0.74, lean: 0.11, ox: -0.04, oz: 0.05 },
  ];
  for (const b of blades) {
    for (const stripA of [b.a, b.a + Math.PI / 2]) {   // crossed strips: reads from every angle
      const SEG = 3, W = 0.021;
      const dx = Math.sin(stripA), dz = Math.cos(stripA);       // lean direction
      const px = dz, pz = -dx;                                  // width direction (perpendicular)
      for (let s = 0; s <= SEG; s++) {
        const t = s / SEG;
        const w = W * (1 - t * 0.88) * (0.65 + 0.35 * Math.sin(t * Math.PI * 0.5 + 0.15));
        const bend = b.lean * t * t;
        const cx = b.ox + dx * bend, cz = b.oz + dz * bend;
        const y = b.h * t - bend * 0.18 * t;
        pos.push(cx - px * w, y, cz - pz * w, cx + px * w, y, cz + pz * w);
        nor.push(0, 1, 0, 0, 1, 0);
        uvA.push(0, t, 1, t);
      }
      for (let s = 0; s < SEG; s++) {
        const i0 = base + s * 2;
        idx.push(i0, i0 + 2, i0 + 1, i0 + 1, i0 + 2, i0 + 3);
      }
      base += (SEG + 1) * 2;
    }
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvA, 2));
  g.setIndex(idx);
  return g;
}
const GRASS_COUNT = 21000;
let grassMesh;
{
  const offsets = new Float32Array(GRASS_COUNT * 3);
  const scales = new Float32Array(GRASS_COUNT);
  const rots = new Float32Array(GRASS_COUNT);
  const phases = new Float32Array(GRASS_COUNT);
  const mixes = new Float32Array(GRASS_COUNT);
  let placed = 0, guard = 0;
  while (placed < GRASS_COUNT && guard++ < GRASS_COUNT * 8) {
    let x, z;
    if (rnd() < 0.62) {           // near field: dense around child & camera
      const ang = rnd() * TAU, rad = Math.pow(rnd(), 1.35) * 21;
      x = 0.5 + Math.cos(ang) * rad;
      z = -1.5 + Math.sin(ang) * rad * 0.9;
      if (z > 9.5) continue;
    } else {                      // wide field, biased toward the midground
      z = 9 - Math.pow(rnd(), 1.5) * 89;
      const spread = 13 + (-z) * 0.85;
      x = rr(-spread, spread);
    }
    const distC = Math.hypot(x - 0.5, z + 1.5);
    const dens = Math.exp(-distC * 0.015) * 0.8 + 0.2;
    if (rnd() > dens) continue;
    // sparse + short on the path (keeps the child's silhouette clear), sparse in riverbed
    const dp = Math.abs(x - pathX(z));
    if (dp < 0.9 && rnd() > 0.10) continue;
    const childD = Math.hypot(x - 0.3, z - 0.6);
    if (childD < 1.05 && rnd() > 0.12) continue;
    const dr = Math.abs(x - riverX(z)); if (dr < 1.6 && z < 0 && rnd() > 0.35) continue;
    offsets[placed * 3] = x;
    offsets[placed * 3 + 1] = groundY(x, z) - 0.03;
    offsets[placed * 3 + 2] = z;
    scales[placed] = rr(0.62, 1.22) * (z < -45 ? rr(1.0, 1.5) : 1.0)
                   * (dp < 1.5 ? rr(0.5, 0.85) : 1.0) * (childD < 1.6 ? rr(0.55, 0.9) : 1.0);
    rots[placed] = rnd() * TAU;
    phases[placed] = rnd();
    // colour mix clusters in patches (not uniform randomness)
    mixes[placed] = THREE.MathUtils.clamp(fbm2(x * 0.05 + 9, z * 0.05) * 1.15 - 0.2 + rnd() * 0.5, 0, 1);
    placed++;
  }
  const geo = bladeClusterGeo();
  geo.instanceCount = placed;
  geo.setAttribute('iOffset', new THREE.InstancedBufferAttribute(offsets, 3));
  geo.setAttribute('iScale', new THREE.InstancedBufferAttribute(scales, 1));
  geo.setAttribute('iRot', new THREE.InstancedBufferAttribute(rots, 1));
  geo.setAttribute('iPhase', new THREE.InstancedBufferAttribute(phases, 1));
  geo.setAttribute('iMix', new THREE.InstancedBufferAttribute(mixes, 1));

  const grassMat = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uSunDir: U.uSunDir, uSunColor: U.uSunColor, uHaze: U.uHaze },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */`
      attribute vec3 iOffset; attribute float iScale; attribute float iRot; attribute float iPhase; attribute float iMix;
      varying float vY; varying float vMix; varying float vShade; varying vec3 vWorld; varying vec2 vUvG;
      uniform float uTime;
      void main(){
        vY = uv.y; vMix = iMix; vUvG = uv;
        vec3 p = position;
        float c = cos(iRot), s = sin(iRot);
        p = vec3(p.x*c - p.z*s, p.y, p.x*s + p.z*c);
        float dist = length(cameraPosition - iOffset);
        float farShrink = mix(1.0, 0.55, smoothstep(38.0, 75.0, dist));
        float nearShrink = 0.22 + 0.78 * smoothstep(0.7, 4.2, dist);
        p.x *= iScale * nearShrink; p.z *= iScale * nearShrink; p.y *= iScale * farShrink * nearShrink;
        /* wind: travelling gust fronts + per-blade flutter, growing with height */
        float bendW = uv.y * uv.y;
        float gust = sin(uTime*0.85 - iOffset.x*0.30 - iOffset.z*0.22);
        float gust2 = sin(uTime*0.45 - iOffset.x*0.07 + iOffset.z*0.11 + 1.3);
        float flutter = sin(uTime*2.0 + iPhase*39.0 + iOffset.x*1.4)*0.035;
        float sway = (gust*0.55 + gust2*0.45) * 0.16 + flutter;
        p.x += sway * bendW * iScale * 0.9;
        p.z += sway * bendW * iScale * 0.38;
        p.y -= abs(sway) * bendW * 0.10;
        vShade = 0.62 + gust*0.14 + gust2*0.10 + (iPhase-0.5)*0.22;
        vec3 wp = iOffset + p;
        vWorld = wp;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: /* glsl */`
      varying float vY; varying float vMix; varying float vShade; varying vec3 vWorld; varying vec2 vUvG;
      uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uHaze; uniform float uTime;
      ${PAINTER}
      void main(){
        /* vertical dry-brush strokes running along each blade */
        float strokeN = fbm3(vec2(vUvG.x*22.0 + vMix*40.0, vY*2.6));
        vec3 deep   = vec3(0.045, 0.026, 0.008);
        vec3 gold   = vec3(0.15, 0.08, 0.022);
        vec3 straw  = vec3(0.22, 0.13, 0.045);
        vec3 paleTop= vec3(0.38, 0.24, 0.09);
        vec3 olive  = vec3(0.11, 0.12, 0.045);
        vec3 col = mix(deep, gold, smoothstep(0.0, 0.45, vY));
        col = mix(col, straw, vMix * smoothstep(0.25, 0.8, vY));
        col = mix(col, paleTop, pow(vY, 2.2) * 0.35);
        col = mix(col, olive, smoothstep(0.72, 0.95, vMix) * 0.4 * (1.0-vY));
        col *= 0.60 + strokeN*0.78;
        /* translucent back-lighting: tips glow against the sun */
        float tip = pow(vY, 1.6);
        col += uSunColor * tip * 0.05;
        col *= vShade;
        col = aerial(col, vWorld, 0.011);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  grassMesh = new THREE.Mesh(geo, grassMat);
  grassMesh.frustumCulled = false;
  scene.add(grassMesh);
}

/* ============================================================
   MATERIALS — one painterly treatment per surface family
   ============================================================ */
const MAT = {
  bark: painterMat({
    body: `
      float s = brushStroke(vec2(vObj.y*1.4, atan(vObj.z, vObj.x)*3.0), 1.6, 0.62);
      float crack = smoothstep(0.62, 0.8, fbm3(vec2(vObj.y*3.0, vObj.x*5.0+vObj.z*5.0)));
      base = mix(vec3(0.20,0.12,0.07), vec3(0.36,0.24,0.13), s);
      base = mix(base, vec3(0.10,0.06,0.04), crack*0.6);
      imp = s;`,
  }),
  foliage: painterMat({
    vertexBody: `
      float swayF = smoothstep(1.2, 3.4, pos.y);
      pos.x += sin(uTime*0.6 + pos.x*0.8 + pos.z*0.5) * 0.02 * swayF;
      pos.z += cos(uTime*0.45 + pos.z*0.7) * 0.012 * swayF;`,
    body: `
      float cl = knifeCells(vObj.xz*1.4 + vObj.y*0.7, 1.5, 0.44);
      float s = brushStroke(vObj.xy*1.8 + vObj.z*1.2, 1.8, 0.19);
      vec3 deep = vec3(0.09,0.11,0.04);
      vec3 mid  = vec3(0.20,0.22,0.085);
      vec3 lit  = vec3(0.48,0.42,0.18);
      base = mix(deep, mid, cl*0.85 + s*0.35);
      base = mix(base, lit, smoothstep(0.60,0.95,s)*0.85);
      base = mix(base, vec3(0.38,0.24,0.10), smoothstep(0.6,0.9,fbm3(vObj.xz*2.0+vObj.y))*0.35);
      imp = cl*0.6 + s*0.4;`,
  }),
  rock: painterMat({
    body: `
      float s = brushStroke(vObj.xy*1.6+vObj.z, 1.5, 0.28);
      float k = knifeCells(vObj.xz*1.2+vObj.y, 1.1, 0.71);
      base = mix(vec3(0.30,0.20,0.12), vec3(0.48,0.36,0.22), s);
      base = mix(base, vec3(0.42,0.42,0.38), smoothstep(0.55,0.85,fbm3(vObj.xz*2.2))*0.45);
      base = mix(base, vec3(0.52,0.30,0.14), smoothstep(0.6,0.9,k)*0.35);
      imp = s*0.6+k*0.4;`,
  }),
  shrub: painterMat({
    body: `
      float s = brushStroke(vObj.xy*3.0, 2.2, 0.37);
      base = mix(vec3(0.20,0.20,0.09), vec3(0.40,0.32,0.14), s);
      base = mix(base, vec3(0.30,0.18,0.08), smoothstep(0.5,0.85,fbm3(vObj.xz*3.0))*0.4);
      imp = s;`,
  }),
  skin: painterMat({
    body: `
      float s = brushStroke(vObj.xy*6.0, 3.2, 0.12);
      base = mix(vec3(0.33,0.185,0.09), vec3(0.44,0.26,0.135), s*0.45+0.28);
      base *= 0.94 + fbm3(vObj.xy*14.0)*0.12;
      imp = s*0.5;`,
  }),
  hair: painterMat({
    body: `
      float s = brushStroke(vec2(vObj.x*9.0, vObj.y*3.0), 3.0, 0.55);
      base = mix(vec3(0.05,0.035,0.025), vec3(0.16,0.10,0.06), s);
      imp = s*0.7;`,
  }),
  shirt: painterMat({
    body: `
      float s = brushStroke(vec2(vObj.x*5.0+vObj.z*3.0, vObj.y*2.0), 2.4, 0.23);
      float fold = smoothstep(0.35,0.75, fbm(vec2(atan(vObj.z,vObj.x)*2.2, vObj.y*1.5)));
      base = mix(vec3(0.68,0.58,0.42), vec3(0.90,0.79,0.60), s*0.75);
      base = mix(base, vec3(0.52,0.42,0.29), (1.0-fold)*0.35);
      imp = s*0.65 + fold*0.2;`,
  }),
  shorts: painterMat({
    body: `
      float s = brushStroke(vec2(vObj.x*6.0, vObj.y*3.0), 2.6, 0.41);
      base = mix(vec3(0.26,0.18,0.10), vec3(0.42,0.30,0.17), s);
      imp = s*0.6;`,
  }),
  boot: painterMat({
    body: `
      float s = brushStroke(vObj.xy*7.0, 3.0, 0.33);
      base = mix(vec3(0.26,0.17,0.09), vec3(0.44,0.31,0.17), s);
      base = mix(base, vec3(0.45,0.34,0.20), smoothstep(0.7,0.95,fbm3(vObj.xy*8.0))*0.3);
      imp = s*0.6;`,
  }),
  pack: painterMat({
    body: `
      float s = brushStroke(vec2(vObj.x*7.0, vObj.y*4.0), 3.0, 0.67);
      float weave = fbm3(vObj.xy*vec2(26.0,10.0));
      base = mix(vec3(0.335,0.27,0.13), vec3(0.50,0.41,0.24), s);
      base *= 0.9 + weave*0.2;
      imp = s*0.55;`,
  }),
  leather: painterMat({
    body: `
      float s = brushStroke(vObj.xy*8.0, 3.2, 0.15);
      base = mix(vec3(0.20,0.12,0.06), vec3(0.36,0.23,0.11), s);
      imp = s*0.55;`,
  }),
  scarf: painterMat({
    side: THREE.DoubleSide,
    vertexBody: `
      float hang = clamp(-pos.y*3.0, 0.0, 1.0);
      pos.z += sin(uTime*2.3 + pos.y*9.0 + uv.x*5.0) * 0.045 * hang;
      pos.x += sin(uTime*1.7 + pos.y*7.0) * 0.03 * hang;`,
    body: `
      float s = brushStroke(vec2(vObj.x*10.0, vObj.y*5.0), 3.0, 0.49);
      base = mix(vec3(0.20,0.24,0.10), vec3(0.34,0.38,0.18), s);
      imp = s*0.6;`,
  }),
  rifleWood: painterMat({
    body: `
      float s = brushStroke(vec2(vObj.y*4.0, vObj.x*14.0), 3.4, 0.77);
      base = mix(vec3(0.22,0.12,0.05), vec3(0.40,0.24,0.11), s);
      imp = s*0.6;`,
  }),
  rifleMetal: painterMat({
    body: `
      float s = brushStroke(vec2(vObj.y*9.0, vObj.x*20.0), 4.0, 0.05);
      base = mix(vec3(0.10,0.10,0.11), vec3(0.24,0.24,0.26), s);
      imp = s*0.5;`,
  }),
  elephant: painterMat({
    body: `
      float wr = fbm3(vec2(vObj.x*4.0+vObj.y*2.0, vObj.y*7.0+vObj.z*3.0));
      float s = brushStroke(vObj.xy*2.2+vObj.z*1.5, 1.9, 0.58);
      base = mix(vec3(0.155,0.135,0.11), vec3(0.24,0.21,0.17), s*0.75);
      base *= 0.82 + smoothstep(0.35,0.75,wr)*0.3;
      base = mix(base, vec3(0.28,0.21,0.135), smoothstep(0.65,0.9,fbm3(vObj.xz*1.5+vObj.y*2.0))*0.35);
      imp = s*0.5 + wr*0.3;`,
  }),
  giraffe: painterMat({
    body: `
      float cells = knifeCells(vObj.xz*2.0 + vObj.y*1.3 + vObj.x*0.7, 2.7, 0.31);
      float spotM = smoothstep(0.42, 0.62, cells + fbm3(vObj.xy*3.0)*0.25);
      float s = brushStroke(vObj.xy*2.5, 2.2, 0.83);
      base = mix(vec3(0.54,0.42,0.24), vec3(0.64,0.50,0.30), s*0.5);
      base = mix(base, vec3(0.32,0.19,0.09), spotM*0.72);
      imp = s*0.5;`,
  }),
  zebra: painterMat({
    body: `
      float warpS = fbm3(vObj.xy*2.0 + vObj.z*2.0)*1.6;
      float band = sin((vObj.x*9.0 + vObj.y*2.5 + warpS*2.2) * 3.14159);
      float stripe = smoothstep(-0.15, 0.45, band);
      float s = brushStroke(vObj.xy*3.0, 2.4, 0.92);
      vec3 white = vec3(0.64,0.60,0.52)*(0.85+s*0.3);
      vec3 black = vec3(0.07,0.06,0.06)*(0.8+s*0.4);
      base = mix(black, white, stripe);
      imp = s*0.5;`,
  }),
  zebraDark: painterMat({
    body: `
      float s = brushStroke(vObj.xy*4.0, 2.6, 0.92);
      base = vec3(0.06,0.05,0.05)*(0.8+s*0.5);
      imp = s*0.4;`,
  }),
  ivory: painterMat({
    body: `
      float s = brushStroke(vec2(vObj.y*6.0, vObj.x*14.0), 3.2, 0.21);
      base = mix(vec3(0.62,0.55,0.42), vec3(0.80,0.72,0.58), s);
      imp = s*0.5;`,
  }),
  darkEye: new THREE.MeshBasicMaterial({ color: 0x140d08, fog: true }),
};

/* ============================================================
   ACACIA TREES — branching limbs + flattened irregular canopy
   ============================================================ */
function buildAcacia(scale, detailed) {
  const g = new THREE.Group();
  const branchGeos = [];
  const S = scale;
  const trunkTop = new THREE.Vector3(rr(-0.2, 0.2) * S, 2.1 * S, rr(-0.15, 0.15) * S);
  branchGeos.push(limbGeo(new THREE.Vector3(0, -0.1, 0), new THREE.Vector3(trunkTop.x * 0.4, 1.0 * S, trunkTop.z * 0.4), 0.16 * S, 0.11 * S, detailed ? 9 : 6));
  branchGeos.push(limbGeo(new THREE.Vector3(trunkTop.x * 0.4, 1.0 * S, trunkTop.z * 0.4), trunkTop, 0.11 * S, 0.07 * S, detailed ? 9 : 6));
  const canopyPts = [];
  const nBr = detailed ? 5 : 4;
  for (let i = 0; i < nBr; i++) {
    const a = (i / nBr) * TAU + rr(-0.3, 0.3);
    const end = new THREE.Vector3(Math.cos(a) * rr(1.6, 2.5) * S, rr(2.7, 3.15) * S, Math.sin(a) * rr(1.4, 2.1) * S);
    const mid = trunkTop.clone().lerp(end, 0.55); mid.y += 0.25 * S;
    branchGeos.push(limbGeo(trunkTop, mid, 0.055 * S, 0.035 * S, 6));
    branchGeos.push(limbGeo(mid, end, 0.035 * S, 0.016 * S, 5));
    canopyPts.push(end);
    if (detailed) { // twigs
      for (let j = 0; j < 2; j++) {
        const te = end.clone().add(new THREE.Vector3(rr(-0.7, 0.7) * S, rr(-0.05, 0.3) * S, rr(-0.7, 0.7) * S));
        branchGeos.push(limbGeo(end, te, 0.014 * S, 0.007 * S, 5));
        canopyPts.push(te);
      }
    }
  }
  // one bare upper leader
  branchGeos.push(limbGeo(trunkTop, new THREE.Vector3(trunkTop.x + rr(-0.4, 0.4) * S, 3.3 * S, rr(-0.3, 0.3) * S), 0.04 * S, 0.012 * S, 6));
  const bark = new THREE.Mesh(mergeGeometries(branchGeos), MAT.bark);
  g.add(bark);

  // canopy: many small overlapping clusters scattered through a flat-topped
  // umbrella volume (branch ends + interior fill) so the edge breaks organically
  const folGeos = [];
  const nCl = detailed ? 30 : 16;
  for (let i = 0; i < nCl; i++) {
    let fx, fy, fz;
    if (i < canopyPts.length * 2) {
      const cp = canopyPts[i % canopyPts.length];
      fx = cp.x + rr(-0.5, 0.5) * S; fz = cp.z + rr(-0.5, 0.5) * S;
      fy = cp.y + rr(-0.10, 0.20) * S;
    } else {
      const ang = rnd() * TAU, rad = Math.sqrt(rnd()) * 2.45 * S;
      fx = trunkTop.x + Math.cos(ang) * rad;
      fz = trunkTop.z + Math.sin(ang) * rad * 0.82;
      fy = (2.98 - (rad / (2.45 * S)) * 0.55) * S + rr(-0.45, 0.45) * S;
    }
    const r = rr(0.45, 0.95) * S * (detailed ? 1 : 1.3);
    const sq = rr(0.38, 0.72);
    const fg = new THREE.SphereGeometry(r, detailed ? 12 : 9, detailed ? 9 : 7);
    displaceGeo(fg, (v) => {
      const n = fbm2(v.x * 1.6 + fx * 3, (v.z + v.y) * 1.6 + fz * 3) - 0.5;
      const n2 = fbm2(v.x * 4 + fz * 5, v.y * 4 + fx * 5) - 0.5;
      const m = 1 + n * 0.82 + n2 * 0.34;
      v.x *= m; v.z *= m * 0.96; v.y *= m * sq;
      if (v.y > r * 0.44) v.y = r * 0.44 + (v.y - r * 0.44) * 0.45; // gentle flat top
    });
    fg.translate(fx, fy, fz);
    folGeos.push(fg);
  }
  const fol = new THREE.Mesh(mergeGeometries(folGeos), MAT.foliage);
  g.add(fol);
  return g;
}
function placeTree(x, z, s, detailed, shadowO = 0.30) {
  const t = buildAcacia(s, detailed);
  t.position.set(x, groundY(x, z) - 0.05, z);
  t.rotation.y = rnd() * TAU;
  scene.add(t);
  const sh = blobShadow(4.6 * s, 9 * s, shadowO);
  sh.position.set(x + 0.8 * s, groundY(x, z) + 0.04, z + 2.4 * s);
  scene.add(sh);
  return t;
}
placeTree(-6.5, -10, 1.25, true);            // hero tree, left foreground
placeTree(8.5, -20, 1.1, true);
placeTree(-15, -30, 1.35, true);
placeTree(16, -42, 1.4, false);
placeTree(-26, -52, 1.5, false);
placeTree(30, -66, 1.6, false);
placeTree(-38, -70, 1.7, false);
/* one bare dead acacia for silhouette interest */
{
  const geos = [];
  const top = new THREE.Vector3(0.2, 2.4, 0);
  geos.push(limbGeo(new THREE.Vector3(0, 0, 0), top, 0.13, 0.06, 7));
  for (let i = 0; i < 5; i++) {
    const a = i * 1.5 + 0.4;
    geos.push(limbGeo(top, new THREE.Vector3(Math.cos(a) * 1.6, 3.1 + rr(-0.2, 0.3), Math.sin(a) * 1.3), 0.03, 0.008, 5));
  }
  const dead = new THREE.Mesh(mergeGeometries(geos), MAT.bark);
  dead.position.set(-10.5, groundY(-10.5, -16), -16);
  scene.add(dead);
}

/* ============================================================
   ROCKS + DRY SHRUBS (merged single draws)
   ============================================================ */
{
  const rockGeos = [];
  for (let i = 0; i < 30; i++) {
    const x = rr(-30, 30), z = rr(-55, 7);
    if (Math.abs(x - pathX(z)) < 1.2) continue;
    const r = rr(0.12, 0.42) * (rnd() > 0.88 ? 1.9 : 1);
    const g = new THREE.IcosahedronGeometry(r, 2);
    const sxr = rr(1.05, 1.55), szr = rr(0.65, 1.05), rotY = rnd() * TAU;
    displaceGeo(g, (v) => {
      const n = fbm2(v.x * 2.4 + x, v.z * 2.4 + v.y + z) - 0.5;
      const n2 = fbm2(v.x * 5 + z, (v.y + v.z) * 5 + x) - 0.5;
      v.x *= (1 + n * 0.6 + n2 * 0.25) * sxr;
      v.z *= (1 + n * 0.6 - n2 * 0.2) * szr;
      v.y *= (1 + n * 0.5) * 0.74;
      const vx = v.x * Math.cos(rotY) - v.z * Math.sin(rotY);
      const vz = v.x * Math.sin(rotY) + v.z * Math.cos(rotY);
      v.x = vx; v.z = vz;
    });
    g.translate(x, groundY(x, z) + r * 0.30, z);
    rockGeos.push(g);
  }
  scene.add(new THREE.Mesh(mergeGeometries(rockGeos), MAT.rock));

  // two distant rocky outcrops
  for (const [x, z, s] of [[-34, -78, 5], [38, -88, 6.5]]) {
    const g = new THREE.IcosahedronGeometry(s, 2);
    displaceGeo(g, (v) => { const n = fbm2(v.x * 0.4 + x, v.z * 0.4) - 0.5; v.multiplyScalar(1 + n * 0.45); v.y *= 0.55; });
    g.translate(x, groundY(x, z) + s * 0.25, z);
    const m = new THREE.Mesh(g, MAT.rock);
    scene.add(m);
  }
  const shrubGeos = [];
  for (let i = 0; i < 46; i++) {
    const x = rr(-38, 38), z = rr(-62, 8);
    if (Math.abs(x - pathX(z)) < 1.0) continue;
    const r = rr(0.30, 0.62);
    const g = new THREE.IcosahedronGeometry(r, 1);
    displaceGeo(g, (v) => {
      const n = fbm2(v.x * 3 + x * 2, v.z * 3) - 0.5;
      v.multiplyScalar(1 + n * 0.7); v.y *= 0.55;
    });
    g.translate(x, groundY(x, z) + r * 0.35, z);
    shrubGeos.push(g);
  }
  scene.add(new THREE.Mesh(mergeGeometries(shrubGeos), MAT.shrub));
}

/* distant hills & mesas on the horizon */
{
  const hillMat = painterMat({
    atmoDensity: 0.0075,
    body: `
      float s = brushStroke(vObj.xz*0.08, 1.2, 0.47);
      base = mix(vec3(0.36,0.24,0.18), vec3(0.46,0.32,0.22), s);
      imp = s*0.5;`,
  });
  const hills = [
    [-70, -150, 48, 7.5], [-15, -165, 62, 12], [55, -155, 54, 6.5], [105, -120, 42, 9], [-115, -110, 44, 6],
  ];
  for (const [x, z, w, h] of hills) {
    const g = new THREE.SphereGeometry(1, 40, 18, 0, TAU, 0, Math.PI * 0.52);
    displaceGeo(g, (v) => {
      const ang = Math.atan2(v.z, v.x);
      const n = fbm2(ang * 1.7 + x * 0.02, v.y * 1.4 + z * 0.02) - 0.5;
      const m = 1 + n * 0.38;
      v.x *= w * m; v.z *= w * 0.72 * m; v.y *= h * (1 + n * 0.35);
      if (v.y < 0.4) v.y = 0.4 + v.y * 0.3; // skirt below grade
    });
    g.translate(x, -1.2, z);
    scene.add(new THREE.Mesh(g, hillMat));
  }
  // flat-topped mesa, left horizon
  const mesaGeo = new THREE.CylinderGeometry(12, 26, 5.5, 40, 3);
  displaceGeo(mesaGeo, (v) => {
    const ang = Math.atan2(v.z, v.x);
    const n = fbm2(ang * 2.2 + 9, v.y * 0.25) - 0.5;
    const m = 1 + n * 0.5;
    v.x *= m; v.z *= m * 0.55;
  });
  const mesa = new THREE.Mesh(mesaGeo, hillMat);
  mesa.position.set(-52, 2.4, -138);
  scene.add(mesa);
}

/* ============================================================
   THE LITTLE EXPLORER — organic child, walking in place
   Built facing +Z, group rotated to face the sunset (-Z world).
   ============================================================ */
const anim = { elephants: [], giraffes: [], zebras: [], birds: [] };
let childG, headG, packG, scarfTail, armL, armR, foreR, legL, legR, kneeL, kneeR, childBaseY = 0;

function buildChild() {
  const g = new THREE.Group();
  const sph = (r, sx, sy, sz, mat, x, y, z, det = 20) => {
    const m = ellipsoid(r, sx, sy, sz, mat, det);
    m.position.set(x, y, z); return m;
  };
  const cyl = (r1, r2, len, mat, x, y, z, seg = 14) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r2, r1, len, seg), mat);
    m.position.set(x, y, z); return m;
  };

  /* ---- legs with knee pivots ---- */
  function makeLeg(side) {
    const hip = new THREE.Group();
    hip.position.set(0.068 * side, 0.72, 0);
    const thigh = cyl(0.058, 0.050, 0.27, MAT.skin, 0, -0.135, 0); // skin below shorts hem
    hip.add(thigh);
    const knee = new THREE.Group(); knee.position.set(0, -0.27, 0); hip.add(knee);
    knee.add(cyl(0.043, 0.031, 0.30, MAT.skin, 0, -0.15, 0));
    // boot: shaft + foot
    const boot = new THREE.Group(); boot.position.set(0, -0.30, 0); knee.add(boot);
    boot.add(cyl(0.047, 0.044, 0.15, MAT.boot, 0, -0.04, 0));
    const foot = sph(1, 0.052, 0.038, 0.115, MAT.boot, 0, -0.125, 0.035);
    boot.add(foot);
    boot.add(sph(1, 0.046, 0.032, 0.05, MAT.boot, 0, -0.13, 0.125)); // toe
    g.add(hip);
    return { hip, knee };
  }
  const L = makeLeg(-1), R = makeLeg(1);
  legL = L.hip; kneeL = L.knee; legR = R.hip; kneeR = R.knee;

  /* ---- shorts ---- */
  const shorts = cyl(0.128, 0.142, 0.24, MAT.shorts, 0, 0.66, 0, 18);
  shorts.scale.z = 0.8; g.add(shorts);
  const waist = cyl(0.125, 0.13, 0.06, MAT.leather, 0, 0.78, 0, 18);
  waist.scale.z = 0.8; g.add(waist);
  const legCuffL = cyl(0.062, 0.066, 0.09, MAT.shorts, -0.068, 0.585, 0);
  const legCuffR = cyl(0.062, 0.066, 0.09, MAT.shorts, 0.068, 0.585, 0);
  g.add(legCuffL, legCuffR);

  /* ---- oversized ivory shirt (lathe, hem flared + irregular) ---- */
  const pts = [];
  pts.push(new THREE.Vector2(0.001, 0.55));
  pts.push(new THREE.Vector2(0.185, 0.56));
  pts.push(new THREE.Vector2(0.175, 0.66));
  pts.push(new THREE.Vector2(0.158, 0.80));
  pts.push(new THREE.Vector2(0.152, 0.94));
  pts.push(new THREE.Vector2(0.140, 1.04));
  pts.push(new THREE.Vector2(0.085, 1.11));
  pts.push(new THREE.Vector2(0.055, 1.13));
  const shirtGeo = new THREE.LatheGeometry(pts, 26);
  displaceGeo(shirtGeo, (v) => {
    const ang = Math.atan2(v.z, v.x);
    if (v.y < 0.62) v.y += Math.sin(ang * 7.0) * 0.012 + Math.sin(ang * 13.0) * 0.006; // uneven hem
    const fold = Math.sin(ang * 5.0 + v.y * 3.0) * 0.006 * (0.6 + v.y * 0.3);
    v.x += Math.cos(ang) * fold; v.z += Math.sin(ang) * fold;
  });
  const shirt = new THREE.Mesh(shirtGeo, MAT.shirt);
  shirt.scale.z = 0.78;
  g.add(shirt);

  /* ---- arms with elbow pivots ---- */
  function makeArm(side) {
    const sh = new THREE.Group();
    sh.position.set(0.165 * side, 1.02, 0);
    sh.add(cyl(0.056, 0.044, 0.21, MAT.shirt, 0, -0.105, 0));       // loose sleeve
    const cuff = cyl(0.045, 0.047, 0.045, MAT.shirt, 0, -0.215, 0);
    sh.add(cuff);
    const el = new THREE.Group(); el.position.set(0, -0.23, 0); sh.add(el);
    el.add(cyl(0.038, 0.029, 0.20, MAT.skin, 0, -0.10, 0));
    const hand = sph(1, 0.033, 0.045, 0.036, MAT.skin, 0, -0.225, 0.005);
    el.add(hand);
    sh.rotation.z = side * -0.10;
    g.add(sh);
    return { sh, el };
  }
  const aL = makeArm(-1), aR = makeArm(1);
  armL = aL.sh; armR = aR.sh; foreR = aR.el;
  aL.el.rotation.x = -0.25;
  /* right hand gently holds the pack strap at the chest */
  armR.rotation.x = -0.55; armR.rotation.z = 0.18;
  foreR.rotation.x = -1.05; foreR.rotation.z = -0.35;

  /* ---- neck + head ---- */
  g.add(cyl(0.042, 0.047, 0.09, MAT.skin, 0, 1.13, 0));
  headG = new THREE.Group(); headG.position.set(0, 1.16, 0); g.add(headG);
  headG.add(sph(1, 0.097, 0.112, 0.102, MAT.skin, 0, 0.115, 0, 24));       // cranium
  headG.add(sph(1, 0.078, 0.082, 0.082, MAT.skin, 0, 0.045, 0.022, 20));   // jaw/cheeks
  headG.add(sph(1, 0.020, 0.026, 0.020, MAT.skin, 0, 0.095, 0.100));       // nose
  headG.add(sph(1, 0.016, 0.030, 0.026, MAT.skin, -0.096, 0.105, 0));      // ears
  headG.add(sph(1, 0.016, 0.030, 0.026, MAT.skin, 0.096, 0.105, 0));
  headG.add(sph(1, 0.011, 0.014, 0.008, MAT.darkEye, -0.039, 0.118, 0.096, 10)); // eyes
  headG.add(sph(1, 0.011, 0.014, 0.008, MAT.darkEye, 0.039, 0.118, 0.096, 10));
  /* hair: tilted cap + back mass, slightly jittered */
  const hairGeo = new THREE.SphereGeometry(0.112, 24, 16, 0, TAU, 0, Math.PI * 0.66);
  displaceGeo(hairGeo, (v) => {
    const n = fbm2(v.x * 30, v.z * 30 + v.y * 20) - 0.5;
    v.multiplyScalar(1 + n * 0.10);
  });
  const hair = new THREE.Mesh(hairGeo, MAT.hair);
  hair.scale.set(0.96, 1.06, 1.0);
  hair.position.set(0, 0.128, -0.014);
  hair.rotation.x = -0.42;
  headG.add(hair);
  headG.add(sph(1, 0.088, 0.095, 0.07, MAT.hair, 0, 0.085, -0.045, 18));   // back of head hair

  /* ---- backpack (on the back, -Z local) ---- */
  packG = new THREE.Group(); packG.position.set(0, 0, -0.155); g.add(packG);
  packG.add(sph(1, 0.165, 0.205, 0.105, MAT.pack, 0, 0.84, -0.02, 22));
  packG.add(sph(1, 0.150, 0.075, 0.105, MAT.pack, 0, 1.005, -0.02, 18));   // flap (top)
  packG.add(sph(1, 0.105, 0.115, 0.055, MAT.pack, 0, 0.78, -0.115, 18));   // front pocket
  const buckleL = sph(1, 0.02, 0.026, 0.012, MAT.leather, -0.075, 0.955, -0.115, 10);
  const buckleR = sph(1, 0.02, 0.026, 0.012, MAT.leather, 0.075, 0.955, -0.115, 10);
  packG.add(buckleL, buckleR);
  packG.add(cyl(0.014, 0.014, 0.15, MAT.leather, -0.075, 0.99, -0.11));
  packG.add(cyl(0.014, 0.014, 0.15, MAT.leather, 0.075, 0.99, -0.11));
  /* rolled canvas bundle strapped on top */
  const roll = cyl(0.030, 0.030, 0.28, MAT.pack, 0, 1.07, -0.03);
  roll.rotation.z = Math.PI / 2; packG.add(roll);
  /* shoulder straps curving over to the chest (right strap hand-held) */
  for (const s of [-1, 1]) {
    const strap = new THREE.Mesh(
      taperedTube([
        new THREE.Vector3(0.10 * s, 0.98, -0.30),
        new THREE.Vector3(0.135 * s, 1.08, -0.20),
        new THREE.Vector3(0.145 * s, 1.06, 0.02),
        new THREE.Vector3(0.115 * s, 0.90, 0.13),
        new THREE.Vector3(0.09 * s, 0.80, 0.10),
      ], 0.020, 0.020, 6, 24), MAT.leather);
    g.add(strap);
  }

  /* ---- olive scarf: neck wrap + fluttering tail behind ---- */
  const wrap = new THREE.Mesh(new THREE.TorusGeometry(0.082, 0.030, 10, 22), MAT.scarf);
  wrap.rotation.x = Math.PI / 2 - 0.18; wrap.position.set(0, 1.115, 0.004);
  wrap.scale.set(1, 1, 0.9);
  g.add(wrap);
  const tailGeo = new THREE.PlaneGeometry(0.095, 0.36, 1, 7);
  tailGeo.translate(0, -0.18, 0);
  scarfTail = new THREE.Mesh(tailGeo, MAT.scarf);
  scarfTail.position.set(0.095, 1.12, -0.115);
  scarfTail.rotation.set(0.16, 0, -0.14);
  g.add(scarfTail);
  g.userData.scarfBase = tailGeo.attributes.position.array.slice();

  /* ---- vintage expedition rifle, carried diagonally & secondary ---- */
  const rifle = new THREE.Group();
  rifle.position.set(-0.01, 0.86, -0.26);
  rifle.rotation.set(0.10, 0.06, 0.80);           // diagonal across the back, kept low & secondary
  const stock = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.025, 0.47, 10), MAT.rifleWood);
  stock.position.y = -0.13; rifle.add(stock);
  const butt = sph(1, 0.028, 0.075, 0.019, MAT.rifleWood, 0, -0.38, 0);
  butt.rotation.x = 0.3; rifle.add(butt);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.010, 0.34, 8), MAT.rifleMetal);
  barrel.position.y = 0.27; rifle.add(barrel);
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.025, 10), MAT.rifleMetal);
  band.position.y = 0.08; rifle.add(band);
  const muzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.02, 8), MAT.darkEye);
  muzzle.position.y = 0.45; rifle.add(muzzle);
  g.add(rifle);
  /* leather sling: from rifle up over the right shoulder */
  const sling = new THREE.Mesh(
    taperedTube([
      new THREE.Vector3(-0.20, 0.70, -0.28),
      new THREE.Vector3(0.02, 0.97, -0.26),
      new THREE.Vector3(0.17, 1.09, -0.05),
      new THREE.Vector3(0.16, 1.00, 0.09),
      new THREE.Vector3(0.10, 0.86, 0.11),
    ], 0.011, 0.011, 6, 28), MAT.leather);
  g.add(sling);

  return g;
}
{
  const child = buildChild();
  const cx = pathX(0.6), cz = 0.6;
  child.position.set(cx, groundY(cx, cz) + 0.02, cz);
  child.rotation.y = Math.PI + 0.10;   // face the sunset, three-quarter to camera
  childG = child;
  childBaseY = child.position.y;
  scene.add(child);
  const sh = blobShadow(0.85, 2.3, 0.4);
  sh.position.set(cx + 0.35, groundY(cx, cz) + 0.045, cz + 0.75);
  scene.add(sh);
}

/* ============================================================
   WILDLIFE — organic silhouettes, painterly surfaces
   ============================================================ */
function legPivot(r1, r2, len, mat, x, y, z) {
  const pivot = new THREE.Group(); pivot.position.set(x, y, z);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r2, r1, len, 10), mat);
  m.position.y = -len / 2;
  pivot.add(m);
  return pivot;
}

function buildElephant(s) {
  const g = new THREE.Group();
  const body = ellipsoid(0.5, 1.55, 1.02, 0.92, MAT.elephant, 24);
  body.position.set(0, 1.32, 0); g.add(body);
  const headG = new THREE.Group(); headG.position.set(0.72, 1.42, 0); g.add(headG);
  headG.add(ellipsoid(0.40, 1.0, 1.05, 0.92, MAT.elephant, 22));
  headG.children[0].position.set(0.02, 0, 0);
  // ears (flap pivots)
  const ears = [];
  for (const sd of [-1, 1]) {
    const ep = new THREE.Group(); ep.position.set(-0.10, 0.10, 0.30 * sd);
    const ear = ellipsoid(0.30, 0.55, 1.0, 0.16, MAT.elephant, 16);
    ear.position.set(-0.05, -0.06, 0.10 * sd);
    ep.add(ear); headG.add(ep); ears.push(ep);
  }
  // trunk (swaying pivot), tapered tube curling down-forward
  const trunkP = new THREE.Group(); trunkP.position.set(0.34, -0.05, 0); headG.add(trunkP);
  const trunk = new THREE.Mesh(taperedTube([
    new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.16, -0.34, 0),
    new THREE.Vector3(0.20, -0.66, 0.02), new THREE.Vector3(0.12, -0.92, 0.05),
  ], 0.115, 0.05, 10, 18), MAT.elephant);
  trunkP.add(trunk);
  // tusks
  for (const sd of [-1, 1]) {
    const tusk = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.42, 8), MAT.ivory);
    tusk.position.set(0.40, -0.34, 0.15 * sd);
    tusk.rotation.set(sd * 0.25, 0, -1.85);
    headG.add(tusk);
  }
  const eL = ellipsoid(0.032, 1, 1, 1, MAT.darkEye, 8); eL.position.set(0.30, 0.10, 0.30); headG.add(eL);
  const eR = ellipsoid(0.032, 1, 1, 1, MAT.darkEye, 8); eR.position.set(0.30, 0.10, -0.30); headG.add(eR);
  // legs
  const legs = [];
  for (const [lx, lz] of [[0.45, 0.26], [0.45, -0.26], [-0.48, 0.27], [-0.48, -0.27]]) {
    const leg = legPivot(0.115, 0.095, 0.92, MAT.elephant, lx, 0.95, lz);
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, 0.09, 10), MAT.elephant);
    foot.position.y = -0.90; leg.add(foot);
    g.add(leg); legs.push(leg);
  }
  // tail
  const tail = new THREE.Mesh(taperedTube([
    new THREE.Vector3(-0.76, 1.55, 0), new THREE.Vector3(-0.86, 1.15, 0.02), new THREE.Vector3(-0.82, 0.85, 0),
  ], 0.035, 0.02, 6, 10), MAT.elephant);
  g.add(tail);
  g.scale.setScalar(s);
  g.userData = { legs, ears, trunkP, headG };
  return g;
}
function buildGiraffe(s, phase) {
  const g = new THREE.Group();
  const body = ellipsoid(0.5, 1.5, 0.88, 0.80, MAT.giraffe, 22);
  body.position.set(0, 1.95, 0); g.add(body);
  // neck pivot at shoulder; neck rises forward-up
  const neckP = new THREE.Group(); neckP.position.set(0.58, 2.15, 0); g.add(neckP);
  neckP.rotation.z = -0.62;
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.17, 1.65, 12), MAT.giraffe);
  neck.position.y = 0.82; neckP.add(neck);
  const mane = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.5, 0.10), MAT.zebraDark);
  mane.position.set(-0.16, 0.80, 0); neckP.add(mane);
  const headP = new THREE.Group(); headP.position.set(0, 1.68, 0); neckP.add(headP);
  headP.rotation.z = 0.62;
  const skull = ellipsoid(0.16, 1.35, 0.85, 0.75, MAT.giraffe, 16);
  skull.position.set(0.10, 0.03, 0); headP.add(skull);
  const muzzle = ellipsoid(0.085, 1.3, 0.8, 0.8, MAT.giraffe, 12); muzzle.position.set(0.24, -0.01, 0); headP.add(muzzle);
  for (const sd of [-1, 1]) {
    const oss = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.026, 0.17, 8), MAT.zebraDark);
    oss.position.set(0.02, 0.17, 0.07 * sd); oss.rotation.z = -0.2; headP.add(oss);
    const tip = ellipsoid(0.032, 1, 0.8, 1, MAT.zebraDark, 8); tip.position.set(0.035, 0.26, 0.07 * sd); headP.add(tip);
    const ear = ellipsoid(0.05, 1.1, 0.5, 0.7, MAT.giraffe, 8);
    ear.position.set(-0.08, 0.10, 0.12 * sd); ear.rotation.x = sd * 0.5; headP.add(ear);
    const eye = ellipsoid(0.022, 1, 1, 1, MAT.darkEye, 8); eye.position.set(0.16, 0.07, 0.105 * sd); headP.add(eye);
  }
  const legs = [];
  for (const [lx, lz] of [[0.42, 0.20], [0.42, -0.20], [-0.44, 0.21], [-0.44, -0.21]]) {
    legs.push(legPivot(0.064, 0.046, 1.72, MAT.giraffe, lx, 1.72, lz));
    g.add(legs[legs.length - 1]);
  }
  const tailP = new THREE.Group(); tailP.position.set(-0.66, 2.15, 0); g.add(tailP);
  const tail = new THREE.Mesh(taperedTube([
    new THREE.Vector3(0, 0, 0), new THREE.Vector3(-0.08, -0.5, 0), new THREE.Vector3(-0.05, -0.85, 0.03),
  ], 0.025, 0.012, 6, 10), MAT.giraffe);
  tailP.add(tail);
  const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.22, 8), MAT.zebraDark);
  tuft.position.set(-0.05, -0.93, 0.03); tuft.rotation.x = Math.PI; tailP.add(tuft);
  g.scale.setScalar(s);
  g.userData = { neckP, headP, tailP, phase };
  return g;
}
function buildZebra(s, phase) {
  const g = new THREE.Group();
  const body = ellipsoid(0.5, 1.28, 0.88, 0.78, MAT.zebra, 22);
  body.position.set(0, 1.02, 0); g.add(body);
  const neckP = new THREE.Group(); neckP.position.set(0.52, 1.18, 0); g.add(neckP);
  neckP.rotation.z = -0.55;
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.17, 0.62, 12), MAT.zebra);
  neck.position.y = 0.30; neckP.add(neck);
  const mane = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.62, 0.13), MAT.zebraDark);
  mane.position.set(-0.14, 0.32, 0); neckP.add(mane);
  const headP = new THREE.Group(); headP.position.set(0, 0.62, 0); neckP.add(headP);
  headP.rotation.z = 0.5;
  const skull = ellipsoid(0.13, 1.45, 0.85, 0.8, MAT.zebra, 16);
  skull.position.set(0.08, 0, 0); headP.add(skull);
  const muzzle = ellipsoid(0.075, 1.2, 0.85, 0.85, MAT.zebraDark, 12);
  muzzle.position.set(0.22, -0.02, 0); headP.add(muzzle);
  for (const sd of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.032, 0.13, 8), MAT.zebra);
    ear.position.set(-0.03, 0.13, 0.07 * sd); ear.rotation.x = sd * 0.3; headP.add(ear);
    const eye = ellipsoid(0.02, 1, 1, 1, MAT.darkEye, 8); eye.position.set(0.13, 0.045, 0.09 * sd); headP.add(eye);
  }
  const legs = [];
  for (const [lx, lz] of [[0.38, 0.17], [0.38, -0.17], [-0.40, 0.18], [-0.40, -0.18]]) {
    const leg = legPivot(0.050, 0.034, 0.85, MAT.zebra, lx, 0.88, lz);
    g.add(leg); legs.push(leg);
  }
  const tailP = new THREE.Group(); tailP.position.set(-0.62, 1.22, 0); g.add(tailP);
  const tail = new THREE.Mesh(taperedTube([
    new THREE.Vector3(0, 0, 0), new THREE.Vector3(-0.06, -0.35, 0), new THREE.Vector3(-0.04, -0.55, 0.02),
  ], 0.02, 0.01, 6, 8), MAT.zebra);
  tailP.add(tail);
  const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.2, 8), MAT.zebraDark);
  tuft.position.set(-0.04, -0.62, 0.02); tuft.rotation.x = Math.PI; tailP.add(tuft);
  g.scale.setScalar(s);
  g.userData = { neckP, headP, tailP, legs, phase };
  return g;
}

/* elephants — small family crossing the far middle distance (walking in place) */
{
  const spots = [
    [1.2, -10, -36, 0.5], [1.0, -13.8, -39.5, 2.2], [0.66, -8.4, -33, 4.0], [1.08, -17, -43, 1.1],
  ];
  for (const [s, x, z, ph] of spots) {
    const e = buildElephant(s);
    e.position.set(x, groundY(x, z), z);
    e.rotation.y = -0.10;   // profile: crossing left-to-right
    scene.add(e);
    anim.elephants.push({ g: e, u: e.userData, phase: ph });
    const sh = blobShadow(3.4 * s, 5.5 * s, 0.26);
    sh.position.set(x + 1.0, groundY(x, z) + 0.05, z + 1.6 * s);
    scene.add(sh);
  }
}
/* giraffes beneath distant acacias */
for (const [s, x, z, ry, ph] of [[1.15, 4.6, -23, 3.0, 0], [0.95, 7.2, -30, 2.85, 2.6]]) {
  const gf = buildGiraffe(s, ph);
  gf.position.set(x, groundY(x, z), z);
  gf.rotation.y = ry;
  scene.add(gf);
  anim.giraffes.push({ g: gf, u: gf.userData });
  const sh = blobShadow(2.2 * s, 4.2 * s, 0.24);
  sh.position.set(x + 0.7, groundY(x, z) + 0.05, z + 1.2);
  scene.add(sh);
}
/* zebra herd crossing far right-centre */
for (let i = 0; i < 5; i++) {
  const x = 1.5 + i * 2.4 + rr(-0.5, 0.5), z = -45 - i * 1.6 + rr(-1, 1);
  const zb = buildZebra(rr(1.0, 1.18), i * 1.37);
  zb.position.set(x, groundY(x, z), z);
  zb.rotation.y = Math.PI + rr(-0.3, 0.3);   // profile, drifting leftward
  scene.add(zb);
  anim.zebras.push({ g: zb, u: zb.userData });
}

/* birds — small dark silhouettes crossing the sunset */
{
  const birdMat = new THREE.MeshBasicMaterial({ color: 0x2c2230, fog: true, side: THREE.DoubleSide });
  for (let i = 0; i < 7; i++) {
    const b = new THREE.Group();
    const bodyM = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.42, 6), birdMat);
    bodyM.rotation.z = -Math.PI / 2;
    b.add(bodyM);
    const wings = [];
    for (const sd of [-1, 1]) {
      const wp = new THREE.Group();
      const wgeo = new THREE.PlaneGeometry(0.16, 0.55);
      wgeo.translate(0, 0.27 * sd, 0);
      wgeo.rotateX(-Math.PI / 2);
      const wm = new THREE.Mesh(wgeo, birdMat);
      wp.add(wm); b.add(wp); wings.push(wp);
    }
    b.userData = { wings };
    scene.add(b);
    anim.birds.push({ g: b, u: b.userData, off: i * 0.9, lane: rr(-14, 6), h: rr(9, 15), spd: rr(0.85, 1.1) });
  }
}

/* ============================================================
   DUST MOTES drifting in the low light
   ============================================================ */
let dustUniforms;
{
  const N = 260;
  const pos = new Float32Array(N * 3), sd = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    pos[i * 3] = rr(-9, 9); pos[i * 3 + 1] = rr(0.3, 3.2); pos[i * 3 + 2] = rr(-16, 5);
    sd[i] = rnd();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new THREE.BufferAttribute(sd, 1));
  dustUniforms = { uTime: U.uTime, uSunColor: U.uSunColor, uHaze: U.uHaze };
  const m = new THREE.ShaderMaterial({
    uniforms: dustUniforms, transparent: true, depthWrite: false,
    vertexShader: /* glsl */`
      attribute float aSeed; varying float vA; uniform float uTime;
      void main(){
        vec3 p = position;
        float t = uTime * 6.28318 / 25.0;
        p.x += sin(t*2.0 + aSeed*40.0)*0.35 + sin(t*5.0+aSeed*17.0)*0.12;
        p.y += sin(t*3.0 + aSeed*31.0)*0.18;
        p.z += cos(t*1.6 + aSeed*23.0)*0.3;
        vA = 0.35 + 0.65*fract(aSeed*7.31);
        vec4 mv = modelViewMatrix * vec4(p,1.0);
        gl_PointSize = (2.2 + aSeed*3.4) * (120.0 / -mv.z) * 0.09;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      varying float vA; uniform vec3 uSunColor;
      void main(){
        vec2 c = gl_PointCoord - 0.5;
        float d = length(c);
        float a = (1.0 - smoothstep(0.05, 0.5, d)) * vA * 0.26;
        gl_FragColor = vec4(uSunColor*1.5, a);
      }`,
  });
  const pts = new THREE.Points(g, m);
  pts.frustumCulled = false;
  pts.renderOrder = 3;
  scene.add(pts);
}

/* ============================================================
   POST — gentle living-canvas pass: impasto grain + vignette
   ============================================================ */
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const painterPass = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uTime: U.uTime },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: /* glsl */`
    varying vec2 vUv; uniform sampler2D tDiffuse; uniform float uTime;
    float phash(vec2 p){
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }
    float pnoise(vec2 p){
      vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.0-2.0*f);
      return mix(mix(phash(i),phash(i+vec2(1,0)),u.x), mix(phash(i+vec2(0,1)),phash(i+vec2(1,1)),u.x), u.y);
    }
    void main(){
      /* faint canvas weave wobble — the paint breathes very slightly */
      vec2 wob = vec2(pnoise(vUv*180.0) - 0.5, pnoise(vUv*180.0 + 43.0) - 0.5) * 0.0016;
      vec3 col = texture2D(tDiffuse, vUv + wob).rgb;
      float lum = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(vec3(lum), col, 1.14);
      float grain = pnoise(vUv*vec2(1600.0, 950.0)) - 0.5;
      col *= 1.0 + grain*0.055;
      float vig = 1.0 - smoothstep(0.45, 1.25, length(vUv - vec2(0.5, 0.46))*1.35);
      col *= mix(0.78, 1.0, vig);
      gl_FragColor = vec4(col, 1.0);
    }`,
});
composer.addPass(painterPass);
composer.addPass(new OutputPass());

/* ============================================================
   CONTROLS — gentle, bounded orbit around the painting
   ============================================================ */
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.copy(TARGET);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.enablePan = false;
controls.rotateSpeed = 0.45;
controls.zoomSpeed = 0.55;
controls.minDistance = 2.6;
controls.maxDistance = 12;
controls.minPolarAngle = 1.0;
controls.maxPolarAngle = 1.52;
controls.minAzimuthAngle = -0.85;
controls.maxAzimuthAngle = 1.15;
controls.enabled = false; // during the opening dolly

/* ?still=1 jumps straight to the composed frame; ?t=seconds offsets the loop */
const QS = new URLSearchParams(location.search);
const T_OFFSET = parseFloat(QS.get('t') || '0') || 0;
if (QS.get('still')) {
  introDoneHack();
}
function introDoneHack() {
  camera.position.copy(CAM_HOME);
  camera.lookAt(TARGET);
  controls.enabled = true;
  controls.update();
}

let interacted = false;
addEventListener('pointerdown', () => { interacted = true; document.body.classList.add('idle'); }, { once: false });
addEventListener('wheel', () => { interacted = true; }, { passive: true });
setTimeout(() => document.body.classList.add('idle'), 9000);

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
});

/* ============================================================
   ANIMATION — deterministic, 25 s seamless loop
   ============================================================ */
const clock = new THREE.Clock();
let introT = 0;
const INTRO_LEN = 6;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime + T_OFFSET;
  U.uTime.value = t;
  const lt = (t % LOOP) / LOOP;            // loop phase 0..1
  const la = lt * TAU;

  /* opening dolly-in (cancelled by first interaction) */
  if (!interacted && introT < 1 && !QS.get('still')) {
    introT = Math.min(1, introT + dt / INTRO_LEN);
    const e = introT * introT * (3 - 2 * introT);
    camera.position.lerpVectors(CAM_START, CAM_HOME, e);
    camera.lookAt(TARGET);
    if (introT >= 1) controls.enabled = true;
  } else if (!controls.enabled) {
    controls.enabled = true;
  }

  /* ---- child walk cycle: 11 strides per 25 s loop ---- */
  const ph = t * TAU * 11 / LOOP;
  const swing = Math.sin(ph) * 0.40;
  legL.rotation.x = swing;
  legR.rotation.x = -swing;
  kneeL.rotation.x = Math.max(0, Math.sin(ph - 0.9)) * 0.55 + 0.06;
  kneeR.rotation.x = Math.max(0, Math.sin(ph + Math.PI - 0.9)) * 0.55 + 0.06;
  armL.rotation.x = -swing * 0.55 - 0.05;
  armR.rotation.x = -0.55 + Math.sin(ph * 2) * 0.015;
  foreR.rotation.x = -1.05 + Math.sin(ph * 2 + 0.6) * 0.03;
  childG.position.y = childBaseY + Math.abs(Math.sin(ph)) * 0.018;
  childG.rotation.z = Math.sin(ph) * 0.025;
  childG.rotation.x = 0.045 + Math.sin(ph * 2) * 0.008;
  packG.position.y = Math.abs(Math.sin(ph)) * 0.010;
  packG.rotation.x = Math.sin(ph * 2) * 0.02;
  /* head turns now and then toward the elephants */
  const glance = Math.pow(0.5 + 0.5 * Math.sin(la * 2 - 1.1), 3.0);
  headG.rotation.y = 0.42 * glance;
  headG.rotation.x = -0.05 - glance * 0.04 + Math.sin(ph * 2) * 0.012;
  /* scarf tail flutter (vertex wave, baked base positions) */
  {
    const attr = scarfTail.geometry.attributes.position;
    const base = childG.userData.scarfBase;
    for (let i = 0; i < attr.count; i++) {
      const bx = base[i * 3], by = base[i * 3 + 1];
      const hang = THREE.MathUtils.clamp(-by * 2.8, 0, 1);
      attr.setZ(i, Math.sin(t * 2.3 + by * 9.0 + bx * 14.0) * 0.05 * hang - hang * 0.05);
      attr.setX(i, bx + Math.sin(t * 1.7 + by * 7.0) * 0.025 * hang);
    }
    attr.needsUpdate = true;
  }

  /* ---- elephants: slow amble in place ---- */
  for (const e of anim.elephants) {
    const p = e.phase + t * TAU / 9.0;
    e.u.legs[0].rotation.z = Math.sin(p) * 0.16;
    e.u.legs[3].rotation.z = Math.sin(p) * 0.16;
    e.u.legs[1].rotation.z = Math.sin(p + Math.PI) * 0.16;
    e.u.legs[2].rotation.z = Math.sin(p + Math.PI) * 0.16;
    e.u.ears[0].rotation.x = Math.sin(p * 0.5) * 0.16 - 0.05;
    e.u.ears[1].rotation.x = -Math.sin(p * 0.5) * 0.16 + 0.05;
    e.u.trunkP.rotation.z = Math.sin(p * 0.7 + 1.0) * 0.10;
    e.u.trunkP.rotation.y = Math.sin(p * 0.4) * 0.08;
    e.g.position.y = groundY(e.g.position.x, e.g.position.z) + Math.abs(Math.sin(p)) * 0.03;
    e.g.rotation.z = Math.sin(p) * 0.012;
  }
  /* ---- giraffes: head lowering / raising ---- */
  for (const gf of anim.giraffes) {
    const cyc = Math.sin(la + gf.u.phase);
    gf.u.neckP.rotation.z = -0.62 + cyc * 0.10;
    gf.u.headP.rotation.z = 0.62 - cyc * 0.08;
    gf.u.neckP.rotation.y = Math.sin(la * 0.5 + gf.u.phase) * 0.12;
    gf.u.tailP.rotation.x = Math.sin(t * 1.3 + gf.u.phase) * 0.35;
  }
  /* ---- zebras: grazing grazes + tail swishes ---- */
  for (const zb of anim.zebras) {
    const graze = Math.pow(0.5 + 0.5 * Math.sin(la * 2 + zb.u.phase), 2.0);
    zb.u.neckP.rotation.z = -0.55 + graze * 0.42;
    zb.u.headP.rotation.z = 0.5 - graze * 0.30;
    zb.u.tailP.rotation.x = Math.sin(t * 1.8 + zb.u.phase * 3.0) * 0.4;
    zb.u.legs.forEach((l, i) => { l.rotation.z = Math.sin(t * 0.7 + zb.u.phase + i * 1.7) * 0.03; });
  }
  /* ---- birds crossing the sky (exact loop wrap at frame edge) ---- */
  for (const b of anim.birds) {
    const bt = ((lt * b.spd + b.off * 0.045) % 1);
    b.g.position.set(-46 + bt * 92, b.h + Math.sin(bt * 22 + b.off) * 0.8, -58 - b.lane);
    b.g.rotation.y = 0;
    const flap = Math.sin(t * 5.2 + b.off * 7.0) * 0.55;
    b.u.wings[0].rotation.x = flap;
    b.u.wings[1].rotation.x = -flap;
  }

  if (controls.enabled) controls.update();
  composer.render();
}
animate();
