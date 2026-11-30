// 背景のアバター（入口）。対話画面とアバター用コンソールのプレビューの両方で使う。
//
//   const avatar = createAvatar(document.getElementById("bg-layer"), bus);
//   avatar.applySettings({ opacity: 0.4 });   // 見た目・動きの設定（アバター用コンソールから届く）
//   avatar.play("wave");                      // 身振りを1回
//   avatar.setState("thinking");              // idle | listening | transcribing | thinking | speaking
//
// いまは白いガウシアンの点の人形（PointBody）。後で Gaussian-VRM に置き換えるときは、
// 骨（skeleton.js と同じボーン名）に Motion の回転を当てる部分だけを差し替える。

import * as THREE from "three";
import { buildSkeleton } from "./skeleton.js";
import { PointBody } from "./pointbody.js";
import { Motion, MOTION_DEFAULTS } from "./motion.js";
import { GESTURES } from "./gestures.js";

const D = Math.PI / 180;

// 既定値（サーバーの app/avatar_config.py と同じ）
export const AVATAR_DEFAULTS = {
  enabled: true,
  count: 30000, // 点の数
  point_size: 1.0, // 点の大きさ（倍率）
  opacity: 0.35, // 濃さ
  shimmer: 0.35, // きらめき
  fray: 0.3, // ほつれ（点が漂う）
  pos_x: 0.0, // 横の位置（m）
  pos_y: 0.0, // 縦の位置（m）
  scale: 1.0, // 大きさ
  yaw: 0, // 向き（度）
  cam_dist: 4.6, // カメラの距離（m）
  cam_height: 0.72, // カメラの高さ＝見る位置の高さ（m）。小さいほど人形が画面の上へ寄る
  ...MOTION_DEFAULTS,
  cue_farewell: "bow", // 会話の締めくくりでする身振り（"" ならしない）
};

export function createAvatar(container, bus = null) {
  return new Avatar(container, bus);
}

class Avatar {
  constructor(container, bus) {
    this.container = container;
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;display:block";
    container.appendChild(canvas);
    this.canvas = canvas;
    // WebGL が使えないときはここで例外になる（呼び出し側で、アバターなしで続ける）
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, premultipliedAlpha: true });
    this.renderer.setClearColor(0x000000, 0);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.05, 50);

    this.sk = buildSkeleton();
    this.scene.add(this.sk.root);
    this.body = new PointBody(this.sk, AVATAR_DEFAULTS.count);
    this.scene.add(this.body.points);
    this.motion = new Motion(this.sk.bones);

    this.settings = { ...AVATAR_DEFAULTS };
    this.applySettings({});
    if (bus) this._listen(bus);

    this.ro = new ResizeObserver(() => this._resize());
    this.ro.observe(container);
    this._resize();
    this.last = performance.now();
    this.frameMs = 0; // 1フレームの描画にかかった時間（確認用）
    this.renderer.setAnimationLoop((t) => this._frame(t));
  }

  get gestureNames() {
    return Object.keys(GESTURES);
  }

  applySettings(s) {
    Object.assign(this.settings, s || {});
    const S = this.settings;
    this.canvas.style.display = S.enabled ? "block" : "none";
    this.sk.root.position.set(+S.pos_x, +S.pos_y, 0);
    this.sk.root.scale.setScalar(+S.scale);
    this.sk.root.rotation.y = +S.yaw * D;
    this.camera.position.set(0, +S.cam_height, +S.cam_dist);
    this.camera.lookAt(0, +S.cam_height, 0);
    this.body.build(+S.count);
    this.body.setLook({ size: +S.point_size, opacity: +S.opacity, shimmer: +S.shimmer, fray: +S.fray, scale: +S.scale });
    for (const k of Object.keys(MOTION_DEFAULTS)) this.motion.opt[k] = S[k];
  }

  play(name, amp = 1) {
    return this.motion.play(name, amp);
  }
  setState(state) {
    this.motion.setState(state);
  }
  setLevel(rms) {
    this.motion.setLevel(rms);
  }
  /** 調整用：ボーン名 → [x,y,z]（度）を直接当てる。null で解除 */
  debugPose(pose) {
    this.motion.override = pose;
  }

  _listen(bus) {
    bus.on("listening", ({ on }) => this.setState(on ? "listening" : "transcribing"));
    bus.on("transcribing", () => this.setState("transcribing"));
    bus.on("thinking", () => this.setState("thinking"));
    bus.on("speaking-start", () => this.setState("speaking"));
    bus.on("speaking-end", () => this.setState("idle"));
    bus.on("idle", () => this.setState("idle"));
    bus.on("reset", () => this.setState("idle"));
    bus.on("session-end", () => this.setState("idle"));
    bus.on("sentence", () => this.motion.onSentence());
    bus.on("level", ({ rms, source }) => this.setLevel(source === "ai" ? rms : 0));
    bus.on("gesture", ({ name }) => this.play(name));
    bus.on("farewell", () => this.settings.cue_farewell && this.play(this.settings.cue_farewell));
  }

  _resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // 1 m の点が、距離 1 m のときに何画素になるか（点の大きさの計算に使う）
    const px = this.renderer.getDrawingBufferSize(new THREE.Vector2()).y / (2 * Math.tan((this.camera.fov * D) / 2));
    this.body.material.uniforms.uPx.value = px;
  }

  _frame(now) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (!this.settings.enabled) return;
    const t0 = performance.now();
    this.motion.update(dt);
    this.sk.root.updateMatrixWorld(true);
    this.sk.skeleton.update();
    this.body.material.uniforms.uTime.value = now / 1000;
    this.renderer.render(this.scene, this.camera);
    this.frameMs += (performance.now() - t0 - this.frameMs) * 0.1;
  }
}
