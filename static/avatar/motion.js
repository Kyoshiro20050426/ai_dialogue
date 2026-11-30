// アバターの動き。いくつかの層を足し合わせて、毎フレーム各ボーンの回転を決める。
//   1. ふだんの姿勢（腕を下ろす）
//   2. 状態の姿勢（聞いている・考え中・話している）を、重みでなめらかに混ぜる
//   3. 1回だけの身振り（手を振る・おじぎ…）を、入りと抜けをつけて混ぜる
//   4. 呼吸・揺れ・頭のわずかな動き（小さな回転を上から掛ける）
// 出力は「ボーン名 → 回転（親に対する回転）」。点の人形でも、後の Gaussian-VRM でも同じ。

import * as THREE from "three";
import { BONE_NAMES } from "./skeleton.js";
import { GESTURES, POSES, TALK_BEATS, eulerOrder } from "./gestures.js";

const D = Math.PI / 180;
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const _e = new THREE.Euler();

function toQuat(bone, [x, y, z]) {
  return new THREE.Quaternion().setFromEuler(_e.set(x * D, y * D, z * D, eulerOrder(bone)));
}
function compilePose(pose) {
  const out = {};
  for (const [bone, e] of Object.entries(pose)) out[bone] = toQuat(bone, e);
  return out;
}
// 身振り → ボーンごとの [時刻, 回転] の並び
function compileGesture(g) {
  const tracks = {};
  for (const [t, pose] of g.keys) {
    for (const [bone, e] of Object.entries(pose)) (tracks[bone] ??= []).push([t, toQuat(bone, e)]);
  }
  return { ...g, tracks };
}
function sample(track, t, out) {
  if (t <= track[0][0]) return out.copy(track[0][1]);
  const last = track[track.length - 1];
  if (t >= last[0]) return out.copy(last[1]);
  for (let i = 0; i < track.length - 1; i++) {
    const [t0, q0] = track[i];
    const [t1, q1] = track[i + 1];
    if (t < t1) return out.slerpQuaternions(q0, q1, smooth((t - t0) / (t1 - t0)));
  }
  return out.copy(last[1]);
}
// なめらかなゆらぎ（周波数の違う正弦波の和）
const wobble = (t, k) => 0.6 * Math.sin(t * (0.31 + 0.07 * k) + k * 1.7) + 0.4 * Math.sin(t * (0.73 + 0.11 * k) + k * 4.1);

export const MOTION_DEFAULTS = {
  breath: 1, // 呼吸と揺れの大きさ
  talk_freq: 0.6, // 話しているとき、文ごとに小さな身振りをする確率
  level_link: 0.5, // 声の大きさと動きの連動
  gesture_speed: 1, // 身振りの速さ
  state_poses: true, // 聞いている・考え中の姿勢をとる
};

export class Motion {
  /** bones：ボーン名 → THREE.Object3D（回転を書き込む先） */
  constructor(bones) {
    this.bones = bones;
    this.poses = Object.fromEntries(Object.entries(POSES).map(([k, p]) => [k, compilePose(p)]));
    this.gestures = Object.fromEntries(Object.entries(GESTURES).map(([k, g]) => [k, compileGesture(g)]));
    this.active = []; // 再生中の身振り { name, g, t, amp, out }
    this.state = "idle";
    this.w = { listen: 0, think: 0, talk: 0 };
    this.level = 0;
    this.levelTarget = 0;
    this.time = 0;
    this.opt = { ...MOTION_DEFAULTS };
    this.override = null; // 調整用：ボーン名 → [x,y,z] を直接当てる（aiAvatar.debugPose）
    this._q = new THREE.Quaternion();
    this._g = new THREE.Quaternion();
    this._o = new THREE.Quaternion();
    this._id = new THREE.Quaternion();
  }

  setState(s) {
    this.state = s;
  }
  setLevel(rms) {
    this.levelTarget = rms;
  }

  /** 身振りを1回再生する。再生中のものは、なめらかに抜けていく */
  play(name, amp = 1) {
    const g = this.gestures[name];
    if (!g) return false;
    for (const a of this.active) if (a.out == null) a.out = a.t;
    this.active.push({ name, g, t: 0, amp, out: null });
    return true;
  }

