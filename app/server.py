"""対話サーバー。

  対話画面             http://localhost:8000/                （Ctrl+. でコンソール、Ctrl+, でアバター用コンソールを開く）
  コンソール           http://localhost:8000/console
  アバター用コンソール http://localhost:8000/avatar-console

起動： uv run python -m app.server [--llm local:Qwen/Qwen3-1.7B] [--port 8000] [--no-tailscale]
（同じ Tailscale のネットワークのタブレットなどからも、コンソールを開ける。app/remote_access.py）
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path

import psutil
import uvicorn
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketDisconnected
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import llm as llm_mod
from . import vision_assets
from .remote_access import AccessGuard, TailscaleListener
from .asr import LANGUAGE_CHOICES, LOCAL_ASR_CHOICES, OPENAI_ASR_CHOICES
from .avatar_config import AVATAR_DEFAULTS, GESTURE_NAMES, AvatarSettings
from .director import (EXPRESSION_NOTES, GREET_PLACEHOLDER, WAVE_NOTE, Director, strip_directives, user_with,
                       with_notes)
from .gestures import GestureCues
from .motions import MOTIONS_DIR, once_names, read_motions, status_text as motions_status_text
from .llm import LLMConnectionError
from .config import (BGM_DIR, BGM_EXTS, GEMINI_MODEL_CHOICES, LOCAL_MODEL_CHOICES, PERSONA_PATH, STATIC_DIR, Settings,
                     gemini_available, load_persona, masked_secrets, save_secrets)
from .textproc import END_TAG_RE, THINK_RE, TAG_RE, SentenceSplitter, clean, find_banned, visible_part
from .tts import TTS


class State:
    def __init__(self):
        self.settings = Settings.load()
        self.model_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="model")  # ASR・LLM（GPUは1本で順番に）
        self.tts_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="tts")
        self.asr = None
        self.asr_status = "未読み込み"
        self.llm: llm_mod.LLM | None = None
        self.llm_status = "読み込み中"
        self.tts = TTS()
        self.history: list[dict] = []
        self.displays: set[WebSocket] = set()
        self.consoles: set[WebSocket] = set()
        self.logs: list[dict] = []
        self.turn_stop: threading.Event | None = None
        self.turn_task: asyncio.Task | None = None
        self.gemini_models: list[str] | None = None
        self.ext_models: dict[str, list[str]] = {}  # 接続テストで取れた外部APIのモデル一覧
        self.busy = False
        self.director = Director()          # 返し方の選択と、会話の締めくくり
        self.greeting: str | None = None     # AIから最初にかけた言葉（往復数には数えない。履歴の先頭にも入れる）
        self.last_activity = time.time()     # 放置でリセットするための最終操作時刻
        self.last_fallback = ""              # 直前に使った「分からない／休ませて」の言葉（続けて同じものを避ける）
        self.audio_owner: WebSocket | None = None  # 音を鳴らす対話画面（反響を防ぐため1つだけ）
        self.avatar = AvatarSettings.load()          # アバターの設定（avatar.json）
        self.avatar_consoles: set[WebSocket] = set()  # アバター用コンソール
        self.cues = GestureCues()                    # きっかけから身振りを選ぶ
        self.bgm_now: dict = {}                      # いま流れている曲（音の担当の画面から届く）
        # 無言の見張り（常に聞くモードだけ）："asked"＝AIが質問した／"prompted"＝聞き直した
        self.silence_stage: str | None = None
        self.silence_since: float | None = None      # AIがそれを言い終えた時刻（音の担当の画面が知らせる）
        self.mic_speaking = False                    # 常に聞くモードで、いま話し声を拾っているか
        self.mic_spoke_at = 0.0                      # 最後に話し声を拾っていた時刻
        self.greet_auto = False                      # いまの声かけは「自動で呼びかけ」か（だれもいないかもしれない）
        self.prompt_checked = ""                     # 置き換え忘れの {…} を確かめ済みのシステムプロンプト
        self.motions_logged = ""                     # 画面から届いた Mixamo の読み込み結果（同じものは1回だけログに出す）
        # カメラ（音の担当の画面が、表情と手を見て知らせてくる）
        self.vision: dict = {}                       # 最後に届いた様子 {face, hands, expression, recent, scores, t}
        self.vision_on = False                       # 画面がカメラを開いているか
        self.vision_error = ""                       # カメラや部品が使えなかった理由
        self.vision_fetching = False                 # 部品をダウンロード中
        self.vision_reacted: dict[str, float] = {}   # 身振りで反応した時刻（続けて反応しすぎないように）
        self.greet_notes: list[str] = []             # 次の声かけの指示に添える様子（手を振ってくれた など）
        self.port = 8000                             # 待ち受けるポート（main() で決める）
        self.tailscale = False                       # Tailscale のアドレスでも待ち受けるか（main() で決める）
        BGM_DIR.mkdir(exist_ok=True)
        if self.settings.sync_bgm():                 # bgm/ の中身に並びを合わせる
            self.settings.save()


S = State()


# ---------------------------------------------------------------- 送信ヘルパー

async def _send_all(targets: set[WebSocket], msg: dict) -> None:
    data = json.dumps(msg, ensure_ascii=False)
    for ws in list(targets):
        try:
            await ws.send_text(data)
        except Exception:
            targets.discard(ws)


async def to_displays(msg: dict) -> None:
    await _send_all(S.displays, msg)


async def set_audio_owner(ws: WebSocket | None) -> None:
    """音を鳴らす画面を決めて、各画面に「あなたが鳴らす／鳴らさない」を知らせる。"""
    if ws is S.audio_owner and ws is not None:
        return
    S.audio_owner = ws
    for d in list(S.displays):
        try:
            await d.send_text(json.dumps({"type": "audio_owner", "you": d is ws}))
        except Exception:
            S.displays.discard(d)


async def log(kind: str, text: str, **extra) -> None:
    entry = {"type": "log", "kind": kind, "text": text, "t": time.time(), **extra}
    S.logs.append(entry)
    del S.logs[:-300]
    print(f"[{kind}] {text}")
    await _send_all(S.consoles, entry)
    if kind == "gesture":
        await _send_all(S.avatar_consoles, entry)


def status() -> dict:
    mem = {"rss_gb": round(psutil.Process().memory_info().rss / 1e9, 2)}
    try:
        from . import device

        mem.update(device.memory_gb())  # GPU（CUDA か MPS）のメモリ
    except Exception:
        pass
    vm = psutil.virtual_memory()
    mem["system_used_pct"] = vm.percent
    return {
        "type": "status",
        "llm": S.llm.spec if S.llm else None,
        "llm_status": S.llm_status,
        "asr_status": S.asr_status,
        "asr": S.asr.spec if S.asr else None,
        "tts_engine": S.tts.engine(S.settings),
        "busy": S.busy,
        "history_len": len(S.history),
        "turns": S.director.turns,
        "greeted": S.greeting is not None,
        "displays": len(S.displays),
        "memory": mem,
    }


MIC_FIELDS = ("mic_mode", "vad_level_db", "vad_min_db", "vad_silence_ms", "vad_min_speech_ms", "vad_max_sec", "vad_barge_in")


def display_settings() -> dict:
    s = S.settings
    return {"type": "display", "text_fluid": s.text_fluid, "text_settle_ms": s.text_settle_ms,
            "mic": {k: getattr(s, k) for k in MIC_FIELDS},
            "camera": {"enabled": s.camera_enabled, "ready": vision_assets.ready()}}


def bgm_msg() -> dict:
    s = S.settings
    return {"type": "bgm", "enabled": s.bgm_enabled, "volume": s.bgm_volume, "shuffle": s.bgm_shuffle,
            "duck": s.bgm_duck, "caption": s.bgm_caption, "tracks": s.bgm_tracks()}


async def bgm_changed() -> None:
    """曲の並びや設定が変わった：保存して、画面とコンソールに知らせる"""
    S.settings.sync_bgm()
    S.settings.save()
    await to_displays(bgm_msg())
    await _send_all(S.consoles, await console_state())


def avatar_settings_msg() -> dict:
    return {"type": "avatar", "settings": S.avatar.values}


async def push_status() -> None:
    await _send_all(S.consoles, status())
    await _send_all(S.avatar_consoles, {"type": "avatar_status", "displays": len(S.displays), "busy": S.busy})


# ---------------------------------------------------------------- システムプロンプト

GESTURE_LIST_KEY = "{身振りの一覧}"
PLACEHOLDER_RE = re.compile(r"\{[^{}\s]{1,20}\}")  # 置き換え忘れの {…}


def usable_gestures() -> list[str]:
    """いま使える身振りの名前：手書きの身振りと、Mixamo の1回きりの動き（motions/motions.json にあり、ファイルもあるもの）。
    同じ名前なら、画面の側で Mixamo の動きが使われる"""
    return list(GESTURE_NAMES) + [n for n in once_names() if n not in GESTURE_NAMES]


def llm_gestures(s: Settings) -> list[str]:
    """LLMに教える身振りの名前：設定 gestures のうち、いま使えるもの（並びは設定のまま）"""
    usable = set(usable_gestures())
    out: list[str] = []
    for name in s.gestures:
        if name in usable and name not in out:
            out.append(name)
    return out


def system_prompt_for(s: Settings) -> str:
    """LLMに渡すシステムプロンプト。{身振りの一覧} を、LLMに教える身振りの名前で置き換える。
    設定と身振りが変わらないかぎり毎回同じ文字列になる（来場者が替わっても同じ。プロンプトキャッシュが効くように）"""
    return s.system_prompt.replace(GESTURE_LIST_KEY, "、".join(llm_gestures(s)) or "なし")


async def check_placeholders(prompt: str) -> None:
    """置き換えていない {…} が残っていたら、プロンプトが変わったときに1回だけ知らせる"""
    if prompt == S.prompt_checked:
        return
    S.prompt_checked = prompt
    left = sorted(set(PLACEHOLDER_RE.findall(prompt)))
    if left:
        await log("error", f"システムプロンプトに、置き換えていない {'、'.join(left)} が残っています"
                           "（persona.json かコンソールで、実際の言葉に書き換えてください）")


async def send_gesture(name: str, why: str) -> None:
    """身振りを画面の再生キューへ送る（文と同じ順番で再生される）"""
    await to_displays({"type": "gesture", "name": name})
    await log("gesture", f"{name}（{why}）", gesture=name, why=why)


# ---------------------------------------------------------------- モデルの読み込み

def _load_llm_blocking(spec: str) -> None:
    if S.llm is not None and S.llm.spec == spec:
        return
    S.llm_status = f"読み込み中: {spec}"
    old, S.llm = S.llm, None
    if old is not None:
        old.unload()
    try:
        S.llm = llm_mod.make_llm(spec)
        S.llm_status = "準備完了"
    except Exception as e:
        S.llm_status = f"失敗: {e}"
        raise


async def load_llm(spec: str) -> None:
    loop = asyncio.get_running_loop()
    await push_status()
    try:
        await loop.run_in_executor(S.model_pool, _load_llm_blocking, spec)
        await log("system", f"LLM: {spec}")
    except Exception as e:
        await log("error", f"LLMを読み込めませんでした: {e}")
    await push_status()


def _load_asr_blocking() -> None:
    from .asr import ASR

    spec = S.settings.asr_model
    old, S.asr = S.asr, None
    if old is not None:
        try:
            old.unload()
        except Exception:
            pass
    S.asr_status = f"読み込み中: {spec}（初回はダウンロードあり）"
    try:
        S.asr = ASR(spec, S.settings)
        S.asr_status = "準備完了"
    except Exception as e:
        S.asr_status = f"失敗: {e}"


async def load_asr() -> None:
    """音声認識のエンジンを（読み込み直して）用意する。モデルの読み込みはGPUの順番待ちの列で行う"""
    loop = asyncio.get_running_loop()
    await push_status()
    await loop.run_in_executor(S.model_pool, _load_asr_blocking)
    await log("system" if S.asr else "error", f"音声認識: {S.settings.asr_model}（{S.asr_status}）")
    await push_status()


# ---------------------------------------------------------------- 1往復の処理

async def handle_input(text: str | None = None, audio: bytes | None = None, greet: bool = False) -> None:
    # 前の返答が続いていたら止める（話しかけたら割り込める）
    if S.turn_stop is not None:
        S.turn_stop.set()
    if S.turn_task is not None and not S.turn_task.done():
        try:
            await asyncio.wait_for(S.turn_task, timeout=10)
        except Exception:
            pass
    S.turn_stop = threading.Event()
    S.turn_task = asyncio.create_task(run_turn(text, audio, S.turn_stop, greet))


def can_greet() -> bool:
    """いま声をかけてよいか：会話が始まっておらず、何も処理していないとき。"""
    return (S.llm is not None and not S.busy and S.greeting is None and not S.history
            and S.director.turns == 0 and bool(S.displays)
            and (S.turn_task is None or S.turn_task.done()))


async def maybe_greet(why: str) -> None:
    if can_greet():
        await log("system", f"AIから声をかける（{why}）")
        S.greet_auto = why == "自動"
        await handle_input(greet=True)


async def run_turn(text: str | None, audio: bytes | None, stop: threading.Event, greet: bool = False) -> None:
    loop = asyncio.get_running_loop()
    s = S.settings
    t0 = time.perf_counter()
    S.last_activity = time.time()
    S.busy = True
    S.cues.start_turn()
    await push_status()
    try:
        # 1) 音声なら文字起こし（AIからの呼びかけのときは、相手の発言がないので飛ばす）
        if greet:
            text = ""
        elif audio is not None:
            if S.asr is None:
                await to_displays({"type": "error", "text": "音声認識を準備中です"})
                await log("error", f"音声認識が未準備（{S.asr_status}）")
                return
            await to_displays({"type": "transcribing"})
            try:
                text = await loop.run_in_executor(S.model_pool, S.asr.transcribe, audio, s)
            except Exception as e:  # クラウドの音声認識につながらないときなど
                await log("error", f"音声認識に失敗（{S.asr.spec}）: {str(e)[:300]}")
                text = ""
            await log("asr", text or "（聞き取れず）", ms=round((time.perf_counter() - t0) * 1000), engine=S.asr.spec)
            if not text:
                await to_displays({"type": "user_text", "text": ""})
                await to_displays({"type": "done"})
                return
        else:
            await log("input", text)
        assert text is not None

        if not greet:
            clear_silence()  # 話しかけられた（聞き取れなかったときは、黙っていたのと同じに扱う）
            await to_displays({"type": "user_text", "text": text})
            # 発言に「（この返事の指示：…）」と同じ書き方が混ざっていたら、LLMに渡す前に取り除く
            said = strip_directives(text)
            if said != text:
                await log("director", f"発言から指示の書き方を取り除いた：{text!r} → {said!r}")
                text = said  # LLMに渡すのも、履歴に残すのも、取り除いたもの
                if not text:
                    await speak_fallback("unknown", s, send_done=True)
                    return
        # 読み込み中（起動直後やモデル切り替え中）なら少し待つ
        for _ in range(600):
            if S.llm is not None or "読み込み中" not in S.llm_status:
                break
            await asyncio.sleep(0.2)
        if S.llm is None:
            await log("error", f"LLMが使えません（{S.llm_status}）")
            await speak_fallback("rest", s, send_done=True)
            return
        if not greet:
            await to_displays({"type": "thinking"})

        # 2) LLM（別スレッドで生成し、断片をキューに流す）
        # 今回の返し方（または締めくくり）を決めて、システムプロンプトに足す
        prompt = system_prompt_for(s)
        await check_placeholders(prompt)
        if greet:
            directive, closing = S.director.greeting(s), False
            notes, S.greet_notes = S.greet_notes + camera_notes(s), []
            directive = with_notes(directive, notes)
            await log("director", "呼びかけ（往復数に含めない）" + (f"／カメラ：{'、'.join(notes)}" if notes else ""))
            messages = [{"role": "system", "content": prompt},
                        {"role": "user", "content": user_with(GREET_PLACEHOLDER, directive)}]
        else:
            seed_note = S.director.use_seed(s)
            if seed_note:
                await log("director", seed_note)
            directive, closing, note = S.director.plan(text, s, greeted=S.greeting is not None)
            notes = camera_notes(s)
            directive = with_notes(directive, notes)
            await log("director", f"{S.director.turns}往復目：{note}" + (f"／カメラ：{'、'.join(notes)}" if notes else ""))
            n = max(0, s.history_turns) * 2
            # システムプロンプトは、会話の途中も来場者が替わっても毎回同じ文字列にする（プロンプトキャッシュが効くように）。
            # AIから声をかけたときは、そのあいさつが履歴の先頭に assistant の発言として入っている
            messages = [{"role": "system", "content": prompt}] if prompt.strip() else []
            content = user_with(text, directive) if directive else text  # 指示がなければ発言そのまま
            messages += past_messages(n) + [{"role": "user", "content": content}]

        chunks: asyncio.Queue = asyncio.Queue()
        llm = S.llm
        stats = llm_mod.StreamStats()  # 推論（考えている部分）の始まり・量（ログ用）

        def produce():
            try:
                for c in llm.stream(messages, s, stop, stats):
                    loop.call_soon_threadsafe(chunks.put_nowait, ("chunk", c))
            except Exception as e:
                loop.call_soon_threadsafe(chunks.put_nowait, ("error", e))
            finally:
                loop.call_soon_threadsafe(chunks.put_nowait, ("end", None))

        gen_future = loop.run_in_executor(S.model_pool, produce)

        # 3) 文ができるたびに読み上げて送る（LLMの生成と並行）
        out_q: asyncio.Queue = asyncio.Queue()
        timing = {"first_token": None, "first_content": None, "first_audio": None, "spoken": 0}
        spoken: list[str] = []  # 実際に読み上げた文
        filtered = {"n": 0}     # 禁止語のフィルターに引っかかった文の数

        async def sender():
            idx = 0
            while True:
                item = await out_q.get()
                if item is None or stop.is_set():
                    return
                kind, val = item
                if kind == "gesture":
                    S.cues.mark_used()
                    await send_gesture(val, "LLMのタグ")
                    continue
                # 禁止語のフィルター：引っかかった文は読み上げず、「分からない」系の言葉に差し替える
                # （同じ返事の2つ目からは、差し替えの言葉を重ねず、読み上げないだけにする）
                hit = find_banned(val, s.banned_words)
                if hit:
                    filtered["n"] += 1
                    line = choose_line("unknown", s) if filtered["n"] == 1 else None
                    await log("filter", f"フィルターで差し替え（禁止語「{hit}」）：{val} → {line or '（読み上げない）'}")
                    if not line:
                        continue
                    val = line
                # きっかけ（声かけ・問いかけ・お礼）があれば、この文の直前に身振りを送る
                # （音声を作り終えてから送る：先に送ると、声より早く身振りが始まってしまう）
                cue = S.cues.for_sentence(val, idx, greet, S.avatar)
                ts = time.perf_counter()
                wav, eng = await loop.run_in_executor(S.tts_pool, S.tts.synth, val, s)
                if stop.is_set():
                    return
                if cue:
                    await send_gesture(*cue)
                if timing["first_audio"] is None:
                    timing["first_audio"] = round((time.perf_counter() - t0) * 1000)
                await to_displays({
                    "type": "sentence", "index": idx, "text": val,
                    "audio": base64.b64encode(wav).decode(), "engine": eng,
                })
                await log("tts", val, engine=eng, ms=round((time.perf_counter() - ts) * 1000))
                spoken.append(val)
                idx += 1
                timing["spoken"] = idx

        send_task = asyncio.create_task(sender())
        splitter = SentenceSplitter(list(s.gestures) + usable_gestures())
        error = None
        while True:
            kind, val = await chunks.get()
            if kind == "end":
                break
            if kind == "error":
                error = val
                continue
            if timing["first_token"] is None:
                timing["first_token"] = round((time.perf_counter() - t0) * 1000)
            for ev in splitter.feed(val):
                await out_q.put(ev)
            if timing["first_content"] is None:
                # 本文の中に <think>…</think> で推論が書かれるモデルもある（その推論は読み上げない）
                if stats.first_reasoning is None and "<think>" in splitter.raw:
                    stats.first_reasoning = time.perf_counter()
                if visible_part(splitter.raw).strip():
                    timing["first_content"] = round((time.perf_counter() - t0) * 1000)
        for ev in splitter.flush():
            await out_q.put(ev)
        await out_q.put(None)
        await gen_future
        await send_task

        raw = splitter.raw
        first_reasoning = (round((stats.first_reasoning - t0) * 1000)
                           if stats.first_reasoning is not None else None)
        if first_reasoning is not None and timing["first_token"] is not None:
            timing["first_token"] = min(timing["first_token"], first_reasoning)
        elif first_reasoning is not None:
            timing["first_token"] = first_reasoning
        await log("llm", raw, first_token_ms=timing["first_token"], first_reasoning_ms=first_reasoning,
                  first_content_ms=timing["first_content"], reasoning_chars=stats.reasoning_chars,
                  reasoning_tokens=stats.reasoning_tokens, llm=llm.spec)
        if error:
            kind = "つながらない" if isinstance(error, LLMConnectionError) else "その他"
            await log("error", f"LLM（{kind}）: {error}")
        # 何も話せなかったら、LLMを通さずに決まった言葉で返す
        if not stop.is_set() and timing["spoken"] == 0:
            line = await speak_fallback("rest" if isinstance(error, LLMConnectionError) else "unknown", s)
            if line:
                spoken.append(line)

        # 履歴には読み上げたのと同じ（タグ・thinkを除いた）文字列を残す
        reply = clean(TAG_RE.sub("", THINK_RE.sub("", raw)))
        if filtered["n"]:
            reply = "".join(spoken)  # フィルターで差し替えたときは、実際に話したものだけを残す
        if reply and not stop.is_set() and not error:
            if greet:
                S.greeting = reply
                S.history = [{"role": "assistant", "content": reply}]  # 声かけは、履歴の先頭にAIの発言として入れる
            else:
                S.history += [{"role": "user", "content": text}, {"role": "assistant", "content": reply}]
            del S.history[: max(0, len(S.history) - 40)]

        total = round((time.perf_counter() - t0) * 1000)
        await log("timing", timing_text(timing, first_reasoning, stats, total),
                  first_audio_ms=timing["first_audio"], total_ms=total)
        S.last_activity = time.time()
        if not stop.is_set():
            ended_by_ai = bool(END_TAG_RE.search(raw))
            if ended_by_ai and not S.director.soft_offered:
                ended_by_ai = False
                await log("director", "AIの [end] を無視（この往復では締めくくってよいと伝えていない）")
            elif ended_by_ai and re.search(r"[?？]", reply):
                # 質問しながら [end] を付けても、会話は終えない（相手の答えを待つ）
                ended_by_ai = False
                await log("director", "AIの [end] を無視（まだ質問しているため）")
            ending = (closing or ended_by_ai) and not error and not greet
            # AIが質問して会話が続くなら、無言の見張りを始める（自動の呼びかけは、だれもいないかもしれないので除く）
            if not ending and not (greet and S.greet_auto) and any(re.search(r"[?？]", x) for x in spoken):
                arm_silence("asked")
            await to_displays({"type": "done"})
            if ending:
                await end_session("AIが締めくくり" if ended_by_ai and not closing else note)
    except Exception as e:
        await log("error", repr(e))
        await to_displays({"type": "error", "text": "エラーが起きました"})
    finally:
        S.busy = False
        await push_status()


def past_messages(n: int) -> list[dict]:
    """LLMに渡す直近の履歴（n 件まで）。
    声かけで始まった会話は履歴が assistant から始まる。チャットのテンプレートの中には user から始まらないと
    受け付けないもの（Gemma など）があるので、そのときは声をかける前の「だれかが目の前に来た」を
    user として前に置く（声をかけたときにLLMへ渡したのと同じ文）。"""
    past = S.history[-n:] if n else []
    if past and past[0]["role"] == "assistant":
        past = [{"role": "user", "content": GREET_PLACEHOLDER}] + past
    return past


def timing_text(timing: dict, first_reasoning: int | None, stats: llm_mod.StreamStats, total: int) -> str:
    """1往復の時間をログ用の1行にする。推論があれば、推論の始まりと本文の始まりを分けて出す"""
    def ms(v):
        return "なし" if v is None else f"{v} ms"

    parts = []
    if first_reasoning is not None or stats.reasoning_tokens:
        parts.append(f"推論の始まり {ms(first_reasoning)}")
    parts += [f"本文の始まり {ms(timing['first_content'])}", f"最初の音まで {ms(timing['first_audio'])}",
              f"全体 {total} ms"]
    amount = []
    if stats.reasoning_chars:
        amount.append(f"{stats.reasoning_chars} 文字")
    if stats.reasoning_tokens:
        amount.append(f"{stats.reasoning_tokens} トークン")
    return " / ".join(parts) + (f"（推論 {'・'.join(amount)}）" if amount else "")


# 決まった言葉（LLMを通さずに話す）：種類 → (設定の一覧の名前, ログの見出し)
FIXED_LINES = {
    "unknown": ("unknown_lines", "分からない"),
    "rest": ("rest_lines", "休ませて"),
    "silence_prompt": ("silence_prompt_lines", "無言：聞き直す"),
    "silence_farewell": ("silence_farewell_lines", "無言：お別れ"),
}


def choose_line(kind: str, s: Settings) -> str | None:
    """決まった言葉を一覧からランダムに1つ選ぶ（直前に使ったものは避ける）。一覧が空なら None"""
    import random

    lines = [x for x in getattr(s, FIXED_LINES[kind][0]) if x.strip()]
    if not lines:
        return None
    text = random.choice([x for x in lines if x != S.last_fallback] or lines)
    S.last_fallback = text
    return text


async def speak_fallback(kind: str, s: Settings, send_done: bool = False) -> str | None:
    """LLMを通さず、決まった言葉を一覧からランダムに選んで話す（直前と同じものは避ける）。話した文を返す。
    kind: "unknown"＝ちょっと分からないな系 / "rest"＝頭が痛いから少し休ませて系
          "silence_prompt"＝無言のときの聞き直し / "silence_farewell"＝無言のときのお別れ"""
    label = FIXED_LINES[kind][1]
    text = choose_line(kind, s)
    if not text:
        if send_done:
            await to_displays({"type": "done"})
        return None
    loop = asyncio.get_running_loop()
    try:
        wav, eng = await loop.run_in_executor(S.tts_pool, S.tts.synth, text, s)
    except Exception as e:
        await log("error", f"決まった言葉も読み上げられませんでした: {e}")
        await to_displays({"type": "error", "text": text})
        return None
    cue = S.cues.for_fallback(kind, S.avatar)
    if cue:
        await send_gesture(*cue)
    await to_displays({"type": "sentence", "index": 0, "text": text,
                       "audio": base64.b64encode(wav).decode(), "engine": eng})
    await log("silence" if kind.startswith("silence") else "fallback", f"{label}：{text}", engine=eng)
    if send_done:  # 1往復の処理の途中で呼ぶときは、最後の done はそちらが送る
        await to_displays({"type": "done"})
    return text


# ---------------------------------------------------------------- 無言のとき（常に聞くモードだけ）

SPEECH_GRACE_SEC = 1.5  # 話し声が途切れてから、録音がサーバーに届くまでの猶予


def arm_silence(stage: str) -> None:
    """無言の見張りを始める。時間は、音の担当の画面が「言い終えた」と知らせてから数える"""
    S.silence_stage = stage
    S.silence_since = None


def clear_silence() -> None:
    S.silence_stage = None
    S.silence_since = None


def on_played() -> None:
    """音の担当の画面が、AIの話を最後まで再生した"""
    if S.silence_stage and S.silence_since is None:
        S.silence_since = time.time()


async def check_silence() -> None:
    """AIが質問を言い終えてから黙っていたら、1回だけ聞き直し、さらに黙っていたら別れを言って終える。
    押して話す方式のときは働かない（話す気のある人がボタンを押すので）。LLMは使わない。"""
    s = S.settings
    if s.mic_mode != "always" or S.silence_stage is None or S.silence_since is None:
        return
    if S.busy or S.mic_speaking or (S.turn_task is not None and not S.turn_task.done()):
        return
    if time.time() - S.mic_spoke_at < SPEECH_GRACE_SEC:  # 話し終えた直後は、録音が届くのを待つ
        return
    quiet = time.time() - S.silence_since
    if S.silence_stage == "asked" and s.silence_prompt_sec > 0:
        if quiet >= s.silence_prompt_sec:
            arm_silence("prompted")
            S.last_activity = time.time()
            await log("director", f"{s.silence_prompt_sec}秒 話しかけられなかった：聞き直す")
            if not await speak_fallback("silence_prompt", s, send_done=True):
                on_played()  # 言葉が無ければ、聞き直したことにして次の段へ
    elif s.silence_farewell_sec > 0 and quiet >= s.silence_farewell_sec:
        # 聞き直したあと（聞き直しを使わないときは、質問のあと）も黙っていた
        clear_silence()
        await log("director", f"さらに{s.silence_farewell_sec}秒 話しかけられなかった：お別れを言って終える")
        said = await speak_fallback("silence_farewell", s, send_done=True)
        await end_session(f"{s.silence_farewell_sec}秒 無言（お別れ）", silent=not said)


async def end_session(why: str, silent: bool = False) -> None:
    """会話を終える：履歴と往復数を消し、画面には（話し終えたあとで）全部を奥へ流すよう伝える。"""
    S.history.clear()
    S.director.reset()
    S.greeting = None
    S.greet_notes = []
    clear_silence()
    S.last_activity = time.time()
    await log("system", f"会話を終了（{why}）")
    await to_displays({"type": "session_end", "silent": silent})
    await push_status()


# ---------------------------------------------------------------- カメラ（表情と手を振るしぐさ）

VISION_FRESH_SEC = 3.0     # これより古い様子は使わない（カメラが止まった・画面が閉じたなど）
WAVE_REACT_SEC = 4.0       # 手を振られて振り返したあと、次に振り返すまでの間
SMILE_REACT_SEC = 10.0     # 笑顔にうなずいたあと、次にうなずくまでの間


def vision_fresh() -> dict | None:
    v = S.vision
    if S.settings.camera_enabled and S.vision_on and v and time.time() - v.get("t", 0) < VISION_FRESH_SEC:
        return v
    return None


def camera_notes(s: Settings) -> list[str]:
    """LLMに伝える相手の様子（最近いちばん多かった表情）。ふつうの顔や、顔が見えないときは伝えない"""
    v = vision_fresh()
    if not s.camera_expression_llm or not v or not v.get("face"):
        return []
    note = EXPRESSION_NOTES.get(v.get("recent") or "")
    return [note] if note else []


async def ensure_vision_assets() -> None:
    """カメラがオンで部品が足りなければ、ダウンロードする（ほかの処理は止めない）。そろったら画面に知らせる"""
    if not S.settings.camera_enabled or S.vision_fetching or vision_assets.ready():
        return
    S.vision_fetching = True
    loop = asyncio.get_running_loop()

    def say(text: str) -> None:
        asyncio.run_coroutine_threadsafe(log("system", text), loop)

    await _send_all(S.consoles, await console_state())
    try:
        await loop.run_in_executor(None, vision_assets.fetch, say)
    except Exception as e:
        await log("error", f"カメラの部品をダウンロードできませんでした（ネットにつながっているときに、もう一度オンにしてください）: {e}")
    finally:
        S.vision_fetching = False
    await to_displays(display_settings())
    await _send_all(S.consoles, await console_state())


async def react_gesture(cue: str, why: str, wait: float) -> None:
    """カメラで見たことに、アバターの身振りですぐ反応する（返事の処理中はしない。続けて反応しすぎない）"""
    a = S.avatar
    name = a[cue]
    if not name or not a["auto_gestures"] or S.busy or name not in usable_gestures():
        return
    now = time.time()
    if now - S.vision_reacted.get(cue, 0) < wait:
        return
    S.vision_reacted[cue] = now
    await to_displays({"type": "avatar_gesture", "name": name})
    await log("gesture", f"{name}（{why}）", gesture=name, why=why)


async def on_vision_event(event: str) -> None:
    """音の担当の画面から届いた、カメラのできごと（wave＝手を振った / smile＝笑顔になった）"""
    s = S.settings
    if not s.camera_enabled:
        return
    if event == "wave":
        S.last_activity = time.time()
        if s.camera_wave_greet and s.greet_mode != "off" and can_greet():
            S.greet_notes = [WAVE_NOTE]
            await maybe_greet("手を振られた")  # 最初の文で、声かけの身振り（cue_greet）もする
        else:
            await log("camera", "手を振られた")
            await react_gesture("cue_waved", "カメラ：手を振られた", WAVE_REACT_SEC)
    elif event == "smile":
        await react_gesture("cue_smile", "カメラ：笑顔", SMILE_REACT_SEC)


async def on_vision_status(msg: dict) -> None:
    """画面がカメラを開いた・閉じた・使えなかった"""
    on, err = bool(msg.get("on")), str(msg.get("error") or "")
    if on != S.vision_on or err != S.vision_error:
        if err:
            await log("error", err)
        elif on != S.vision_on:
            await log("camera", "カメラで見始めた（音の担当の画面）" if on else "カメラを止めた")
    S.vision_on, S.vision_error = on, err
    if not on:
        S.vision = {}
    await _send_all(S.consoles, await console_state())


# ---------------------------------------------------------------- FastAPI

@asynccontextmanager
async def lifespan(app: FastAPI):
    loop = asyncio.get_running_loop()

    # LLM → ASR の順で読み込む（文字入力はLLMだけで使える）
    async def startup_loads():
        await load_llm(S.settings.llm)
        await load_asr()

    loads = asyncio.create_task(startup_loads())
    S.tts.aivis_alive(S.settings, force=True)
    await log("system", motions_status_text())
    vision_task = asyncio.create_task(ensure_vision_assets())  # カメラがオンで部品が足りなければダウンロード
    # 同じ Tailscale のネットワークのタブレットなどから、コンソールを開けるように（app/remote_access.py）
    ts = TailscaleListener(app, S.port, log) if S.tailscale else None
    ts_task = asyncio.create_task(ts.run()) if ts else None

    async def ticker():
        n = 0
        while True:
            await asyncio.sleep(0.5)
            n += 1
            # 無言の見張り（聞き直し・お別れ）は、秒の単位で効くように細かく見る
            try:
                await check_silence()
            except Exception as e:
                clear_silence()
                await log("error", f"無言のときの処理に失敗: {e!r}")
            if n % 4:
                continue
            if S.consoles:
                await push_status()
            # しばらく話しかけられなければ、会話をリセット（次の来場者のため）
            idle = S.settings.idle_reset_sec
            if (idle > 0 and not S.busy and (S.history or S.director.turns or S.greeting)
                    and time.time() - S.last_activity > idle):
                await end_session(f"{idle}秒間 話しかけられなかった", silent=True)
            # 「自動で呼びかけ」なら、会話が終わって少したったら、AIからまた声をかける
            if (S.settings.greet_mode == "auto"
                    and time.time() - S.last_activity > max(2, S.settings.greet_delay_sec)):
                await maybe_greet("自動")

    tick = asyncio.create_task(ticker())
    yield
    tick.cancel()
    loads.cancel()
    vision_task.cancel()
    if ts:
        ts_task.cancel()
        await ts.stop()
    if S.turn_stop:
        S.turn_stop.set()


app = FastAPI(lifespan=lifespan)
# このMacの中と、同じ Tailscale のネットワークからの接続だけを通す（ほかの機器からは、コンソールまわりだけ）
app.add_middleware(AccessGuard)


@app.get("/")
async def index(request: Request):
    # 対話画面からの通信は、このサーバーだけに限る。カメラの部品（MediaPipe）は、使い方の統計を
    # Google へ送ろうとするので、それを止める（映像そのものは、もとから送らない）
    host = request.headers.get("host", "")
    csp = f"connect-src 'self' ws://{host} wss://{host} blob: data:" if host else "connect-src 'self' blob: data:"
    return FileResponse(STATIC_DIR / "index.html", headers={"Content-Security-Policy": csp})


@app.get("/console")
async def console_page():
    return FileResponse(STATIC_DIR / "console.html")


@app.get("/avatar-console")
async def avatar_console_page():
    return FileResponse(STATIC_DIR / "avatar_console.html")


@app.middleware("http")
async def no_cache(request, call_next):
    """画面やスクリプトを直したとき、再読み込みで必ず新しいものを使うように（古いものをキャッシュしない）"""
    res = await call_next(request)
    res.headers["Cache-Control"] = "no-cache"
    return res


@app.get("/api/motions")
async def api_motions():
    """Mixamo の動きの一覧（motions/motions.json）に、ファイルがあるか（exists）を足したもの。画面は、無いファイルを読みに行かない"""
    return {"motions": read_motions()}


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
MOTIONS_DIR.mkdir(exist_ok=True)
app.mount("/motions", StaticFiles(directory=MOTIONS_DIR), name="motions")  # Mixamo の動きの一覧と FBX（各自で置く）
BGM_DIR.mkdir(exist_ok=True)
app.mount("/bgm", StaticFiles(directory=BGM_DIR), name="bgm")

BGM_MAX_BYTES = 300 * 1024 * 1024


@app.put("/api/bgm/{name}")
async def upload_bgm(name: str, request: Request):
    """コンソールからBGMの曲を追加する（ファイルの中身をそのまま受け取る）"""
    stem, ext = Path(name).stem, Path(name).suffix.lower()
    if ext not in BGM_EXTS:
        raise HTTPException(400, f"この形式は使えません（{', '.join(sorted(BGM_EXTS))}）")
    stem = re.sub(r"[^\w\-. ]", "_", stem).strip(" .") or "track"
    dest = BGM_DIR / f"{stem}{ext}"
    n = 2
    while dest.exists():
        dest = BGM_DIR / f"{stem}_{n}{ext}"
        n += 1
    tmp = dest.with_suffix(dest.suffix + ".part")
    size = 0
    try:
        with tmp.open("wb") as f:
            async for chunk in request.stream():
                size += len(chunk)
                if size > BGM_MAX_BYTES:
                    raise HTTPException(413, "ファイルが大きすぎます（300MBまで）")
                f.write(chunk)
        if size == 0:
            raise HTTPException(400, "ファイルが空です")
        tmp.rename(dest)
    finally:
        tmp.unlink(missing_ok=True)
    await log("system", f"BGMを追加: {dest.name}（{size / 1e6:.1f} MB）")
    await bgm_changed()
    return {"ok": True, "file": dest.name}


async def log_motions_status(msg: dict) -> None:
    """画面が Mixamo の動きを読み込んだ結果をログに出す（画面が何枚あっても、同じ結果は1回だけ）"""
    loaded = [str(x) for x in msg.get("loaded") or []]
    missing = [f"{f.get('name')}（{f.get('file')}）" for f in msg.get("missing") or [] if isinstance(f, dict)]
    failed = [f"{f.get('name')}（{f.get('error')}）" for f in msg.get("failed") or [] if isinstance(f, dict)]
    key = json.dumps([sorted(loaded), sorted(missing), sorted(failed), msg.get("error")], ensure_ascii=False)
    if key == S.motions_logged:
        return
    S.motions_logged = key
    if msg.get("error"):
        await log("error", f"Mixamo の動き：{msg['error']}")
    if loaded:
        await log("system", "Mixamo の動きを読み込んだ（画面）：" + "、".join(loaded))
        if missing:
            await log("system", "Mixamo の動き：ファイルが無いので飛ばした（画面）：" + "、".join(missing))
    elif missing and not failed:
        await log("system", "Mixamo の動き：FBX が置かれていないので、画面は手書きの姿勢と身振りで動きます")
    if failed:
        await log("error", "Mixamo の動きを読めなかったので飛ばした（画面）：" + "、".join(failed))


@app.websocket("/ws")
async def ws_display(ws: WebSocket):
    await ws.accept()
    S.displays.add(ws)
    await ws.send_text(json.dumps(display_settings()))
    await ws.send_text(json.dumps(bgm_msg(), ensure_ascii=False))
    await ws.send_text(json.dumps(avatar_settings_msg(), ensure_ascii=False))
    if S.audio_owner is None or S.audio_owner not in S.displays:
        await set_audio_owner(ws)
    else:
        await ws.send_text(json.dumps({"type": "audio_owner", "you": False}))
    await push_status()
    try:
        while True:
            msg = json.loads(await ws.receive_text())
            if msg.get("type") in ("text", "audio", "claim_audio", "start"):
                await set_audio_owner(ws)  # 話しかけた（タップした）画面が鳴らす
            if msg.get("type") == "start" and S.settings.greet_mode != "off":
                await maybe_greet("画面をタップ")
            if msg.get("type") == "text" and msg.get("text", "").strip():
                await handle_input(text=msg["text"].strip())
            elif msg.get("type") == "audio" and msg.get("data"):
                await handle_input(audio=base64.b64decode(msg["data"]))
            elif msg.get("type") == "interrupt":
                if S.turn_stop:
                    S.turn_stop.set()
            elif msg.get("type") == "mic_level" and ws is S.audio_owner:
                # 常に聞くモードの音の大きさ（コンソールで、しきい値を調整するため）
                S.mic_speaking = bool(msg.get("speaking"))  # 話している途中なら、無言の聞き直しをしない
                if S.mic_speaking:
                    S.mic_spoke_at = time.time()
                await _send_all(S.consoles, {"type": "mic_level", **{k: msg.get(k) for k in ("db", "floor", "thr", "speaking", "paused")}})
            elif msg.get("type") == "motions_status":
                await log_motions_status(msg)
            elif msg.get("type") == "vision" and ws is S.audio_owner:
                # カメラの様子（顔・表情・手の数）。コンソールにも表示する
                S.vision = {k: msg.get(k) for k in ("face", "hands", "expression", "recent", "scores", "fps")} | {"t": time.time()}
                await _send_all(S.consoles, {"type": "vision", **S.vision})
            elif msg.get("type") == "vision_status" and ws is S.audio_owner:
                await on_vision_status(msg)
            elif msg.get("type") == "vision_event" and ws is S.audio_owner:
                await on_vision_event(str(msg.get("event")))
            elif msg.get("type") == "played" and ws is S.audio_owner:
                on_played()  # AIの話を最後まで再生した（無言の時間を、ここから数える）
            elif msg.get("type") == "bgm_now" and ws is S.audio_owner:
                # 音の担当の画面が、曲の再生を始めた／止めた：コンソールと、ほかの画面（曲名の表示用）へ
                f = str(msg.get("file") or "")
                meta = S.settings.bgm_meta.get(f, {})
                S.bgm_now = {"file": f, "title": meta.get("title", f), "artist": meta.get("artist", ""),
                             "playing": bool(msg.get("playing"))}
                await _send_all(S.consoles, {"type": "bgm_now", **S.bgm_now})
                if msg.get("started"):
                    await _send_all(S.displays - {ws}, {"type": "bgm_caption", **S.bgm_now})
    except (WebSocketDisconnect, WebSocketDisconnected):
        pass
    finally:
        S.displays.discard(ws)
        if S.audio_owner is ws:
            if S.vision_on:
                await on_vision_status({"on": False})  # 次の音の担当の画面が、カメラを開き直す
            await set_audio_owner(next(iter(S.displays), None))
        await push_status()


def asr_choices() -> list[list[str]]:
    """コンソールの「音声認識のエンジン」の選択肢 [指定, 表示名]"""
    out = [list(x) for x in LOCAL_ASR_CHOICES]
    if gemini_available():
        names = S.ext_models.get("gemini") or S.gemini_models or GEMINI_MODEL_CHOICES
        out += [[f"gemini:{m}", f"Gemini: {m}（音声をGoogleへ送る）"] for m in names]
    out += [[f"openai:{m}", f"OpenAI互換: {m}（音声を送り先へ送る）"] for m in OPENAI_ASR_CHOICES]
    if S.settings.asr_model not in [x[0] for x in out]:
        out.insert(0, [S.settings.asr_model, S.settings.asr_model])
    return out


async def console_state() -> dict:
    loop = asyncio.get_running_loop()
    if gemini_available() and S.gemini_models is None:
        try:
            S.gemini_models = await loop.run_in_executor(None, llm_mod.list_gemini_models)
        except Exception as e:
            S.gemini_models = []
            await log("error", f"Geminiのモデル一覧を取得できませんでした: {e}")
    llm_choices = [f"local:{m}" for m in LOCAL_MODEL_CHOICES]
    if gemini_available():
        names = S.ext_models.get("gemini") or S.gemini_models or GEMINI_MODEL_CHOICES
        llm_choices += [f"gemini:{m}" for m in names]
    llm_choices += [f"openai:{m}" for m in S.ext_models.get("openai", [])]
    llm_choices += [f"ollama:{m}" for m in S.ext_models.get("ollama", [])]
    if S.settings.llm not in llm_choices:
        llm_choices.insert(0, S.settings.llm)
    speakers = await loop.run_in_executor(None, S.tts.speakers, S.settings)
    return {
        "type": "state",
        "settings": S.settings.to_dict(),
        "llm_choices": llm_choices,
        "gemini_available": gemini_available(),
        "secrets": masked_secrets(),  # 末尾4文字だけ
        "speakers": speakers,
        "history": S.history,
        "bgm_now": S.bgm_now,
        "asr_choices": asr_choices(),
        "asr_languages": LANGUAGE_CHOICES,
        "gesture_choices": usable_gestures(),           # LLMに教えられる身振りの名前
        "llm_gestures": llm_gestures(S.settings),       # いま {身振りの一覧} に入る名前
        "persona_file": PERSONA_PATH.name,
        "persona_exists": PERSONA_PATH.exists(),
        "camera": {"ready": vision_assets.ready(), "fetching": S.vision_fetching, "on": S.vision_on,
                   "error": S.vision_error},
    }


async def test_api(kind: str) -> None:
    """外部APIの接続テスト：モデル一覧を取りに行き、結果をコンソールへ返す（対話は止めない）。"""
    loop = asyncio.get_running_loop()
    try:
        models = await loop.run_in_executor(None, llm_mod.list_models, kind, S.settings)
        S.ext_models[kind] = models
        res = {"type": "api_test", "kind": kind, "ok": True, "models": models}
        await log("system", f"接続テスト {kind}: OK（モデル {len(models)} 個）")
    except Exception as e:
        res = {"type": "api_test", "kind": kind, "ok": False, "error": str(e)[:300]}
        await log("error", f"接続テスト {kind}: {str(e)[:300]}")
    await _send_all(S.consoles, res)
    await _send_all(S.consoles, await console_state())


async def settings_changed(changed: list[str], old_llm: str) -> None:
    """設定が変わったあと：画面に知らせ、必要ならモデルを読み直し、コンソールの表示を新しくする"""
    if changed:
        await to_displays(display_settings())
        if any(k.startswith("bgm_") for k in changed):
            S.settings.sync_bgm()
            await to_displays(bgm_msg())
    if "asr_model" in changed:
        asyncio.create_task(load_asr())
    if "camera_enabled" in changed:
        asyncio.create_task(ensure_vision_assets())
    if S.settings.llm != old_llm:
        if S.turn_stop:
            S.turn_stop.set()
        asyncio.create_task(load_llm(S.settings.llm))
    await _send_all(S.consoles, await console_state())


@app.websocket("/ws/console")
async def ws_console(ws: WebSocket):
    await ws.accept()
    S.consoles.add(ws)
    await ws.send_text(json.dumps(await console_state(), ensure_ascii=False))
    await ws.send_text(json.dumps({"type": "logs", "items": S.logs}, ensure_ascii=False))
    await ws.send_text(json.dumps(status(), ensure_ascii=False))
    try:
        while True:
            msg = json.loads(await ws.receive_text())
            t = msg.get("type")
            if t == "update":
                old_llm = S.settings.llm
                changed = S.settings.update(msg.get("settings", {}))
                S.settings.save()
                if changed and not set(changed) <= {"text_fluid", "text_settle_ms", "bgm_volume", "bgm_duck", "vad_level_db", "vad_min_db"}:  # スライダーを動かすたびにログが流れないように
                    await log("system", "設定を変更: " + ", ".join(changed))
                await settings_changed(changed, old_llm)
            elif t == "persona":
                # persona.json を読み直し、書いてある項目で今の設定を上書きする（コンソールで変えた値より優先）
                old_llm = S.settings.llm
                data = load_persona()
                if data is None:
                    await log("error", f"{PERSONA_PATH.name} が無いか、読めませんでした（persona.example.json などをコピーして作ります）")
                else:
                    changed = S.settings.apply_persona(data)
                    S.settings.save()
                    await log("system", f"{PERSONA_PATH.name} を読み直した: " + (", ".join(changed) or "変わった設定はありません"))
                    await settings_changed(changed, old_llm)
            elif t == "reset":
                S.history.clear()
                S.director.reset()
                S.greeting = None
                clear_silence()
                await log("system", "会話履歴をリセット")
                await to_displays({"type": "reset"})
                await _send_all(S.consoles, await console_state())
            elif t == "text" and msg.get("text", "").strip():
                await handle_input(text=msg["text"].strip())
            elif t == "greet":
                if can_greet():
                    await maybe_greet("コンソールから")
                else:
                    await log("system", "会話中か処理中なので、声をかけませんでした（先に「会話履歴をリセット」）")
            elif t == "interrupt":
                if S.turn_stop:
                    S.turn_stop.set()
                await to_displays({"type": "interrupt"})
            elif t == "bgm_cmd" and msg.get("cmd") in ("play", "pause", "next", "prev"):
                await to_displays({"type": "bgm_cmd", "cmd": msg["cmd"]})
            elif t == "bgm_delete":
                f = Path(str(msg.get("file", ""))).name  # bgm/ の外は消さない
                target = BGM_DIR / f
                if f and target.is_file() and target.suffix.lower() in BGM_EXTS:
                    target.unlink()
                    await log("system", f"BGMを削除: {f}")
                    await bgm_changed()
            elif t == "refresh":
                await ws.send_text(json.dumps(await console_state(), ensure_ascii=False))
            elif t == "secrets":
                # APIキーの保存。値はログにもコンソールにも出さない
                changed = save_secrets(msg.get("values", {}))
                if changed:
                    await log("system", "APIキーを更新: " + ", ".join(changed))
                    if "gemini_api_key" in changed:
                        S.gemini_models = None
                await _send_all(S.consoles, await console_state())
            elif t == "test_api":
                asyncio.create_task(test_api(msg.get("kind", "")))
    except (WebSocketDisconnect, WebSocketDisconnected):
        pass
    finally:
        S.consoles.discard(ws)


@app.websocket("/ws/avatar")
async def ws_avatar(ws: WebSocket):
    """アバター用コンソール：見た目・動き・きっかけの設定と、身振りを試す"""
    await ws.accept()
    S.avatar_consoles.add(ws)
    state = {"type": "avatar_state", "settings": S.avatar.values, "defaults": AVATAR_DEFAULTS}
    await ws.send_text(json.dumps(state, ensure_ascii=False))
    await ws.send_text(json.dumps({"type": "logs", "items": [x for x in S.logs if x["kind"] == "gesture"]},
                                  ensure_ascii=False))
    await push_status()
    try:
        while True:
            msg = json.loads(await ws.receive_text())
            t = msg.get("type")
            if t in ("update", "defaults"):
                if t == "defaults":
                    S.avatar.reset()
                    changed = ["すべて"]
                else:
                    changed = S.avatar.update(msg.get("settings", {}))
                if changed:
                    S.avatar.save()
                    await to_displays(avatar_settings_msg())
                    state = {"type": "avatar_state", "settings": S.avatar.values, "defaults": AVATAR_DEFAULTS}
                    await _send_all(S.avatar_consoles, state)
            elif t == "gesture" and msg.get("name") in usable_gestures():
                await to_displays({"type": "avatar_gesture", "name": msg["name"]})
                await log("gesture", f"{msg['name']}（アバター用コンソールから試す）", gesture=msg["name"], why="試す")
    except (WebSocketDisconnect, WebSocketDisconnected):
        pass
    finally:
        S.avatar_consoles.discard(ws)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--llm", help='例: "local:Qwen/Qwen3-1.7B" / "gemini:gemini-flash-latest"')
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--no-tailscale", action="store_true",
                    help="同じ Tailscale のネットワークの機器から、コンソールを開けないようにする")
    a = ap.parse_args()
    S.port = a.port
    S.tailscale = not a.no_tailscale and a.host in ("127.0.0.1", "localhost")
    sys.stdout.reconfigure(line_buffering=True)  # ログをすぐ出す
    if a.llm:
        S.settings.llm = a.llm
    print("\n  対話画面   : http://localhost:%d/" % a.port)
    print("  コンソール : http://localhost:%d/console   （対話画面で Ctrl+. でも開く）" % a.port)
    if S.tailscale:
        print("  タブレット : 同じ Tailscale のネットワークから、このMacの名前（または Tailscale のアドレス）の /console")
    print()
    uvicorn.run(app, host=a.host, port=a.port, log_level="warning")


if __name__ == "__main__":
    main()
