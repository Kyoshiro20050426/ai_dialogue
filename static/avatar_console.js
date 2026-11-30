// アバター用コンソール：プレビュー・身振りを試す・見た目と動きと、きっかけの設定
import { createAvatar, AVATAR_DEFAULTS } from "./avatar/avatar.js";
import { GESTURES } from "./avatar/gestures.js";

const $ = (id) => document.getElementById(id);

// [設定名, 表示名, 種類, 最小, 最大, 刻み]
const LOOK = [
  ["enabled", "表示する", "check"],
  ["count", "点の数", "range", 5000, 120000, 1000],
  ["point_size", "点の大きさ", "range", 0.3, 3, 0.05],
  ["opacity", "濃さ（手前の文字が読める程度に）", "range", 0, 1, 0.01],
  ["shimmer", "きらめき", "range", 0, 1, 0.01],
  ["fray", "ほつれ（点が漂う）", "range", 0, 2, 0.05],
  ["pos_x", "横の位置（m）", "range", -1.5, 1.5, 0.01],
  ["pos_y", "縦の位置（m）", "range", -1, 1, 0.01],
  ["scale", "大きさ", "range", 0.3, 2.5, 0.01],
  ["yaw", "向き（度）", "range", -180, 180, 1],
  ["cam_dist", "カメラの距離（m）", "range", 1.5, 10, 0.05],
  ["cam_height", "カメラの高さ（m、小さいほど人形が上へ）", "range", 0, 1.8, 0.01],
];
const MOVE = [
  ["breath", "呼吸と揺れ", "range", 0, 3, 0.05],
  ["talk_freq", "話すときの小さな身振りの頻度", "range", 0, 1, 0.05],
  ["level_link", "声の大きさとの連動", "range", 0, 2, 0.05],
  ["gesture_speed", "身振りの速さ", "range", 0.3, 2, 0.05],
  ["state_poses", "聞いている・考え中の姿勢をとる", "check"],
];
const CUES = [
  ["auto_gestures", "きっかけで身振りをする", "check"],
  ["cue_greet", "AIから声をかける（最初の文）", "select"],
  ["cue_question", "返答の文が「？」で終わる", "select"],
  ["cue_thanks", "文に「ありがとう」がある", "select"],
  ["cue_unknown", "代わりの言葉「ちょっと分からないな」系", "select"],
  ["cue_rest", "代わりの言葉「頭が痛いから少し休ませて」系", "select"],
  ["cue_farewell", "会話の締めくくり（話し終えたあと）", "select"],
];
const APPLY_ON_CHANGE = new Set(["count"]); // 作り直しが重いものは、指を離したときだけ

let settings = { ...AVATAR_DEFAULTS };

// ------------------------------------------------------------ プレビュー
const avatar = createAvatar($("preview"));
window.aiAvatar = avatar; // 調整用：aiAvatar.debugPose({ rightUpperArm: [0, 0, 40] })

let fakeTimer = null;
function setPreviewState(state) {
  for (const b of $("states").children) b.classList.toggle("on", b.dataset.state === state);
  avatar.setState(state);
  clearInterval(fakeTimer);
  avatar.setLevel(0);
  if (state === "speaking") {
    // 疑似の声：音量がゆれ、2.4秒ごとに「次の文」が始まる
    let n = 0;
    avatar.motion.onSentence();
    fakeTimer = setInterval(() => {
      n++;
      avatar.setLevel(0.15 + 0.2 * Math.abs(Math.sin(n * 0.9)) * Math.random());
      if (n % 24 === 0) avatar.motion.onSentence();
    }, 100);
  }
}
$("states").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) setPreviewState(b.dataset.state);
});

// ------------------------------------------------------------ 身振りを試す
for (const [name, g] of Object.entries(GESTURES)) {
  const b = document.createElement("button");
  b.innerHTML = `${g.label}<small>${name}</small>`;
  b.onclick = () => {
    avatar.play(name);
    if ($("toDisplay").checked) send({ type: "gesture", name });
  };
  $("gestures").appendChild(b);
}

