// 身振りのデータ。ボーン名 → 回転 [x, y, z]（度）で書く。
//
// 回転の決まり（VRM の正規化ボーンと同じ。Tポーズが0、+Zが正面、+Yが上、キャラクターの左手が+X側）
//   ・胴・首・頭・脚・肩・上腕：Euler "XYZ"（まず z、次に y、最後に x の順に、親の軸のまわりに回す）
//       x+ ＝前へ倒す（おじぎ・うなずき）、x- ＝後ろへ反らす・見上げる
//       y  ＝左右を向く
//       z  ＝横へ傾ける（首をかしげる）
//       左の上腕：z- で腕を下ろす（-73 でほぼ体の横）、y- で前へ振る、x- で（下ろした腕を）前へ上げる
//   ・前腕・手：Euler "ZYX"（まず x＝腕の軸まわりのひねり、次に y＝ひじの曲げ、最後に z）
//       左の前腕：y- でひじを前へ曲げる
//   ・右側は、左右反転（x はそのまま、y と z の符号を逆）にした値を書く。mirror() で作れる
// ここに書いていないボーンは、ふだんの姿勢のまま。
// 同じデータを、後で Gaussian-VRM（.gvrm の中の model.vrm の正規化ボーン）にも当てられる。

const TWIST_FIRST = /LowerArm|Hand/;
export const eulerOrder = (bone) => (TWIST_FIRST.test(bone) ? "ZYX" : "XYZ");

/** 右↔左を入れかえた姿勢を作る */
export function mirror(pose) {
  const out = {};
  for (const [k, [x, y, z]] of Object.entries(pose)) {
    const m = k.startsWith("right") ? "left" + k.slice(5) : k.startsWith("left") ? "right" + k.slice(4) : k;
    out[m] = [x, -y, -z];
  }
  return out;
}
/** 右の姿勢と、それを左右反転した左の姿勢を合わせる（両手の身振り用） */
const both = (pose) => ({ ...pose, ...mirror(pose) });

// ------------------------------------------------------------ 続けて保つ姿勢（状態ごと）

export const POSES = {
  // ふだん：腕を下ろして、ひじを少し曲げる
  base: both({
    rightUpperArm: [0, 0, 73],
    rightLowerArm: [0, 14, 0],
    rightHand: [0, 0, -4],
  }),
  // 聞いている：少し前に乗り出し、首をかしげる
  listen: {
    spine: [4, 0, 0],
    chest: [2, 0, 0],
    neck: [3, 0, 0],
    head: [3, -5, 7],
  },
  // 考え中：右手をあごへ、視線を少し上へ
  think: {
    rightUpperArm: [-16, 58, 95],
    rightLowerArm: [0, 145, 0],
    rightHand: [0, 0, 10],
    neck: [-3, 4, 0],
    head: [-8, 10, 5],
  },
  // 話している：両方の前腕を少し上げる
  talk: both({
    rightUpperArm: [-8, 0, 71],
    rightLowerArm: [0, 32, 0],
  }),
};

// ------------------------------------------------------------ 1回だけの身振り
// dur：長さ（秒）、fade：[入り, 抜け]（秒）、keys：[時刻, 姿勢] の並び
// 姿勢はキーのあいだをなめらかにつなぐ。入りと抜けで、ふだんの姿勢と混ぜる。

const waveArm = (fz, hz) => ({
  rightUpperArm: [0, 20, 8],
  rightLowerArm: [-90, 0, fz],
  rightHand: [0, 0, hz],
});

