"""LLMの共通インターフェースと実装（ローカルのtransformers / Gemini API）。

どの実装も stream(messages, settings, stop) で「文字列の断片」を順に返す。
messages は [{"role": "system"|"user"|"assistant", "content": str}, ...]。
Gemma 4 の音声直接入力などを足すときは、このインターフェースに合わせたクラスを追加する。
"""

from __future__ import annotations

import gc
import json
import threading
from typing import Iterator, Protocol

import httpx

from .config import Settings, secret


class LLMConnectionError(RuntimeError):
    """接続先（サーバー・API）に届かない、応答しない、認証で断られた、など「つながらない」失敗。
    対話画面では「頭が痛いから少し休ませて」系の言葉で返す。それ以外の失敗は「ちょっと分からないな」系。"""


class LLM(Protocol):
    spec: str

    def stream(self, messages: list[dict], s: Settings, stop: threading.Event) -> Iterator[str]: ...

    def unload(self) -> None: ...


# ---------------------------------------------------------------- ローカル（transformers）

class LocalHFLLM:
    def __init__(self, model_id: str):
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer

        self.spec = f"local:{model_id}"
        self.model_id = model_id
        from . import device

        self.device = device.pick()  # NVIDIA（CUDA）→ Apple Silicon（MPS）→ CPU
        dt = device.dtype(self.device, "llm")
        print(f"[llm] 読み込み中: {model_id} ({self.device}, {str(dt).removeprefix('torch.')})")
        self.tok = AutoTokenizer.from_pretrained(model_id)
        self.model = AutoModelForCausalLM.from_pretrained(model_id, dtype=dt).to(self.device)
        self.model.eval()
        self._lock = threading.Lock()
        print("[llm] 準備完了")

    def stream(self, messages: list[dict], s: Settings, stop: threading.Event) -> Iterator[str]:
        from transformers import StoppingCriteria, StoppingCriteriaList, TextIteratorStreamer

        class _Stop(StoppingCriteria):
            def __call__(self, input_ids, scores, **kw):
                return stop.is_set()

        inputs = self.tok.apply_chat_template(
            messages,
            add_generation_prompt=True,
            enable_thinking=False,  # 推論（think）はオフ
            return_dict=True,
            return_tensors="pt",
        ).to(self.device)
        streamer = TextIteratorStreamer(self.tok, skip_prompt=True, skip_special_tokens=True)
        kwargs = dict(
            **inputs,
            streamer=streamer,
            max_new_tokens=s.max_new_tokens,
            do_sample=s.temperature > 0,
            temperature=max(s.temperature, 1e-5),
            top_p=s.top_p,
            top_k=s.top_k,
            stopping_criteria=StoppingCriteriaList([_Stop()]),
        )
        with self._lock:
            err: list[BaseException] = []

            def run():
                try:
                    self.model.generate(**kwargs)
                except BaseException as e:  # 生成スレッドの例外を呼び出し側に伝える
                    err.append(e)
                    streamer.end()

            t = threading.Thread(target=run, daemon=True)
            t.start()
            for chunk in streamer:
                if chunk:
                    yield chunk
            t.join()
            if err:
                raise err[0]

    def unload(self) -> None:
        from . import device

        del self.model
        gc.collect()
        device.empty_cache()


# ---------------------------------------------------------------- クラウド（Gemini API）

class GeminiLLM:
    def __init__(self, model: str):
        from google import genai

        key = secret("gemini_api_key")
        if not key:
            raise RuntimeError("Gemini の APIキーがありません（コンソールの「外部API」か .env で設定）")
        self.spec = f"gemini:{model}"
        self.model = model
        self.client = genai.Client(api_key=key)
        self._ok_thinking: int | None = None  # 受け付けられた thinking の指定（毎回エラーになるものを試さないため）
        print(f"[llm] Gemini を使用: {model}")

    def _thinking_options(self):
        """thinking をできるだけ切る設定を、効きそうな順に返す（モデルの世代で指定方法が違う）。"""
        from google.genai import types

        opts = [
            types.ThinkingConfig(thinking_level=types.ThinkingLevel.MINIMAL),
            types.ThinkingConfig(thinking_budget=0),
            None,
        ]
        if self.model.startswith("gemini-2"):
            opts = [opts[1], opts[2]]
        return opts

    def stream(self, messages: list[dict], s: Settings, stop: threading.Event) -> Iterator[str]:
        from google.genai import types

        system = "\n".join(m["content"] for m in messages if m["role"] == "system") or None
        contents = [
            types.Content(role="user" if m["role"] == "user" else "model",
                          parts=[types.Part(text=m["content"])])
            for m in messages if m["role"] != "system"
        ]
        last_err: Exception | None = None
        opts = list(enumerate(self._thinking_options()))
        if self._ok_thinking is not None:  # 前に通った指定から試す
            opts.sort(key=lambda x: x[0] != self._ok_thinking)
        for idx, thinking in opts:
            cfg = types.GenerateContentConfig(
                system_instruction=system,
                temperature=s.temperature,
                top_p=s.top_p,
                top_k=s.top_k,
                # thinking を完全には切れないモデルでは、考えた分も出力の上限から引かれる。
                # 上限が返事の分しかないと、考えるだけで使い切って返事が空になるので、考える分の余裕を足す
                # （返事の長さは、プロンプトの「1〜2文で」などで決める）
                max_output_tokens=s.max_new_tokens + 2048,
                thinking_config=thinking,
            )
            yielded = False
            try:
                for chunk in self.client.models.generate_content_stream(
                    model=self.model, contents=contents, config=cfg
                ):
                    if stop.is_set():
                        return
                    if chunk.text:
                        yielded = True
                        yield chunk.text
                self._ok_thinking = idx
                return
            except Exception as e:
                if yielded:  # 途中まで出ていたらやり直さない
                    raise
                last_err = e
        raise LLMConnectionError(f"Gemini 呼び出しに失敗: {last_err}")

    def unload(self) -> None:
        pass


