import { bus } from "./bus.js";
import { FluidText } from "./textfx.js";
import { Bgm } from "./bgm.js";
import { VoiceListener } from "./vad.js";
import { VisionWatcher } from "./vision.js";

const $ = (id) => document.getElementById(id);
const fx = new FluidText($("textfx"), $("line"));
window.aiText = fx; // デバッグ用：aiText.addSentence("テスト。", 2) などで表示だけ試せる
const hint = $("hint");
const input = $("input");
const micBtn = $("mic");
const canvas = $("wave");

// ------------------------------------------------------------ 背景のアバター
// 読み込みに失敗しても（WebGLが無いなど）、対話はそのまま続ける
let avatar = null;
let avatarSettings = null;
let motionsStatus = null; // 読み込んだ Mixamo の動き（サーバーのログ用。つながるたびに送る）
import("./avatar/avatar.js")
  .then(({ createAvatar }) => {
    avatar = createAvatar($("bg-layer"), bus);
    if (avatarSettings) avatar.applySettings(avatarSettings);
    window.aiAvatar = avatar; // デバッグ用：aiAvatar.play("wave") など
    avatar.motionsReady.then((m) => {
      motionsStatus = m;
      send({ type: "motions_status", ...m });
    });
  })
  .catch((e) => console.warn("アバターを表示できません:", e));

// ------------------------------------------------------------ WebSocket

let ws;
let retry = 500;
function connect() {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.onopen = () => {
    retry = 500;
    setHint("");
    if (motionsStatus) send({ type: "motions_status", ...motionsStatus });
  };
  ws.onclose = () => {
    setWaitingReply(false); // 返事は来ないので、聞き取りに戻る
    setHint("接続が切れました。再接続しています…");
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 5000);
  };
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
}
function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

// ------------------------------------------------------------ 音（再生とマイク）

// 音を鳴らすのは、サーバーが決めた1つの画面だけ（同じページを複数開いても反響しない）。
// 鳴らさない画面も、波形と文字は同じように動く（analyser を gain の手前に置いている）。
let ctx, outGain, aiAnalyser, micAnalyser;
let audioOwner = true;
function audio() {
  if (!ctx) {
    ctx = new AudioContext();
    aiAnalyser = ctx.createAnalyser();
    aiAnalyser.fftSize = 2048;
    outGain = ctx.createGain();
    outGain.gain.value = audioOwner ? 1 : 0;
    aiAnalyser.connect(outGain).connect(ctx.destination);
  }
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}
// 背景のBGM（音の担当の画面だけが鳴らす。曲名は右上に出す）
const bgm = new Bgm({ getCtx: audio, bus, send, captionEl: $("bgm-caption") });
// カメラで表情と手を振るしぐさを見る（コンソールでオンにしたとき、音の担当の画面だけ）
const vision = new VisionWatcher({ send, onError: (text) => setHint(text, 5000) });
window.aiVision = vision; // デバッグ用：aiVision.last（顔・表情の点数・手の数）、aiVision.fps

// ブラウザは操作が無いと音を出せないので、最初のクリック／キーで準備する
let unlocked = false;
function unlockAudio() {
  audio();
  unlocked = true;
  bgm.ready();
  applyMicMode();
}
addEventListener("pointerdown", unlockAudio, { once: true });
addEventListener("keydown", unlockAudio, { once: true });

// 再生キュー：sentence / gesture / done / session_end を届いた順に処理する
let endTimer;
const queue = [];
let playing = false;
let currentSource = null;
let speaking = false;

