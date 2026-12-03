// アバターの動き。いくつかの層を重ねて、毎フレーム各ボーンの回転を決める。
//
// 手書きの姿勢（Mixamo の動きが無いとき。これまでと同じ）
//   1. ふだんの姿勢（腕を下ろす）
//   2. 状態の姿勢（聞いている・考え中・話している）を、重みでなめらかに混ぜる
//   3. 1回だけの身振り（手を振る・おじぎ…）を、入りと抜けをつけて混ぜる
//   4. 呼吸・揺れ・頭のわずかな動き（小さな回転を上から掛ける）
// Mixamo の動きがあるとき（あとのものほど上に掛け合わせる）
//   1. Mixamo の土台の動き（待機・聞いている・考え中・話している）  ┐ mixamo_player.js が
//   2. Mixamo の1回きりの動き（終わったら土台に戻る）              ┘ 代わりの骨（rig.js）を動かす
//      その状態の土台の動きが無ければ、手書きの状態の姿勢を差分として掛ける
//   3. 手書きの身振り（うなずき・会釈など。ふだんの姿勢からの差分として掛ける）
//   4. 声の大きさに合わせた頭の揺れ
//   5. 呼吸と揺れ（Mixamo の待機と二重になるので、mixamo_breath の倍率で弱める）
//   毎フレーム「ミキサーが決めた回転」から計算し直す（前のフレームの結果に積み重ねない）。
//   Mixamo の重み（0〜1）で、手書きの姿勢となめらかに切り替える。
// 出力は「ボーン名 → 回転（親に対する回転）」と腰の位置。点の人形でも、後の Gaussian-VRM でも同じ。

import * as THREE from "three";
import { BONE_NAMES } from "./skeleton.js";
import { GESTURES, POSES, TALK_BEATS, eulerOrder } from "./gestures.js";

const D = Math.PI / 180;
const X_AXIS = new THREE.Vector3(1, 0, 0);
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
// 身振り → ボーンごとの [時刻, 回転] の並び。dtracks は、ふだんの姿勢からの差分（Mixamo の上に掛けるとき用）
function compileGesture(g, base) {
  const tracks = {};
  for (const [t, pose] of g.keys) {
    for (const [bone, e] of Object.entries(pose)) (tracks[bone] ??= []).push([t, toQuat(bone, e)]);
  }
  const dtracks = {};
  for (const [bone, tr] of Object.entries(tracks)) dtracks[bone] = tr.map(([t, q]) => [t, delta(base, bone, q)]);
  return { ...g, tracks, dtracks };
}
// ふだんの姿勢からの差分：base⁻¹ × q（ふだんの姿勢に右から掛けると q になる回転）
function delta(base, bone, q) {
  return base[bone] ? base[bone].clone().invert().multiply(q) : q.clone();
}
function deltaPose(base, pose) {
  const out = {};
  for (const [bone, q] of Object.entries(pose)) out[bone] = delta(base, bone, q);
  return out;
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
  // Mixamo の動き（motions/motions.json の FBX）があるとき
  mixamo: true, // Mixamo の動きを使う（オフなら、FBX があっても手書きの姿勢で動く）
  root_motion: "vertical", // 腰の位置：vertical＝上下だけ動かす / none＝動かさない（展示でその場から動かないように）
  mixamo_breath: 0.3, // 手書きの呼吸と揺れを、Mixamo の土台の上にどれだけ重ねるか（倍率）
  head_sway_alpha: 0.85, // 声の大きさで頭を揺らす：なめらかさ α（θ_t = α θ_{t−1} + (1−α) k r_t）
  head_sway_deg: 6, // 声の大きさで頭を揺らす：最大の角度 k（度）
};

export class Motion {
  /** bones：ボーン名 → THREE.Object3D（回転を書き込む先。rig.js の displayBones() で作る）
   *  rig・player：代わりの骨と Mixamo の動き（無ければ、手書きの姿勢だけで動く） */
  constructor(bones, rig = null, player = null) {
    this.bones = bones;
    this.rig = rig;
    this.player = player;
    this.poses = Object.fromEntries(Object.entries(POSES).map(([k, p]) => [k, compilePose(p)]));
    this.dposes = Object.fromEntries(Object.entries(this.poses).map(([k, p]) => [k, deltaPose(this.poses.base, p)]));
    this.gestures = Object.fromEntries(Object.entries(GESTURES).map(([k, g]) => [k, compileGesture(g, this.poses.base)]));
    // 腰の位置：表示するものの骨の、はじめの位置。代わりの骨との腰の高さの比で、動きの大きさを合わせる
    this.hipsRest = bones.hips ? bones.hips.position.clone() : null;
    this.hipsScale = rig && this.hipsRest ? this.hipsRest.y / rig.hipsHeight : 1;
    this.sway = 0; // 声の大きさで頭を揺らす角度 θ（度）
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
    this._m = new THREE.Quaternion();
    this._d = new THREE.Quaternion();
    this._id = new THREE.Quaternion();
  }

  setState(s) {
    this.state = s;
  }
  setLevel(rms) {
    this.levelTarget = rms;
  }

