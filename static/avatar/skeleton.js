// 人型の骨組み。VRM の「正規化された人型ボーン」（three-vrm の normalized humanoid）と同じ決まりで作る。
//   ・ボーン名：hips, spine, chest, upperChest, neck, head, leftUpperArm … （VRM の humanoid ボーン名）
//   ・基準の姿勢：Tポーズで、全ボーンの回転が0
//   ・向き：+Z が正面（見ている人の方）、+Y が上。キャラクターの左手は +X 側
// この決まりにそろえておけば、身振りのデータ（ボーン名 → 回転）を、
// 後で Gaussian-VRM（.gvrm の中の model.vrm）にもそのまま当てられる。

import * as THREE from "three";

// [ボーン名, 親, 親からの位置（m）]。身長は約1.6 m
export const BONES = [
  ["hips", null, [0, 0.92, 0]],
  ["spine", "hips", [0, 0.1, 0]],
  ["chest", "spine", [0, 0.12, 0]],
  ["upperChest", "chest", [0, 0.12, 0]],
  ["neck", "upperChest", [0, 0.14, 0]],
  ["head", "neck", [0, 0.08, 0]],
  ["leftShoulder", "upperChest", [0.03, 0.1, 0]],
  ["leftUpperArm", "leftShoulder", [0.13, 0, 0]],
  ["leftLowerArm", "leftUpperArm", [0.26, 0, 0]],
  ["leftHand", "leftLowerArm", [0.24, 0, 0]],
  ["rightShoulder", "upperChest", [-0.03, 0.1, 0]],
  ["rightUpperArm", "rightShoulder", [-0.13, 0, 0]],
  ["rightLowerArm", "rightUpperArm", [-0.26, 0, 0]],
  ["rightHand", "rightLowerArm", [-0.24, 0, 0]],
  ["leftUpperLeg", "hips", [0.09, -0.06, 0]],
  ["leftLowerLeg", "leftUpperLeg", [0, -0.4, 0]],
  ["leftFoot", "leftLowerLeg", [0, -0.38, 0]],
  ["rightUpperLeg", "hips", [-0.09, -0.06, 0]],
  ["rightLowerLeg", "rightUpperLeg", [0, -0.4, 0]],
  ["rightFoot", "rightLowerLeg", [0, -0.38, 0]],
];

export const BONE_NAMES = BONES.map((b) => b[0]);
export const BONE_INDEX = Object.fromEntries(BONE_NAMES.map((n, i) => [n, i]));

/** Tポーズの骨を組む。root は位置・大きさ・向きを付けるための入れ物 */
export function buildSkeleton() {
  const root = new THREE.Group();
  const bones = {};
  for (const [name, parent, pos] of BONES) {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(...pos);
    bones[name] = b;
    (parent ? bones[parent] : root).add(b);
  }
  root.updateMatrixWorld(true);
  // 各ボーンの、基準の姿勢での世界座標（点を置くときに使う）
  const rest = {};
  for (const n of BONE_NAMES) rest[n] = new THREE.Vector3().setFromMatrixPosition(bones[n].matrixWorld);
  const skeleton = new THREE.Skeleton(BONE_NAMES.map((n) => bones[n])); // ここで基準の逆行列を計算する
  return { root, bones, rest, skeleton };
}
