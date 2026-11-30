"""音声合成。AivisSpeech Engine（ローカルHTTP）を優先し、動いていなければ macOS の say を使う。"""

from __future__ import annotations

import os
import subprocess
import tempfile
import time

import httpx

from .config import Settings


class TTS:
    def __init__(self):
        self.http = httpx.Client(timeout=30)
        self._aivis_ok: bool | None = None
        self._aivis_checked = 0.0
        self._speakers: list[dict] = []

    # ------------------------------------------------ AivisSpeech
    def aivis_alive(self, s: Settings, force: bool = False) -> bool:
        """起動しているか。落ちているときは10秒ごとにだけ確認し直す。"""
        now = time.time()
        if not force and self._aivis_ok is not None and (self._aivis_ok or now - self._aivis_checked < 10):
            return self._aivis_ok
        try:
            r = self.http.get(f"{s.aivis_url}/speakers", timeout=1.5)
            r.raise_for_status()
            self._speakers = r.json()
            self._aivis_ok = True
        except Exception:
            self._aivis_ok = False
        self._aivis_checked = now
        return self._aivis_ok

    def speakers(self, s: Settings) -> list[dict]:
        """[{id, label}] の一覧（コンソールの選択肢用）。"""
        if not self.aivis_alive(s, force=True):
            return []
        return [
            {"id": st["id"], "label": f'{sp["name"]}（{st["name"]}）'}
            for sp in self._speakers for st in sp.get("styles", [])
        ]

    def _aivis(self, text: str, s: Settings) -> bytes:
        speaker = s.aivis_speaker
        if speaker is None:
            if not self._speakers:
                self.aivis_alive(s, force=True)
            speaker = self._speakers[0]["styles"][0]["id"]
        q = self.http.post(f"{s.aivis_url}/audio_query", params={"text": text, "speaker": speaker})
        q.raise_for_status()
        query = q.json()
        query["speedScale"] = s.aivis_speed
        r = self.http.post(f"{s.aivis_url}/synthesis", params={"speaker": speaker}, json=query)
        r.raise_for_status()
        return r.content

    # ------------------------------------------------ macOS say
    def _say(self, text: str, s: Settings) -> bytes:
        fd, path = tempfile.mkstemp(suffix=".wav")
        os.close(fd)
        try:
            subprocess.run(
                ["say", "-v", s.say_voice, "--file-format=WAVE", "--data-format=LEI16@24000", "-o", path, text],
                check=True, capture_output=True,
            )
            with open(path, "rb") as f:
                return f.read()
        finally:
            os.unlink(path)

    # ------------------------------------------------
    def engine(self, s: Settings) -> str:
        if s.tts_engine == "say":
            return "say"
        if s.tts_engine == "aivis":
            return "aivis"
        return "aivis" if self.aivis_alive(s) else "say"

    def synth(self, text: str, s: Settings) -> tuple[bytes, str]:
        eng = self.engine(s)
        if eng == "aivis":
            try:
                return self._aivis(text, s), "aivis"
            except Exception as e:
                print(f"[tts] AivisSpeechで失敗、sayに切り替え: {e}")
                self._aivis_ok = False
                self._aivis_checked = time.time()
        return self._say(text, s), "say"
