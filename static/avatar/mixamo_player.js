// Mixamo の動き：一覧（motions/motions.json）を読み込み、AnimationMixer で代わりの骨（rig.js）を動かす。
//
//   ・土台の動き（loop）：状態（待機・聞いている・考え中・話している）ごとに、クロスフェードで切り替える。
//     その状態の動きが無ければ、待機（idle）の動きを使う。待機も無ければ、手書きの姿勢で動く（weight が 0 になる）
//     話している（talk）の動きが何本かあれば、話し始めるたびに順に替える
//   ・1回きりの動き（once）：LoopOnce と clampWhenFinished で再生し、finished で土台に戻す。
//     最中に次の1回きりの動きが来たら、新しい方に切り替える
//   ・weight（0〜1）は、Mixamo の動きが体をどれだけ動かしているか。motion.js が、手書きの姿勢と混ぜるのに使う
// 動きのファイルは起動時にすべて読み込む（会話中にファイルを読まない）。

import * as THREE from "three";
import { loadMixamoClip } from "./mixamo.js";

// アバターの状態 → 土台の動きの役割
const ROLE_OF_STATE = { idle: "idle", listening: "listen", transcribing: "think", thinking: "think", speaking: "talk" };
// motions.json の role（loop のとき）。日本語の書き方も受け付ける
const ROLES = {
  idle: "idle", 待機: "idle",
  listen: "listen", 聞いている: "listen",
  think: "think", 考え中: "think",
  talk: "talk", 話している: "talk",
};
const num = (x, d) => (Number.isFinite(Number(x)) && x !== "" && x != null ? Number(x) : d);

/** 動きの一覧を読み、FBX をすべて AnimationClip にする。
 *  list：一覧の URL（既定はサーバーの /api/motions。motions/motions.json に、ファイルがあるか exists を足したもの）
 *  base：FBX を置いた場所の URL
 *  ファイルが無いもの（exists が false）は読みに行かずに missing へ、読めないものは failed へ入れて飛ばす */
export async function loadMotionLibrary(rig, { list: listUrl = "/api/motions", base = "/motions/" } = {}) {
  const lib = { loops: { idle: [], listen: [], think: [], talk: [] }, once: {}, loaded: [], missing: [], failed: [], listed: 0 };
  let list = {};
  try {
    const res = await fetch(listUrl, { cache: "no-store" });
    if (!res.ok) throw new Error(`${res.status}`);
    list = (await res.json()).motions ?? {};
  } catch (e) {
    lib.error = `動きの一覧（${listUrl}）を読めませんでした：${e.message ?? e}`;
    return lib;
  }
  const dir = base.endsWith("/") ? base : base + "/";
  let entries = Object.entries(list).filter(([, m]) => m && m.file);
  lib.listed = entries.length;
  for (const [name, m] of entries) if (m.exists === false) lib.missing.push({ name, file: m.file });
  if (lib.missing.length) console.warn(`[motions] ファイルが無いので飛ばします：${lib.missing.map((m) => `${m.name}（${m.file}）`).join("、")}`);
  entries = entries.filter(([, m]) => m.exists !== false);
  const results = await Promise.all(
    entries.map(async ([name, m], order) => {
      const type = m.type === "loop" ? "loop" : "once";
      const role = type === "loop" ? ROLES[String(m.role ?? "").trim()] ?? ROLES[name] : String(m.role ?? "");
      if (type === "loop" && !role) return { name, file: m.file, error: "loop の role が idle・listen・think・talk のどれでもありません" };
      try {
        const clip = await loadMixamoClip(dir + m.file.split("/").map(encodeURIComponent).join("/"), rig, name);
        return { name, order, type, role, clip, file: m.file,
                 fade: Math.max(0.05, num(m.fade, type === "loop" ? 0.5 : 0.3)), speed: num(m.speed, 1) || 1 };
      } catch (e) {
        return { name, file: m.file, error: e?.message ?? String(e) };
      }
    }),
  );
  for (const r of results) {
    if (r.error) {
      console.warn(`[motions] ${r.name}（${r.file}）を使いません：${r.error}`);
      lib.failed.push({ name: r.name, file: r.file, error: r.error });
    } else {
      if (r.type === "loop") lib.loops[r.role].push(r);
      else lib.once[r.name] = r;
      lib.loaded.push(r.name);
    }
  }
  for (const k in lib.loops) lib.loops[k].sort((a, b) => a.order - b.order); // 一覧に書いた順に替える
  return lib;
}