def list_gemini_models() -> list[str]:
    """キーがあれば、実際に使える生成モデル名を取ってくる（コンソールの選択肢用）。"""
    from google import genai

    key = secret("gemini_api_key")
    if not key:
        return []
    client = genai.Client(api_key=key)
    names = []
    for m in client.models.list():
        actions = getattr(m, "supported_actions", None) or []
        if "generateContent" in actions and "gemini" in m.name:
            names.append(m.name.removeprefix("models/"))
    return sorted(names)


# ---------------------------------------------------------------- OpenAI互換API（OpenAI・LM Studio・vLLM・Ollamaの /v1 など）

def _bearer(key: str) -> dict:
    return {"Authorization": f"Bearer {key}"} if key else {}


NGROK_HINTS = {
    "3200": "トンネルがオフラインです（サーバー側の ngrok が止まっている）",
    "8012": "ngrok は動いているが、その先（Ollama や中継）に接続できません",
    "3004": "ngrok の先から正しい応答が返りません（中継かOllamaが応答を返していない）",
    "6024": "ngrok の確認ページに止められています",
}


def _http_error(r: httpx.Response) -> RuntimeError:
    """5xx・認証エラー・ngrokのエラーページは「つながらない」扱い（LLMConnectionError）。"""
    """HTTPエラーを、原因が分かる文にする（ngrokのエラーページならコードを読み取る）。"""
    import re

    text = r.read().decode(errors="replace") if not r.is_closed else r.text
    codes = sorted(set(re.findall(r"ERR_NGROK_(\d+)", text)))
    if codes:
        hint = NGROK_HINTS.get(codes[0], "ngrok のエラー")
        return LLMConnectionError(f"HTTP {r.status_code} ERR_NGROK_{codes[0]}：{hint}")
    if "html" in r.headers.get("content-type", ""):
        return LLMConnectionError(f"HTTP {r.status_code}：APIではなくWebページが返りました（URLが違うか、途中の経路の問題）")
    if r.status_code >= 500 or r.status_code in (401, 403, 407, 408, 429):
        return LLMConnectionError(f"HTTP {r.status_code}: {text[:300]}")
    return RuntimeError(f"HTTP {r.status_code}: {text[:300]}")


def _friendly(e: Exception) -> RuntimeError:
    if isinstance(e, httpx.ReadTimeout):
        return LLMConnectionError("返事がありません（時間切れ）。大きいモデルの読み込み中か、途中の経路でリクエストが止まっています")
    if isinstance(e, httpx.ConnectError):
        return LLMConnectionError(f"接続できません：{e}")
    if isinstance(e, httpx.RemoteProtocolError):
        return LLMConnectionError("相手が応答を返さずに接続を切りました（トンネルや中継の問題）")
    if isinstance(e, httpx.TransportError):
        return LLMConnectionError(f"通信の失敗：{e}")
    return RuntimeError(str(e))


# 最初の応答までは、大きいモデルの読み込みを見込んで長めに待つ。それ以外は短く
STREAM_TIMEOUT = httpx.Timeout(connect=10, read=90, write=20, pool=10)


