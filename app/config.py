"""設定の読み書き。コンソールで変えた値は config.json に保存され、次回起動時も使われる。"""

from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = Path(os.environ.get("AI_DIALOGUE_CONFIG") or ROOT / "config.json")  # 試験用に別の設定ファイルも使える
SECRETS_PATH = ROOT / "secrets.json"  # APIキー（.gitignore 済み。config.json には入れない）
STATIC_DIR = ROOT / "static"
BGM_DIR = ROOT / "bgm"  # 背景のBGM（コンソールから追加できる。.gitignore 済み）
BGM_EXTS = {".wav", ".mp3", ".m4a", ".ogg", ".flac"}

load_dotenv(ROOT / ".env")


def _hub_reachable(timeout: float = 1.5) -> bool:
    import socket

    try:
        socket.create_connection(("huggingface.co", 443), timeout=timeout).close()
        return True
    except OSError:
        return False


# ネットにつながっていないときは、ダウンロード済みのモデルだけで動かす
# （つながらないHubへの再試行で、起動が何分も止まるのを防ぐ）
if "HF_HUB_OFFLINE" not in os.environ and not _hub_reachable():
    os.environ["HF_HUB_OFFLINE"] = "1"
    print("[config] Hugging Face に届かないので、オフライン（ダウンロード済みモデルのみ）で動かします")

# コンソールの選択肢に出すローカルモデル（transformersで動くもの）
LOCAL_MODEL_CHOICES = [
    "Qwen/Qwen3-0.6B",
    "Qwen/Qwen3-1.7B",
    "Qwen/Qwen3-4B-Instruct-2507",
]
GEMINI_MODEL_CHOICES = [
    "gemini-flash-lite-latest",
    "gemini-flash-latest",
]

# 人格と話し方の土台。質問の出し方は毎ターン director.py が「今回の返し方」として足す
# （会話例を入れると小さいモデルが丸写しするので、例は入れない）
# ここにあるのは、どんな人格にも使える中立の既定値。作品の人格（システムプロンプト・返し方・代わりの言葉）は、
# Gitに入れない persona.json に書く（あれば、下の既定値の代わりに使う。persona.example.json を参照）。
# persona.json には、往復数などの設定値も書ける（名前は Settings の項目と同じ。config.json の値がさらに優先）
PERSONA_PATH = Path(os.environ.get("AI_DIALOGUE_PERSONA") or ROOT / "persona.json")  # 試験用に別の人格も使える
PERSONA: dict = {}  # persona.json の中身

DEFAULT_SYSTEM_PROMPT = """あなたは、目の前の人と短く言葉を交わす対話AIです。

【話し方】
・1〜2文で短く話す。長く説明しない。
・相手の言葉をそのままくり返さず、自分の言葉で受け止める。
・前と同じ聞き方を続けない。
・相手の発言のあとに付いている（この返事の指示）に従う。指示の文そのものには触れない。"""

# 既定の「返し方」。コンソールで1行ずつ編集できる
DEFAULT_STYLES = [
    # どれも「相手が今話したこと」から出発し、気分ではなく体験や知っていることを聞く
    "相手が話したことについて、実際にやったり見たりしたことがあるかを聞く",
    "相手が話したことの、そのときの場面（いつ・どこで・誰と）を聞く",
    "相手が話したことについて、相手が知っていること（しくみ、名前、由来など）を教えてもらう",
    "相手が話したことを、少しちがう視点から見直して、ひとこと返す（質問はしない）",
    "相手が話したことの中で、いちばん覚えている具体的な場面やモノを一つ聞く",
    "相手が話したことについて、二つのたとえを挙げて、どちらに近いかを選んでもらう（「AとB」や記号、箇条書きは使わず、ふつうの話し言葉で）",
    "自分が気になったことを一つ打ち明け、相手の経験ではどうだったかを聞く",
    "相手の言葉の中でいちばん大事そうなことばを受け止めて、それについてもう少し教えてもらう",
    "相手が話したことを、はじめて知る人にもわかるように説明してもらう",
    "相手が話したことに、相づちを打つように、短い一言で返す（質問はしない）",
    "相手が話したことに関係する、ほかの体験（似たこと、反対のこと）を聞く",
    "相手が話したことの続き（そのあとどうなったか）を聞く",
]