// ------------------------------------------------------------ 設定の欄
function gestureOptions(sel) {
  sel.add(new Option("（しない）", ""));
  for (const [name, g] of Object.entries(GESTURES)) sel.add(new Option(`${g.label}（${name}）`, name));
}
const fmt = (v, step) => (step >= 1 ? String(Math.round(v)) : Number(v).toFixed(step < 0.05 ? 2 : step < 0.1 ? 2 : 1));

function buildFields(container, spec) {
  for (const [key, label, kind, min, max, step] of spec) {
    const wrap = document.createElement("div");
    if (kind === "check") {
      wrap.innerHTML = `<label class="check"><input type="checkbox" id="f_${key}"> ${label}</label>`;
      container.appendChild(wrap);
      $(`f_${key}`).onchange = (e) => change(key, e.target.checked, true);
      continue;
    }
    wrap.className = "field";
    if (kind === "range") {
      wrap.innerHTML = `<label for="f_${key}">${label}<span id="v_${key}"></span></label>
        <input type="range" id="f_${key}" min="${min}" max="${max}" step="${step}">`;
      container.appendChild(wrap);
      const el = $(`f_${key}`);
      el.oninput = () => {
        $(`v_${key}`).textContent = fmt(el.value, step);
        change(key, Number(el.value), !APPLY_ON_CHANGE.has(key));
      };
      el.onchange = () => change(key, Number(el.value), true);
    } else {
      wrap.innerHTML = `<label for="f_${key}">${label}</label><select id="f_${key}"></select>`;
      container.appendChild(wrap);
      gestureOptions($(`f_${key}`));
      $(`f_${key}`).onchange = (e) => change(key, e.target.value, true);
    }
  }
}
buildFields($("look"), LOOK);
buildFields($("move"), MOVE);
buildFields($("cues"), CUES);

function showSettings(s) {
  for (const [key, , kind, , , step] of [...LOOK, ...MOVE, ...CUES]) {
    const el = $(`f_${key}`);
    if (!el || document.activeElement === el) continue;
    if (kind === "check") el.checked = !!s[key];
    else el.value = s[key] ?? "";
    if (kind === "range") $(`v_${key}`).textContent = fmt(s[key], step);
  }
}

// スライダーを動かした時点で、プレビューに当てて、サーバー（→対話画面）へ送る
let pending = {};
let sendTimer = null;
function change(key, value, apply) {
  settings[key] = value;
  if (apply) avatar.applySettings({ [key]: value });
  else if (key !== "count") avatar.applySettings({ [key]: value });
  if (!apply) return;
  pending[key] = value;
  clearTimeout(sendTimer);
  sendTimer = setTimeout(() => {
    send({ type: "update", settings: pending });
    pending = {};
  }, 60);
}

$("defaults").onclick = () => {
  if (confirm("アバターの設定を、すべて既定値に戻しますか？")) send({ type: "defaults" });
};

// ------------------------------------------------------------ ログ
function addLog(m) {
  const d = document.createElement("div");
  d.className = "e";
  const t = new Date(m.t * 1000).toLocaleTimeString("ja-JP", { hour12: false });
  d.innerHTML = `<span class="t">${t}</span><span></span>`;
  d.lastChild.textContent = m.text;
  const log = $("log");
  log.prepend(d);
  while (log.children.length > 200) log.lastChild.remove();
}

// ------------------------------------------------------------ サーバーとの接続
let ws;
function connect() {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/avatar`);
  ws.onopen = () => { $("conn").textContent = "接続"; $("dot").className = "dot on"; };
  ws.onclose = () => {
    $("conn").textContent = "切断（再接続中）";
    $("dot").className = "dot";
    setTimeout(connect, 1500);
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "avatar_state") {
      settings = { ...AVATAR_DEFAULTS, ...m.settings };
      avatar.applySettings(settings);
      showSettings(settings);
    } else if (m.type === "avatar_status") {
      $("disp").textContent = `${m.displays} 枚`;
    } else if (m.type === "logs") {
      $("log").textContent = "";
      m.items.forEach(addLog);
    } else if (m.type === "log") addLog(m);
  };
}
function send(o) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(o));
}

showSettings(settings);
connect();
