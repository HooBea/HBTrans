"""Comprehensive automated tests for the HBTrans FastAPI backend."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import pymupdf
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from pdf_translator.render_fixed import FIXED_CSS, _resolve_fixed_fonts
from server.__main__ import _create_listen_sockets, resolve_listen_hosts
from server.app import create_app
from server.models import TaskRecord
from server.storage import ServerSettings, TaskStore, now_iso

SAMPLE_PDF = ROOT / "test_sample" / "real-layout.pdf"


def _make_sample_pdf(dest: Path) -> Path:
    """Create a small valid 1-page academic-style PDF via PyMuPDF."""
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text(
        (72, 90),
        "Plasma Emission Spectroscopy Analysis",
        fontsize=16,
    )
    page.insert_text(
        (72, 135),
        "Laser-induced breakdown spectroscopy (LIBS) provides rapid elemental analysis.",
        fontsize=11,
    )
    page.insert_text(
        (72, 165),
        "Experimental results show improved accuracy across complex spectral mixtures.",
        fontsize=11,
    )
    doc.save(str(dest))
    doc.close()
    return dest


def _parse_sse_events(lines: list[str]) -> tuple[list[tuple[str, dict]], int]:
    """Parse SSE event lines into ([(event_name, json_data), ...], ping_count)."""
    events: list[tuple[str, dict]] = []
    pings = 0
    cur_event = "message"
    cur_data: list[str] = []

    for raw in lines:
        line = raw.rstrip("\r\n")
        if line.startswith(":"):
            if "ping" in line:
                pings += 1
            continue
        if line == "":
            if cur_data:
                payload = json.loads("\n".join(cur_data))
                events.append((cur_event, payload))
            cur_event = "message"
            cur_data = []
            continue
        if line.startswith("event:"):
            cur_event = line.split(":", 1)[1].strip()
        elif line.startswith("data:"):
            cur_data.append(line.split(":", 1)[1].lstrip())

    if cur_data:
        events.append((cur_event, json.loads("\n".join(cur_data))))
    return events, pings


class HBTransServerAPITests(unittest.TestCase):
    def setUp(self) -> None:
        self._td = tempfile.TemporaryDirectory(prefix="hbtrans_test_")
        self.tmp = Path(self._td.name)
        self.empty_env = self.tmp / ".env.test"
        self.empty_env.write_text("", encoding="utf-8")

    def tearDown(self) -> None:
        self._td.cleanup()

    def _make_settings(self, **overrides) -> ServerSettings:
        data_dir = overrides.pop("data_dir", self.tmp / "data")
        defaults = dict(
            host="127.0.0.1",
            port=18765,
            api_token="",
            cors_origins=["*"],
            data_dir=data_dir,
            allow_local_path=True,
            max_upload_mb=50,
            max_concurrent_jobs=1,
            job_ttl_hours=0.0,
            cache_path=data_dir / "translation_cache.sqlite3",
            env_path=self.empty_env,
            sse_ping_seconds=1.0,
        )
        defaults.update(overrides)
        return ServerSettings(**defaults)

    def test_health_public_and_schema(self) -> None:
        app = create_app(self._make_settings(api_token="secret-tok-123"))
        with TestClient(app) as client:
            resp = client.get("/api/v1/health")
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            for key in (
                "status",
                "service",
                "version",
                "auth_required",
                "gpu_available",
                "gpu_name",
                "default_model",
                "default_target_lang",
                "queue_pending",
                "queue_running",
                "allow_local_path",
            ):
                self.assertIn(key, body)
            self.assertEqual(body["status"], "ok")
            self.assertEqual(body["service"], "HBTrans")
            self.assertEqual(body["version"], "1.0.1")
            self.assertTrue(body["auth_required"])
            self.assertIsInstance(body["gpu_available"], bool)
            self.assertEqual(body["queue_pending"], 0)
            self.assertEqual(body["queue_running"], 0)

    def test_auth_enabled_and_disabled(self) -> None:
        # 1. Auth disabled -> config & tasks accessible without token
        app_open = create_app(self._make_settings(api_token="", data_dir=self.tmp / "open_data"))
        with TestClient(app_open) as client:
            self.assertEqual(client.get("/api/v1/config").status_code, 200)
            self.assertEqual(client.get("/api/v1/glossary").status_code, 200)
            self.assertEqual(client.get("/api/v1/tasks").status_code, 200)

        # 2. Auth enabled -> missing/wrong token returns 401; Bearer and ?token= succeed
        secret = "hbtrans-super-secret-token"
        app_sec = create_app(self._make_settings(api_token=secret, data_dir=self.tmp / "sec_data"))
        with TestClient(app_sec) as client:
            # /health stays public
            self.assertEqual(client.get("/api/v1/health").status_code, 200)

            for path in ("/api/v1/config", "/api/v1/glossary", "/api/v1/tasks"):
                r_missing = client.get(path)
                self.assertEqual(r_missing.status_code, 401)
                self.assertEqual(r_missing.json(), {"detail": "Unauthorized"})

                r_wrong = client.get(path, headers={"Authorization": "Bearer wrong"})
                self.assertEqual(r_wrong.status_code, 401)

                r_bearer = client.get(path, headers={"Authorization": f"Bearer {secret}"})
                self.assertEqual(r_bearer.status_code, 200)

                r_query = client.get(path, params={"token": secret})
                self.assertEqual(r_query.status_code, 200)

    def test_config_get_put_and_no_raw_key_leak(self) -> None:
        raw_secret = "sk-hbtrans-secret-key-987654321"
        data_dir = self.tmp / "cfg_data"
        app = create_app(self._make_settings(data_dir=data_dir))
        with TestClient(app) as client:
            r0 = client.get("/api/v1/config")
            self.assertEqual(r0.status_code, 200)
            self.assertNotIn("api_key", r0.json())

            r_put = client.put(
                "/api/v1/config",
                json={
                    "base_url": "https://api.example.com",
                    "model": "gpt-4o-mini",
                    "api_key": raw_secret,
                    "target_lang": "日本語",
                    "concurrency": 6,
                    "temperature": 0.35,
                    "timeout": 120.0,
                    "auto_glossary": False,
                    "skip_references": False,
                    "fixed_translate_tables": True,
                    "mineru_tier": "basic",
                    "mineru_ocr_mode": "ocr",
                },
            )
            self.assertEqual(r_put.status_code, 200)
            body = r_put.json()
            self.assertEqual(body["base_url"], "https://api.example.com/v1")
            self.assertEqual(body["model"], "gpt-4o-mini")
            self.assertEqual(body["target_lang"], "日本語")
            self.assertEqual(body["concurrency"], 6)
            self.assertEqual(body["mineru_tier"], "basic")
            self.assertEqual(body["mineru_ocr_mode"], "ocr")
            self.assertTrue(body["api_key_configured"])
            self.assertEqual(body["api_key_preview"], "sk-h***321")
            self.assertNotIn("api_key", body)
            self.assertNotIn(raw_secret, r_put.text)

            # Blank api_key update must NOT clear the saved key
            r_put2 = client.put("/api/v1/config", json={"api_key": "", "concurrency": 3})
            self.assertEqual(r_put2.status_code, 200)
            body2 = r_put2.json()
            self.assertEqual(body2["concurrency"], 3)
            self.assertTrue(body2["api_key_configured"])
            self.assertEqual(body2["api_key_preview"], "sk-h***321")
            self.assertNotIn(raw_secret, r_put2.text)

            # Persisted to server_config.json
            self.assertTrue((data_dir / "server_config.json").exists())

        # Reload app on same data_dir and verify persistence
        app2 = create_app(self._make_settings(data_dir=data_dir))
        with TestClient(app2) as client2:
            r_get = client2.get("/api/v1/config")
            self.assertEqual(r_get.status_code, 200)
            self.assertEqual(r_get.json()["model"], "gpt-4o-mini")
            self.assertEqual(r_get.json()["api_key_preview"], "sk-h***321")
            self.assertNotIn(raw_secret, r_get.text)

    def test_glossary_get_put_persistence(self) -> None:
        data_dir = self.tmp / "gloss_data"
        app = create_app(self._make_settings(data_dir=data_dir))
        with TestClient(app) as client:
            r0 = client.get("/api/v1/glossary")
            self.assertEqual(r0.status_code, 200)
            self.assertEqual(r0.json(), {"glossary": {}})

            r_put = client.put(
                "/api/v1/glossary",
                json={"glossary": {"LIBS": "激光诱导击穿光谱", "  plasma  ": "  等离子体  ", "": "ignore"}},
            )
            self.assertEqual(r_put.status_code, 200)
            self.assertEqual(
                r_put.json(),
                {"glossary": {"LIBS": "激光诱导击穿光谱", "plasma": "等离子体"}},
            )
            self.assertTrue((data_dir / "global_glossary.json").exists())

            r_get = client.get("/api/v1/glossary")
            self.assertEqual(r_get.status_code, 200)
            self.assertEqual(r_get.json()["glossary"]["LIBS"], "激光诱导击穿光谱")

    def test_upload_validation_and_local_path_policy(self) -> None:
        pdf_file = _make_sample_pdf(self.tmp / "tiny.pdf")

        # local_path disabled -> 403
        app_remote = create_app(
            self._make_settings(
                data_dir=self.tmp / "remote_data",
                allow_local_path=False,
                max_upload_mb=1,
            )
        )
        with TestClient(app_remote) as client:
            r_forbid = client.post(
                "/api/v1/tasks",
                data={"local_path": str(pdf_file), "mock": "true"},
            )
            self.assertEqual(r_forbid.status_code, 403)

            # Oversized upload -> 413
            oversized = b"%PDF-1.4\n" + (b"0" * (1024 * 1024 + 64))
            r_big = client.post(
                "/api/v1/tasks",
                files={"file": ("big.pdf", oversized, "application/pdf")},
                data={"mock": "true"},
            )
            self.assertEqual(r_big.status_code, 413)

            # Invalid non-PDF upload -> 400
            r_bad = client.post(
                "/api/v1/tasks",
                files={"file": ("not_pdf.pdf", b"hello plain text", "application/pdf")},
            )
            self.assertEqual(r_bad.status_code, 400)

    def test_sqlite_restart_recovery_and_ttl_cleanup(self) -> None:
        data_dir = self.tmp / "restart_data"
        store = TaskStore(data_dir)
        store.init()

        old_running = TaskRecord(
            task_id="20261209_100000_aaaaaa",
            filename="interrupted.pdf",
            status="translating",
            progress=55,
            stage_message="正在翻译...",
            created_at=now_iso(),
            started_at=now_iso(),
        )
        old_completed = TaskRecord(
            task_id="20261209_090000_bbbbbb",
            filename="done.pdf",
            status="completed",
            progress=100,
            stage_message="全部完成",
            created_at=now_iso(),
            started_at=now_iso(),
            finished_at=now_iso(),
        )
        store.create_task(old_running, {}, created_ts=time.time() - 3600)
        store.update_task(old_running, started_ts=time.time() - 3500)
        store.create_task(old_completed, {}, created_ts=time.time() - 7200)
        store.update_task(old_completed, started_ts=time.time() - 7200, finished_ts=time.time() - 7100)
        (store.task_dir(old_completed.task_id) / "output").mkdir(parents=True, exist_ok=True)

        # Boot server -> running task marked failed, completed task preserved
        app = create_app(self._make_settings(data_dir=data_dir))
        with TestClient(app) as client:
            r_int = client.get(f"/api/v1/tasks/{old_running.task_id}")
            self.assertEqual(r_int.status_code, 200)
            self.assertEqual(r_int.json()["status"], "failed")
            self.assertIsNotNone(r_int.json()["error"])
            self.assertIsNotNone(r_int.json()["finished_at"])

            r_done = client.get(f"/api/v1/tasks/{old_completed.task_id}")
            self.assertEqual(r_done.status_code, 200)
            self.assertEqual(r_done.json()["status"], "completed")

            # Verify TTL cleanup removes expired terminal tasks + disk folder
            removed = app.state.queue_manager.cleanup_expired_tasks(ttl_hours=1.0)
            self.assertEqual(removed, 1)
            self.assertFalse(store.task_dir(old_completed.task_id).exists())
            self.assertEqual(client.get(f"/api/v1/tasks/{old_completed.task_id}").status_code, 404)

    def test_e2e_mock_pipeline_sse_artifacts_and_delete(self) -> None:
        """Full end-to-end test: real PDF upload -> MinerU -> mock LLM -> fixed/reflow/md -> SSE -> download -> delete."""
        pdf_src = SAMPLE_PDF if SAMPLE_PDF.exists() else _make_sample_pdf(self.tmp / "e2e.pdf")
        data_dir = self.tmp / "e2e_data"
        token = "e2e-token-xyz"
        app = create_app(self._make_settings(data_dir=data_dir, api_token=token))
        headers = {"Authorization": f"Bearer {token}"}

        with TestClient(app) as client:
            # Set global glossary to verify merge with per-task glossary
            r_g = client.put(
                "/api/v1/glossary",
                headers=headers,
                json={"glossary": {"LIBS": "激光诱导击穿光谱", "plasma": "全球术语等离子体"}},
            )
            self.assertEqual(r_g.status_code, 200)

            with pdf_src.open("rb") as fh:
                r_create = client.post(
                    "/api/v1/tasks",
                    headers=headers,
                    files={"file": (pdf_src.name, fh, "application/pdf")},
                    data={
                        "modes": json.dumps(["fixed", "reflow_bilingual", "markdown"]),
                        "pages": "1",
                        "target_lang": "简体中文",
                        "skip_references": "true",
                        "auto_glossary": "false",
                        "glossary_json": json.dumps({"plasma": "任务覆盖等离子体", "spectrum": "光谱"}),
                        "api_key": "ephemeral-task-secret-0000",
                        "mock": "true",
                        "source_client": "zotero",
                        "source_meta": json.dumps({"itemKey": "ABCD1234", "title": "Test Paper"}),
                    },
                )
            self.assertEqual(r_create.status_code, 202, r_create.text)
            created = r_create.json()
            task_id = created["task_id"]
            self.assertEqual(created["status"], "queued")
            self.assertEqual(created["source_client"], "zotero")
            self.assertEqual(created["source_meta"]["itemKey"], "ABCD1234")
            self.assertIn("source_pdf", created["artifacts"])
            self.assertNotIn("ephemeral-task-secret-0000", r_create.text)

            # Consume SSE stream using ?token= query auth until terminal status closes stream
            sse_lines: list[str] = []
            with client.stream(
                "GET",
                f"/api/v1/tasks/{task_id}/events",
                params={"token": token},
            ) as stream_resp:
                self.assertEqual(stream_resp.status_code, 200)
                self.assertIn("text/event-stream", stream_resp.headers["content-type"])
                for line in stream_resp.iter_lines():
                    sse_lines.append(line)

            events, _pings = _parse_sse_events(sse_lines)
            self.assertGreaterEqual(len(events), 2)
            self.assertTrue(all(ev_name == "update" for ev_name, _ in events))
            final_rec = events[-1][1]
            self.assertEqual(final_rec["status"], "completed", final_rec)
            self.assertEqual(final_rec["progress"], 100)
            self.assertIsNotNone(final_rec["stats"])
            self.assertGreater(final_rec["elapsed_sec"], 0.0)

            # Verify merged glossary (task overrides global)
            self.assertEqual(final_rec["glossary"]["LIBS"], "激光诱导击穿光谱")
            self.assertEqual(final_rec["glossary"]["plasma"], "任务覆盖等离子体")
            self.assertEqual(final_rec["glossary"]["spectrum"], "光谱")

            # Verify status transitions included parsing/translating/rendering/completed
            seen_statuses = {ev[1]["status"] for ev in events}
            self.assertIn("completed", seen_statuses)
            self.assertTrue(bool(seen_statuses & {"parsing", "glossary", "translating", "rendering"}))

            # Verify GET /api/v1/tasks and GET /api/v1/tasks/{task_id}
            r_list = client.get("/api/v1/tasks", headers=headers)
            self.assertEqual(r_list.status_code, 200)
            self.assertEqual(r_list.json()["total"], 1)
            self.assertEqual(r_list.json()["tasks"][0]["task_id"], task_id)

            r_get = client.get(f"/api/v1/tasks/{task_id}", headers=headers)
            self.assertEqual(r_get.status_code, 200)
            rec = r_get.json()
            self.assertNotIn("ephemeral-task-secret-0000", r_get.text)

            # Verify required artifacts exist and stream cleanly
            for key in (
                "source_pdf",
                "fixed_translated_pdf",
                "reflow_bilingual_pdf",
                "markdown_translated",
            ):
                self.assertIn(key, rec["artifacts"], f"Missing artifact {key}: {rec['artifacts'].keys()}")

            # Inline PDF preview (no download=1)
            r_src = client.get(f"/api/v1/tasks/{task_id}/artifacts/source_pdf", params={"token": token})
            self.assertEqual(r_src.status_code, 200)
            self.assertIn("application/pdf", r_src.headers["content-type"])
            self.assertTrue(r_src.headers["content-disposition"].startswith("inline;"))
            self.assertTrue(r_src.content.startswith(b"%PDF-"))

            # Attachment download (?download=1)
            for pdf_key in ("fixed_translated_pdf", "reflow_bilingual_pdf"):
                r_pdf = client.get(
                    f"/api/v1/tasks/{task_id}/artifacts/{pdf_key}",
                    headers=headers,
                    params={"download": "1"},
                )
                self.assertEqual(r_pdf.status_code, 200)
                self.assertIn("application/pdf", r_pdf.headers["content-type"])
                self.assertTrue(r_pdf.headers["content-disposition"].startswith("attachment;"))
                self.assertTrue(r_pdf.content.startswith(b"%PDF-"))
                self.assertGreater(len(r_pdf.content), 1000)

            r_md = client.get(
                f"/api/v1/tasks/{task_id}/artifacts/markdown_translated",
                headers=headers,
            )
            self.assertEqual(r_md.status_code, 200)
            self.assertIn("text/markdown", r_md.headers["content-type"])
            self.assertIn("[模拟译文]", r_md.text)

            # Delete task and confirm SQLite + disk cleanup
            task_folder = app.state.task_store.task_dir(task_id)
            self.assertTrue(task_folder.exists())
            r_del = client.delete(f"/api/v1/tasks/{task_id}", headers=headers)
            self.assertEqual(r_del.status_code, 200)
            self.assertEqual(r_del.json(), {"deleted": True, "task_id": task_id})
            self.assertFalse(task_folder.exists())
            self.assertEqual(client.get(f"/api/v1/tasks/{task_id}", headers=headers).status_code, 404)

    def test_cancel_queued_and_running_task_with_sse_ping(self) -> None:
        """Verify cancel endpoint on both queued & active tasks and SSE : ping heartbeat."""
        pdf_file = _make_sample_pdf(self.tmp / "cancel_test.pdf")
        data_dir = self.tmp / "cancel_data"
        started_gate = threading.Event()
        release_gate = threading.Event()

        def _slow_pipeline(pdf_path, output_dir, config, **kwargs):
            stage_cb = kwargs.get("stage_cb")
            cancel_check = kwargs.get("cancel_check")
            if stage_cb:
                stage_cb("parsing", 15, "模拟慢速解析中...")
            started_gate.set()
            # Wait up to 5s for cancellation or release
            deadline = time.time() + 5.0
            while time.time() < deadline:
                if cancel_check and cancel_check():
                    from pdf_translator.config import PipelineCancelledError

                    raise PipelineCancelledError("cancelled in test")
                if release_gate.is_set():
                    break
                time.sleep(0.05)
            raise RuntimeError("expected cancel")

        app = create_app(
            self._make_settings(
                data_dir=data_dir,
                max_concurrent_jobs=1,
                sse_ping_seconds=1.0,
            )
        )
        with mock.patch("server.queue.run_translation_pipeline", side_effect=_slow_pipeline):
            with TestClient(app) as client:
                # Task 1 starts running on the single worker
                r1 = client.post(
                    "/api/v1/tasks",
                    data={"local_path": str(pdf_file), "mock": "true"},
                )
                self.assertEqual(r1.status_code, 202)
                tid1 = r1.json()["task_id"]
                self.assertTrue(started_gate.wait(timeout=5.0))

                # Task 2 stays queued behind Task 1
                r2 = client.post(
                    "/api/v1/tasks",
                    data={"local_path": str(pdf_file), "mock": "true"},
                )
                self.assertEqual(r2.status_code, 202)
                tid2 = r2.json()["task_id"]

                # Health reports 1 running and 1 pending
                h = client.get("/api/v1/health").json()
                self.assertEqual(h["queue_running"], 1)
                self.assertEqual(h["queue_pending"], 1)

                # Cancel queued Task 2 immediately
                r_c2 = client.post(f"/api/v1/tasks/{tid2}/cancel")
                self.assertEqual(r_c2.status_code, 200)
                self.assertEqual(r_c2.json()["status"], "cancelled")

                # Cancel Task 1 after a short delay while an SSE client waits for a ping + terminal update
                def _cancel_later() -> None:
                    time.sleep(1.3)
                    client.post(f"/api/v1/tasks/{tid1}/cancel")

                t = threading.Thread(target=_cancel_later, daemon=True)
                t.start()

                sse_lines: list[str] = []
                with client.stream("GET", f"/api/v1/tasks/{tid1}/events") as resp:
                    self.assertEqual(resp.status_code, 200)
                    for line in resp.iter_lines():
                        sse_lines.append(line)
                t.join(timeout=5.0)
                release_gate.set()

                events, pings = _parse_sse_events(sse_lines)
                self.assertGreaterEqual(pings, 1, f"Expected >= 1 SSE ping, lines={sse_lines}")
                self.assertEqual(events[-1][1]["status"], "cancelled")

                # Delete both tasks cleanly
                self.assertEqual(client.delete(f"/api/v1/tasks/{tid1}").status_code, 200)
                self.assertEqual(client.delete(f"/api/v1/tasks/{tid2}").status_code, 200)

    def test_cross_platform_font_discovery(self) -> None:
        # Windows default without HBTRANS_FONT_DIR preserves STSONG.TTF + Dengb.ttf
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("HBTRANS_FONT_DIR", None)
            dirs, css = _resolve_fixed_fonts()
            if os.name == "nt" and (Path(r"C:\Windows\Fonts\STSONG.TTF")).exists():
                self.assertEqual(css, FIXED_CSS)
                self.assertIn("STSONG.TTF", css)
                self.assertIn("Dengb.ttf", css)
                self.assertTrue(any(str(d).lower().endswith("fonts") for d in dirs))

        # Custom Linux-style HBTRANS_FONT_DIR discovers Noto / UMing / ZenHei fonts cleanly
        fake_linux_fonts = self.tmp / "linux_fonts"
        (fake_linux_fonts / "arphic").mkdir(parents=True)
        (fake_linux_fonts / "noto").mkdir(parents=True)
        (fake_linux_fonts / "arphic" / "uming.ttc").write_bytes(b"fake-ttf")
        (fake_linux_fonts / "noto" / "NotoSansCJK-Bold.ttc").write_bytes(b"fake-ttc")

        with mock.patch.dict(os.environ, {"HBTRANS_FONT_DIR": str(fake_linux_fonts)}):
            with mock.patch("pdf_translator.render_fixed.WINDOWS_FONTS_DIR", self.tmp / "no_win_fonts"):
                dirs, css = _resolve_fixed_fonts()
                self.assertIn("url('uming.ttc')", css)
                self.assertIn("url('NotoSansCJK-Bold.ttc')", css)
                self.assertEqual(len(dirs), 2)

    def test_lan_host_also_listens_on_loopback(self) -> None:
        # Binding only to a LAN IP leaves 127.0.0.1 refused; the launcher must
        # add the loopback address so local clients (desktop/Zotero) keep working.
        self.assertEqual(resolve_listen_hosts("192.168.1.50"), ["192.168.1.50", "127.0.0.1"])
        self.assertEqual(resolve_listen_hosts("127.0.0.1"), ["127.0.0.1"])
        self.assertEqual(resolve_listen_hosts("0.0.0.0"), ["0.0.0.0"])
        self.assertEqual(resolve_listen_hosts("localhost"), ["localhost"])
        self.assertEqual(resolve_listen_hosts(""), ["127.0.0.1"])

        # When a concrete LAN address is used, both the LAN IP and loopback
        # must accept connections on the same port.
        import socket

        lan_ip = None
        try:
            probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            probe.connect(("10.255.255.255", 1))
            lan_ip = probe.getsockname()[0]
            probe.close()
        except OSError:
            pass
        if not lan_ip or lan_ip.startswith("127."):
            self.skipTest("no non-loopback IPv4 address available")

        hosts = resolve_listen_hosts(lan_ip)
        # Find a free port, then bind both hosts on it via the production helper.
        with socket.socket() as tmp_sock:
            tmp_sock.bind(("127.0.0.1", 0))
            port = tmp_sock.getsockname()[1]

        sockets = _create_listen_sockets(hosts, port)
        try:
            self.assertEqual([s.getsockname()[0] for s in sockets], hosts)
            # uvicorn's create_server(sock=...) performs listen(); mirror that here.
            for sock in sockets:
                sock.listen(8)
            for host in hosts:
                client = socket.create_connection((host, port), timeout=3)
                client.close()
        finally:
            for sock in sockets:
                sock.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