function b64ToBuf(b64) {
  const bin = atob(b64);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

function enqueue(item) {
  if (item.type === "sentence") item.decoded = audio().decodeAudioData(b64ToBuf(item.audio));
  queue.push(item);
  if (!playing) playNext();
}

async function playNext() {
  const item = queue.shift();
  if (!item) { playing = false; return; }
  playing = true;
  if (item.type === "gesture") {
    bus.emit("gesture", { name: item.name });
    return playNext();
  }
  if (item.type === "session_end") {
    // 会話の終わり：話し終えて少し余韻を置いてから、全部を奥へ流して消す
    clearTimeout(endTimer);
    if (!item.silent) bus.emit("farewell"); // 締めくくりの身振り（おじぎなど）
    endTimer = setTimeout(() => {
      fx.clear();
      bus.emit("session-end");
    }, item.silent ? 0 : 3500);
    return playNext();
  }
  if (item.type === "done") {
    if (speaking) { speaking = false; bus.emit("speaking-end"); }
    setWaitingReply(false); // 返事を最後まで話し終えた：聞き取りを再開する
    fx.setWaiting(false);
    state = "idle";
    bus.emit("idle");
    // 最後まで再生した（無言の聞き直し・お別れまでの時間を、サーバーはここから数える）
    if (audioOwner) send({ type: "played" });
    return playNext();
  }
  // sentence
  let buffer;
  try { buffer = await item.decoded; } catch { return playNext(); }
  if (!speaking) {
    speaking = true;
    state = "speaking";
    startReply();
    bus.emit("speaking-start");
  }
  showSentence(item.text, buffer.duration);
  bus.emit("sentence", { text: item.text, duration: buffer.duration });
  const src = audio().createBufferSource();
  src.buffer = buffer;
  src.connect(aiAnalyser);
  currentSource = src;
  src.onended = () => {
    if (currentSource !== src) return; // 割り込みで止めた
    currentSource = null;
    setTimeout(playNext, 120); // 文と文の間に少し間を置く
  };
  src.start();
}

function stopPlayback() {
  queue.length = 0;
  if (currentSource) {
    const s = currentSource;
    currentSource = null;
    try { s.stop(); } catch {}
  }
  playing = false;
  if (speaking) { speaking = false; bus.emit("speaking-end"); }
}

// ------------------------------------------------------------ 文字の表示

// 表示は textfx.js（シェーダー）に任せる。発話ごとにまとまりを作り、古いものは奥へ遠ざかる
let replyStarted = false;
function showUser(text) {
  replyStarted = false;
  fx.pushUser(text);
}
function startReply() {
  replyStarted = true;
  fx.startReply();
}
// 1文を、その音声の長さに合わせて1文字ずつ出す（返答の中の文はすべて同じ濃さのまま）
function showSentence(text, duration) {
  if (!replyStarted) startReply();
  fx.appendReply(text, duration);
}

let hintTimer;
function setHint(text, ms = 0) {
  hint.textContent = text;
  clearTimeout(hintTimer);
  if (ms) hintTimer = setTimeout(() => (hint.textContent = ""), ms);
}

// ------------------------------------------------------------ サーバーからのメッセージ

let state = "idle"; // idle | listening | transcribing | thinking | speaking

function onMessage(m) {
  switch (m.type) {
    case "transcribing":
      setWaitingReply(true);
      state = "transcribing";
      fx.setWaiting(true);
      bus.emit("transcribing");
      break;
    case "user_text":
      clearTimeout(endTimer); // 終わりの余韻の途中で話しかけられたら、消さずに続ける
      stopPlayback();
      if (m.text) {
        showUser(m.text);
        bus.emit("user-text", { text: m.text });
      } else {
        fx.setWaiting(false); // 聞き取れなかったときは、前の表示をそのまま残す
        setWaitingReply(false);
        setHint("聞き取れませんでした", 2500);
        state = "idle";
        bus.emit("idle");
      }
      break;
    case "thinking":
      setWaitingReply(true);
      state = "thinking";
      fx.setWaiting(true);
      bus.emit("thinking");
      break;
    case "sentence":
    case "gesture":
    case "done":
    case "session_end":
      enqueue(m);
      break;
    case "interrupt":
      stopPlayback();
      setWaitingReply(false);
      state = "idle";
      break;
    case "reset":
      stopPlayback();
      setWaitingReply(false);
      fx.clear();
      state = "idle";
      bus.emit("reset");
      break;
    case "audio_owner":
      audioOwner = !!m.you;
      if (outGain) outGain.gain.value = audioOwner ? 1 : 0;
      bgm.setOwner(audioOwner);
      vision.setOwner(audioOwner);
      setHint(audioOwner ? "" : "この画面は音を鳴らしません（ほかの画面が鳴らしています）", audioOwner ? 0 : 4000);
      applyMicMode(); // 常に聞くモードなら「画面をクリックすると、聞き始めます」を出す（上の setHint より後に）
      break;
    case "display":
      fx.setAmount(m.text_fluid);
      fx.setSettle(m.text_settle_ms);
      if (m.mic) {
        micCfg = m.mic;
        listener.setConfig(m.mic);
        updateMicPause(); // 割り込みの設定が、話している途中で変わったとき
        applyMicMode();
      }
      if (m.camera) vision.setConfig(m.camera);
      break;
    case "bgm": // BGMの曲の並び・音量など（コンソールで変える）
      bgm.setConfig(m);
      break;
    case "bgm_cmd": // コンソールの再生／一時停止／前／次
      bgm.command(m.cmd);
      break;
    case "bgm_caption": // ほかの画面がBGMの曲を流し始めた：曲名だけ出す
      bgm.showCaption(m.title, m.artist);
      break;
    case "avatar": // アバター用コンソールで変えた設定
      avatarSettings = m.settings;
      avatar?.applySettings(m.settings);
      break;
    case "avatar_gesture": // アバター用コンソールの「身振りを試す」
      avatar?.play(m.name);
      break;
    case "error":
      setHint(m.text, 4000);
      fx.setWaiting(false);
      setWaitingReply(false);
      state = "idle";
      bus.emit("idle");
      break;
  }
}

// ------------------------------------------------------------ 対話の開始（AIから声をかけてもらう）
// 入力欄の外をタップ／クリックすると、サーバーに「始めて」と伝える。
// 会話中なら、サーバー側で無視される（何度押しても大丈夫）。
addEventListener("pointerdown", (e) => {
  if (e.target.closest("#bar")) return;
  audio();
  send({ type: "start" });
});

// ------------------------------------------------------------ 入力（キーボード）

$("bar").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  audio();
  stopPlayback();
  send({ type: "text", text });
  input.value = "";
});

