"""Mixamo の動きの一覧（motions/motions.json）。

FBX は各自で Mixamo からダウンロードして motions/ に置く（Adobe の条件で配布できないので、リポジトリには入れない）。
読み込みと再生は画面（static/avatar/mixamo_player.js）がする。サーバーは一覧を読み、
  ・使える名前を知る（LLM の [gesture:名前]・システムプロンプトの {身振りの一覧}・アバター用コンソールのきっかけ）
  ・ファイルがあるかを足して画面に渡す（/api/motions。画面は、無いファイルを読みに行かない）
"""

from __future__ import annotations

import json

from .config import ROOT

MOTIONS_DIR = ROOT / "motions"
MOTIONS_JSON = MOTIONS_DIR / "motions.json"

_cache: tuple[float, dict] | None = None


def read_motions() -> dict[str, dict]:
    """名前 → {file, type, fade, speed, role, exists}。一覧が無い・読めないときは空（書き換えたら読み直す）"""
    global _cache
    try:
        mtime = MOTIONS_JSON.stat().st_mtime
    except OSError:
        return {}
    if _cache is None or _cache[0] != mtime:
        try:
            raw = json.loads(MOTIONS_JSON.read_text(encoding="utf-8")).get("motions") or {}
        except Exception as e:  # 壊れていても起動はする（手書きの身振りで動く）
            print(f"[motions] motions.json を読めませんでした: {e}")
            raw = {}
        items = {}
        for name, m in raw.items():
            if not isinstance(m, dict) or not str(m.get("file") or "").strip():
                continue
            items[str(name)] = {**m, "type": "loop" if m.get("type") == "loop" else "once"}
        _cache = (mtime, items)
    out = {}
    for name, m in _cache[1].items():
        out[name] = {**m, "exists": (MOTIONS_DIR / str(m["file"])).is_file()}
    return out


def once_names() -> list[str]:
    """1回きりの動きのうち、ファイルがあるものの名前"""
    return [n for n, m in read_motions().items() if m["type"] == "once" and m["exists"]]


def status_text() -> str:
    """起動時のログ用：置いてある動きと、無い動き"""
    items = read_motions()
    if not MOTIONS_JSON.exists():
        return "Mixamo の動き：motions/motions.json がありません（手書きの身振りで動きます）"
    have = [n for n, m in items.items() if m["exists"]]
    miss = [f"{n}（{m['file']}）" for n, m in items.items() if not m["exists"]]
    if not have:
        return "Mixamo の動き：FBX がまだ置かれていません（手書きの姿勢と身振りで動きます。README の「Mixamo の動き」を参照）"
    text = "Mixamo の動き：置いてあるもの " + "、".join(have)
    if miss:
        text += " ／ ファイルが無いので飛ばすもの " + "、".join(miss)
    return text
