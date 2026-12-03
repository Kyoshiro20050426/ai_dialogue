// 代わりの骨（動きを作る側）。
//
// VRM の「正規化された人型ボーン」と同じ名前・同じ決まり（Tポーズで回転0、+Z が正面、+Y が上）の
// THREE.Object3D の階層。Mixamo の動き（THREE.AnimationMixer）はこの骨を動かし、
// motion.js が毎フレーム、この骨の回転を元に身振りなどを重ねて、表示するものの骨へ写す。
//
// 表示するもの（写し先）は displayBones() に渡す関数で決める。差し替え口はここ1か所。
//   いま：点の人形（skeleton.js の骨）       displayBones((name) => sk.bones[name])
//   あと：Gaussian-VRM（.gvrm）の正規化ボーン
//         displayBones((name) => gvrm.character.currentVrm.humanoid.getNormalizedBoneNode(name))
//   どちらも同じ決まりの骨なので、回転はそのまま写せる（腰の位置だけ、腰の高さの比で合わせる）。

import * as THREE from "three";
import { BONES, BONE_NAMES } from "./skeleton.js";

/** 代わりの骨を組む。骨の長さは skeleton.js と同じ（回転を写すだけなら、長さは結果に関係しない） */
export function buildRig() {
  const root = new THREE.Object3D();
  root.name = "rigRoot";
  const bones = {};
  for (const [name, parent, pos] of BONES) {
    const o = new THREE.Object3D();
    o.name = name; // AnimationMixer は、トラック名（"hips.quaternion" など）の骨をこの名前で探す
    o.position.set(...pos);
    bones[name] = o;
    (parent ? bones[parent] : root).add(o);
  }
  root.updateMatrixWorld(true);
  const hipsRest = bones.hips.position.clone();
  return { root, bones, hipsRest, hipsHeight: hipsRest.y };
}

/** 写し先の差し替え口：「ボーン名 → 表示するものの骨」を返す関数から、{ ボーン名: 骨 } を作る（無い骨は飛ばす） */
export function displayBones(getBone) {
  const out = {};
  for (const name of BONE_NAMES) {
    const b = getBone(name);
    if (b) out[name] = b;
  }
  return out;
}