// ------------------------------------------------------------ 入力（マイク）

// マイクは録音している間だけ開く（話し終えたら閉じて、Macの「マイク使用中」の表示を消す）
let micStream = null, micSource = null, recorder = null, chunks = [];
let wantRec = false; // いま録音していたいか（マイクの準備中にキーを離したときの判定に使う）

async function startRec() {
  if (micCfg.mic_mode === "always") return; // 常に聞くモードでは、押して話す操作は使わない
  if (wantRec) return;
  wantRec = true;
  audio();
  stopPlayback();
  send({ type: "interrupt" });
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
    });
  } catch (err) {
    wantRec = false;
    setHint("マイクを使えません（ブラウザの許可を確認してください）", 5000);
    return;
  }
  if (!wantRec) { // マイクの準備中に、もう離していた
    stream.getTracks().forEach((t) => t.stop());
    return;
  }
  micStream = stream;
  micAnalyser = ctx.createAnalyser();
  micAnalyser.fftSize = 2048;
  micSource = ctx.createMediaStreamSource(stream);
  micSource.connect(micAnalyser);

  const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  recorder = rec;
  chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = async () => {
    releaseMic(stream); // 録音が終わったら、すぐマイクを閉じる
    const blob = new Blob(chunks, { type: rec.mimeType });
    if (blob.size < 2000) { state = "idle"; bus.emit("idle"); return; }
    const b64 = await new Promise((res) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(",")[1]);
      r.readAsDataURL(blob);
    });
    send({ type: "audio", data: b64, mime: rec.mimeType });
  };
  rec.start();
  state = "listening";
  micBtn.classList.add("rec");
  document.body.classList.add("recording");
  bus.emit("listening", { on: true });
}

function stopRec() {
  if (!wantRec) return;
  wantRec = false;
  if (!recorder || recorder.state !== "recording") return; // まだマイクの準備中（準備ができしだい閉じる）
  recorder.stop();
  state = "transcribing";
  micBtn.classList.remove("rec");
  document.body.classList.remove("recording");
  bus.emit("listening", { on: false });
}