export const GESTURES = {
  wave: {
    label: "手を振る",
    dur: 2.6, fade: [0.45, 0.5],
    keys: [
      [0.0, { ...waveArm(-95, 0), head: [0, 0, -4] }],
      [0.55, waveArm(-82, 12)],
      [0.9, waveArm(-118, -14)],
      [1.25, waveArm(-82, 12)],
      [1.6, waveArm(-118, -14)],
      [1.95, waveArm(-95, 0)],
    ],
  },
  bow: {
    label: "おじぎ",
    dur: 2.6, fade: [0.7, 0.9],
    keys: [[0, { hips: [8, 0, 0], spine: [12, 0, 0], chest: [8, 0, 0], neck: [4, 0, 0], head: [8, 0, 0] }]],
  },
  bow_small: {
    label: "会釈",
    dur: 1.6, fade: [0.45, 0.6],
    keys: [[0, { spine: [5, 0, 0], chest: [4, 0, 0], neck: [6, 0, 0], head: [9, 0, 0] }]],
  },
  nod: {
    label: "うなずく",
    dur: 1.1, fade: [0.1, 0.2],
    keys: [
      [0.0, { head: [0, 0, 0], neck: [0, 0, 0] }],
      [0.25, { head: [14, 0, 0], neck: [4, 0, 0] }],
      [0.5, { head: [3, 0, 0], neck: [1, 0, 0] }],
      [0.72, { head: [10, 0, 0], neck: [3, 0, 0] }],
      [1.0, { head: [0, 0, 0], neck: [0, 0, 0] }],
    ],
  },
  head_tilt: {
    label: "首をかしげる",
    dur: 2.2, fade: [0.45, 0.6],
    keys: [[0, { neck: [0, 0, 5], head: [0, 6, 14] }]],
  },
  open_palm: {
    label: "手のひらを差し出す",
    dur: 2.2, fade: [0.5, 0.6],
    keys: [[0, { rightUpperArm: [-25, 0, 78], rightLowerArm: [-100, 75, 0], rightHand: [0, 0, 8], head: [4, 0, 0] }]],
  },
  open_arms: {
    label: "両腕を開く",
    dur: 2.4, fade: [0.6, 0.7],
    keys: [[0, { ...both({ rightUpperArm: [0, 25, 40], rightLowerArm: [-70, 20, 0] }), chest: [-3, 0, 0], head: [-4, 0, 0] }]],
  },
  shrug: {
    label: "肩をすくめる",
    dur: 2.0, fade: [0.45, 0.6],
    keys: [[0, {
      ...both({ rightShoulder: [0, 0, -12], rightUpperArm: [-10, 15, 70], rightLowerArm: [-100, 80, 0] }),
      head: [0, 0, 10],
    }]],
  },
  hand_to_head: {
    label: "頭に手を当てる",
    dur: 2.8, fade: [0.6, 0.7],
    keys: [[0, { rightUpperArm: [0, 50, 0], rightLowerArm: [-90, 30, -120], rightHand: [0, 0, -20], neck: [5, 0, 0], head: [8, 0, -6] }]],
  },
  think: {
    label: "あごに手（考える）",
    dur: 2.8, fade: [0.6, 0.7],
    keys: [[0, POSES.think]],
  },
  point_self: {
    label: "自分を指す",
    dur: 2.0, fade: [0.5, 0.6],
    keys: [[0, { rightUpperArm: [-20, 30, 85], rightLowerArm: [0, 115, 0], rightHand: [0, 0, 10], head: [3, 0, 0] }]],
  },
  beat_r: {
    label: "右手で拍を取る",
    dur: 1.4, fade: [0.3, 0.4],
    keys: [
      [0.0, { rightUpperArm: [-15, 10, 75], rightLowerArm: [-70, 50, 0] }],
      [0.3, { rightUpperArm: [-15, 10, 75], rightLowerArm: [-70, 60, 0] }],
      [0.55, { rightUpperArm: [-15, 10, 75], rightLowerArm: [-70, 42, 0] }],
      [0.8, { rightUpperArm: [-15, 10, 75], rightLowerArm: [-70, 58, 0] }],
      [1.05, { rightUpperArm: [-15, 10, 75], rightLowerArm: [-70, 46, 0] }],
    ],
  },
  beat_l: null, // 下で beat_r を左右反転して作る
  both_open: {
    label: "両手を少し開く",
    dur: 1.6, fade: [0.4, 0.5],
    keys: [[0, both({ rightUpperArm: [-10, 10, 72], rightLowerArm: [-90, 50, 0] })]],
  },
};
GESTURES.beat_l = {
  ...GESTURES.beat_r,
  label: "左手で拍を取る",
  keys: GESTURES.beat_r.keys.map(([t, p]) => [t, mirror(p)]),
};

/** 話しているときに、文ごとに選ぶ小さな身振り */
export const TALK_BEATS = ["beat_r", "beat_l", "open_palm", "both_open"];

export const GESTURE_NAMES = Object.keys(GESTURES);
