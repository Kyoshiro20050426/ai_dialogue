// カメラの結果（MediaPipe の顔の表情の係数と、手の21点）から、表情と「手を振っている」を決める。
// 画面やカメラには触らない（テストしやすいように、計算だけをここに置く）。static/vision.js が使う。

// ------------------------------------------------------------ 表情

// 表情を決めるしきい値（0〜1。MediaPipe の表情の係数 = blendshapes）
export const EXPRESSION_THRESHOLDS = {
  smile: 0.45,     // 口角が上がる（mouthSmileLeft/Right の平均）
  surprised: 0.5,  // 眉が上がる（browInnerUp と browOuterUp の大きいほう）。さらに目を見開くか口を開ける
  frown: 0.45,     // 眉を寄せる・口角が下がる（browDown / mouthFrown）
};
export const EXPRESSION_LABELS = { smile: "笑顔", surprised: "驚き", frown: "むずかしい顔", neutral: "ふつう" };

const avg = (a, b) => ((a ?? 0) + (b ?? 0)) / 2;

/** 表情の係数（{名前: 値}）から、表情の点数と名前を出す */
export function classifyExpression(bs, thr = EXPRESSION_THRESHOLDS) {
  const g = (k) => bs[k] ?? 0;
  const smile = avg(g("mouthSmileLeft"), g("mouthSmileRight"));
  const brow = Math.max(g("browInnerUp"), avg(g("browOuterUpLeft"), g("browOuterUpRight")));
  const wide = Math.max(avg(g("eyeWideLeft"), g("eyeWideRight")), g("jawOpen"));
  const surprised = Math.min(brow, wide * 2);  // 眉だけ上がっても、目か口が開いていなければ驚きにしない
  // 笑うと頬が上がって眉も下がる（browDown が大きくなる）ので、笑っているぶんだけ眉の下がりを割り引く
  const frown = Math.max(avg(g("browDownLeft"), g("browDownRight")) * (1 - smile),
                         avg(g("mouthFrownLeft"), g("mouthFrownRight")) * 1.3);
  const scores = { smile, surprised, frown };
  let label = "neutral";
  if (smile >= thr.smile) label = "smile"; // 笑っているときは眉も動くので、笑顔を先に見る
  else if (surprised >= thr.surprised) label = "surprised";
  else if (frown >= thr.frown) label = "frown";
  return { label, scores };
}

/** 表情を時間でならす：同じ表情が hold 秒続いたら「いまの表情」にする。最近 window 秒でいちばん多かった表情も出す */
export class ExpressionTracker {
  constructor({ hold = 0.5, window = 4, share = 0.35 } = {}) {
    Object.assign(this, { hold, window, share });
    this.reset();
  }
  reset() {
    this.stable = "neutral";
    this.cand = "neutral";
    this.candSince = 0;
    this.samples = []; // [時刻, 表情]
  }
  /** t: 秒。label: その瞬間の表情（顔が無ければ null）。いまの表情が変わったら、その名前を返す */
  update(t, label) {
    this.samples.push([t, label]);
    while (this.samples.length && this.samples[0][0] < t - this.window) this.samples.shift();
    if (label === null) return null; // 顔が見えないあいだは、前の表情のまま
    if (label !== this.cand) {
      this.cand = label;
      this.candSince = t;
    }
    if (this.cand !== this.stable && t - this.candSince >= this.hold) {
      this.stable = this.cand;
      return this.stable;
    }
    return null;
  }
  /** 最近いちばん多かった表情（ふつう以外が share の割合以上あれば、それ）。顔がほとんど見えなければ null */
  recent() {
    const seen = this.samples.filter(([, l]) => l !== null);
    if (seen.length < 3) return null;
    const n = {};
    for (const [, l] of seen) n[l] = (n[l] ?? 0) + 1;
    let best = "neutral", bestN = 0;
    for (const [l, c] of Object.entries(n)) if (l !== "neutral" && c > bestN) [best, bestN] = [l, c];
    return bestN / seen.length >= this.share ? best : "neutral";
  }
}

