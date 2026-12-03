"""LLMのストリーム出力を「読み上げ単位の文」と「身振りタグ」に分ける。

AIらしい不自然さを残すため、言い回しや語順は一切直さない。
取り除くのは <think>…</think>、[gesture:名前] タグ、読み上げられないMarkdown記号と絵文字だけ。
"""

from __future__ import annotations

import re
import unicodedata
from typing import Iterator

THINK_RE = re.compile(r"<think>.*?</think>", re.S)
TAG_RE = re.compile(r"\[gesture:([^\]\s]{1,30})\]")
MD_RE = re.compile(r"[*#`_>|~]+|^\s*[-・]\s+", re.M)
EMOJI_RE = re.compile("[\U0001F000-\U0001FAFF☀-➿️]")
END_CHARS = "。！？!?\n"
SOFT_BREAK = "、，,"
SOFT_LIMIT = 45  # 句点が来なくてもこの長さを超えたら読点で区切る（最初の音を早く出すため）


class SentenceSplitter:
    def __init__(self, gestures: list[str]):
        self.gestures = set(gestures)
        self.buf = ""
        self.raw = ""  # ログ用：LLMの生出力

    def feed(self, chunk: str) -> Iterator[tuple[str, str]]:
        self.raw += chunk
        self.buf += chunk
        yield from self._drain(final=False)

    def flush(self) -> Iterator[tuple[str, str]]:
        yield from self._drain(final=True)

    def _drain(self, final: bool) -> Iterator[tuple[str, str]]:
        # <think> が閉じていなければ待つ
        self.buf = THINK_RE.sub("", self.buf)
        if "<think>" in self.buf and not final:
            return
        self.buf = self.buf.replace("<think>", "").replace("</think>", "")

        # 身振りタグを取り出す（閉じていない "[" があれば待つ）
        for m in TAG_RE.finditer(self.buf):
            name = m.group(1)
            if name in self.gestures:
                yield ("gesture", name)
        self.buf = TAG_RE.sub("", self.buf)
        open_br = self.buf.rfind("[")
        if open_br != -1 and "]" not in self.buf[open_br:] and not final and len(self.buf) - open_br < 32:
            head, tail = self.buf[:open_br], self.buf[open_br:]
        else:
            head, tail = self.buf, ""

        while True:
            idx = next((i for i, c in enumerate(head) if c in END_CHARS), -1)
            if idx == -1 and len(head) > SOFT_LIMIT:
                idx = next((i for i, c in enumerate(head) if c in SOFT_BREAK and i > 8), -1)
            if idx == -1:
                break
            # 連続する終端記号（「！？」「。。」など）はまとめる
            end = idx + 1
            while end < len(head) and head[end] in END_CHARS:
                end += 1
            sent = clean(head[:end])
            head = head[end:]
            if sent:
                yield ("sentence", sent)

        if final:
            sent = clean(head + tail)
            self.buf = ""
            if sent:
                yield ("sentence", sent)
        else:
            self.buf = head + tail


END_TAG_RE = re.compile(r"\[\s*end\s*\]", re.I)  # 会話を締めくくる合図（director.py）


def visible_part(raw: str) -> str:
    """生出力のうち <think>…</think> の外にある部分（閉じていない <think> から先は、まだ推論中とみなして除く）。
    本文が始まった時刻をログに残すために使う。"""
    text = THINK_RE.sub("", raw)
    i = text.find("<think>")
    if i != -1:
        text = text[:i]
    return text.replace("</think>", "")


DANGLING_RE = re.compile(r"\[[^\]]{0,30}$")  # 閉じていない「[…」（タグを書きかけて止まったもの）


def clean(text: str) -> str:
    text = END_TAG_RE.sub("", text)
    text = DANGLING_RE.sub("", text)
    text = MD_RE.sub("", text)
    text = EMOJI_RE.sub("", text)
    return text.strip()


# ---------------------------------------------------------------- 禁止語のフィルター（読み上げる前に照らし合わせる）

def _fold(text: str) -> str:
    """照合用に、全角と半角・大文字と小文字・カタカナとひらがなの違いと、空白を無視した形にする"""
    t = unicodedata.normalize("NFKC", text).lower()
    t = "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヶ" else c for c in t)
    return re.sub(r"\s+", "", t)


def find_banned(text: str, words: list[str]) -> str | None:
    """文に禁止語が入っていれば、その語を返す（無ければ None）"""
    folded = _fold(text)
    for w in words:
        fw = _fold(w)
        if fw and fw in folded:
            return w
    return None