  /** 身振りを1回再生する。名前が Mixamo の1回きりの動きにあればそれを、無ければ手書きの身振りを使う。
   *  再生中の手書きの身振りは、なめらかに抜けていく */
  play(name, amp = 1) {
    if (this.player?.play(name)) return true;
    const g = this.gestures[name];
    if (!g) return false;
    for (const a of this.active) if (a.out == null) a.out = a.t;
    this.active.push({ name, g, t: 0, amp, out: null });
    return true;
  }

  /** 文が1つ読み上げられ始めた：話している最中なら、ときどき小さな身振りをする */
  onSentence() {
    if (this.state !== "speaking") return;
    if (this.player?.talking) return; // Mixamo の「話している」動きがあるときは、手書きの小さな身振りを重ねない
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

    // Mixamo の動きの重み（0 なら、これまでどおり手書きの姿勢だけ。1 なら Mixamo の動きだけ）
    const mw = this.rig && this.player ? this.player.weight : 0;
    // 声の大きさで頭を揺らす：θ_t = α θ_{t−1} + (1−α) k r_t（α は 60fps のときの値。フレームの長さに合わせる）
    const alpha = Math.pow(Math.min(0.995, Math.max(0, o.head_sway_alpha)), dt * 60);
    this.sway = alpha * this.sway + (1 - alpha) * o.head_sway_deg * this.levelTarget;

    for (const name of BONE_NAMES) {
      const bone = this.bones[name];
      if (!bone) continue;
      const q = this._q;
      if (mw < 0.999) this._handPose(q, name, t, b, breath, lv);
      if (mw > 0.001) {
        const qm = this._mixPose(this._m, name, t, b * o.mixamo_breath, breath);
        if (mw >= 0.999) q.copy(qm);
        else q.slerp(qm, mw);
      }
      if (this.override?.[name]) q.copy(toQuat(name, this.override[name]));
      bone.quaternion.copy(q);
    }

    // 腰の位置（Mixamo の動きのときだけ動く。root_motion が none なら動かさない、vertical なら上下だけ）
    if (this.hipsRest) {
      const hips = this.bones.hips;
      hips.position.copy(this.hipsRest);
      if (mw > 0.001 && o.root_motion === "vertical") {
        hips.position.y += (this.rig.bones.hips.position.y - this.rig.hipsRest.y) * this.hipsScale * mw;
      }
    }
  }

  /** 手書きの姿勢（これまでと同じ計算） */
  _handPose(q, name, t, b, breath, lv) {
    const { base, listen, think, talk } = this.poses;
    q.copy(base[name] ?? this._id);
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
    return q;
  }

  /** Mixamo の動き（代わりの骨の回転）の上に、手書きの身振り・頭の揺れ・弱めた呼吸を掛け合わせる */
  _mixPose(q, name, t, b, breath) {
    q.copy(this.rig.bones[name].quaternion); // ミキサーが決めた回転（毎フレームここから計算し直す）

    // その状態の土台の動きが Mixamo に無ければ、手書きの状態の姿勢を差分として掛ける
    for (const st of ["talk", "listen", "think"]) {
      const w = this.w[st];
      const d = this.dposes[st][name];
      if (d && w > 0.001 && !this.player.hasOwnLoop(st)) q.multiply(this._d.identity().slerp(d, Math.min(1, w)));
    }
    // 手書きの身振り（ふだんの姿勢からの差分）
    for (const a of this.active) {
      const tr = a.g.dtracks[name];
      if (!tr) continue;
      const [fi, fo] = a.g.fade;
      let w = smooth(a.t / fi) * (1 - smooth((a.t - (a.g.dur - fo)) / fo)) * a.amp;
      if (a.out != null) w *= 1 - smooth((a.t - a.out) / 0.45);
      if (w > 0.001) q.multiply(this._d.identity().slerp(sample(tr, a.t, this._g), Math.min(1, w)));
    }
    // 声の大きさに合わせた頭の揺れ（うなずく向き）
    if (name === "head" && Math.abs(this.sway) > 1e-4) q.multiply(this._o.setFromAxisAngle(X_AXIS, this.sway * D));

    // 呼吸と揺れ（弱めて重ねる。声との連動は、上の頭の揺れに任せる）
    let x = 0, y = 0, z = 0;
    switch (name) {
      case "hips": z = 1.0 * wobble(t, 1) * b; y = 1.5 * wobble(t, 2) * b; break;
      case "spine": z = -0.7 * wobble(t, 1) * b; y = 1.0 * wobble(t, 3) * b; break;
      case "chest": x = 1.1 * breath * b; break;
      case "upperChest": x = 0.7 * breath * b; break;
      case "neck": x = -0.8 * breath * b; break;
      case "head": x = 2.0 * wobble(t, 4) * b; y = 3.0 * wobble(t, 5) * b; z = 1.5 * wobble(t, 6) * b; break;
      case "leftShoulder": z = 0.8 * breath * b; break;
      case "rightShoulder": z = -0.8 * breath * b; break;
      case "leftUpperArm": x = 1.2 * wobble(t, 7) * b; break;
      case "rightUpperArm": x = 1.2 * wobble(t, 8) * b; break;
    }
    if (x || y || z) q.multiply(this._o.setFromEuler(_e.set(x * D, y * D, z * D, eulerOrder(name))));
    return q;
  }
}
