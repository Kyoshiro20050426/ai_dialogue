// 白いガウシアンの点でできた人形（試作）。
//   ・体の部位（頭・胴・腕・脚・手・足）の表面とその少し内側に点を置く
//   ・各点は2本の骨とその重みを持ち、GPUの上で骨に合わせて動く（スキニング）
//   ・1点は「中心が明るく、外へなめらかに消える」丸（ガウシアン）。加算合成で重ねる
// 後で Gaussian-VRM に置き換えるときは、このファイルの代わりに .gvrm の点を使う。

import * as THREE from "three";
import { BONE_INDEX as BI, BONE_NAMES } from "./skeleton.js";

const V3 = THREE.Vector3;

// 同じ数なら毎回同じ配置になる乱数（mulberry32：Tommy Ettinger、パブリックドメイン）
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 関節の近くでは、隣の骨と重みを分け合う（なめらかに曲がるように）
function segBones(t, bone, parent, child) {
  if (parent && t < 0.22) return [bone, parent, 0.5 * (1 - t / 0.22)];
  if (child && t > 0.78) return [bone, child, (0.5 * (t - 0.78)) / 0.22];
  return [bone, bone, 0];
}

// 胴の断面（高さ → 横幅の半分・奥行きの半分）
const TORSO = [
  // y,    rx,    rz
  [0.8, 0.148, 0.095],
  [0.88, 0.165, 0.105],
  [0.98, 0.14, 0.09],
  [1.06, 0.128, 0.085],
  [1.18, 0.148, 0.1],
  [1.28, 0.158, 0.1],
  [1.36, 0.172, 0.085],
  [1.42, 0.118, 0.068],
  [1.46, 0.06, 0.05],
];
const TORSO_BONES = [
  ["hips", 0.92, 1.02],
  ["spine", 1.02, 1.14],
  ["chest", 1.14, 1.26],
  ["upperChest", 1.26, 1.4],
];

function lerpTable(y) {
  for (let i = 0; i < TORSO.length - 1; i++) {
    const [y0, a0, b0] = TORSO[i];
    const [y1, a1, b1] = TORSO[i + 1];
    if (y <= y1) {
      const u = Math.max(0, (y - y0) / (y1 - y0));
      return [a0 + (a1 - a0) * u, b0 + (b1 - b0) * u];
    }
  }
  const last = TORSO[TORSO.length - 1];
  return [last[1], last[2]];
}

