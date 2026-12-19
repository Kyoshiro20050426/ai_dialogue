"""同じ Tailscale のネットワーク（tailnet）にいるタブレットなどから、コンソールを開けるようにする。

- サーバーは、このMacの中（ループバック）に加えて、このMacの Tailscale のアドレスでも待ち受ける。
  LAN（Wi-Fi など）のアドレスでは待ち受けない。Tailscale があとからつながっても、見つけしだい待ち受けを足す。
- さらに、接続してきた相手のアドレスを見て、このMacの中と Tailscale のアドレス以外は断る
  （macOS は、別の口あてのパケットも受け取ることがあるので、待ち受けるアドレスを絞るだけでは足りない）。
- ほかの機器から開けるのは、コンソールとアバター用コンソールだけ。対話画面（/ と /ws）はこのMacだけ
  （タブレットで対話画面を開くと、音・マイク・カメラの担当がタブレットへ移ってしまうため）。
- Tailscale のアドレスは機器ごとに決まるので、コードには書かない（起動時に、このMacの口から探す）。
"""

from __future__ import annotations

import asyncio
import contextlib
import ipaddress
import socket
import time

import psutil
import uvicorn

# Tailscale が機器に割り当てるアドレスの範囲（Tailscale の決まり）
TAILSCALE_NETS = (ipaddress.ip_network("100.64.0.0/10"), ipaddress.ip_network("fd7a:115c:a1e0::/48"))
# Tailscale の口の名前（macOS は utun…、Linux は tailscale0、Windows は Tailscale）。
# 携帯回線などで、Wi-Fi の口に同じ範囲のアドレスが付くことがあるので、口の名前でも確かめる
TAILSCALE_IFACES = ("utun", "tailscale", "Tailscale")

RETRY_SEC = 300  # 待ち受けに失敗したアドレスを、もう一度試すまでの秒数

# ほかの機器（Tailscale）から開いてよいところ
REMOTE_PATHS = ("/console", "/avatar-console", "/ws/console", "/ws/avatar", "/static/", "/api/", "/motions/", "/bgm/")


def is_tailscale(addr: str) -> bool:
    try:
        ip = ipaddress.ip_address(addr.split("%")[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return any(ip in net for net in TAILSCALE_NETS)


def is_local(addr: str) -> bool:
    try:
        ip = ipaddress.ip_address(addr.split("%")[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_loopback


def tailscale_ips() -> list[str]:
    """このMacの Tailscale の IPv4 アドレス（Tailscale がつながっていなければ空）"""
    out = []
    for name, addrs in psutil.net_if_addrs().items():
        if not name.startswith(TAILSCALE_IFACES):
            continue
        for a in addrs:
            if a.family == socket.AF_INET and is_tailscale(a.address):
                out.append(a.address)
    return sorted(set(out))


def remote_path_ok(path: str) -> bool:
    return any(path == p.rstrip("/") or path.startswith(p) for p in REMOTE_PATHS)


class AccessGuard:
    """このMacの中と Tailscale からの接続だけを通す（HTTP と WebSocket の両方）。
    ほかの機器からは、コンソールまわりだけを通す"""

    def __init__(self, app, allow_tailscale: bool = True):
        self.app = app
        self.allow_tailscale = allow_tailscale

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            return await self.app(scope, receive, send)
        host = (scope.get("client") or ("",))[0] or ""
        if is_local(host):
            return await self.app(scope, receive, send)
        if self.allow_tailscale and is_tailscale(host):
            if remote_path_ok(scope.get("path", "")):
                return await self.app(scope, receive, send)
            msg = "この画面は、サーバーのMacでだけ開けます（ほかの機器からは /console と /avatar-console）。"
        else:
            msg = "このMacの中と、同じ Tailscale のネットワークからだけ開けます。"
        if scope["type"] == "websocket":
            await receive()  # websocket.connect
            await send({"type": "websocket.close", "code": 1008})
            return
        body = msg.encode()
        await send({"type": "http.response.start", "status": 403,
                    "headers": [(b"content-type", b"text/plain; charset=utf-8"), (b"content-length", str(len(body)).encode())]})
        await send({"type": "http.response.body", "body": body})


class _ExtraServer(uvicorn.Server):
    """足して待ち受けるためのサーバー。Ctrl+C などの合図は、もとのサーバーに任せる"""

    @contextlib.contextmanager
    def capture_signals(self):
        yield


class TailscaleListener:
    """Tailscale のアドレスでも待ち受ける。あとからつながったときのために、ときどき見直す"""

    def __init__(self, app, port: int, say):
        self.app, self.port, self.say = app, port, say
        self.servers: dict[str, _ExtraServer] = {}
        self.tasks: list[asyncio.Task] = []
        self.failed: dict[str, float] = {}  # 待ち受けに失敗したアドレスと時刻（ログは1回だけ。5分たったら、もう一度試す）

    async def run(self, every: float = 20.0) -> None:
        while True:
            for ip in tailscale_ips():
                if ip not in self.servers and time.time() - self.failed.get(ip, -1e9) > RETRY_SEC:
                    await self.add(ip)
            await asyncio.sleep(every)

    async def add(self, ip: str) -> None:
        cfg = uvicorn.Config(self.app, host=ip, port=self.port, lifespan="off", log_level="warning")
        srv = _ExtraServer(cfg)
        self.servers[ip] = srv
        task = asyncio.create_task(_serve_quietly(srv))
        self.tasks.append(task)
        await asyncio.sleep(0.5)
        if task.done():  # 待ち受けに失敗した（そのポートを、ほかが使っている・口がまだ準備中など）
            del self.servers[ip]
            first = ip not in self.failed
            self.failed[ip] = time.time()
            if first:
                await self.say("error", f"Tailscale のアドレス {ip} で待ち受けられませんでした（{self.port}番をほかが使っていないか確かめてください。"
                                        "このMacの中からは、今までどおり使えます）")
            return
        self.failed.pop(ip, None)
        name = await _magic_dns_name(ip)
        where = f"http://{name}:{self.port}/console" + (f"（または http://{ip}:{self.port}/console）" if name != ip else "")
        await self.say("system", f"同じ Tailscale のネットワークの機器（タブレットなど）から、コンソールを開けます：{where}")

    async def stop(self) -> None:
        for srv in self.servers.values():
            srv.should_exit = True
        if self.tasks:
            await asyncio.wait(self.tasks, timeout=3)


async def _serve_quietly(srv: uvicorn.Server) -> None:
    """待ち受けに失敗すると、uvicorn は sys.exit() する。それでサーバー全体が止まらないように受け止める"""
    try:
        await srv.serve()
    except (SystemExit, OSError):
        pass


async def _magic_dns_name(ip: str) -> str:
    """Tailscale の MagicDNS の名前（…ts.net）。分からなければ IP のまま"""
    loop = asyncio.get_running_loop()
    try:
        name = (await asyncio.wait_for(loop.run_in_executor(None, socket.gethostbyaddr, ip), 2))[0]
    except Exception:
        return ip
    return name.rstrip(".") if name.rstrip(".").endswith(".ts.net") else ip
