"""アバターの身振りを、会話のきっかけから選ぶ（LLMには任せず、このMacの上で決まりどおりに選ぶ）。

選んだ身振りは {"type": "gesture"} として、その文の直前に画面の再生キューへ送る。
1往復につき1つまで（同じ身振りが続かないように）。
話している最中の小さな手の動きや、聞いている・考え中の姿勢は、画面側（static/avatar/motion.js）が決める。
"""

from __future__ import annotations

import re

from .avatar_config import AvatarSettings

QUESTION_END_RE = re.compile(r"[?？]\s*[」』）)]*\s*$")
THANKS_RE = re.compile(r"ありがと")


class GestureCues:
    def __init__(self) -> None:
        self.used = False  # この往復で、もう身振りを出したか

    def start_turn(self) -> None:
        self.used = False

    def mark_used(self) -> None:
        """LLMが [gesture:名前] を付けたときなど、ほかの身振りが出たとき"""
        self.used = True

    def for_sentence(self, text: str, index: int, greet: bool, a: AvatarSettings) -> tuple[str, str] | None:
        """この文の直前に出す身振りと、そのきっかけ（ログ用）。出さないなら None"""
        if self.used or not a["auto_gestures"]:
            return None
        pick = None
        if greet and index == 0:
            pick = (a["cue_greet"], "声をかける")
        elif THANKS_RE.search(text):
            pick = (a["cue_thanks"], "お礼")
        elif QUESTION_END_RE.search(text):
            pick = (a["cue_question"], "問いかけ")
        if pick and pick[0]:
            self.used = True
            return pick
        return None

    # 決まった言葉の種類 → (きっかけの設定, ログの説明)。無言のお別れは、会話の終わりの身振り（cue_farewell）に任せる
    FIXED = {
        "unknown": ("cue_unknown", "分からない"),
        "rest": ("cue_rest", "休ませて"),
        "silence_prompt": ("cue_question", "無言：聞き直す"),
    }

    def for_fallback(self, kind: str, a: AvatarSettings) -> tuple[str, str] | None:
        """決まった言葉（分からない／休ませて／無言のときの聞き直し）を話すとき"""
        if not a["auto_gestures"] or kind not in self.FIXED:
            return None
        key, why = self.FIXED[kind]
        name = a[key]
        if not name:
            return None
        self.used = True
        return name, why