/** 点の配置を作る。rest：各ボーンの基準の世界座標 */
export function samplePoints(rest, count, seed = 7) {
  const R = rng(seed);
  const pos = new Float32Array(count * 3);
  const skin = new Float32Array(count * 2);
  const skinW = new Float32Array(count);
  const size = new Float32Array(count);
  const seeds = new Float32Array(count);
  const bright = new Float32Array(count);
  let n = 0;

  const push = (x, y, z, b0, b1, w) => {
    if (n >= count) return;
    pos[n * 3] = x;
    pos[n * 3 + 1] = y;
    pos[n * 3 + 2] = z;
    skin[n * 2] = BI[b0];
    skin[n * 2 + 1] = BI[b1];
    skinW[n] = w;
    const r = R();
    size[n] = 0.006 + 0.017 * r * r * r; // 小さい点が多く、大きい点が少し
    seeds[n] = R();
    bright[n] = 0.55 + 0.45 * R();
    n++;
  };
  const shell = () => 0.8 + 0.2 * Math.sqrt(R()); // 大半は表面、少しは内側

  // --- 部位ごとの点の置き方
  const capsule = (A, B, r0, r1, bone, parent, child) => {
    const d = new V3().subVectors(B, A);
    const L = d.length();
    d.divideScalar(L);
    const up = Math.abs(d.y) < 0.9 ? new V3(0, 1, 0) : new V3(1, 0, 0);
    const u = new V3().crossVectors(d, up).normalize();
    const v = new V3().crossVectors(d, u);
    const p = new V3();
    return () => {
      const t = -0.08 + 1.16 * R();
      const tc = Math.min(1, Math.max(0, t));
      let r = r0 + (r1 - r0) * tc;
      const over = t < 0 ? -t * L : t > 1 ? (t - 1) * L : 0;
      if (over) r = Math.sqrt(Math.max(0, r * r - over * over * 2));
      const a = R() * Math.PI * 2;
      const rr = r * shell();
      p.copy(A).addScaledVector(d, t * L).addScaledVector(u, Math.cos(a) * rr).addScaledVector(v, Math.sin(a) * rr);
      const [b0, b1, w] = segBones(tc, bone, parent, child);
      push(p.x, p.y, p.z, b0, b1, w);
    };
  };

  const ellipsoid = (C, ra, rb, rc, bone, keep = null) => () => {
    for (let k = 0; k < 8; k++) {
      let x = R() * 2 - 1, y = R() * 2 - 1, z = R() * 2 - 1;
      const l = Math.hypot(x, y, z);
      if (l > 1 || l < 1e-3) continue;
      x /= l; y /= l; z /= l;
      if (keep && !keep(x, y, z)) continue;
      const s = shell();
      push(C.x + x * ra * s, C.y + y * rb * s, C.z + z * rc * s, bone, bone, 0);
      return;
    }
  };

  const torso = () => {
    const y = 0.8 + R() * 0.66;
    const [rx, rz] = lerpTable(y);
    const a = R() * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a);
    const sh = shell();
    const x = rx * Math.sign(c) * Math.abs(c) ** 0.8 * sh;
    const chestFront = y > 1.1 && y < 1.32 && s > 0 ? 0.012 : 0; // 胸の前を少しふくらませる
    const z = (rz * Math.sign(s) * Math.abs(s) ** 0.8 + chestFront * s) * sh;
    // 高さで骨を決め、継ぎ目では隣と混ぜる
    let b0 = "hips", b1 = "hips", w = 0;
    for (let i = 0; i < TORSO_BONES.length; i++) {
      const [name, y0, y1] = TORSO_BONES[i];
      if (y < y1 || i === TORSO_BONES.length - 1) {
        const t = Math.min(1, Math.max(0, (y - y0) / (y1 - y0)));
        const prev = i > 0 ? TORSO_BONES[i - 1][0] : null;
        const next = i < TORSO_BONES.length - 1 ? TORSO_BONES[i + 1][0] : null;
        [b0, b1, w] = segBones(y < y0 && i === 0 ? 0.5 : t, name, prev, next);
        break;
      }
    }
    // 肩の上は肩の骨と、腰の下の両脇は脚の骨と混ぜる
    const side = x >= 0 ? "left" : "right";
    if (y > 1.3 && Math.abs(x) > 0.1) {
      b0 = "upperChest"; b1 = `${side}Shoulder`; w = Math.min(1, (Math.abs(x) - 0.1) / 0.07) * 0.6;
    } else if (y < 0.88 && Math.abs(x) > 0.03) {
      b0 = "hips"; b1 = `${side}UpperLeg`; w = Math.min(1, (0.88 - y) / 0.08) * 0.5;
    }
    push(x, y, z, b0, b1, w);
  };

  const hand = (side) => {
    const s = side === "left" ? 1 : -1;
    const H = rest[`${side}Hand`];
    const fingers = [-0.03, -0.01, 0.01, 0.03].map((dz, i) =>
      capsule(new V3(H.x + s * 0.095, H.y, H.z + dz), new V3(H.x + s * (0.17 - Math.abs(i - 1.5) * 0.012), H.y, H.z + dz * 1.1),
        0.0095, 0.0075, `${side}Hand`, null, null));
    const thumb = capsule(new V3(H.x + s * 0.02, H.y - 0.005, H.z + 0.035), new V3(H.x + s * 0.075, H.y - 0.01, H.z + 0.07),
      0.011, 0.008, `${side}Hand`, null, null);
    return () => {
      const r = R();
      if (r < 0.45) {
        // 手のひら（平たい箱の表面）
        const u = R();
        const x = H.x + s * u * 0.1;
        let y = (R() * 2 - 1) * 0.016, z = (R() * 2 - 1) * 0.043;
        if (R() < 0.7) y = Math.sign(y || 1) * 0.016; else z = Math.sign(z || 1) * 0.043;
        const [b0, b1, w] = u < 0.2 ? [`${side}Hand`, `${side}LowerArm`, 0.5 * (1 - u / 0.2)] : [`${side}Hand`, `${side}Hand`, 0];
        push(x, H.y + y, H.z + z, b0, b1, w);
      } else if (r < 0.9) fingers[Math.floor(R() * 4)]();
      else thumb();
    };
  };

  const foot = (side) => {
    const F = rest[`${side}Foot`];
    return () => {
      const z = -0.05 + R() * 0.23;
      const h = 0.09 * (1 - Math.max(0, z - 0.05) / 0.25);
      let x = (R() * 2 - 1) * 0.045, y = R() * h;
      if (R() < 0.6) x = Math.sign(x || 1) * 0.045; else y = h;
      const w = y > 0.06 ? 0.4 : 0;
      push(F.x + x, y, F.z + z, `${side}Foot`, w ? `${side}LowerLeg` : `${side}Foot`, w);
    };
  };

  // --- 部位と点の割合
  const parts = [];
  const add = (share, fn) => parts.push([share, fn]);
  const headC = new V3(rest.head.x, rest.head.y + 0.11, rest.head.z + 0.01);
  add(0.085, ellipsoid(headC, 0.083, 0.108, 0.095, "head"));
  // 髪のふくらみ（頭の上と後ろ）
  add(0.03, ellipsoid(new V3(headC.x, headC.y + 0.012, headC.z - 0.012), 0.092, 0.112, 0.1, "head", (x, y, z) => y > -0.1 && z < 0.35));
  // 鼻
  add(0.003, ellipsoid(new V3(headC.x, headC.y - 0.015, headC.z + 0.094), 0.012, 0.025, 0.014, "head"));
  add(0.02, capsule(rest.neck, new V3(rest.head.x, rest.head.y + 0.03, rest.head.z), 0.047, 0.043, "neck", "upperChest", "head"));
  add(0.33, torso);
  for (const side of ["left", "right"]) {
    add(0.012, ellipsoid(rest[`${side}UpperArm`], 0.058, 0.055, 0.055, `${side}UpperArm`));
    add(0.048, capsule(rest[`${side}UpperArm`], rest[`${side}LowerArm`], 0.048, 0.04, `${side}UpperArm`, `${side}Shoulder`, `${side}LowerArm`));
    add(0.038, capsule(rest[`${side}LowerArm`], rest[`${side}Hand`], 0.038, 0.029, `${side}LowerArm`, `${side}UpperArm`, `${side}Hand`));
    add(0.026, hand(side));
    add(0.07, capsule(rest[`${side}UpperLeg`], rest[`${side}LowerLeg`], 0.078, 0.055, `${side}UpperLeg`, "hips", `${side}LowerLeg`));
    add(0.05, capsule(rest[`${side}LowerLeg`], rest[`${side}Foot`], 0.052, 0.036, `${side}LowerLeg`, `${side}UpperLeg`, `${side}Foot`));
    add(0.02, foot(side));
  }
  const total = parts.reduce((a, [s]) => a + s, 0);
  for (const [share, fn] of parts) {
    const k = Math.round((share / total) * count);
    for (let i = 0; i < k * 1.02 && n < count; i++) fn();
  }
  while (n < count) torso();
  return { pos, skin, skinW, size, seeds, bright };
}