function releaseMic(stream) {
  stream.getTracks().forEach((t) => t.stop());
  if (micStream === stream) {
    try { micSource?.disconnect(); } catch {}
    micStream = micSource = micAnalyser = null;
  }
}

// マイクボタン：押している間だけ録音（スペースキーと同じ）。常に聞くモードでは、聞くのを止める／再開する
micBtn.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  if (micCfg.mic_mode === "always") return toggleMute();
  micBtn.setPointerCapture?.(e.pointerId); // ボタンの外で離しても止まるように
  startRec();
});
for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) micBtn.addEventListener(ev, stopRec);
micBtn.addEventListener("keydown", (e) => { // キーボード操作（Enter長押し）でも同じ
  if (e.key === "Enter" && !e.repeat) { e.preventDefault(); startRec(); }
});
micBtn.addEventListener("keyup", (e) => { if (e.key === "Enter") stopRec(); });
// 画面を離れたら（タブ切り替えなど）、録音を止めてマイクを閉じる
addEventListener("blur", stopRec);
document.addEventListener("visibilitychange", () => document.hidden && stopRec());

// スペースキー長押しで録音（入力欄に文字を打っているときは除く）
let spaceDown = false;
addEventListener("keydown", (e) => {
  // Ctrl+. または ` でコンソールを開く
  if ((e.ctrlKey && e.key === ".") || (e.key === "`" && document.activeElement !== input)) {
    e.preventDefault();
    window.open("/console", "ai-dialogue-console");
    return;
  }
  // Ctrl+, でアバター用コンソールを開く
  if (e.ctrlKey && e.key === ",") {
    e.preventDefault();
    window.open("/avatar-console", "ai-dialogue-avatar-console");
    return;
  }
  if (e.code === "Space" && document.activeElement !== input && !e.repeat) {
    e.preventDefault();
    spaceDown = true;
    startRec();
  }
  if (e.key === "Escape") {
    stopPlayback();
    send({ type: "interrupt" });
    input.blur();
  }
});
addEventListener("keyup", (e) => {
  if (e.code === "Space" && spaceDown) {
    spaceDown = false;
    stopRec();
  }
});

// ------------------------------------------------------------ 入力（常に聞くモード）
// マイクを開いたままにして、話し終えた（少し黙った）ところで送る。鳴らす担当の画面だけが聞く
let micCfg = { mic_mode: "ptt", vad_barge_in: false };
const listener = new VoiceListener({
  getCtx: audio,
  onStart() {
    if (speaking || playing) { // 割り込み（AIが話している間も聞く設定のとき）
      stopPlayback();
      send({ type: "interrupt" });
    }
    state = "listening";
    document.body.classList.add("recording");
    bus.emit("listening", { on: true });
  },
  onEnd(b64) {
    setWaitingReply(true); // 話し終えた：AIが考えて話し終えるまで、マイクの音を拾わない
    state = "transcribing";
    document.body.classList.remove("recording");
    bus.emit("listening", { on: false });
    send({ type: "audio", data: b64, mime: "audio/wav" });
  },
  onCancel() {
    state = "idle";
    document.body.classList.remove("recording");
    bus.emit("listening", { on: false });
    bus.emit("idle");
  },
  onLevel(l) {
    send({ type: "mic_level", ...l });
  },
});
window.aiMic = listener; // デバッグ用（aiMic.floor など）
// 聞かないとき：
//   ・AIが考えている間（話し終えてから、AIが話し始めるまで。割り込みの設定によらない）
//   ・AIが話している間（割り込みの設定がオフのとき）
let waitingReply = false, aiSpeaking = false, waitTimer;
const WAIT_LIMIT_MS = 60000; // 返事が来ないまま、これだけたったら聞き取りに戻る（念のため）
function updateMicPause() {
  listener.setPaused(waitingReply || (aiSpeaking && !micCfg.vad_barge_in));
}
function setWaitingReply(on) {
  clearTimeout(waitTimer);
  if (on) waitTimer = setTimeout(() => setWaitingReply(false), WAIT_LIMIT_MS);
  if (on === waitingReply) return;
  waitingReply = on;
  updateMicPause();
}
// 話し始めたら「考えている間」は終わり。そこからは割り込みの設定に従う（オフなら、話し終えるまで聞かない）
bus.on("speaking-start", () => { aiSpeaking = true; waitingReply = false; clearTimeout(waitTimer); updateMicPause(); });
bus.on("speaking-end", () => { aiSpeaking = false; updateMicPause(); });

