// 背景のBGM。曲の並び・音量などはコンソールで変え、サーバーから {"type":"bgm"} で届く。
//   ・鳴らすのは、音の担当の画面だけ（同じページを複数開いても重ならない）
//   ・音のつなぎ方：<audio> → フェード用 gain → 音量用 gain → 出力（AIの声の波形には混ぜない）
//   ・AIが話している間と録音中は、音量を下げる（ダッキング）
//   ・曲が始まるたびに、右上に曲名と作曲者を出す（2秒で出て、3秒見せて、2秒で消える）

const FADE = 1.5; // 曲の切り替えのフェード（秒）
const DUCK_TC = 0.15; // ダッキングの速さ（時定数。約0.4秒でほぼ届く）

export class Bgm {
  /**
   * getCtx：AudioContext を返す関数（main.js の audio()）
   * send：サーバーへ送る関数
   * captionEl：曲名を出す要素
   */
  constructor({ getCtx, bus, send, captionEl }) {
    this.getCtx = getCtx;
    this.send = send;
    this.captionEl = captionEl;
    this.cfg = { enabled: true, volume: 0.25, shuffle: false, duck: 0.4, caption: true, tracks: [] };
    this.order = []; // 再生する順（tracks の添字）
    this.pos = -1;
    this.current = null; // いまの曲 { file, url, title, artist }
    this.owner = true; // 音の担当か
    this.unlocked = false; // 画面が一度操作された（ブラウザの自動再生の制限が外れた）
    this.userPaused = false; // コンソールの「一時停止」
    this.ducked = { speak: false, listen: false };
    this.el = new Audio();
    this.el.preload = "auto";
    this.el.addEventListener("ended", () => this.next());
    this.el.addEventListener("error", () => {
      console.warn("BGMを再生できません:", this.current?.file);
      setTimeout(() => this.next(), 1000);
    });

    bus.on("speaking-start", () => this._duck("speak", true));
    bus.on("speaking-end", () => this._duck("speak", false));
    bus.on("listening", ({ on }) => this._duck("listen", on));
    window.aiBgm = this; // デバッグ用
  }

  // ---------------------------------------------------------- 外から呼ぶもの

  /** 最初のクリック／キーのあと（音を出してよくなった） */
  ready() {
    this.unlocked = true;
    this._ensureGraph();
    this._maybeStart();
  }

  setOwner(owner) {
    this.owner = owner;
    if (!owner) this._stop();
    else this._maybeStart();
  }

  setConfig(m) {
    const prevFiles = this.cfg.tracks.map((t) => t.file).join("\n");
    const prevShuffle = this.cfg.shuffle;
    this.cfg = { ...this.cfg, ...m };
    const files = this.cfg.tracks.map((t) => t.file);
    // 曲名だけ変わったときのために、いまの曲の情報を新しくする
    if (this.current) this.current = this.cfg.tracks.find((t) => t.file === this.current.file) || this.current;
    if (files.join("\n") !== prevFiles || this.cfg.shuffle !== prevShuffle) {
      this._makeOrder(this.current?.file);
      if (this.current && !files.includes(this.current.file)) {
        this.current = null;
        this.next();
        return;
      }
    }
    this._applyVolume();
    if (!this.cfg.enabled) this._stop();
    else this._maybeStart();
  }

  command(cmd) {
    if (cmd === "pause") {
      this.userPaused = true;
      this._stop();
    } else if (cmd === "play") {
      this.userPaused = false;
      this._maybeStart();
    } else if (cmd === "next" || cmd === "prev") {
      this.userPaused = false;
      if (cmd === "next") this.next();
      else this.prev();
    }
  }

  next() {
    this._step(+1);
  }
  prev() {
    this._step(-1);
  }

  /** 曲名と作曲者を右上に出す（ほかの画面が鳴らし始めたときも、これで出す） */
  showCaption(title, artist) {
    if (!this.cfg.caption || !this.captionEl || !title) return;
    const el = this.captionEl;
    el.innerHTML = '<div class="t"></div><div class="a"></div>';
    el.firstChild.textContent = `"${title}"`;
    el.lastChild.textContent = artist || "";
    el.lastChild.hidden = !artist;
    el.classList.remove("show");
    void el.offsetWidth; // アニメーションを最初からやり直す
    el.classList.add("show");
  }

  // ---------------------------------------------------------- 中身

