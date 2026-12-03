// Mixamo の FBX を読み、代わりの骨（rig.js）用の AnimationClip に直す。
//
// 出典：three-vrm の見本 examples/humanoidAnimation/loadMixamoAnimation.js と mixamoVRMRigMap.js
//       https://github.com/pixiv/three-vrm  Copyright (c) 2019-2026 pixiv Inc.  MIT License
//   同じ処理は Gaussian-VRM の gvrm-format/vrm.js の loadMixamoAnimation にもある
//       https://github.com/naruya/gaussian-vrm  Copyright (c) 2025 naruya  MIT License
//   （許諾表示の全文は THIRD_PARTY_NOTICES.md）
// 元の関数から変えたところ：
//   ・VRM の代わりに「代わりの骨」に当てる。トラックの名前は VRM の骨の名前（"hips.quaternion" など）
//   ・腰の高さは、代わりの骨の腰の高さを使う（Gaussian-VRM の版は vrm.hipPos0 を使っている）
//   ・代わりの骨に無い骨（手の指・つま先）と、腰以外の位置・大きさのトラックは捨てる
//   ・腰の位置は、親のレスト時の行列で、向きと単位をそろえてから合わせる
//   ・VRM 0.x 用の向きの反転はしない（代わりの骨は VRM 1.0 と同じく +Z が正面）
//   ・骨の名前の頭が "mixamorig1" などになっていても読む

import * as THREE from "three";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";

/** Mixamo の骨の名前 → VRM の人型ボーンの名前（three-vrm の mixamoVRMRigMap.js と同じ） */
export const MIXAMO_VRM_RIG_MAP = {
  mixamorigHips: "hips",
  mixamorigSpine: "spine",
  mixamorigSpine1: "chest",
  mixamorigSpine2: "upperChest",
  mixamorigNeck: "neck",
  mixamorigHead: "head",
  mixamorigLeftShoulder: "leftShoulder",
  mixamorigLeftArm: "leftUpperArm",
  mixamorigLeftForeArm: "leftLowerArm",
  mixamorigLeftHand: "leftHand",
  mixamorigLeftHandThumb1: "leftThumbMetacarpal",
  mixamorigLeftHandThumb2: "leftThumbProximal",
  mixamorigLeftHandThumb3: "leftThumbDistal",
  mixamorigLeftHandIndex1: "leftIndexProximal",
  mixamorigLeftHandIndex2: "leftIndexIntermediate",
  mixamorigLeftHandIndex3: "leftIndexDistal",
  mixamorigLeftHandMiddle1: "leftMiddleProximal",
  mixamorigLeftHandMiddle2: "leftMiddleIntermediate",
  mixamorigLeftHandMiddle3: "leftMiddleDistal",
  mixamorigLeftHandRing1: "leftRingProximal",
  mixamorigLeftHandRing2: "leftRingIntermediate",
  mixamorigLeftHandRing3: "leftRingDistal",
  mixamorigLeftHandPinky1: "leftLittleProximal",
  mixamorigLeftHandPinky2: "leftLittleIntermediate",
  mixamorigLeftHandPinky3: "leftLittleDistal",
  mixamorigRightShoulder: "rightShoulder",
  mixamorigRightArm: "rightUpperArm",
  mixamorigRightForeArm: "rightLowerArm",
  mixamorigRightHand: "rightHand",
  mixamorigRightHandPinky1: "rightLittleProximal",
  mixamorigRightHandPinky2: "rightLittleIntermediate",
  mixamorigRightHandPinky3: "rightLittleDistal",
  mixamorigRightHandRing1: "rightRingProximal",
  mixamorigRightHandRing2: "rightRingIntermediate",
  mixamorigRightHandRing3: "rightRingDistal",
  mixamorigRightHandMiddle1: "rightMiddleProximal",
  mixamorigRightHandMiddle2: "rightMiddleIntermediate",
  mixamorigRightHandMiddle3: "rightMiddleDistal",
  mixamorigRightHandIndex1: "rightIndexProximal",
  mixamorigRightHandIndex2: "rightIndexIntermediate",
  mixamorigRightHandIndex3: "rightIndexDistal",
  mixamorigRightHandThumb1: "rightThumbMetacarpal",
  mixamorigRightHandThumb2: "rightThumbProximal",
  mixamorigRightHandThumb3: "rightThumbDistal",
  mixamorigLeftUpLeg: "leftUpperLeg",
  mixamorigLeftLeg: "leftLowerLeg",
  mixamorigLeftFoot: "leftFoot",
  mixamorigLeftToeBase: "leftToes",
  mixamorigRightUpLeg: "rightUpperLeg",
  mixamorigRightLeg: "rightLowerLeg",
  mixamorigRightFoot: "rightFoot",
  mixamorigRightToeBase: "rightToes",
};

