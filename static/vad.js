// 常に聞くモード：マイクを開いたままにして、話し始め・話し終わりを音の大きさで見分ける（発話区間の検出）。
//   ・周りの音（BGMや空調）の大きさを「床」として追いかけ、それより vad_level_db 大きい音を話し声とみなす
//   ・話し声が vad_silence_ms 途切れたら「話し終えた」とみなし、その区間を WAV にして渡す
//   ・話し始めの少し前（0.3秒）も含めるので、最初の音が切れない
//   ・AIが話している間は止めておける（自分の声を拾わないように）

const PREROLL_SEC = 0.3; // 話し始めの前に含める長さ
const START_BLOCKS = 3; // この数のブロック（約60ms）続けて大きければ、話し始めとみなす
const OUT_RATE = 16000; // 送る音の標本化周波数（音声認識は16kHzで十分）

export class VoiceListener {
  /**
   * getCtx：AudioContext を返す関数
   * onStart()：話し始めた / onEnd(wavの base64)：話し終えた / onCancel()：短すぎて捨てた
   * onLevel({ db, floor, thr, speaking })：音の大きさ（調整用。4回/秒）
   */
  constructor({ getCtx, onStart, onEnd, onCancel, onLevel }) {
    Object.assign(this, { getCtx, onStart, onEnd, onCancel, onLevel });
    this.cfg = { vad_level_db: 12, vad_min_db: -50, vad_silence_ms: 900, vad_min_speech_ms: 350, vad_max_sec: 20 };
    this.running = false;
    this.paused = false; // AIが話している間など
    this.muted = false; // マイクボタンで止めた
    this.floor = -60;
    this._reset();
  }

  setConfig(c) {
    Object.assign(this.cfg, c);
  }

  async start() {
    if (this.running || this._starting) return;
    this._starting = true;
    try {
      const ctx = this.getCtx();
      if (!this._moduleLoaded) {
        await ctx.audioWorklet.addModule("/static/pcm-tap.js");
        this._moduleLoaded = true;
      }
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, channelCount: 1 },
      });
      this.rate = ctx.sampleRate;
      this.blockSec = 1024 / this.rate;
      this.source = ctx.createMediaStreamSource(this.stream);
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.tap = new AudioWorkletNode(ctx, "pcm-tap");
      this.sink = ctx.createGain();
      this.sink.gain.value = 0; // 音は鳴らさない（処理を動かすためにつなぐだけ）
      this.source.connect(this.analyser);
      this.source.connect(this.tap).connect(this.sink).connect(ctx.destination);
      this.tap.port.onmessage = (e) => this._block(e.data);
      this.running = true;
      this._reset();
    } finally {
      this._starting = false;
    }
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    if (this.speaking) this.onCancel?.();
    this._reset();
    this.stream?.getTracks().forEach((t) => t.stop());
    for (const n of [this.source, this.tap, this.sink]) try { n?.disconnect(); } catch {}
    this.stream = this.source = this.tap = this.sink = this.analyser = null;
  }

  /** AIが話している間など。止めている間に話し始めていたら、その区間は捨てる */
  setPaused(p) {
    this.paused = p;
    if (p && this.speaking) {
      this._reset();
      this.onCancel?.();
    }
    if (!p) this.resumeAt = performance.now() + 400; // AIの声の余韻を拾わないよう、少し待つ
  }
  setMuted(m) {
    this.muted = m;
    if (m && this.speaking) {
      this._reset();
      this.onCancel?.();
    }
  }

  _reset() {
    this.speaking = false;
    this.loud = 0;
    this.pre = [];
    this.seg = [];
    this.voiceSec = 0;
    this.segSec = 0;
    this.quietSec = 0;
  }

  _block(buf) {
    if (!this.running) return;
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const db = 10 * Math.log10(sum / buf.length + 1e-12);
    const c = this.cfg;
    const thr = Math.max(this.floor + c.vad_level_db, c.vad_min_db);
    const now = performance.now();

    if (now - (this._lastLevel || 0) > 250) {
      this._lastLevel = now;
      this.onLevel?.({ db, floor: this.floor, thr, speaking: this.speaking, paused: this.paused || this.muted });
    }
    if (this.paused || this.muted || now < (this.resumeAt || 0)) return;

    if (!this.speaking) {
      // 周りの音の大きさ（床）：下がるときは速く、上がるときはゆっくり追う
      this.floor += (db - this.floor) * (db < this.floor ? 0.2 : 0.01);
      this.pre.push(buf);
      while (this.pre.length * this.blockSec > PREROLL_SEC) this.pre.shift();
      this.loud = db > thr ? this.loud + 1 : 0;
      if (this.loud >= START_BLOCKS) {
        this.speaking = true;
        this.seg = [...this.pre];
        this.segSec = this.seg.length * this.blockSec;
        this.voiceSec = this.loud * this.blockSec;
        this.quietSec = 0;
        this.onStart?.();
      }
      return;
    }

    // 話している途中：少し小さくなっても（3dB下まで）話し声とみなす
    this.seg.push(buf);
    this.segSec += this.blockSec;
    if (db > thr - 3) {
      this.voiceSec += this.blockSec;
      this.quietSec = 0;
    } else {
      this.quietSec += this.blockSec;
    }
    const ended = this.quietSec * 1000 >= c.vad_silence_ms;
    const tooLong = this.segSec >= c.vad_max_sec;
    if (!ended && !tooLong) return;

    const seg = this.seg;
    const voiced = this.voiceSec * 1000;
    this._reset();
    if (voiced < c.vad_min_speech_ms) {
      this.onCancel?.(); // 咳や物音
      return;
    }
    this.onEnd?.(this._wavBase64(seg));
  }

  // 区間の音 → 16kHz・16bit・モノラルの WAV（base64）
  _wavBase64(blocks) {
    const total = blocks.reduce((a, b) => a + b.length, 0);
    const src = new Float32Array(total);
    let o = 0;
    for (const b of blocks) { src.set(b, o); o += b.length; }
    const ratio = this.rate / OUT_RATE;
    const n = Math.floor(total / ratio);
    const buf = new ArrayBuffer(44 + n * 2);
    const v = new DataView(buf);
    const str = (p, s) => [...s].forEach((ch, i) => v.setUint8(p + i, ch.charCodeAt(0)));
    str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE");
    str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, OUT_RATE, true); v.setUint32(28, OUT_RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, "data"); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      // 区間を平均して間引く（簡単な低域通過を兼ねる）
      const a = Math.floor(i * ratio), b = Math.max(a + 1, Math.floor((i + 1) * ratio));
      let s = 0;
      for (let j = a; j < b; j++) s += src[j];
      const x = Math.max(-1, Math.min(1, s / (b - a)));
      v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
    }
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
}
