"""音声認識。ブラウザから届いた録音（webm・wav等）を ffmpeg で 16kHz モノラルに変換して文字起こしする。

エンジンは「種類:モデル」で指定する（コンソールの「音声認識」で切り替え）。
  local:<Hugging Face のモデル>   このパソコンで動かす Whisper 系（transformers。NVIDIA の GPU・Apple Silicon・CPU）
      kotoba-tech/kotoba-whisper-v2.0  日本語専用・速い（既定）
      openai/whisper-large-v3-turbo    多言語（約100言語）。初回に約1.6GBダウンロード
      openai/whisper-small             多言語・小さい。初回に約1GBダウンロード
  gemini:<モデル>                  Gemini API（多言語。音声をGoogleへ送る）
  openai:<モデル>                  OpenAI互換の /audio/transcriptions（whisper-1 など。音声を送り先へ送る）
種類を書かなければ local とみなす（以前の設定との互換のため）。
言語（asr_language）は "auto"（自動判定）か、"ja"・"en"・"zh" などの言語コード。
"""

from __future__ import annotations

import io
import subprocess
import threading

import httpx
import numpy as np

from .config import Settings, secret

SAMPLE_RATE = 16000

# コンソールの選択肢（ほかのモデルも、名前を直接書けば使える）
LOCAL_ASR_CHOICES = [
    ("local:kotoba-tech/kotoba-whisper-v2.0", "kotoba-whisper v2.0（日本語専用・速い）"),
    ("local:openai/whisper-large-v3-turbo", "Whisper large-v3-turbo（多言語・初回約1.6GBダウンロード）"),
    ("local:openai/whisper-small", "Whisper small（多言語・小さい・初回約1GBダウンロード）"),
]
OPENAI_ASR_CHOICES = ["whisper-1", "gpt-4o-mini-transcribe", "gpt-4o-transcribe"]
LANGUAGE_CHOICES = [
    ("ja", "日本語"), ("auto", "自動判定（多言語のモデルのみ）"), ("en", "英語"), ("zh", "中国語"),
    ("ko", "韓国語"), ("fr", "フランス語"), ("de", "ドイツ語"), ("es", "スペイン語"),
]
LANG_NAMES = dict(LANGUAGE_CHOICES)


def decode_audio(data: bytes) -> np.ndarray:
    """任意の音声バイト列 → float32 16kHz モノラル。"""
    proc = subprocess.run(
        ["ffmpeg", "-nostdin", "-loglevel", "error", "-i", "pipe:0",
         "-f", "f32le", "-ac", "1", "-ar", str(SAMPLE_RATE), "pipe:1"],
        input=data, capture_output=True, check=True,
    )
    return np.frombuffer(proc.stdout, dtype=np.float32).copy()


def to_wav(audio: np.ndarray) -> bytes:
    import soundfile as sf

    buf = io.BytesIO()
    sf.write(buf, audio, SAMPLE_RATE, format="WAV", subtype="PCM_16")
    return buf.getvalue()


def split_spec(spec: str) -> tuple[str, str]:
    kind, sep, model = spec.partition(":")
    if not sep or kind not in ("local", "gemini", "openai"):
        return "local", spec
    return kind, model


class LocalASR:
    """このMacで動かす Whisper 系（transformers）。"""

    def __init__(self, model_id: str):
        import torch
        from transformers import pipeline

        self.spec = f"local:{model_id}"
        self.model_id = model_id
        self._lock = threading.Lock()
        from . import device

        dev = device.pick()  # NVIDIA（CUDA）→ Apple Silicon（MPS）→ CPU
        dt = device.dtype(dev, "asr")
        print(f"[asr] 読み込み中: {model_id} ({dev}, {str(dt).removeprefix('torch.')})")
        self.pipe = pipeline("automatic-speech-recognition", model=model_id, dtype=dt, device=dev)
        print("[asr] 準備完了")

    def transcribe(self, audio: np.ndarray, s: Settings) -> str:
        kw = {"task": "transcribe"}
        if s.asr_language and s.asr_language != "auto":
            kw["language"] = s.asr_language
        with self._lock:
            out = self.pipe(
                {"raw": audio, "sampling_rate": SAMPLE_RATE},
                generate_kwargs=kw,
                return_timestamps=audio.size > SAMPLE_RATE * 30,  # 30秒超は分割
            )
        return out["text"].strip()

    def unload(self) -> None:
        import gc

        from . import device

        del self.pipe
        gc.collect()
        device.empty_cache()


class GeminiASR:
    """Gemini に音声を渡して、書き起こしだけを返してもらう。"""

    def __init__(self, model: str):
        from google import genai

        key = secret("gemini_api_key")
        if not key:
            raise RuntimeError("Gemini の APIキーがありません（コンソールの「外部API」で設定）")
        self.spec = f"gemini:{model}"
        self.model = model
        self.client = genai.Client(api_key=key)

    def transcribe(self, audio: np.ndarray, s: Settings) -> str:
        from google.genai import types

        lang = s.asr_language
        hint = "" if lang in ("", "auto") else f"話されている言語は{LANG_NAMES.get(lang, lang)}です。"
        prompt = (f"この音声を文字起こししてください。{hint}話された言葉だけを、話された言語のまま出力してください。"
                  "説明・注釈・引用符は付けないでください。何も聞き取れなければ、何も出力しないでください。")
        res = self.client.models.generate_content(
            model=self.model,
            contents=[types.Part.from_bytes(data=to_wav(audio), mime_type="audio/wav"), prompt],
            config=types.GenerateContentConfig(temperature=0),
        )
        return (res.text or "").strip()

    def unload(self) -> None:
        pass


class OpenAIASR:
    """OpenAI互換の /audio/transcriptions（OpenAI本家、各種のWhisperサーバーなど）。"""

    def __init__(self, model: str, s: Settings):
        self.spec = f"openai:{model}"
        self.model = model
        self.base = s.openai_base_url.rstrip("/")

    def transcribe(self, audio: np.ndarray, s: Settings) -> str:
        key = secret("openai_api_key")
        data = {"model": self.model, "response_format": "json"}
        if s.asr_language and s.asr_language != "auto":
            data["language"] = s.asr_language
        r = httpx.post(
            f"{self.base}/audio/transcriptions",
            headers={"Authorization": f"Bearer {key}"} if key else {},
            data=data,
            files={"file": ("speech.wav", to_wav(audio), "audio/wav")},
            timeout=httpx.Timeout(60, connect=10),
        )
        if r.status_code >= 400:
            raise RuntimeError(f"音声認識APIのエラー {r.status_code}: {r.text[:200]}")
        return str(r.json().get("text", "")).strip()

    def unload(self) -> None:
        pass


class ASR:
    """エンジンを包む入れ物。transcribe(録音のバイト列, 設定) → 文字列"""

    def __init__(self, spec: str, s: Settings):
        kind, model = split_spec(spec.strip())
        if kind == "gemini":
            self.engine = GeminiASR(model)
        elif kind == "openai":
            self.engine = OpenAIASR(model, s)
        else:
            self.engine = LocalASR(model)
        self.spec = self.engine.spec

    def transcribe(self, data: bytes, s: Settings) -> str:
        audio = decode_audio(data)
        if audio.size < SAMPLE_RATE * 0.3:  # 0.3秒未満は無視
            return ""
        return self.engine.transcribe(audio, s)

    def unload(self) -> None:
        self.engine.unload()
