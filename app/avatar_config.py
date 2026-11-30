"""アバターの設定（アバター用コンソールで変える）。avatar.json に保存する。

既定値は static/avatar/avatar.js の AVATAR_DEFAULTS と同じにしておく。
身振りの名前は static/avatar/gestures.js の GESTURES と同じにしておく。
"""

from __future__ import annotations

import json

from .config import CONFIG_PATH

AVATAR_PATH = CONFIG_PATH.with_name("avatar.json")  # config.json と同じフォルダ（テスト用の設定にも追従）

# 身振りの名前（static/avatar/gestures.js と同じ）
GESTURE_NAMES = [
    "wave", "bow", "bow_small", "nod", "head_tilt", "open_palm", "open_arms", "shrug",
    "hand_to_head", "think", "point_self", "beat_r", "beat_l", "both_open",
]

AVATAR_DEFAULTS: dict = {
    # 見た目
    "enabled": True,
    "count": 30000,       # 点の数
    "point_size": 1.0,    # 点の大きさ（倍率）
    "opacity": 0.35,      # 濃さ
    "shimmer": 0.35,      # きらめき
    "fray": 0.3,          # ほつれ（点が漂う）
    "pos_x": 0.0,         # 横の位置（m）
    "pos_y": 0.0,         # 縦の位置（m）
    "scale": 1.0,         # 大きさ
    "yaw": 0.0,           # 向き（度）
    "cam_dist": 4.6,      # カメラの距離（m）
    "cam_height": 0.72,   # カメラの高さ（m）
    # 動き
    "breath": 1.0,        # 呼吸と揺れの大きさ
    "talk_freq": 0.6,     # 話しているとき、文ごとに小さな身振りをする確率
    "level_link": 0.5,    # 声の大きさとの連動
    "gesture_speed": 1.0,  # 身振りの速さ
    "state_poses": True,  # 聞いている・考え中の姿勢をとる
    # きっかけと身振り（"" ならしない）
    "auto_gestures": True,  # サーバーがきっかけで身振りを選ぶ
    "cue_greet": "wave",       # AIから声をかける（最初の文）
    "cue_question": "head_tilt",  # 返答の文が「？」で終わる
    "cue_thanks": "bow_small",    # 文に「ありがとう」がある
    "cue_unknown": "shrug",       # 代わりの言葉「分からない」系
    "cue_rest": "hand_to_head",   # 代わりの言葉「休ませて」系
    "cue_farewell": "bow",        # 会話の締めくくり（画面側で、話し終えたときにする）
}


def _coerce(default, value):
    if isinstance(default, bool):
        return value if isinstance(value, bool) else str(value).lower() in ("1", "true", "on", "yes")
    if isinstance(default, int):
        return int(float(value))
    if isinstance(default, float):
        return float(value)
    return str(value)


class AvatarSettings:
    def __init__(self) -> None:
        self.values = dict(AVATAR_DEFAULTS)

    @classmethod
    def load(cls) -> "AvatarSettings":
        a = cls()
        if AVATAR_PATH.exists():
            try:
                a.update(json.loads(AVATAR_PATH.read_text(encoding="utf-8")))
            except Exception as e:
                print(f"[avatar] avatar.json を読めませんでした: {e}")
        return a

    def update(self, values: dict) -> list[str]:
        changed = []
        for k, v in (values or {}).items():
            if k not in AVATAR_DEFAULTS:
                continue
            try:
                v = _coerce(AVATAR_DEFAULTS[k], v)
            except (TypeError, ValueError):
                continue
            if k.startswith("cue_") and v and v not in GESTURE_NAMES:
                continue
            if self.values.get(k) != v:
                self.values[k] = v
                changed.append(k)
        return changed

    def reset(self) -> None:
        self.values = dict(AVATAR_DEFAULTS)

    def save(self) -> None:
        AVATAR_PATH.write_text(json.dumps(self.values, ensure_ascii=False, indent=2), encoding="utf-8")

    def __getitem__(self, k):
        return self.values.get(k, AVATAR_DEFAULTS.get(k))