class OpenAICompatLLM:
    """POST {base}/chat/completions を stream で読む。接続先とキーは呼ぶたびに設定から取る。"""

    def __init__(self, model: str):
        self.spec = f"openai:{model}"
        self.model = model
        print(f"[llm] OpenAI互換APIを使用: {model}")

    def stream(self, messages: list[dict], s: Settings, stop: threading.Event) -> Iterator[str]:
        url = s.openai_base_url.rstrip("/") + "/chat/completions"
        body = {
            "model": self.model,
            "messages": messages,
            "stream": True,
            "temperature": s.temperature,
            "top_p": s.top_p,
            "max_tokens": s.max_new_tokens,
        }
        headers = _bearer(secret("openai_api_key"))
        try:
            yield from self._stream(url, body, headers, stop)
        except httpx.HTTPError as e:
            raise _friendly(e) from e

    def _stream(self, url, body, headers, stop) -> Iterator[str]:
        with httpx.Client(timeout=STREAM_TIMEOUT) as c:
            with c.stream("POST", url, json=body, headers=headers) as r:
                if r.status_code >= 400:
                    raise _http_error(r)
                for line in r.iter_lines():
                    if stop.is_set():
                        return
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if data == "[DONE]":
                        return
                    try:
                        delta = json.loads(data)["choices"][0].get("delta", {})
                    except (ValueError, KeyError, IndexError):
                        continue
                    text = delta.get("content")
                    if text:
                        yield text

    def unload(self) -> None:
        pass


# ---------------------------------------------------------------- Ollama（独自API。think:false で推論を切る）

class OllamaLLM:
    def __init__(self, model: str):
        self.spec = f"ollama:{model}"
        self.model = model
        print(f"[llm] Ollama を使用: {model}")

    def stream(self, messages: list[dict], s: Settings, stop: threading.Event) -> Iterator[str]:
        url = s.ollama_base_url.rstrip("/") + "/api/chat"
        body = {
            "model": self.model,
            "messages": messages,
            "stream": True,
            "think": False,  # 推論（think）はオフ
            "options": {
                "temperature": s.temperature,
                "top_p": s.top_p,
                "top_k": s.top_k,
                "num_predict": s.max_new_tokens,
            },
        }
        headers = _bearer(secret("ollama_api_key"))
        try:
            yield from self._stream(url, body, headers, stop)
        except httpx.HTTPError as e:
            raise _friendly(e) from e

    def _stream(self, url, body, headers, stop) -> Iterator[str]:
        with httpx.Client(timeout=STREAM_TIMEOUT) as c:
            with c.stream("POST", url, json=body, headers=headers) as r:
                if r.status_code >= 400:
                    raise _http_error(r)
                for line in r.iter_lines():
                    if stop.is_set():
                        return
                    if not line.strip():
                        continue
                    try:
                        obj = json.loads(line)
                    except ValueError:
                        continue
                    if obj.get("error"):
                        raise RuntimeError(obj["error"])
                    text = (obj.get("message") or {}).get("content")
                    if text:
                        yield text
                    if obj.get("done"):
                        return

    def unload(self) -> None:
        pass


# ---------------------------------------------------------------- 接続テスト（モデル一覧）

def list_models(kind: str, s: Settings) -> list[str]:
    """コンソールの「接続テスト」用。失敗したら例外（内容をそのまま画面に出す）。"""
    if kind == "gemini":
        if not secret("gemini_api_key"):
            raise RuntimeError("APIキーが未設定です")
        return list_gemini_models()
    try:
        if kind == "openai":
            r = httpx.get(s.openai_base_url.rstrip("/") + "/models",
                          headers=_bearer(secret("openai_api_key")), timeout=10)
            if r.status_code >= 400:
                raise _http_error(r)
            return sorted(m["id"] for m in r.json().get("data", []))
        if kind == "ollama":
            base = s.ollama_base_url.rstrip("/")
            h = _bearer(secret("ollama_api_key"))
            r = httpx.get(base + "/api/tags", headers=h, timeout=10)
            if r.status_code >= 400:
                raise _http_error(r)
            names = sorted(m["name"] for m in r.json().get("models", []))
            # 一覧（GET）だけ通って生成（POST）が通らない経路があるので、生成しない軽いPOSTも試す
            if names:
                try:
                    r2 = httpx.post(base + "/api/show", headers=h, json={"model": names[0]}, timeout=15)
                except httpx.HTTPError as e:
                    raise RuntimeError(f"モデル一覧は取れましたが、POSTのリクエストが通りません：{_friendly(e)}") from e
                if r2.status_code >= 400:
                    raise RuntimeError(f"モデル一覧は取れましたが、POSTのリクエストが通りません：{_http_error(r2)}")
            return names
    except httpx.HTTPError as e:
        raise _friendly(e) from e
    raise ValueError(kind)


def make_llm(spec: str) -> LLM:
    kind, _, name = spec.partition(":")
    if kind == "local":
        return LocalHFLLM(name)
    if kind == "gemini":
        return GeminiLLM(name)
    if kind == "openai":
        return OpenAICompatLLM(name)
    if kind == "ollama":
        return OllamaLLM(name)
    raise ValueError(f"不明なLLM指定: {spec}（local: / gemini: / openai: / ollama: のどれか）")
