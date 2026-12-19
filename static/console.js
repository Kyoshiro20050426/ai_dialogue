const $ = (id) => document.getElementById(id);
const FIELDS = ["system_prompt", "temperature", "top_p", "top_k", "max_new_tokens", "history_turns",
                "reasoning_margin_tokens", "reasoning_effort",
                "tts_engine", "aivis_speed", "say_voice", "text_fluid", "text_settle_ms",
                "openai_base_url", "ollama_base_url",
                "soft_end_turns", "max_turns", "notice_turn", "random_seed", "idle_reset_sec", "short_reply_chars", "short_reply_count",
                "silence_prompt_sec", "silence_farewell_sec",
                "opening_question", "greet_mode", "greet_delay_sec",
                "asr_model", "asr_language", "mic_mode", "vad_silence_ms", "vad_min_speech_ms", "vad_max_sec"];
// リストの設定（画面では改行や読点で区切った文字列）
const BOOL_FIELDS = ["turn_directives", "vad_barge_in", "camera_enabled", "camera_wave_greet", "camera_expression_llm"];
const LIST_FIELDS = { question_styles: "\n", end_words: "、", unknown_lines: "\n", rest_lines: "\n",
                      silence_prompt_lines: "\n", silence_farewell_lines: "\n", banned_words: "\n", gestures: "、" };
const KEY_FIELDS = { gemini: "gemini_api_key", openai: "openai_api_key", ollama: "ollama_api_key" };
const LLM_LABEL = { local: "ローカル", gemini: "Gemini", openai: "OpenAI互換", ollama: "Ollama" };