export class MixamoPlayer {
  constructor(rig) {
    this.rig = rig;
    this.mixer = new THREE.AnimationMixer(rig.root);
    this.lib = null;
    this.items = new Map(); // 名前 → { m（一覧の中身）, action, w（重み 0〜1） }
    this.current = null; // いちばん上に出したい動き（null なら手書きの姿勢）
    this.once = null; // 再生中の1回きりの動き
    this.state = "idle";
    this.talkTurn = -1; // 話し始めるたびに1つ進める（話している動きを順に替える）
    this.rate = 2; // 重みを動かす速さ（1 / 切り替えの秒数）
    this.weight = 0; // Mixamo の動きが体を動かしている割合
    this.enabled = true;
    this.mixer.addEventListener("finished", (e) => this._finished(e.action));
  }

  setLibrary(lib) {
    this.lib = lib;
    for (const m of [...Object.values(lib.loops).flat(), ...Object.values(lib.once)]) {
      const action = this.mixer.clipAction(m.clip);
      if (m.type === "once") {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true; // 終わりの姿勢のまま止め、土台へクロスフェードで戻る
      } else action.setLoop(THREE.LoopRepeat, Infinity);
      action.timeScale = m.speed;
      this.items.set(m.name, { m, action, w: 0 });
    }
    this._toBase(0.3);
  }

  get onceNames() {
    return this.lib ? Object.keys(this.lib.once) : [];
  }
  /** その状態に、自分の土台の動き（待機の代わりではないもの）があるか */
  hasOwnLoop(state) {
    const role = ROLE_OF_STATE[state] ?? state;
    return !!(this.enabled && this.lib?.loops[role]?.length);
  }
  /** いま、話している動きを Mixamo で出しているか（手書きの「文ごとの小さな身振り」を重ねないため） */
  get talking() {
    return !!(this.current && this.current.m.type === "loop" && this.current.m.role === "talk" && this.weight > 0.5);
  }

  setEnabled(on) {
    if (this.enabled === !!on) return;
    this.enabled = !!on;
    if (!this.enabled) this.once = null;
    this._toBase(0.4);
  }

  setState(state) {
    if (state === this.state) return;
    const was = ROLE_OF_STATE[this.state];
    this.state = state;
    if (ROLE_OF_STATE[state] === "talk" && was !== "talk") this.talkTurn++;
    if (!this.once) this._toBase();
  }

  /** 1回きりの動きを再生する。この名前の動きが無ければ false（手書きの身振りに任せる） */
  play(name) {
    const it = this.items.get(name);
    if (!this.enabled || !it || it.m.type !== "once") return false;
    if (this.once === it && !it.action.paused) return true; // 同じ動きの最中なら、そのまま続ける
    it.action.reset().play();
    this.once = it;
    this._switch(it, it.m.fade);
    return true;
  }

  _finished(action) {
    if (this.once && this.once.action === action) {
      const fade = this.once.m.fade;
      this.once = null;
      this._toBase(fade);
    }
  }

  _baseFor(state) {
    const loops = this.enabled && this.lib ? this.lib.loops : null;
    if (!loops) return null;
    const role = ROLE_OF_STATE[state] ?? "idle";
    const own = loops[role].length ? loops[role] : null;
    const list = own ?? loops.idle;
    if (!list.length) return null;
    const i = own && role === "talk" ? Math.max(0, this.talkTurn) % list.length : 0;
    return this.items.get(list[i].name);
  }

  _toBase(fade) {
    const it = this._baseFor(this.state);
    this._switch(it, fade ?? it?.m.fade ?? 0.5);
  }

  _switch(it, fade) {
    this.rate = 1 / Math.max(0.05, fade);
    if (it === this.current) return;
    if (it && it.w <= 0.001 && it.m.type === "loop") it.action.reset(); // 見えていなかった土台は、頭から
    if (it) it.action.play();
    this.current = it;
  }

  update(dt) {
    if (!this.items.size) {
      this.weight = 0;
      return;
    }
    // 重みを動かす：上に出したい動きを上げ、ほかは「1 − その重み」に収まるように下げる（合計が1を超えない）
    const step = dt * this.rate;
    const cur = this.current;
    if (cur) cur.w = Math.min(1, cur.w + step);
    let others = 0;
    for (const it of this.items.values()) if (it !== cur) others += it.w;
    const room = cur ? Math.max(0, Math.min(others - step, 1 - cur.w)) : Math.max(0, others - step);
    const k = others > 0 ? room / others : 0;
    let sum = cur ? cur.w : 0;
    for (const it of this.items.values()) {
      if (it === cur) continue;
      it.w *= k;
      if (it.w < 1e-3) {
        it.w = 0;
        if (it.action.isRunning() || it.action.paused) it.action.stop();
      }
      sum += it.w;
    }
    // ミキサーには合計が1になるように渡す（足りない分が基準の姿勢＝Tポーズに混ざらないように）
    for (const it of this.items.values()) it.action.setEffectiveWeight(sum > 0 ? it.w / sum : 0);
    this.weight = Math.min(1, sum);
    this.mixer.update(dt);
  }
}
