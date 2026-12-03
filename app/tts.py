"""音声合成。AivisSpeech Engine（ローカルHTTP）を優先し、動いていなければ OS の音声を使う。

OS の音声（設定の値は、以前からの互換で "say"）：
  macOS   ： say（声は say_voice。既定 Kyoko）
  Windows ： Windows の音声合成（SAPI。PowerShell から呼ぶ。日本語の声があれば日本語の声）
  Linux   ： espeak-ng（または espeak）。入っていなければ、AivisSpeech を使う必要がある
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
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

    # ------------------------------------------------ OS の音声（AivisSpeech が無いときの予備）
    @staticmethod
    def system_voice_name() -> str:
        if sys.platform == "darwin":
            return "say"
        if sys.platform == "win32":
            return "sapi"
        return "espeak"

    def _say(self, text: str, s: Settings) -> bytes:
        fd, path = tempfile.mkstemp(suffix=".wav")
        os.close(fd)
        try:
            if sys.platform == "darwin":
                cmd = ["say", "-v", s.say_voice, "--file-format=WAVE", "--data-format=LEI16@24000", "-o", path, text]
                subprocess.run(cmd, check=True, capture_output=True)
            elif sys.platform == "win32":
                # 文やファイル名は環境変数で渡す（コマンドの文字列に混ぜないので、記号が入っても安全）
                script = (
                    "Add-Type -AssemblyName System.Speech;"
                    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;"
                    "$v = $s.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo };"
                    "$pick = $v | Where-Object { $_.Name -like ('*' + $env:AID_VOICE + '*') } | Select-Object -First 1;"
                    "if (-not $pick) { $pick = $v | Where-Object { $_.Culture.Name -eq 'ja-JP' } | Select-Object -First 1 };"
                    "if ($pick) { $s.SelectVoice($pick.Name) };"
                    "$s.SetOutputToWaveFile($env:AID_WAV); $s.Speak($env:AID_TEXT); $s.Dispose()"
                )
                env = {**os.environ, "AID_TEXT": text, "AID_WAV": path, "AID_VOICE": s.say_voice or "-"}
                subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
                               check=True, capture_output=True, env=env)
            else:
                exe = shutil.which("espeak-ng") or shutil.which("espeak")
                if not exe:
                    raise RuntimeError("OS の音声がありません。espeak-ng を入れるか、AivisSpeech を起動してください")
                subprocess.run([exe, "-v", "ja", "-w", path, text], check=True, capture_output=True)
            with open(path, "rb") as f:
                return f.read()
        finally:
            os.unlink(path)

    # ------------------------------------------------
    def engine(self, s: Settings) -> str:
        if s.tts_engine == "say":
            return self.system_voice_name()
        if s.tts_engine == "aivis":
            return "aivis"
        return "aivis" if self.aivis_alive(s) else self.system_voice_name()

    def synth(self, text: str, s: Settings) -> tuple[bytes, str]:
        eng = self.engine(s)
        if eng == "aivis":
            try:
                return self._aivis(text, s), "aivis"
            except Exception as e:
                print(f"[tts] AivisSpeechで失敗、OSの音声に切り替え: {e}")
                self._aivis_ok = False
                self._aivis_checked = time.time()
        return self._say(text, s), self.system_voice_name()