const VERT = /* glsl */ `
uniform mat4 bones[NB];
uniform float uTime, uPx, uSize, uShimmer, uFray, uScale;
attribute vec2 skin;
attribute float skinW;
attribute float aSize;
attribute float aSeed;
attribute float aBright;
varying float vA;
void main() {
  vec4 p = vec4(position, 1.0);
  vec4 w = bones[int(skin.x)] * p * (1.0 - skinW) + bones[int(skin.y)] * p * skinW;
  float ph = aSeed * 6.2831853;
  // ほつれ：ほとんどの点はわずかに、ごく一部の点は大きく漂う
  float far = pow(fract(aSeed * 97.13), 14.0);
  vec3 dr = vec3(sin(uTime * 0.43 + ph * 3.0), sin(uTime * 0.37 + ph * 5.0) + 0.5 * far, cos(uTime * 0.31 + ph * 7.0));
  w.xyz += dr * uFray * (0.003 + 0.12 * far) * uScale;
  vec4 mv = viewMatrix * w;
  gl_Position = projectionMatrix * mv;
  gl_PointSize = max(1.0, aSize * uSize * uScale * uPx / max(0.1, -mv.z));
  // きらめき：点ごとに明るさがゆっくり揺れる
  float tw = 0.5 + 0.5 * sin(uTime * (0.6 + 1.7 * fract(aSeed * 13.7)) + ph * 11.0);
  vA = aBright * (1.0 - uShimmer * tw) * (1.0 - 0.6 * far * uFray);
}`;