async function applyMicMode() {
  const always = micCfg.mic_mode === "always";
  micBtn.classList.toggle("always", always);
  if (always && audioOwner && unlocked) {
    stopRec();
    try {
      await listener.start();
      micAnalyser = listener.analyser; // 話している間の波形に使う
      if (hint.textContent.startsWith("画面をクリック")) setHint("");
      micBtn.classList.toggle("muted", listener.muted);
    } catch (e) {
      setHint("マイクを使えません（ブラウザの許可を確認してください）", 5000);
    }
  } else {
    if (listener.running) {
      listener.stop();
      micAnalyser = null;
    }
    if (always && audioOwner && !unlocked) setHint("画面をクリックすると、聞き始めます");
  }
}
function toggleMute() {
  listener.setMuted(!listener.muted);
  micBtn.classList.toggle("muted", listener.muted);
  setHint(listener.muted ? "聞くのを止めています（マイクボタンで再開）" : "聞いています", listener.muted ? 0 : 2000);
}

// ------------------------------------------------------------ 波形

const g = canvas.getContext("2d");
const N = 160; // 描く点の数
const pts = new Float32Array(N);
const data = new Float32Array(2048);
let W = 0, H = 0, dpr = 1;

function resize() {
  dpr = Math.min(devicePixelRatio || 1, 2);
  W = canvas.clientWidth;
  H = canvas.clientHeight;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
}
addEventListener("resize", resize);
resize();

function frame(t) {
  requestAnimationFrame(frame);
  let source = "idle";
  let an = null;
  if (state === "listening" && micAnalyser) { an = micAnalyser; source = "mic"; }
  else if (currentSource && aiAnalyser) { an = aiAnalyser; source = "ai"; }

  let rms = 0;
  const target = new Float32Array(N);
  if (an) {
    an.getFloatTimeDomainData(data);
    for (let i = 0; i < data.length; i++) rms += data[i] * data[i];
    rms = Math.sqrt(rms / data.length);
    // 波形を N 点に間引き、端を0に絞って線が画面外へ自然に消えるようにする
    const gain = source === "mic" ? 2.2 : 1.6;
    for (let i = 0; i < N; i++) {
      const env = Math.sin((Math.PI * i) / (N - 1)) ** 0.6;
      target[i] = data[Math.floor((i / N) * data.length)] * gain * env;
    }
  }
  // 待機中・考え中は、ゆっくりうねる細い線（考え中は少し速く震える）
  const s = t / 1000;
  const thinking = state === "thinking" || state === "transcribing";
  for (let i = 0; i < N; i++) {
    const x = i / (N - 1);
    let base = 0.12 * Math.sin(x * Math.PI * 1.3 + s * 0.35) + 0.05 * Math.sin(x * Math.PI * 3.1 - s * 0.6);
    if (thinking) base += 0.02 * Math.sin(x * 60 + s * 9) * Math.sin(s * 2.3);
    target[i] += base;
  }
  // フレーム間でなめらかにつなぐ
  const k = an ? 0.45 : 0.08;
  for (let i = 0; i < N; i++) pts[i] += (target[i] - pts[i]) * k;

  bus.emit("level", { rms: Math.min(1, rms * 4), source });

  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  g.strokeStyle = "rgba(255,255,255,0.5)";
  g.lineWidth = 3;
  g.lineJoin = "round";
  g.lineCap = "round";
  const cy = H * 0.47;
  const amp = H * 0.28;
  g.beginPath();
  for (let i = 0; i < N; i++) {
    const x = (i / (N - 1)) * W;
    const y = cy + pts[i] * amp;
    if (i === 0) g.moveTo(x, y);
    else {
      const px = ((i - 1) / (N - 1)) * W;
      const py = cy + pts[i - 1] * amp;
      g.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
    }
  }
  g.stroke();
}
requestAnimationFrame(frame);

connect();
