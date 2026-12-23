# HBTrans v1 API & Integration Contract

This file is the single source of truth shared by:
- **Backend** (`C:\Users\Administrator\mineru-env\server\`)
- **Zotero 8/9/10 Plugin** (`C:\Users\Administrator\mineru-env\zotero-plugin\`)
- **Electron Desktop App** (`C:\Users\Administrator\mineru-env\desktop\`)

## 1. Branding & Identifiers
- Brand Name: `HBTrans`
- Default Server URL (local): `http://127.0.0.1:18765`
- Zotero Plugin:
  - `addonName`: `HBTrans`
  - `addonID`: `hbtrans@hbtrans.app`
  - `addonRef`: `hbtrans`
  - `addonInstance`: `HBTrans`
  - `prefsPrefix`: `extensions.zotero.hbtrans`
  - Compatibility: `strict_min_version: "8.0"`, `strict_max_version: "11.*"`
- Electron Desktop App:
  - `appId`: `app.hbtrans.desktop`
  - `productName`: `HBTrans`

## 2. Authentication & CORS
- Environment variable `HBTRANS_API_TOKEN` (optional; default empty = no auth required for local use).
- When `HBTRANS_API_TOKEN` is non-empty, every `/api/v1/*` endpoint EXCEPT `GET /api/v1/health` requires:
  - Header `Authorization: Bearer <token>`, OR
  - Query parameter `?token=<token>` (for SSE `EventSource` and direct PDF URLs).
- Invalid/missing token returns HTTP `401` with `{"detail": "Unauthorized"}`.
- CORS allows all origins by default (`HBTRANS_CORS_ORIGINS=*`).

## 3. Endpoints

### `GET /api/v1/health` (Public)
```json
{
  "status": "ok",
  "service": "HBTrans",
  "version": "1.0.1",
  "auth_required": false,
  "gpu_available": true,
  "gpu_name": "NVIDIA GeForce RTX 4090",
  "default_model": "your-model-name",
  "default_target_lang": "简体中文",
  "queue_pending": 0,
  "queue_running": 0,
  "allow_local_path": true
}
```

### `GET /api/v1/config`
Returns current server defaults (never exposes raw `api_key`):
```json
{
  "base_url": "https://your-llm-gateway.example.com/v1",
  "model": "your-model-name",
  "target_lang": "简体中文",
  "concurrency": 4,
  "temperature": 0.2,
  "timeout": 180.0,
  "auto_glossary": true,
  "skip_references": true,
  "fixed_translate_tables": false,
  "mineru_tier": "standard",
  "mineru_ocr_mode": "auto",
  "api_key_configured": true,
  "api_key_preview": "sk-a***xyz",
  "allow_local_path": true
}
```

### `PUT /api/v1/config`
Accepts partial JSON object with any subset of:
`base_url`, `model`, `api_key`, `target_lang`, `concurrency`, `temperature`, `timeout`, `auto_glossary`, `skip_references`, `fixed_translate_tables`, `mineru_tier`, `mineru_ocr_mode`.
Persists to `HBTRANS_DATA_DIR/server_config.json` and returns the updated `GET /api/v1/config` payload.

### `GET /api/v1/glossary` & `PUT /api/v1/glossary`
Global user glossary stored at `HBTRANS_DATA_DIR/global_glossary.json`.
Payload: `{"glossary": {"Source Term": "译文"}}`.

### `POST /api/v1/tasks` (`multipart/form-data`)
Accepts:
- `file`: PDF UploadFile (required unless `local_path` is provided and `HBTRANS_ALLOW_LOCAL_PATH=true`)
- `local_path`: optional string (fast-path when client & server share localhost)
- `modes`: JSON array string (e.g. `["fixed","reflow_bilingual"]`) or comma-separated string. Valid values:
  - `fixed` (原版排版译文 PDF -> artifact `fixed_translated_pdf`)
  - `reflow_bilingual` (流式双语重排 PDF -> artifact `reflow_bilingual_pdf`)
  - `reflow_translated` (流式纯译文 PDF -> artifact `reflow_translated_pdf`)
  - `bilingual_side` (左右对照双语 PDF -> artifact `bilingual_side_pdf`)
  - `bilingual_interleaved` (逐页交替双语 PDF -> artifact `bilingual_interleaved_pdf`)
  - `markdown` (译文与双语 Markdown -> artifacts `markdown_translated`, `markdown_bilingual`)
- `target_lang`: optional string (default server config)
- `pages`: optional string (default `"all"`)
- `skip_references`: optional bool string (`"true"` / `"false"`)
- `fixed_translate_tables`: optional bool string (`"true"` / `"false"`)
- `mineru_ocr_mode`: optional `"auto"` | `"ocr"` | `"txt"`
- `auto_glossary`: optional bool string (`"true"` / `"false"`)
- `glossary_json`: optional JSON dict string `{"Term": "译文"}` (merged over global glossary)
- `model`, `base_url`, `api_key`: optional per-task overrides (`api_key` never persisted)
- `force_parse`: optional bool string (default `"false"`)
- `use_cache`: optional bool string (default `"true"`)
- `mock`: optional bool string (default `"false"`, for fast automated E2E testing)
- `source_client`: optional string (`"desktop"` | `"zotero"` | `"web"`)
- `source_meta`: optional JSON object string (e.g. `{"itemKey":"...","title":"..."}`)

Returns HTTP `202` with a `TaskRecord`.

### `TaskRecord` Schema
```json
{
  "task_id": "20261209_232000_a1b2c3",
  "filename": "paper.pdf",
  "status": "queued",
  "progress": 0,
  "stage_message": "任务已入队，等待处理...",
  "modes": ["fixed", "reflow_bilingual"],
  "target_lang": "简体中文",
  "created_at": "2026-12-09T23:20:00+08:00",
  "started_at": null,
  "finished_at": null,
  "elapsed_sec": 0.0,
  "error": null,
  "source_client": "desktop",
  "source_meta": {},
  "stats": null,
  "glossary": {},
  "artifacts": {
    "source_pdf": {
      "key": "source_pdf",
      "filename": "paper.pdf",
      "size": 102400,
      "content_type": "application/pdf",
      "url": "/api/v1/tasks/20261209_232000_a1b2c3/artifacts/source_pdf"
    }
  },
  "logs": []
}
```
Valid `status` values:
`"queued"` | `"parsing"` | `"glossary"` | `"translating"` | `"rendering"` | `"completed"` | `"failed"` | `"cancelled"`.

### `GET /api/v1/tasks`
Query params: `limit` (default 50), `offset` (default 0).
Returns `{"tasks": [TaskRecord, ...], "total": N}` ordered newest first.

### `GET /api/v1/tasks/{task_id}`
Returns single `TaskRecord` (404 if not found).

### `GET /api/v1/tasks/{task_id}/events`
Server-Sent Events (`text/event-stream`):
- Sends initial `event: update\ndata: <TaskRecord JSON>\n\n` immediately.
- Sends `event: update` on every progress/status/log update.
- Sends `: ping\n\n` heartbeat every 15s while active.
- Closes stream after emitting final terminal status (`completed` / `failed` / `cancelled`).

### `GET /api/v1/tasks/{task_id}/artifacts/{artifact_key}`
Streams the artifact file (`application/pdf`, `text/markdown; charset=utf-8`, or `application/json`).
Query `?download=1` sets `Content-Disposition: attachment; filename="..."`; otherwise `inline` for embedded PDF viewer preview.

### `POST /api/v1/tasks/{task_id}/cancel`
Cancels queued task (or marks running task cancelled). Returns updated `TaskRecord`.

### `DELETE /api/v1/tasks/{task_id}`
Deletes task record and its job folder from disk. Returns `{"deleted": true, "task_id": "..."}`.