const FRAG = /* glsl */ `
uniform float uOpacity;
varying float vA;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;
  float a = exp(-4.0 * r2) * vA * uOpacity;
  gl_FragColor = vec4(a, a, a, a);
}`;

export class PointBody {
  /** sk：buildSkeleton() の戻り値 */
  constructor(sk, count = 30000) {
    this.sk = sk;
    this.material = new THREE.ShaderMaterial({
      defines: { NB: BONE_NAMES.length },
      uniforms: {
        bones: { value: sk.skeleton.boneMatrices },
        uTime: { value: 0 },
        uPx: { value: 1000 },
        uSize: { value: 1 },
        uScale: { value: 1 },
        uOpacity: { value: 0.1 },
        uShimmer: { value: 0.35 },
        uFray: { value: 0.3 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
    });
    this.points = new THREE.Points(new THREE.BufferGeometry(), this.material);
    this.points.frustumCulled = false;
    this.count = 0;
    this.build(count);
  }

  build(count) {
    count = Math.max(1000, Math.min(200000, Math.round(count)));
    if (count === this.count) return;
    this.count = count;
    const d = samplePoints(this.sk.rest, count);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(d.pos, 3));
    g.setAttribute("skin", new THREE.BufferAttribute(d.skin, 2));
    g.setAttribute("skinW", new THREE.BufferAttribute(d.skinW, 1));
    g.setAttribute("aSize", new THREE.BufferAttribute(d.size, 1));
    g.setAttribute("aSeed", new THREE.BufferAttribute(d.seeds, 1));
    g.setAttribute("aBright", new THREE.BufferAttribute(d.bright, 1));
    this.points.geometry.dispose();
    this.points.geometry = g;
  }

  /** 見た目：size（点の大きさの倍率）、opacity（濃さ）、shimmer（きらめき）、fray（ほつれ） */
  setLook({ size, opacity, shimmer, fray, scale }) {
    const u = this.material.uniforms;
    if (size != null) u.uSize.value = size;
    // 点が重なる分を見込んで、1点あたりの濃さは小さめにする（数が増えても全体の明るさが変わりにくいように）
    if (opacity != null) u.uOpacity.value = opacity * 0.42 * Math.sqrt(30000 / this.count);
    if (shimmer != null) u.uShimmer.value = shimmer;
    if (fray != null) u.uFray.value = fray;
    if (scale != null) u.uScale.value = scale;
  }
}
