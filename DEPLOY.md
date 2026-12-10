# HBTrans 部署指南（本地 Windows & 远程 Linux GPU 服务器）

HBTrans 采用完全解耦的 **前后端 HTTP/SSE 架构**（详见 [API_CONTRACT.md](./API_CONTRACT.md)）：
- 桌面端（Electron）与 Zotero 8/9/10 插件仅通过标准 HTTP/HTTPS 与服务端通信，无需在终端用户电脑上安装 Python 或 NVIDIA CUDA。
- 后端既可运行在本机 Windows（`http://127.0.0.1:18765`），也可一键部署在实验室/云端 Linux GPU 服务器并通过 Bearer Token 安全共享给团队成员。

---

## 1. 本地 Windows 快速启动

在 `C:\Users\Administrator\mineru-env\` 目录下，确认 `.env` 中已配置 `LLM_API_KEY`（参考 `.env.example`），然后运行：

```powershell
C:\Users\Administrator\mineru-env\.venv\Scripts\python.exe run_server.py
```

可选参数：
```powershell
# 指定监听地址与端口（例如局域网共享）
C:\Users\Administrator\mineru-env\.venv\Scripts\python.exe run_server.py --host 0.0.0.0 --port 18765

# 或直接使用 uvicorn 启动
C:\Users\Administrator\mineru-env\.venv\Scripts\python.exe -m uvicorn server.app:app --host 127.0.0.1 --port 18765
```

验证服务状态：
```powershell
Invoke-RestMethod http://127.0.0.1:18765/api/v1/health
```
浏览器打开 `http://127.0.0.1:18765/docs` 可查看交互式 OpenAPI 文档。

---

## 2. 远程 Linux GPU 服务器 Docker 部署（推荐）

### 2.1 前置要求
- Linux 服务器（Ubuntu 22.04/24.04 等）
- NVIDIA 驱动 + [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)
- Docker Engine & Docker Compose v2 (`docker compose version`)

验证 Docker GPU 可用性：
```bash
docker run --rm --gpus all nvidia/cuda:12.4.1-base-ubuntu22.04 nvidia-smi
```

### 2.2 准备环境变量
复制 `.env.example` 为 `.env`，填写模型 API Key，并**强烈建议设置 `HBTRANS_API_TOKEN`** 以保护远程接口：

```bash
cp .env.example .env
# 生成一个随机 32 字节安全 Token：
openssl rand -hex 32
```

在 `.env` 中关键配置示例：
```dotenv
LLM_API_KEY=sk-your-real-key
LLM_BASE_URL=https://hoobea.cn/v1
LLM_MODEL=minimax-m4
HBTRANS_API_TOKEN=替换为上面生成的随机Token
HBTRANS_ALLOW_LOCAL_PATH=false
HBTRANS_MAX_CONCURRENT_JOBS=1
HBTRANS_JOB_TTL_HOURS=72
HBTRANS_MAX_UPLOAD_MB=100
MINERU_MODEL_SOURCE=modelscope
```

### 2.3 构建并启动容器
```bash
docker compose up -d --build
```

查看启动日志与健康状态：
```bash
docker compose logs -f hbtrans
curl -s http://127.0.0.1:18765/api/v1/health
```

> **提示（持久化卷）**：
> - `./data` 映射到容器 `/app/data`，持久化保存任务历史数据库 `hbtrans_tasks.sqlite3`、`server_config.json`、`global_glossary.json`、翻译缓存 `translation_cache.sqlite3` 及任务产物。
> - `mineru_models` 卷映射到 `/root/.mineru`，首次解析下载 MinerU 权重后跨容器重建持久保留，无需重复下载。
> - 如需在**纯 CPU 服务器**上运行，请注释掉 `docker-compose.yml` 中的 `deploy.resources.reservations.devices` 段，并可使用 `--build-arg BASE_IMAGE=python:3.12-slim` 构建轻量镜像。