  _ensureGraph() {
    if (this.fade) return true;
    const ctx = this.getCtx();
    if (!ctx) return false;
    this.src = ctx.createMediaElementSource(this.el);
    this.fade = ctx.createGain();
    this.vol = ctx.createGain();
    this.fade.gain.value = 0;
    this.vol.gain.value = 0;
    this.src.connect(this.fade).connect(this.vol).connect(ctx.destination);
    this._applyVolume(true);
    return true;
  }

  _canPlay() {
    return this.unlocked && this.owner && this.cfg.enabled && !this.userPaused && this.cfg.tracks.length > 0;
  }

  _maybeStart() {
    if (!this._canPlay() || !this._ensureGraph()) return;
    if (this.current && this.el.src && !this.el.ended) {
      if (this.el.paused) this._play(false);
      return;
    }
    this.next();
  }

  _makeOrder(keepFirst) {
    const n = this.cfg.tracks.length;
    const idx = [...Array(n).keys()];
    if (this.cfg.shuffle) {
      for (let i = n - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [idx[i], idx[j]] = [idx[j], idx[i]];
      }
      // 直前の曲が続けて流れないように
      const last = this.cfg.tracks.findIndex((t) => t.file === keepFirst);
      if (n > 1 && idx[0] === last) [idx[0], idx[1]] = [idx[1], idx[0]];
    }
    this.order = idx;
    const cur = this.cfg.tracks.findIndex((t) => t.file === keepFirst);
    this.pos = cur >= 0 && !this.cfg.shuffle ? idx.indexOf(cur) : -1;
  }

  async _step(dir) {
    const n = this.cfg.tracks.length;
    if (!n) return this._stop();
    this.pos += dir;
    if (this.pos >= this.order.length || this.pos < 0 || this.order.length !== n) {
      // 一巡したら最初へ（ランダムなら順番を混ぜ直す）
      this._makeOrder(this.current?.file);
      this.pos = dir > 0 ? 0 : this.order.length - 1;
    }
    const track = this.cfg.tracks[this.order[this.pos]];
    if (!this._canPlay() || !this._ensureGraph()) {
      this.current = track;
      return;
    }
    const token = (this._token = (this._token || 0) + 1);
    if (!this.el.paused) await this._fadeTo(0, FADE); // いまの曲をフェードアウト
    if (token !== this._token) return; // 待っている間に次の操作が来た
    this.current = track;
    this.el.src = track.url;
    this._play(true);
  }

  _play(started) {
    const ctx = this.getCtx();
    this.fade.gain.cancelScheduledValues(ctx.currentTime);
    this.fade.gain.setValueAtTime(this.fade.gain.value, ctx.currentTime);
    this.fade.gain.linearRampToValueAtTime(1, ctx.currentTime + FADE);
    this.el.play().then(
      () => {
        if (started) this.showCaption(this.current.title, this.current.artist);
        this.send({ type: "bgm_now", file: this.current.file, playing: true, started });
      },
      (e) => console.warn("BGMを再生できません:", e),
    );
  }

  async _stop() {
    if (!this.fade || this.el.paused) return;
    const token = (this._token = (this._token || 0) + 1);
    await this._fadeTo(0, 0.8);
    if (token !== this._token) return;
    this.el.pause();
    this.send({ type: "bgm_now", file: this.current?.file || "", playing: false });
  }

  _fadeTo(v, sec) {
    const ctx = this.getCtx();
    const g = this.fade.gain;
    g.cancelScheduledValues(ctx.currentTime);
    g.setValueAtTime(g.value, ctx.currentTime);
    g.linearRampToValueAtTime(v, ctx.currentTime + sec);
    return new Promise((r) => setTimeout(r, sec * 1000));
  }

  _duck(kind, on) {
    this.ducked[kind] = on;
    this._applyVolume();
  }

  _applyVolume(now = false) {
    if (!this.vol) return;
    const ctx = this.getCtx();
    const ducked = this.ducked.speak || this.ducked.listen;
    const target = Math.max(0, Math.min(1, this.cfg.volume)) * (ducked ? this.cfg.duck : 1);
    this.vol.gain.cancelScheduledValues(ctx.currentTime);
    if (now) this.vol.gain.setValueAtTime(target, ctx.currentTime);
    else this.vol.gain.setTargetAtTime(target, ctx.currentTime, DUCK_TC);
  }
}
