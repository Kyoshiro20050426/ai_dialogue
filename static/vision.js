// カメラで、来場者の表情と「手を振っている」を見る（MediaPipe Tasks Vision。ブラウザの中だけで計算する）。
// 映像はどこにも送らない。サーバーへ送るのは「顔があるか・表情の名前と点数・手の数・手を振った」だけ。
// カメラを開くのは、音の担当の対話画面1つだけ（複数の画面を開いても、カメラは1つ）。
// 部品（static/vendor/mediapipe/）は、コンソールでカメラをオンにしたときにサーバーがダウンロードする。

import { classifyExpression, ExpressionTracker, WaveDetector } from "./vision_logic.js";

const BASE = "/static/vendor/mediapipe";
const FPS = 12;           // 1秒に何回見るか（手を振る速さを追うのに 10 以上ほしい）
const FACE_EVERY = 2;     // 顔は2回に1回だけ見る（表情はゆっくり変わるので）
const STATUS_MS = 500;    // サーバーへ様子を送る間隔

export class VisionWatcher {
  /** send: サーバーへ送る関数。onError: 画面に短く知らせる関数 */
  constructor({ send, onError }) {
    this.send = send;
    this.onError = onError ?? (() => {});
    this.cfg = { enabled: false, ready: false };
    this.owner = false;
    this.running = false;
    this.tasks = null;     // { face, hand }
    this.video = null;
    this.stream = null;
    this.timer = null;
    this.expr = new ExpressionTracker();
    this.wave = new WaveDetector();
    this.last = { face: false, hands: 0, scores: null, label: null };
    this.lastStatus = 0;
    this.frame = 0;
    this.failed = false;   // 部品やカメラが使えなかった（設定が変わるまで再挑戦しない）
  }

  setConfig(cfg) {
    const was = JSON.stringify(this.cfg);
    this.cfg = { ...this.cfg, ...cfg };
    if (JSON.stringify(this.cfg) !== was) this.failed = false;
    this.apply();
  }

  setOwner(owner) {
    this.owner = owner;
    this.apply();
  }

  apply() {
    const want = this.cfg.enabled && this.cfg.ready && this.owner && !this.failed;
    if (want && !this.running) this.start();
    else if (!want && this.running) this.stop();
  }

  async loadTasks() {
    if (this.tasks) return this.tasks;
    const { FilesetResolver, FaceLandmarker, HandLandmarker } = await import(`${BASE}/vision_bundle.mjs`);
    const files = await FilesetResolver.forVisionTasks(`${BASE}/wasm`);
    // GPU で動かす。使えなければ CPU で
    const make = async (Kind, opts) => {
      try {
        return await Kind.createFromOptions(files, { ...opts, baseOptions: { ...opts.baseOptions, delegate: "GPU" } });
      } catch (e) {
        console.warn("GPU で動かせないので CPU で動かします:", e);
        return Kind.createFromOptions(files, { ...opts, baseOptions: { ...opts.baseOptions, delegate: "CPU" } });
      }
    };
    const face = await make(FaceLandmarker, {
      baseOptions: { modelAssetPath: `${BASE}/models/face_landmarker.task` },
      runningMode: "VIDEO", numFaces: 1, outputFaceBlendshapes: true,
    });
    const hand = await make(HandLandmarker, {
      baseOptions: { modelAssetPath: `${BASE}/models/hand_landmarker.task` },
      runningMode: "VIDEO", numHands: 2,
    });
    this.tasks = { face, hand };
    return this.tasks;
  }

  async start() {
    this.running = true;
    try {
      await this.loadTasks();
    } catch (e) {
      return this.fail(`カメラの部品を読み込めませんでした: ${e?.message ?? e}`);
    }
    if (!this.running) return;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" }, audio: false,
      });
    } catch (e) {
      return this.fail(`カメラを使えません（ブラウザとMacの「カメラ」の許可を確認してください）: ${e?.name ?? e}`);
    }
    if (!this.running) return this.closeCamera();
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.srcObject = this.stream;
    await v.play().catch(() => {});
    this.video = v;
    this.expr.reset();
    this.wave.reset();
    this.send({ type: "vision_status", on: true });
    this.loop();
  }

  fail(text) {
    console.warn(text);
    this.failed = true;
    this.running = false;
    this.closeCamera();
    this.send({ type: "vision_status", on: false, error: text });
    this.onError("カメラを使えません");
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    this.closeCamera();
    this.send({ type: "vision_status", on: false });
  }

  closeCamera() {
    this.stream?.getTracks().forEach((t) => t.stop()); // Macの「カメラ使用中」の緑の点も消える
    this.stream = null;
    if (this.video) this.video.srcObject = null;
    this.video = null;
  }

  loop() {
    if (!this.running) return;
    const t0 = performance.now();
    try {
      this.step(t0);
    } catch (e) {
      console.warn("カメラの処理でエラー:", e);
    }
    const spent = performance.now() - t0;
    this.fps = 0.9 * (this.fps ?? 0) + 0.1 * (1000 / Math.max(1000 / FPS, spent)); // 1秒に見られている回数（コンソールに出す）
    this.timer = setTimeout(() => this.loop(), Math.max(10, 1000 / FPS - spent));
  }

  step(now) {
    const v = this.video;
    if (!v || v.readyState < 2 || !v.videoWidth) return;
    const t = now / 1000;
    const aspect = v.videoWidth / v.videoHeight;

    // 手（毎回）
    const hands = this.tasks.hand.detectForVideo(v, now).landmarks ?? [];
    this.last.hands = hands.length;
    this.lastHands = hands; // デバッグ用
    if (this.wave.update(t, hands, aspect)) this.send({ type: "vision_event", event: "wave" });

    // 顔と表情（2回に1回）
    if (this.frame++ % FACE_EVERY === 0) {
      const r = this.tasks.face.detectForVideo(v, now);
      const cats = r.faceBlendshapes?.[0]?.categories;
      if (cats) {
        const bs = Object.fromEntries(cats.map((c) => [c.categoryName, c.score]));
        const { label, scores } = classifyExpression(bs);
        this.last = { ...this.last, face: true, label, scores };
        const changed = this.expr.update(t, label);
        if (changed === "smile") this.send({ type: "vision_event", event: "smile" });
      } else {
        this.last = { ...this.last, face: false, label: null, scores: null };
        this.expr.update(t, null);
      }
    }

    if (now - this.lastStatus >= STATUS_MS) {
      this.lastStatus = now;
      const round = (x) => Math.round(x * 100) / 100;
      this.send({
        type: "vision",
        face: this.last.face,
        hands: this.last.hands,
        expression: this.last.face ? this.expr.stable : null, // いまの表情（ならしたもの）
        recent: this.expr.recent(),                          // 最近いちばん多かった表情（LLMに伝えるのはこちら）
        fps: Math.round(this.fps ?? 0),                       // 1秒に見られている回数（少ないと手振りに気づきにくい）
        scores: this.last.scores && Object.fromEntries(Object.entries(this.last.scores).map(([k, x]) => [k, round(x)])),
      });
    }
  }
}
