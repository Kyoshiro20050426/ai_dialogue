"""計算に使う装置（GPU）を選ぶ。

  NVIDIA の GPU（CUDA）→ Apple Silicon の GPU（MPS・Metal）→ CPU の順に、使えるものを選ぶ。
  環境変数 AI_DIALOGUE_DEVICE=cuda / mps / cpu で固定もできる。

数値の精度（dtype）も装置に合わせる：
  GPU では半精度（LLM は bfloat16、使えなければ float16。音声認識は float16）で軽く速く、
  CPU では float32（CPU は半精度の計算が遅く、使えない演算もあるため）。
"""

from __future__ import annotations

import os


def pick() -> str:
    import torch

    want = os.environ.get("AI_DIALOGUE_DEVICE", "").strip().lower()
    if want in ("cuda", "mps", "cpu"):
        return want
    if torch.cuda.is_available():
        return "cuda"
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def dtype(dev: str, kind: str):
    """kind："llm" か "asr" """
    import torch

    if dev == "cpu":
        return torch.float32
    if kind == "asr":
        return torch.float16
    if dev == "cuda" and not torch.cuda.is_bf16_supported():
        return torch.float16
    return torch.bfloat16


def empty_cache() -> None:
    """モデルを外したあと、GPUのメモリを返す"""
    import torch

    if torch.cuda.is_available():
        torch.cuda.empty_cache()
    if torch.backends.mps.is_available():
        torch.mps.empty_cache()


def memory_gb() -> dict:
    """コンソールに出すGPUメモリの使用量（GB）"""
    import torch

    if torch.cuda.is_available():
        return {"gpu_gb": round(torch.cuda.memory_allocated() / 1e9, 2), "gpu": "cuda"}
    if torch.backends.mps.is_available():
        return {"gpu_gb": round(torch.mps.driver_allocated_memory() / 1e9, 2), "gpu": "mps"}
    return {}