// "mixamorig1Hips" のように、頭に番号が付いた名前も "mixamorigHips" として扱う
const plainName = (name) => name.replace(/^mixamorig\d*/, "mixamorig");

/** FBX を読み込み、代わりの骨用の AnimationClip にする */
export async function loadMixamoClip(url, rig, name = "mixamo") {
  const asset = await new FBXLoader().loadAsync(url);
  return mixamoToRig(asset, rig, name);
}

/** 読み込んだ FBX（FBXLoader の結果）の動きを、代わりの骨用に付け替える */
export function mixamoToRig(asset, rig, name = "mixamo") {
  const clip = THREE.AnimationClip.findByName(asset.animations, "mixamo.com") ?? asset.animations[0];
  if (!clip) throw new Error("動き（mixamo.com）が入っていません");
  const nodes = {}; // Mixamo の骨の名前（番号なし）→ ノード
  asset.traverse((o) => {
    if (o.name) nodes[plainName(o.name)] ??= o;
  });
  const hipsNode = nodes.mixamorigHips;
  if (!hipsNode) throw new Error("Mixamo の骨（mixamorigHips）が見つかりません");
  asset.updateMatrixWorld(true);

  // 腰の高さの違いは、代わりの骨の腰の高さと Mixamo の腰の高さ（レスト時。向きと単位をそろえた値）の比で合わせる
  const motionHipsHeight = hipsNode.getWorldPosition(new THREE.Vector3()).y;
  const hipsPositionScale = motionHipsHeight > 0 ? rig.hipsHeight / motionHipsHeight : 1;

  const restRotationInverse = new THREE.Quaternion();
  const parentRestWorldRotation = new THREE.Quaternion();
  const q = new THREE.Quaternion();
  const v = new THREE.Vector3();
  const tracks = [];

  for (const track of clip.tracks) {
    const [nodeName, propertyName] = track.name.split(".");
    const boneName = MIXAMO_VRM_RIG_MAP[plainName(nodeName)];
    const node = nodes[plainName(nodeName)];
    if (!boneName || !node || !rig.bones[boneName]) continue; // 代わりの骨に無い骨（指・つま先など）は捨てる

    // レスト時の回転（ワールド）
    node.getWorldQuaternion(restRotationInverse).invert();
    node.parent.getWorldQuaternion(parentRestWorldRotation);

    if (track instanceof THREE.QuaternionKeyframeTrack) {
      // 親のレスト時ワールド回転 × トラックの回転 × 自分のレスト時ワールド回転の逆
      // → VRM の正規化された骨（Tポーズで回転0）の回転になる
      const values = new Float32Array(track.values.length);
      for (let i = 0; i < values.length; i += 4) {
        q.fromArray(track.values, i).premultiply(parentRestWorldRotation).multiply(restRotationInverse).toArray(values, i);
      }
      tracks.push(new THREE.QuaternionKeyframeTrack(`${boneName}.quaternion`, track.times, values));
    } else if (boneName === "hips" && propertyName === "position" && track instanceof THREE.VectorKeyframeTrack) {
      // 腰の位置：親の座標 → ワールド（向きと単位をそろえる）→ 腰の高さの比で、代わりの骨の大きさに合わせる
      const values = new Float32Array(track.values.length);
      for (let i = 0; i < values.length; i += 3) {
        v.fromArray(track.values, i).applyMatrix4(node.parent.matrixWorld).multiplyScalar(hipsPositionScale);
        v.toArray(values, i);
      }
      tracks.push(new THREE.VectorKeyframeTrack("hips.position", track.times, values));
    }
  }
  if (!tracks.some((t) => t.name.endsWith(".quaternion"))) throw new Error("Mixamo の骨の動きが見つかりません");
  return new THREE.AnimationClip(name, clip.duration, tracks);
}