# LLMから返事が得られなかったとき（空の返事・つながり以外の失敗）
DEFAULT_UNKNOWN_LINES = [
    "ちょっと分からないな。",
    "ごめんね、いまのはよく分からなかった。",
    "少し分からないや。ちがう言い方で、もう一度聞かせて。",
]
# サーバー（LLM）につながらないとき
DEFAULT_REST_LINES = [
    "頭が痛いから、少し休ませて。",
    "ごめんね、いまちょっと考えがまとまらない。少しだけ休ませて。",
    "少し休んでから、また話そう。",
]
# 常に聞くモードで、AIの質問のあと黙っていたとき：1回だけ聞き直す（LLMは使わない）
DEFAULT_SILENCE_PROMPT_LINES = [
    "……あれ、聞こえませんでしたか？",
    "えっと……いまの、聞こえていたかな？",
]
# 聞き直したあとも黙っていたとき：別れを言って会話を終える（LLMは使わない）
DEFAULT_SILENCE_FAREWELL_LINES = [
    "……行ってしまったかな。話してくれて、ありがとう。",
    "また、いつでも話しかけてね。",
]
# 禁止語：AIの返事の文にこれが入っていたら、その文は読み上げず、unknown_lines の言葉に差し替える
DEFAULT_BANNED_WORDS: list[str] = []


# persona.json の一覧のうち、ここで既定値を置き換えるもの（director.py の予備などにも使う）
_PERSONA_LISTS = (("question_styles", "DEFAULT_STYLES"), ("unknown_lines", "DEFAULT_UNKNOWN_LINES"),
                  ("rest_lines", "DEFAULT_REST_LINES"), ("silence_prompt_lines", "DEFAULT_SILENCE_PROMPT_LINES"),
                  ("silence_farewell_lines", "DEFAULT_SILENCE_FAREWELL_LINES"), ("banned_words", "DEFAULT_BANNED_WORDS"))