// ------------------------------------------------------------ 手を振る

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** 手の21点（x, y は画像の幅・高さに対する 0〜1）から、形を調べる。aspect = 幅 / 高さ */
export function handPose(lm, aspect = 4 / 3) {
  const p = lm.map((q) => ({ x: q.x * aspect, y: q.y })); // 縦と横の長さをそろえる
  const wrist = p[0];
  // 指が伸びている：指先が、第2関節より手首から遠い（人差し指・中指・薬指・小指）
  let open = 0;
  for (const [tip, pip] of [[8, 6], [12, 10], [16, 14], [20, 18]]) if (dist(p[tip], wrist) > dist(p[pip], wrist) * 1.1) open++;
  const size = dist(wrist, p[9]); // 手首から中指の付け根まで（手の大きさ）
  const cx = (p[0].x + p[5].x + p[9].x + p[13].x + p[17].x) / 5;
  const cy = (p[0].y + p[5].y + p[9].y + p[13].y + p[17].y) / 5;
  const upright = p[9].y < wrist.y - size * 0.3; // 指が上を向いている（手首より中指の付け根が上）
  // 振っているかを見る位置：手のひらの上のほう（手首を支点に振っても動くところ）
  const swing = (p[9].x + p[12].x) / 2;
  return { open, size, cx, cy, swing, upright, palm: open >= 3 && upright };
}

/** 手を左右に振ったら知らせる。開いた手（指が上向き）が、window 秒のうちに
 *  手の大きさの amp 倍以上の振れ幅で、左右に reversals 回以上折り返したら「手を振った」とする */
export class WaveDetector {
  constructor({ window = 1.8, amp = 0.5, reversals = 2, cooldown = 3 } = {}) {
    Object.assign(this, { window, amp, reversals, cooldown });
    this.tracks = [];   // 手ごとの記録 {cx, cy, size, last, samples:[[t, x]]}
    this.lastWave = -Infinity;
  }
  reset() { this.tracks = []; }
  /** t: 秒。hands: 手ごとの21点の配列。手を振ったと判断したら true */
  update(t, hands, aspect = 4 / 3) {
    const poses = hands.map((lm) => handPose(lm, aspect)).filter((h) => h.size > 0.01);
    const used = new Set();
    for (const h of poses) {
      // 前の手のうち、いちばん近いものの続きとみなす（手の大きさの2倍より遠ければ別の手）
      let best = null, bestD = Infinity;
      for (const tr of this.tracks) {
        if (used.has(tr)) continue;
        const d = Math.hypot(tr.cx - h.cx, tr.cy - h.cy);
        if (d < bestD && d < Math.max(h.size, tr.size) * 2) [best, bestD] = [tr, d];
      }
      if (!best) { best = { samples: [] }; this.tracks.push(best); }
      used.add(best);
      Object.assign(best, { cx: h.cx, cy: h.cy, size: h.size, last: t });
      if (h.palm) best.samples.push([t, h.swing / h.size]); // 手の大きさを単位にする（近くても遠くても同じ振れ幅）
      else best.samples = []; // 開いた手でなくなったら数え直す
      while (best.samples.length && best.samples[0][0] < t - this.window) best.samples.shift();
    }
    this.tracks = this.tracks.filter((tr) => t - tr.last < 0.5); // 見えなくなった手は忘れる
    if (t - this.lastWave < this.cooldown) return false;
    for (const tr of this.tracks) {
      if (countReversals(tr.samples, this.amp) >= this.reversals) {
        this.lastWave = t;
        for (const x of this.tracks) x.samples = [];
        return true;
      }
    }
    return false;
  }
}

/** 横の位置の列 [[t, x]] が、amp 以上戻るたびに「折り返し」と数える（最初の向きが決まるまでは数えない） */
export function countReversals(samples, amp) {
  if (samples.length < 3) return 0;
  let dir = 0, lo = samples[0][1], hi = lo, ext = lo, n = 0;
  for (const [, x] of samples) {
    if (dir === 0) {
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
      if (x - lo >= amp) [dir, ext] = [1, x];
      else if (hi - x >= amp) [dir, ext] = [-1, x];
    } else if (dir > 0) {
      ext = Math.max(ext, x);
      if (ext - x >= amp) [dir, ext, n] = [-1, x, n + 1];
    } else {
      ext = Math.min(ext, x);
      if (x - ext >= amp) [dir, ext, n] = [1, x, n + 1];
    }
  }
  return n;
}
