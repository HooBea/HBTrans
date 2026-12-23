"""CLI launcher for `python -m server`."""

from __future__ import annotations

import argparse
import ipaddress
import os
import socket
import sys

import uvicorn

from . import SERVICE_NAME, SERVICE_VERSION
from .app import detect_gpu
from .storage import ServerSettings

LOOPBACK_V4 = "127.0.0.1"
LOOPBACK_V6 = "::1"


def _parse_ip(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    try:
        return ipaddress.ip_address(host.strip())
    except ValueError:
        return None


def resolve_listen_hosts(host: str) -> list[str]:
    """Return all local addresses the server should listen on.

    Binding to a single LAN address makes loopback connections (127.0.0.1)
    fail with "connection refused", which breaks local desktop clients and the
    Zotero plugin that default to 127.0.0.1. When a concrete non-loopback IP is
    requested we additionally listen on the matching loopback address so local
    clients keep working while remote/LAN clients can still use the LAN IP.
    """
    cleaned = (host or "").strip() or LOOPBACK_V4
    ip = _parse_ip(cleaned)
    if ip is None:
        return [cleaned]
    if ip.is_loopback or ip.is_unspecified:
        return [cleaned]
    extra = LOOPBACK_V6 if ip.version == 6 else LOOPBACK_V4
    return [cleaned, extra]


def _bind_listener(host: str, port: int) -> socket.socket:
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    sock = socket.socket(family=family, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind((host, port))
    sock.set_inheritable(True)
    return sock


def _create_listen_sockets(hosts: list[str], port: int) -> list[socket.socket]:
    sockets: list[socket.socket] = []
    for idx, host in enumerate(hosts):
        try:
            sockets.append(_bind_listener(host, port))
        except OSError as exc:
            for sock in sockets:
                sock.close()
            if idx == 0:
                raise
            # The primary address is still usable even if the extra loopback
            # listener cannot be created (e.g. another process owns it).
            print(
                f"  Warning    : could not also listen on {host}:{port} ({exc})",
                flush=True,
            )
    return sockets


def main(argv: list[str] | None = None) -> int:
    settings = ServerSettings.from_env()

    parser = argparse.ArgumentParser(description=f"{SERVICE_NAME} {SERVICE_VERSION} API Server")
    parser.add_argument("--host", default=settings.host, help=f"Bind host (default: {settings.host})")
    parser.add_argument("--port", type=int, default=settings.port, help=f"Bind port (default: {settings.port})")
    parser.add_argument("--reload", action="store_true", help="Enable auto-reload for development")
    args = parser.parse_args(argv)

    os.environ["HBTRANS_HOST"] = args.host
    os.environ["HBTRANS_PORT"] = str(args.port)

    gpu_ok, gpu_name = detect_gpu()
    gpu_desc = gpu_name if gpu_ok else "CPU only"
    auth_desc = "enabled (Bearer token)" if settings.api_token else "disabled (local mode)"

    listen_hosts = resolve_listen_hosts(args.host)
    listen_urls = ", ".join(f"http://{h}:{args.port}" for h in listen_hosts)

    print(f"=== {SERVICE_NAME} Backend v{SERVICE_VERSION} ===", flush=True)
    print(f"  Listen URL : {listen_urls}", flush=True)
    print(f"  Health API : {listen_urls.split(',')[0]}/api/v1/health", flush=True)
    print(f"  Auth       : {auth_desc}", flush=True)
    print(f"  GPU        : {gpu_desc}", flush=True)
    print(f"  Data Dir   : {settings.data_dir}", flush=True)
    print(f"  Concurrency: {settings.max_concurrent_jobs} GPU job(s) at a time", flush=True)

    if args.reload:
        # The reloader spawns a child process that cannot share pre-bound
        # sockets; fall back to a single wildcard bind when multiple hosts are
        # requested so both loopback and LAN clients can connect.
        reload_host = "0.0.0.0" if len(listen_hosts) > 1 and ":" not in args.host else args.host
        uvicorn.run(
            "server.app:app",
            host=reload_host,
            port=args.port,
            reload=True,
            log_level="info",
        )
        return 0

    try:
        sockets = _create_listen_sockets(listen_hosts, args.port)
    except OSError as exc:
        print(f"  Error      : failed to bind {args.host}:{args.port} ({exc})", file=sys.stderr, flush=True)
        return 1

    config = uvicorn.Config(
        "server.app:app",
        host=listen_hosts[0],
        port=args.port,
        log_level="info",
    )
    server = uvicorn.Server(config)
    server.run(sockets=sockets)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