def load_persona() -> dict | None:
    """persona.json を読み、人格の既定値をそれに置き換える。読んだ中身を返す（無い・読めないときは None）。
    設定値（往復数など）は、Settings.load() と Settings.apply_persona() が使う。"""
    global PERSONA, DEFAULT_SYSTEM_PROMPT
    if not PERSONA_PATH.exists():
        PERSONA = {}
        return None
    try:
        data = json.loads(PERSONA_PATH.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("中身が { } のまとまりではありません")
    except Exception as e:  # 壊れていても起動はする
        print(f"[config] {PERSONA_PATH.name} を読めませんでした: {e}")
        return None
    PERSONA = data
    if isinstance(data.get("system_prompt"), str) and data["system_prompt"].strip():
        DEFAULT_SYSTEM_PROMPT = data["system_prompt"]
    for key, name in _PERSONA_LISTS:
        v = data.get(key)
        if isinstance(v, list) and any(str(x).strip() for x in v):
            globals()[name] = [str(x) for x in v if str(x).strip()]
    print(f"[config] {PERSONA_PATH.name} の人格を使います")
    return data


load_persona()

DEFAULT_END_WORDS = ["さようなら", "さよなら", "バイバイ", "じゃあね", "またね", "もう行きます", "終わりにします"]




@dataclass
class Settings:
    # LLM： "local:<HFのモデルID>" または "gemini:<モデル名>"
    llm: str = "local:Qwen/Qwen3-0.6B"
    system_prompt: str = DEFAULT_SYSTEM_PROMPT
    temperature: float = 0.7
    top_p: float = 0.8
    top_k: int = 20
    max_new_tokens: int = 150
    history_turns: int = 6  # 覚えておく往復数
    # 推論型のモデル（推論を切れないもの）向け：考える分として、出力の上限に足すトークン数（OpenAI互換・Ollama）
    reasoning_margin_tokens: int = 1024
    reasoning_effort: str = ""  # OpenAI互換APIに送る推論の強さ（"" なら送らない / low / medium / high）

    # 外部LLMの接続先（キーは secrets.json）
    openai_base_url: str = "https://api.openai.com/v1"  # OpenAI互換（LM Studio・vLLM・Ollamaの /v1 なども可）
    ollama_base_url: str = "http://localhost:11434"     # Ollama（他のサーバーならそのURLやトンネル先）

    # 音声認識：エンジンは「種類:モデル」（local:… / gemini:… / openai:…。app/asr.py を参照）
    asr_model: str = "local:kotoba-tech/kotoba-whisper-v2.0"
    asr_language: str = "ja"   # "auto"（自動判定）か言語コード（ja, en, zh …）

    # マイク： "ptt"＝押している間だけ聞く / "always"＝常に聞き、話し終えた（少し黙った）ところで返事する
    mic_mode: str = "ptt"
    vad_level_db: float = 12.0     # 周りの音より何dB大きければ「話している」とみなすか
    vad_min_db: float = -50.0      # これより小さい音は、話し声とみなさない（dBFS）
    vad_silence_ms: int = 900      # これだけ黙ったら、話し終えたとみなして送る
    vad_min_speech_ms: int = 350   # これより短い音（咳・物音）は送らない
    vad_max_sec: int = 20          # 1回の発言の長さの上限（超えたらそこで送る）
    vad_barge_in: bool = False     # AIが話している間も聞く（割り込み）。オフならAIの声を拾わない

    # カメラ（音の担当の対話画面だけが開く。映像は送らず、表情の名前と「手を振った」だけがサーバーに届く）
    camera_enabled: bool = False        # カメラで表情と手を振るしぐさを見る（初めてオンにしたとき、部品をダウンロードする）
    camera_wave_greet: bool = True      # 待機中に手を振られたら、AIから声をかける（「AIから声をかける」が「しない」なら声はかけない）
    camera_expression_llm: bool = True  # 相手の表情（笑顔・驚き・むずかしい顔）を、その回の指示に添えてLLMに伝える

    # 音声合成： "auto"（AivisSpeech→だめならsay） / "aivis" / "say"
    tts_engine: str = "auto"
    aivis_url: str = "http://127.0.0.1:10101"
    aivis_speaker: int | None = None  # None なら最初に見つかった話者
    aivis_speed: float = 1.0
    say_voice: str = "Kyoko"

    # 画面：文字のヌルヌル度（0で揺れなし、1が標準）
    text_fluid: float = 1.0
    text_settle_ms: int = 220  # 出たての文字の「ヌルヌル」が減衰する速さ（小さいほど急）

    # 会話の流れ（director.py）
    turn_directives: bool = True  # 毎ターン「返し方」などの指示を付ける（OFFなら、発言をそのままLLMに渡す）
    greet_mode: str = "tap"      # AIから声をかける：tap＝画面タップで / auto＝会話が終わると自動で / off＝しない
    greet_delay_sec: int = 8     # auto のとき、会話が終わってから次に声をかけるまでの秒数
    opening_question: str = "何か、わたしに聞いてみたいことはある？"  # 1往復目にたずねること（この意味で、人格の話し方で言わせる）
    question_styles: list[str] = field(default_factory=lambda: list(DEFAULT_STYLES))  # 毎ターン1つ選ぶ「返し方」
    soft_end_turns: int = 5    # この往復数から、LLMが自然に締めくくってよい（[end]）
    max_turns: int = 9         # この往復数で必ず締めくくる（0で無制限）
    notice_turn: int = 0       # 必ず締めくくる往復の何往復前に「最後にひとつ聞いても」と予告するか（0で使わない、1で直前）
    random_seed: str = ""      # 返し方の選択・締めくくりの勧めの乱数の種（空なら固定しない）
    idle_reset_sec: int = 90   # この秒数話しかけられなければ、会話をリセット（0で無効）
    # 無言のとき（常に聞くモードだけ）：AIが質問を言い終えてから、この秒数話しかけられなければ、定型文で1回だけ聞き直す
    silence_prompt_sec: int = 0      # 0で使わない
    silence_farewell_sec: int = 0    # 聞き直したあと、さらにこの秒数黙っていたら、定型文で別れを言って会話を終える（0で使わない）
    short_reply_chars: int = 6  # これ以下の文字数の返事を「短い返事」とみなす
    short_reply_count: int = 2  # 締めくくってよい往復以降、短い返事がこの回数続いたら締めくくる（0で無効）
    end_words: list[str] = field(default_factory=lambda: list(DEFAULT_END_WORDS))  # 別れの言葉

    # うまく返せないときの言葉（LLMを通さず、この中から選んで話す）
    unknown_lines: list[str] = field(default_factory=lambda: list(DEFAULT_UNKNOWN_LINES))  # 返事が得られなかったとき
    rest_lines: list[str] = field(default_factory=lambda: list(DEFAULT_REST_LINES))        # サーバーにつながらないとき
    silence_prompt_lines: list[str] = field(default_factory=lambda: list(DEFAULT_SILENCE_PROMPT_LINES))      # 無言：聞き直す
    silence_farewell_lines: list[str] = field(default_factory=lambda: list(DEFAULT_SILENCE_FAREWELL_LINES))  # 無言：お別れ
    # 禁止語（AIの返事の文に入っていたら、その文を読み上げずに unknown_lines の言葉に差し替える）
    banned_words: list[str] = field(default_factory=lambda: list(DEFAULT_BANNED_WORDS))

    # LLMに教える身振りの名前（システムプロンプトの {身振りの一覧} に入る。いま使えない名前は入れない）。
    # [gesture:名前] のタグは、この一覧になくても、手書きの身振りか Mixamo の動きにある名前なら動く
    gestures: list[str] = field(default_factory=lambda: ["idle", "talk", "think", "open_arms"])

    # 背景のBGM（bgm/ フォルダの曲を流す。鳴らすのは音の担当の対話画面だけ）
    bgm_enabled: bool = True
    bgm_volume: float = 0.25   # 音量 0〜1
    bgm_shuffle: bool = False  # ランダム再生
    bgm_duck: float = 0.4      # AIが話している間・録音中は、音量をこの割合まで下げる
    bgm_caption: bool = True   # 曲が始まるとき、右上に曲名と作曲者を出す
    bgm_playlist: list[str] = field(default_factory=lambda: ["ambient1.wav"])  # 再生の並び（ファイル名）
    bgm_meta: dict = field(default_factory=lambda: {"ambient1.wav": {"title": "ambient1", "artist": "stable audio"}})

    # 決まった値しか取らない設定（ほかの値が来たら、変えずに無視する）
    CHOICES = {
        "reasoning_effort": ("", "low", "medium", "high"),
    }

    @classmethod
    def load(cls) -> "Settings":
        s = cls()
        s.apply_persona(PERSONA)  # persona.json の設定値（往復数など）。下の config.json の値がさらに優先
        if CONFIG_PATH.exists():
            try:
                data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
                s.update(data)
            except Exception as e:  # 壊れた設定ファイルでも起動はする
                print(f"[config] config.json を読めませんでした: {e}")
        # 以前の設定（種類なしのモデル名）は、このMacで動かす local: とみなす
        if s.asr_model.split(":", 1)[0] not in ("local", "gemini", "openai"):
            s.asr_model = f"local:{s.asr_model}"
        if os.environ.get("AI_DIALOGUE_LLM"):
            s.llm = os.environ["AI_DIALOGUE_LLM"]
        return s

    def update(self, data: dict) -> list[str]:
        """既知のキーだけ型を合わせて反映する。変わったキーの一覧を返す。"""
        changed = []
        for f in fields(self):
            if f.name not in data:
                continue
            new = data[f.name]
            old = getattr(self, f.name)
            try:
                if f.name == "aivis_speaker":
                    new = int(new) if new is not None and str(new).strip() != "" else None
                elif new is None:
                    continue
                elif isinstance(old, bool):
                    new = bool(new)
                elif isinstance(old, int) and not isinstance(old, bool):
                    new = int(new)
                elif isinstance(old, float):
                    new = float(new)
                elif isinstance(old, str):
                    new = str(new)
                elif isinstance(old, dict):  # 曲名と作曲者：{ファイル名: {title, artist}}
                    if not isinstance(new, dict):
                        continue
                    new = {str(k): {"title": str((v or {}).get("title", "")).strip(),
                                    "artist": str((v or {}).get("artist", "")).strip()}
                           for k, v in new.items() if isinstance(v, dict)}
                elif isinstance(old, list):
                    if isinstance(new, str):  # 文字列なら区切って受け付ける（返し方は改行だけ。文中の「、」で切らない）
                        import re as _re
                        new = _re.split(r"[\n、,]" if f.name in ("end_words", "gestures") else r"\n", new)
                    new = [str(x).strip() for x in new if str(x).strip()]
            except (TypeError, ValueError):
                continue
            if f.name in self.CHOICES:
                new = new.strip()
                if new not in self.CHOICES[f.name]:
                    continue
            if new != old:
                setattr(self, f.name, new)
                changed.append(f.name)
        return changed

    def apply_persona(self, data: dict | None) -> list[str]:
        """persona.json の値のうち、設定の名前に合うものを反映する。変わった設定の名前を返す。
        空の一覧と空のシステムプロンプトは使わない（既定のまま）。「_」で始まる項目は説明書きとして読み飛ばす。"""
        if not data:
            return []
        names = {f.name for f in fields(self)}
        unknown = [k for k in data if k not in names and not str(k).startswith("_")]
        if unknown:
            print(f"[config] {PERSONA_PATH.name} の知らない項目（使いません）: {', '.join(unknown)}")
        values = {}
        for k, v in data.items():
            if k not in names:
                continue
            if isinstance(v, list) and not any(str(x).strip() for x in v):
                continue
            if k == "system_prompt" and not str(v or "").strip():
                continue
            values[k] = v
        return self.update(values)

    def save(self) -> None:
        CONFIG_PATH.write_text(json.dumps(asdict(self), ensure_ascii=False, indent=2), encoding="utf-8")

    def to_dict(self) -> dict:
        return asdict(self)

    def sync_bgm(self) -> bool:
        """BGMの並びを bgm/ の中身に合わせる（無い曲は外し、新しい曲は末尾へ）。変わったら True"""
        files = sorted(p.name for p in BGM_DIR.glob("*") if p.suffix.lower() in BGM_EXTS) if BGM_DIR.exists() else []
        playlist = [x for x in self.bgm_playlist if x in files] + [x for x in files if x not in self.bgm_playlist]
        meta = {k: v for k, v in self.bgm_meta.items() if k in files}
        for f in files:
            meta.setdefault(f, {"title": Path(f).stem, "artist": ""})
        changed = playlist != self.bgm_playlist or meta != self.bgm_meta
        self.bgm_playlist, self.bgm_meta = playlist, meta
        return changed

    def bgm_tracks(self) -> list[dict]:
        return [{"file": f, "url": f"/bgm/{f}", **self.bgm_meta.get(f, {"title": Path(f).stem, "artist": ""})}
                for f in self.bgm_playlist]


# ------------------------------------------------------------ APIキー（secrets.json）

SECRET_NAMES = ("gemini_api_key", "openai_api_key", "ollama_api_key")


def load_secrets() -> dict:
    data = {}
    if SECRETS_PATH.exists():
        try:
            data = json.loads(SECRETS_PATH.read_text(encoding="utf-8"))
        except Exception as e:
            print(f"[config] secrets.json を読めませんでした: {e}")
    return {k: str(data.get(k) or "") for k in SECRET_NAMES}


def save_secrets(update: dict) -> list[str]:
    """空文字は「変えない」、null は「消す」。変わった名前を返す（値は返さない）。"""
    cur = load_secrets()
    changed = []
    for k in SECRET_NAMES:
        if k not in update:
            continue
        v = update[k]
        if v is None:
            new = ""
        else:
            new = str(v).strip()
            if not new:
                continue
        if new != cur[k]:
            cur[k] = new
            changed.append(k)
    if changed:
        SECRETS_PATH.write_text(json.dumps(cur, indent=2), encoding="utf-8")
        try:
            os.chmod(SECRETS_PATH, 0o600)  # 自分だけ読める
        except OSError:
            pass
    return changed


def secret(name: str) -> str:
    """secrets.json を優先し、無ければ .env（環境変数）を見る。"""
    v = load_secrets().get(name, "")
    if v:
        return v
    env = {"gemini_api_key": ("GEMINI_API_KEY", "GOOGLE_API_KEY"),
           "openai_api_key": ("OPENAI_API_KEY",),
           "ollama_api_key": ("OLLAMA_API_KEY",)}[name]
    return next((os.environ[e] for e in env if os.environ.get(e)), "")


def masked_secrets() -> dict:
    """コンソールに見せる用：末尾4文字だけ。"""
    out = {}
    for k in SECRET_NAMES:
        v = secret(k)
        out[k] = ("••••" + v[-4:]) if len(v) > 4 else ("••••" if v else "")
    return out


def gemini_available() -> bool:
    return bool(secret("gemini_api_key"))
