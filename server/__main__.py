"""CLI launcher for `python -m server`."""

from __future__ import annotations

import argparse
import os

import uvicorn

from . import SERVICE_NAME, SERVICE_VERSION
from .app import detect_gpu
from .storage import ServerSettings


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

    print(f"=== {SERVICE_NAME} Backend v{SERVICE_VERSION} ===", flush=True)
    print(f"  Listen URL : http://{args.host}:{args.port}", flush=True)
    print(f"  Health API : http://{args.host}:{args.port}/api/v1/health", flush=True)
    print(f"  Auth       : {auth_desc}", flush=True)
    print(f"  GPU        : {gpu_desc}", flush=True)
    print(f"  Data Dir   : {settings.data_dir}", flush=True)
    print(f"  Concurrency: {settings.max_concurrent_jobs} GPU job(s) at a time", flush=True)

    uvicorn.run(
        "server.app:app",
        host=args.host,
        port=args.port,
        reload=args.reload,
        log_level="info",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
