"""カメラで表情と手を見るための部品（MediaPipe Tasks Vision）を、手元にダウンロードする。

部品は合わせて約 25MB あるので、リポジトリには入れない（.gitignore 済み）。
コンソールで「カメラを使う」をオンにしたとき（とサーバーの起動時にオンなら）、足りないものだけを1回ダウンロードする。
一度そろえば、ネットにつながらない会場でも動く。版は固定し、SHA-256 で中身を確かめる。

  手で入れるとき： uv run python -m app.vision_assets

置き場所： static/vendor/mediapipe/
  vision_bundle.mjs, wasm/vision_wasm_internal.{js,wasm}, LICENSE  … npm の @mediapipe/tasks-vision（Apache-2.0）
  models/face_landmarker.task, models/hand_landmarker.task          … Google の MediaPipe のモデル（Apache-2.0）
"""

from __future__ import annotations

import hashlib
import io
import tarfile
import threading
from pathlib import Path

import httpx

from .config import STATIC_DIR

VERSION = "1.5.0"
VISION_DIR = STATIC_DIR / "vendor" / "mediapipe"
NPM_URL = f"https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-{VERSION}.tgz"
NPM_SHA256 = "a7c5ae711487d0d68b30d8d725d8fd468f89b3573a80d37d22879cab57db1350"

# npm のパッケージから取り出すもの： パッケージ内のパス → (置き場所, SHA-256)
FROM_NPM = {
    "package/vision_bundle.mjs": ("vision_bundle.mjs",
                                  "841243fae6e875aabc14ee1578edb8ca3eb718aaa2914685dedb9ad198a5e43e"),
    "package/wasm/vision_wasm_internal.js": ("wasm/vision_wasm_internal.js",
                                             "67b4ad679449712b3711f2979a580f893980e05e6ccec74c89149094387ed8b4"),
    "package/wasm/vision_wasm_internal.wasm": ("wasm/vision_wasm_internal.wasm",
                                               "19a52123f13011bc106556d5c40f5deda922e01220ebb9acca9b2c7292bd0122"),
    "package/LICENSE": ("LICENSE", "8707eef0533987efc5b155d64761eeb6e20793f50b9bd1a68dad1cf4719d0ed8"),
}
_MODELS = "https://storage.googleapis.com/mediapipe-models"
# モデル： 置き場所 → (URL, SHA-256)
MODELS = {
    "models/face_landmarker.task": (f"{_MODELS}/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
                                    "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff"),
    "models/hand_landmarker.task": (f"{_MODELS}/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
                                    "fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1"),
}

_lock = threading.Lock()


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def missing() -> list[str]:
    """まだ置かれていない部品（置き場所の相対パス）"""
    names = [dest for dest, _ in FROM_NPM.values()] + list(MODELS)
    return [n for n in names if not (VISION_DIR / n).is_file()]


def ready() -> bool:
    return not missing()


def _get(client: httpx.Client, url: str, sha: str) -> bytes:
    r = client.get(url)
    r.raise_for_status()
    data = r.content
    if _sha256(data) != sha:
        raise RuntimeError(f"中身が想定と違うので使いません: {url}")
    return data


def _write(dest: str, data: bytes) -> None:
    path = VISION_DIR / dest
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".part")  # 途中で止まっても、壊れたファイルを残さない
    tmp.write_bytes(data)
    tmp.replace(path)


def fetch(say=print) -> None:
    """足りない部品だけをダウンロードして置く（同時に2回は走らせない）。失敗したら例外"""
    with _lock:
        need = set(missing())
        if not need:
            return
        with httpx.Client(timeout=120, follow_redirects=True) as client:
            if need & {dest for dest, _ in FROM_NPM.values()}:
                say(f"カメラの部品：MediaPipe Tasks Vision {VERSION} をダウンロード中（約 19MB）")
                tgz = _get(client, NPM_URL, NPM_SHA256)
                with tarfile.open(fileobj=io.BytesIO(tgz), mode="r:gz") as tar:
                    for member, (dest, sha) in FROM_NPM.items():
                        if dest not in need:
                            continue
                        f = tar.extractfile(member)
                        if f is None:
                            raise RuntimeError(f"パッケージに {member} がありません")
                        data = f.read()
                        if _sha256(data) != sha:
                            raise RuntimeError(f"中身が想定と違うので使いません: {member}")
                        _write(dest, data)
            for dest, (url, sha) in MODELS.items():
                if dest in need:
                    say(f"カメラの部品：{Path(dest).name} をダウンロード中")
                    _write(dest, _get(client, url, sha))
        say("カメラの部品をそろえました（static/vendor/mediapipe/）")


if __name__ == "__main__":
    if ready():
        print("カメラの部品は、もうそろっています（static/vendor/mediapipe/）")
    else:
        fetch()