let ws;
function connect() {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/console`);
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  ws.onclose = () => { $("busy").textContent = "切断（再接続中）"; setTimeout(connect, 1500); };
}
const send = (o) => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));

function onMessage(m) {
  if (m.type === "state") applyState(m);
  else if (m.type === "status") applyStatus(m);
  else if (m.type === "logs") { $("log").textContent = ""; m.items.forEach(addLog); }
  else if (m.type === "log") addLog(m);
  else if (m.type === "bgm_now") showBgmNow(m);
  else if (m.type === "mic_level") showMicLevel(m);
  else if (m.type === "vision") showVision(m);
  else if (m.type === "api_test") {
    const r = $(`res_${m.kind}`);
    r.className = "res " + (m.ok ? "ok" : "ng");
    r.textContent = m.ok ? `接続OK（モデル ${m.models.length} 個）` : `失敗：${m.error}`;
  }
}

function applyState(m) {
  const s = m.settings;
  const llm = $("llm");
  llm.textContent = "";
  for (const c of m.llm_choices) {
    const [kind, ...rest] = c.split(":");
    llm.add(new Option(`${LLM_LABEL[kind] ?? kind}: ${rest.join(":")}`, c));
  }
  llm.value = s.llm;
  $("geminiNote").textContent = "外部API（Gemini・OpenAI互換・Ollama）は、下の「外部API」で接続するとここに並びます";
  for (const [kind, f] of Object.entries(KEY_FIELDS)) {
    const v = m.secrets?.[f];
    $(f).placeholder = v ? `保存済み ${v}` : "未設定";
  }
  // 音声認識の選択肢（値を入れる前に作る）
  fillSelect($("asr_model"), m.asr_choices ?? []);
  fillSelect($("asr_language"), m.asr_languages ?? []);
  for (const f of FIELDS) if (document.activeElement !== $(f)) $(f).value = s[f] ?? "";
  for (const f of ["vad_level_db", "vad_min_db"]) {
    if (document.activeElement !== $(f)) $(f).value = s[f];
    $(`${f}_v`).textContent = `${s[f]} dB`;
  }
  $("vadBox").style.opacity = s.mic_mode === "always" ? 1 : 0.45;
  for (const f of BOOL_FIELDS) $(f).checked = !!s[f];
  showCamera(s, m.camera ?? {});
  for (const [f, sep] of Object.entries(LIST_FIELDS))
    if (document.activeElement !== $(f)) $(f).value = (s[f] ?? []).join(sep);
  $("llmGestures").textContent = (m.llm_gestures ?? []).join("、") || "なし";
  $("gestureChoices").textContent = (m.gesture_choices ?? []).join("、");
  $("persona").textContent = `${m.persona_file ?? "persona.json"} を読み直す`;
  $("persona").disabled = !m.persona_exists;
  $("text_fluid_v").textContent = Number(s.text_fluid).toFixed(1);
  applyBgm(s, m.bgm_now);
  $("text_settle_ms_v").textContent = `${s.text_settle_ms} ms`;

  const sp = $("aivis_speaker");
  sp.textContent = "";
  sp.add(new Option(m.speakers.length ? "（最初の話者）" : "（AivisSpeechが起動していません）", ""));
  for (const x of m.speakers) sp.add(new Option(`${x.label} [${x.id}]`, x.id));
  sp.value = s.aivis_speaker ?? "";

  const h = $("history");
  h.textContent = "";
  for (const x of m.history) {
    const p = document.createElement("p");
    p.className = x.role === "user" ? "u" : "a";
    p.textContent = (x.role === "user" ? "人: " : "AI: ") + x.content;
    h.appendChild(p);
  }
}

function applyStatus(m) {
  $("busy").textContent = m.busy ? "応答中" : "待機";
  $("busyDot").className = "dot " + (m.busy ? "busy" : "on");
  $("sLlm").textContent = m.llm ?? "-";
  $("sLlmSt").textContent = m.llm_status === "準備完了" ? "" : `（${m.llm_status}）`;
  $("sAsr").textContent = m.asr_status === "準備完了" && m.asr ? m.asr.replace(/^local:/, "").replace(/^.*\//, "") : m.asr_status;
  $("sTts").textContent = m.tts_engine;
  const mem = m.memory;
  $("sMem").textContent = `プロセス ${mem.rss_gb} GB` + (mem.gpu_gb != null ? ` / GPU ${mem.gpu_gb} GB` : "") + ` / 全体 ${mem.system_used_pct}%`;
  $("sDisp").textContent = `${m.displays} 枚`;
  $("busy").textContent += `・${m.turns ?? 0}往復目` + (m.greeted && !m.turns ? "（声かけ済み・質問待ち）" : "");
}

function addLog(e) {
  const box = $("log");
  const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
  const d = document.createElement("div");
  d.className = `e ${e.kind}`;
  const time = new Date(e.t * 1000).toLocaleTimeString("ja-JP", { hour12: false });
  const meta = [];
  if (e.ms != null) meta.push(`${e.ms} ms`);
  if (e.engine) meta.push(e.engine);
  if (e.first_reasoning_ms != null || e.reasoning_tokens) {
    // 推論型のモデル：推論の始まりと本文の始まりを分けて出す
    meta.push(`推論の始まり ${e.first_reasoning_ms ?? "-"} ms`);
    meta.push(`本文の始まり ${e.first_content_ms ?? "なし"}${e.first_content_ms != null ? " ms" : ""}`);
    const amount = [];
    if (e.reasoning_chars) amount.push(`${e.reasoning_chars} 文字`);
    if (e.reasoning_tokens) amount.push(`${e.reasoning_tokens} トークン`);
    if (amount.length) meta.push(`推論 ${amount.join("・")}`);
  } else if (e.first_token_ms != null) meta.push(`最初のトークン ${e.first_token_ms} ms`);
  d.innerHTML = `<span class="t"></span><span class="k"></span><span class="x"></span>`;
  d.children[0].textContent = time;
  d.children[1].textContent = e.kind;
  d.children[2].textContent = e.text + (meta.length ? `  ` : "");
  if (meta.length) {
    const m = document.createElement("span");
    m.className = "m";
    m.textContent = `（${meta.join(" / ")}）`;
    d.children[2].appendChild(m);
  }
  box.appendChild(d);
  while (box.children.length > 400) box.firstChild.remove();
  if (stick) box.scrollTop = box.scrollHeight;
}

$("save").onclick = () => {
  const settings = { llm: $("llm").value, aivis_speaker: $("aivis_speaker").value };
  for (const f of FIELDS) settings[f] = $(f).value;
  for (const f of Object.keys(LIST_FIELDS)) settings[f] = $(f).value;
  for (const f of BOOL_FIELDS) settings[f] = $(f).checked;
  send({ type: "update", settings });
};
// ヌルヌル度はスライダーを動かした時点で反映する
$("text_fluid").oninput = (e) => {
  $("text_fluid_v").textContent = Number(e.target.value).toFixed(1);
  send({ type: "update", settings: { text_fluid: e.target.value } });
};
$("text_settle_ms").oninput = (e) => {
  $("text_settle_ms_v").textContent = `${e.target.value} ms`;
  send({ type: "update", settings: { text_settle_ms: e.target.value } });
};
// ------------------------------------------------------------ 音声認識とマイク
function fillSelect(sel, items) {
  const cur = sel.value;
  sel.textContent = "";
  for (const [v, label] of items) sel.add(new Option(label, v));
  if (cur) sel.value = cur;
}
// マイクの使い方・割り込み・大きさのしきい値は、変えた時点で反映する
$("mic_mode").onchange = (e) => {
  $("vadBox").style.opacity = e.target.value === "always" ? 1 : 0.45;
  send({ type: "update", settings: { mic_mode: e.target.value } });
};
$("vad_barge_in").onchange = (e) => send({ type: "update", settings: { vad_barge_in: e.target.checked } });
// ------------------------------------------------------------ カメラ
for (const f of ["camera_enabled", "camera_wave_greet", "camera_expression_llm"])
  $(f).onchange = (e) => send({ type: "update", settings: { [f]: e.target.checked } });
const EXPR = { smile: "笑顔", surprised: "驚き", frown: "むずかしい顔", neutral: "ふつう" };
function showCamera(s, c) {
  let text = "カメラ：オフ";
  if (s.camera_enabled) {
    if (c.fetching) text = "カメラ：部品をダウンロード中…（ログに進み具合が出ます）";
    else if (!c.ready) text = "カメラ：部品がそろっていません（ログを確認し、ネットにつないで、もう一度オンにしてください）";
    else if (c.error) text = `カメラ：使えません（${c.error}）`;
    else if (c.on) text = "カメラ：見ています（音の担当の対話画面）";
    else text = "カメラ：対話画面を待っています（対話画面を開くと、カメラを使ってよいか聞かれます）";
  }
  $("cameraInfo").textContent = text;
  $("camera_wave_greet").disabled = $("camera_expression_llm").disabled = !s.camera_enabled;
  if (!c.on) $("visionLive").textContent = "";
}
// カメラの様子（0.5秒ごと）。点数は 0〜1（しきい値は static/vision_logic.js）
function showVision(v) {
  const rate = v.fps != null ? `　（1秒に ${v.fps} 回${v.fps < 8 ? "：少ないので、手を振っても気づきにくい" : ""}）` : "";
  if (!v.face && !v.hands) { $("visionLive").textContent = "だれも見えていません" + rate; return; }
  const sc = v.scores ? `（笑顔 ${v.scores.smile.toFixed(2)}／驚き ${v.scores.surprised.toFixed(2)}／むずかしい顔 ${v.scores.frown.toFixed(2)}）` : "";
  const face = v.face ? `顔：あり　表情：${EXPR[v.expression] ?? "-"}${sc}　最近の表情：${EXPR[v.recent] ?? "-"}` : "顔：なし";
  $("visionLive").textContent = `${face}　手：${v.hands}${rate}`;
}
for (const f of ["vad_level_db", "vad_min_db"])
  $(f).oninput = (e) => {
    $(`${f}_v`).textContent = `${e.target.value} dB`;
    send({ type: "update", settings: { [f]: Number(e.target.value) } });
  };
// 音の大きさ（-80〜0 dB を棒の長さに）。赤い線が「話し声とみなす」大きさ
function showMicLevel(l) {
  const pct = (db) => `${Math.max(0, Math.min(100, ((db + 80) / 80) * 100))}%`;
  $("micBar").style.width = pct(l.db);
  $("micBar").style.background = l.speaking ? "var(--ok)" : "var(--accent)";
  $("micThr").style.left = pct(l.thr);
  $("micLevel").textContent = `マイクの音：${l.db.toFixed(0)} dB（周りの音 ${l.floor.toFixed(0)} dB、話し声とみなす ${l.thr.toFixed(0)} dB）`
    + (l.paused ? "・いまは聞いていません" : l.speaking ? "・話しています" : "");
}

// ------------------------------------------------------------ BGM
let bgmSettings = null;
let bgmNow = {};
function applyBgm(s, now) {
  bgmSettings = s;
  for (const f of ["bgm_enabled", "bgm_shuffle", "bgm_caption"]) $(f).checked = !!s[f];
  for (const f of ["bgm_volume", "bgm_duck"]) {
    if (document.activeElement !== $(f)) $(f).value = s[f];
    $(`${f}_v`).textContent = Number(s[f]).toFixed(2);
  }
  if (now) bgmNow = now;
  // 曲名を書いている途中なら、一覧を作り直さない
  if (!$("bgmList").contains(document.activeElement)) renderBgmList();
  showBgmNow(bgmNow);
}
function renderBgmList() {
  const list = $("bgmList");
  list.textContent = "";
  const files = bgmSettings.bgm_playlist;
  if (!files.length) list.innerHTML = '<p class="note">曲がありません。下の「曲を追加」から入れてください。</p>';
  files.forEach((file, i) => {
    const meta = bgmSettings.bgm_meta[file] || { title: "", artist: "" };
    const row = document.createElement("div");
    row.className = "trk";
    row.dataset.file = file;
    row.innerHTML = `<span class="now"></span>
      <input class="title" placeholder="曲名" aria-label="曲名">
      <input class="artist" placeholder="作曲者" aria-label="作曲者">
      <span class="ops"><button data-op="up" title="上へ">↑</button><button data-op="down" title="下へ">↓</button><button data-op="del" title="削除">削除</button></span>
      <span class="file"></span>`;
    row.querySelector(".title").value = meta.title;
    row.querySelector(".artist").value = meta.artist;
    row.querySelector(".file").textContent = file;
    row.querySelector("[data-op=up]").disabled = i === 0;
    row.querySelector("[data-op=down]").disabled = i === files.length - 1;
    list.appendChild(row);
  });
}
function showBgmNow(now) {
  bgmNow = now || {};
  const text = $("sDisp").textContent.startsWith("0") ? "対話画面がありません"
    : bgmNow.file ? `${bgmNow.playing ? "再生中" : "停止中"}：${bgmNow.title || bgmNow.file}${bgmNow.artist ? ` ／ ${bgmNow.artist}` : ""}`
    : "まだ流れていません（対話画面を一度クリックすると始まります）";
  $("bgmNow").textContent = text;
  for (const row of $("bgmList").children) {
    const mark = row.querySelector?.(".now");
    if (mark) mark.textContent = row.dataset.file === bgmNow.file && bgmNow.playing ? "♪" : "";
  }
}
document.querySelectorAll("[data-bgm]").forEach((b) => (b.onclick = () => send({ type: "bgm_cmd", cmd: b.dataset.bgm })));
for (const f of ["bgm_enabled", "bgm_shuffle", "bgm_caption"])
  $(f).onchange = (e) => send({ type: "update", settings: { [f]: e.target.checked } });
for (const f of ["bgm_volume", "bgm_duck"])
  $(f).oninput = (e) => {
    $(`${f}_v`).textContent = Number(e.target.value).toFixed(2);
    send({ type: "update", settings: { [f]: e.target.value } });
  };
$("bgmList").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-op]");
  if (!b) return;
  const file = b.closest(".trk").dataset.file;
  const list = [...bgmSettings.bgm_playlist];
  const i = list.indexOf(file);
  if (b.dataset.op === "del") {
    if (confirm(`「${file}」を削除しますか？（bgm フォルダからファイルも消えます）`)) send({ type: "bgm_delete", file });
    return;
  }
  const j = b.dataset.op === "up" ? i - 1 : i + 1;
  if (j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  send({ type: "update", settings: { bgm_playlist: list } });
});
$("bgmList").addEventListener("change", (e) => {
  if (!e.target.matches("input.title, input.artist")) return;
  const meta = structuredClone(bgmSettings.bgm_meta);
  for (const row of $("bgmList").querySelectorAll(".trk")) {
    meta[row.dataset.file] = { title: row.querySelector(".title").value.trim(), artist: row.querySelector(".artist").value.trim() };
  }
  send({ type: "update", settings: { bgm_meta: meta } });
});
// 曲の追加：ファイルの中身をそのまま送る（1曲ずつ、進み具合を出す）
$("bgmFile").onchange = async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  for (const [k, file] of files.entries()) {
    const label = `${file.name}（${k + 1}/${files.length}）`;
    try {
      await new Promise((resolve, reject) => {
        const x = new XMLHttpRequest();
        x.open("PUT", `/api/bgm/${encodeURIComponent(file.name)}`);
        x.upload.onprogress = (ev) => {
          if (ev.lengthComputable) $("bgmUp").textContent = `追加中：${label} ${Math.round((ev.loaded / ev.total) * 100)}%`;
        };
        x.onload = () => (x.status < 300 ? resolve() : reject(new Error(JSON.parse(x.responseText || "{}").detail || x.status)));
        x.onerror = () => reject(new Error("送れませんでした"));
        x.send(file);
      });
      $("bgmUp").textContent = `追加しました：${label}`;
    } catch (err) {
      $("bgmUp").textContent = `追加できませんでした：${label} ${err.message}`;
    }
  }
};

// 外部API：キーとURLを保存してから、モデル一覧を取りに行く
document.querySelectorAll("[data-test]").forEach((btn) => {
  btn.onclick = () => {
    const kind = btn.dataset.test;
    const keyEl = $(KEY_FIELDS[kind]);
    if (keyEl.value.trim()) send({ type: "secrets", values: { [KEY_FIELDS[kind]]: keyEl.value.trim() } });
    keyEl.value = "";
    if (kind !== "gemini") {
      const f = `${kind}_base_url`;
      send({ type: "update", settings: { [f]: $(f).value.trim() } });
    }
    const r = $(`res_${kind}`);
    r.className = "res";
    r.textContent = "接続中…";
    send({ type: "test_api", kind });
  };
});
$("reset").onclick = () => send({ type: "reset" });
$("persona").onclick = () => send({ type: "persona" });
$("greet").onclick = () => send({ type: "greet" });
$("interrupt").onclick = () => send({ type: "interrupt" });
$("say").onsubmit = (e) => {
  e.preventDefault();
  const t = $("sayText").value.trim();
  if (t) send({ type: "text", text: t });
  $("sayText").value = "";
};

connect();