  /** 文が1つ読み上げられ始めた：話している最中なら、ときどき小さな身振りをする */
  onSentence() {
    if (this.state !== "speaking") return;
    const busy = this.active.some((a) => a.out == null && a.t < a.g.dur - a.g.fade[1]);
    if (busy || Math.random() >= this.opt.talk_freq) return;
    const choices = TALK_BEATS.filter((n) => !this.active.some((a) => a.name === n));
    const name = choices[Math.floor(Math.random() * choices.length)];
    this.play(name, 0.65 + 0.35 * Math.min(1, this.level * 3 * this.opt.level_link + 0.3));
  }

  update(dt) {
    this.time += dt;
    const t = this.time;
    const o = this.opt;

    // 再生中の身振りを進め、終わったものを外す
    for (const a of this.active) a.t += dt * o.gesture_speed;
    this.active = this.active.filter((a) => a.t < a.g.dur && (a.out == null || a.t - a.out < 0.45));

    // 状態の重みを目標へ近づける
    const st = this.state;
    const target = {
      listen: o.state_poses && st === "listening" ? 1 : 0,
      think: o.state_poses && (st === "thinking" || st === "transcribing") ? 1 : 0,
      talk: st === "speaking" ? 0.7 : 0,
    };
    const k = 1 - Math.exp(-dt * 2.6);
    for (const n in target) this.w[n] += (target[n] - this.w[n]) * k;
    this.level += (this.levelTarget - this.level) * (1 - Math.exp(-dt * (this.levelTarget > this.level ? 18 : 6)));

    const b = o.breath;
    const breath = Math.sin((t * Math.PI * 2) / 4.2);
    const lv = this.level * o.level_link;
    const { base, listen, think, talk } = this.poses;

    for (const name of BONE_NAMES) {
      const bone = this.bones[name];
      if (!bone) continue;
      const q = this._q.copy(base[name] ?? this._id);
      if (talk[name] && this.w.talk > 0.001) q.slerp(talk[name], this.w.talk);
      if (listen[name] && this.w.listen > 0.001) q.slerp(listen[name], this.w.listen);
      if (think[name] && this.w.think > 0.001) q.slerp(think[name], this.w.think);

      for (const a of this.active) {
        const tr = a.g.tracks[name];
        if (!tr) continue;
        const [fi, fo] = a.g.fade;
        let w = smooth(a.t / fi) * (1 - smooth((a.t - (a.g.dur - fo)) / fo)) * a.amp;
        if (a.out != null) w *= 1 - smooth((a.t - a.out) / 0.45);
        if (w > 0.001) q.slerp(sample(tr, a.t, this._g), Math.min(1, w));
      }

      // 呼吸・揺れ・頭のわずかな動き（度）
      let x = 0, y = 0, z = 0;
      switch (name) {
        case "hips": z = 1.0 * wobble(t, 1) * b; y = 1.5 * wobble(t, 2) * b; break;
        case "spine": z = -0.7 * wobble(t, 1) * b; y = 1.0 * wobble(t, 3) * b; break;
        case "chest": x = 1.1 * breath * b; break;
        case "upperChest": x = 0.7 * breath * b; break;
        case "neck": x = -0.8 * breath * b; break;
        case "head":
          x = (2.0 * wobble(t, 4) + 4 * lv * Math.sin(t * 7.3)) * b;
          y = 3.0 * wobble(t, 5) * b;
          z = 1.5 * wobble(t, 6) * b;
          break;
        case "leftShoulder": z = 0.8 * breath * b; break;
        case "rightShoulder": z = -0.8 * breath * b; break;
        case "leftUpperArm": x = 1.2 * wobble(t, 7) * b; break;
        case "rightUpperArm": x = 1.2 * wobble(t, 8) * b; break;
        case "leftLowerArm": y = -6 * lv * this.w.talk; break;
        case "rightLowerArm": y = 6 * lv * this.w.talk; break;
      }
      if (x || y || z) q.multiply(this._o.setFromEuler(_e.set(x * D, y * D, z * D, eulerOrder(name))));
      if (this.override?.[name]) q.copy(toQuat(name, this.override[name]));
      bone.quaternion.copy(q);
    }
  }
}