### 2.4 字体与中文排版说明
- Windows 环境自动使用系统 `C:\Windows\Fonts\STSONG.TTF` 与 `Dengb.ttf`，保持原版宋/黑学术排版零回归。
- Linux Docker 镜像已预装 `fonts-arphic-uming`、`fonts-wqy-zenhei`、`fonts-noto-cjk` 与 `fonts-liberation`，固定排版（PyMuPDF）与流式重排（Typst）均会自动发现可用 CJK 字体；也可挂载自定义字体目录并通过 `HBTRANS_FONT_DIR=/custom/fonts` 指定优先字体目录。

---

## 3. 配置 HTTPS 反向代理（Nginx 示例，支持 SSE 与大 PDF 上传）

生产环境建议通过 Nginx / Caddy 暴露 HTTPS，注意关闭 SSE 代理缓冲并放宽上传体积限制：

```nginx
server {
    listen 443 ssl http2;
    server_name hbtrans.example.com;

    ssl_certificate     /etc/letsencrypt/live/hbtrans.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/hbtrans.example.com/privkey.pem;

    # 允许最大 120MB PDF 上传（略大于 HBTRANS_MAX_UPLOAD_MB）
    client_max_body_size 120M;

    location / {
        proxy_pass http://127.0.0.1:18765;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # SSE 事件流必需：禁用缓冲并延长读超时
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
        chunked_transfer_encoding on;
    }
}
```

---

## 4. 客户端接入方式

- **HBTrans 桌面端（Electron）**：在「节点与设置」中填入：
  - Server URL：`http://127.0.0.1:18765`（本机）或 `https://hbtrans.example.com`（远程）
  - API Token：对应服务端 `HBTRANS_API_TOKEN`（本机未配置时留空）
  - 点击「测试连接」验证 GPU、模型与鉴权状态。
- **Zotero 8/9/10 插件**：在 Zotero 首选项 -> HBTrans 中填入相同的 Server URL 与 API Token，点击「测试连接」即可直接右键翻译文献库 PDF。

---

## 5. 环境变量参考表

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HBTRANS_HOST` | `127.0.0.1`（Docker 为 `0.0.0.0`） | 服务端绑定地址 |
| `HBTRANS_PORT` | `18765` | 服务端监听端口 |
| `HBTRANS_API_TOKEN` | 空（关闭鉴权） | 非空时启用全接口 Bearer / `?token=` 鉴权（`/api/v1/health` 除外） |
| `HBTRANS_CORS_ORIGINS` | `*` | 允许跨域来源（逗号分隔） |
| `HBTRANS_DATA_DIR` | `./data`（Docker 为 `/app/data`） | SQLite 数据库、配置、术语表及任务目录根路径 |
| `HBTRANS_ALLOW_LOCAL_PATH` | `true`（Docker 为 `false`） | 是否允许 `POST /api/v1/tasks` 传入 `local_path` |
| `HBTRANS_MAX_UPLOAD_MB` | `100` | 单文件 PDF 上传大小上限（MB） |
| `HBTRANS_MAX_CONCURRENT_JOBS` | `1` | 并行 PDF 解析任务数（建议 11GB 显存保持 1 防止 OOM） |
| `HBTRANS_JOB_TTL_HOURS` | `0`（Docker Compose 为 `72`） | 自动清理超过指定小时数的已结束任务产物（`0` 为关闭） |
| `HBTRANS_FONT_DIR` | 空（Docker 为 `/usr/share/fonts`） | 自定义字体搜索目录（支持路径分隔符多目录） |
| `MINERU_MODEL_SOURCE` | `modelscope` | MinerU 模型下载源（`modelscope` / `huggingface`） |
| `LLM_API_KEY` | 无 | 默认大模型 API Key（仅服务端内部使用，永不经接口或日志回显） |
| `LLM_BASE_URL` | `https://hoobea.cn/v1` | OpenAI 兼容 API 基地址 |
| `LLM_MODEL` | `minimax-m4` | 默认翻译模型 |
| `TARGET_LANG` | `简体中文` | 默认目标语言 |
