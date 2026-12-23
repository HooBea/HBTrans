# HBTrans

**HBTrans** 是一套面向科研文献与学术论文的 **PDF 版面精准解析、大模型翻译与多形态排版系统**。采用完全解耦的 **前后端分离架构**，由以下三端组成：

- **可迁移后端（FastAPI + MinerU 4.4 + PyMuPDF + Typst）**：既可运行在个人 Windows 电脑，也可通过 Docker 一键部署到实验室或云端 Linux GPU 服务器。
- **桌面客户端（Electron + React + TypeScript）**：支持 Windows 安装版与便携版，内置多 PDF 拖放队列、实时进度日志、双栏同步对比阅读器、术语表管理与节点切换。
- **Zotero 8 / 9 / 10 插件（`.xpi`）**：文献右键一键单篇/批量翻译，进度浮窗实时反馈，自动将中文译文 PDF 回挂为文献子附件（支持云同步导入或本地链接、自动标签与术语笔记）。

> **核心优势**：所有重计算（MinerU PDF 版面解析、大模型翻译、Typst/PyMuPDF 排版）均在服务端完成。分发给其他使用者时，**对方电脑无需安装 Python、无需 NVIDIA 显卡、无需配置 CUDA**，只需安装客户端或 Zotero 插件并填入你的服务器地址与访问密钥即可使用。

```text
  [HBTrans Windows 桌面客户端]            [HBTrans Zotero 8/9/10 插件 (.xpi)]
  • 无需 Python / CUDA                     • 无需 Python / CUDA / 桌面端即可独立使用
  • 拖放队列 / 双栏对照阅读 / 术语表管理     • 文献右键翻译 / 进度浮窗 / 自动回挂中文 PDF
               │                                           │
               └────────── HTTP/HTTPS + Bearer Token ──────┘
                        (multipart 上传 PDF / SSE 进度 / 下载译文)
                                     ▼
            ┌────────────────────────────────────────────────┐
            │        HBTrans FastAPI 服务端 (本地 / 上云)     │
            │  • MinerU 4.4 精准解析公式 / 图表 / 双栏结构    │
            │  • OpenAI 兼容 LLM 异步流式翻译 + 自动术语对齐  │
            │  • PyMuPDF 原版保留 + Typst 出版级流式双语重排  │
            │  • SQLite 翻译缓存 / 单 GPU 防 OOM 任务队列     │
            └────────────────────────────────────────────────┘
```

---

## 一、使用条件与环境要求

根据你的角色（**仅使用客户端** vs **部署服务端** vs **源码二次开发**），所需条件如下：

### 1. 终端用户（仅安装桌面端或 Zotero 插件）

| 使用方式 | 系统 / 软件要求 | 硬件要求 | 连接所需信息 |
| :--- | :--- | :--- | :--- |
| **Windows 桌面客户端** | Windows 10 / 11（64 位） | 普通办公电脑即可，**无需独显与 Python** | 服务端地址（Server URL）+ 访问密钥（API Token，若开启鉴权） |
| **Zotero 插件** | **Zotero 8.0 ~ 10.x**（兼容范围 `8.0 ~ 11.*`，已在 Zotero 10.0.10 实测） | Windows / macOS / Linux 通用，**无需独显与 Python** | 同上 |

> **说明**：终端用户不能脱离后端独立翻译，需要连接你部署好的远程服务器，或者连接自己本机启动的后端服务（`http://127.0.0.1:18765`）。

### 2. 服务端部署条件（承担 PDF 解析与排版）

| 项目 | 推荐配置（GPU 加速） | 最低配置（纯 CPU 模式） | 说明 |
| :--- | :--- | :--- | :--- |
| **操作系统** | Linux（Ubuntu 22.04 / 24.04）或 Windows 10 / 11 | 同左 | 远程共享强烈推荐 Linux + Docker |
| **GPU 显卡** | NVIDIA 显卡，**建议 ≥ 8 GB 显存**（实测 RTX 2080 Ti 11 GB 稳定流畅） | 无独显也可运行 | 纯 CPU 模式下 MinerU 解析速度明显较慢 |
| **内存（RAM）** | **≥ 16 GB** | **≥ 16 GB** | 避免解析长论文或加载模型时内存不足 |
| **可用磁盘空间** | **≥ 15 GB** | **≥ 15 GB** | 依赖/镜像 + MinerU 权重（~4 GB）+ 任务缓存与产物 |
| **大模型 API（必需）** | 任意 **OpenAI 兼容接口**（支持流式输出 `stream=true`） | 同左 | 需自备 `LLM_BASE_URL`、`LLM_MODEL`、`LLM_API_KEY`（如 MiniMax / DeepSeek / Qwen / OpenAI / 中转网关等） |
| **网络要求** | 首次部署需下载 Python 依赖与 MinerU 模型权重；服务端需能访问你的大模型 API | 同左 | 国内默认走魔搭 `MINERU_MODEL_SOURCE=modelscope` 无需代理；海外服务器可切换为 `huggingface` |
| **软件依赖** | Docker 部署：Docker Engine + Docker Compose v2 + NVIDIA Container Toolkit<br>裸机部署：Python **3.12**（推荐 `uv` 管理） | Docker Engine + Compose v2 或 Python **3.12** | Linux Docker 镜像已内置全部中文字体，Windows 裸机自动使用系统宋/黑字体 |

### 3. 源码开发与重新打包条件（可选）

- **桌面端 / Zotero 插件开发**：Node.js ≥ 20（本机实测 `v26.13.1`）、npm ≥ 10、Git。
- **Zotero 插件真机调试**：本机安装 Zotero 8 / 9 / 10（脚本自动使用隔离开发 Profile，不影响日常文献库）。

---

## 二、服务端部署流程

你可以根据实际资源，从下面 **三种部署方式** 中任选其一（完整反向代理、字体与参数细节另见 [DEPLOY.md](./DEPLOY.md)）。

### 方式 1：Linux GPU 服务器 Docker 一键部署（推荐，适合团队与公网分发）

#### 第 1 步：确认服务器 GPU Docker 环境
确保服务器已安装 NVIDIA 驱动、Docker Compose v2 和 [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)：

```bash
docker compose version
docker run --rm --gpus all nvidia/cuda:12.4.1-base-ubuntu22.04 nvidia-smi
```

#### 第 2 步：获取代码并配置 `.env`
```bash
git clone https://github.com/HooBea/HBTrans.git
cd HBTrans
cp .env.example .env

# 生成一个 32 字节强随机密钥，用作客户端连接鉴权 Token
openssl rand -hex 32
```

编辑 `.env`，填写你的模型接口与远程安全参数：
```dotenv
# 1. 大模型 API 配置（仅服务端内部使用，永不泄露给客户端）
LLM_API_KEY=your-real-api-key
LLM_BASE_URL=https://hoobea.cn/v1
LLM_MODEL=minimax-m4
TARGET_LANG=简体中文
LLM_CONCURRENCY=4
LLM_TIMEOUT=180

# 2. 服务端安全与队列配置
HBTRANS_API_TOKEN=替换为上面生成的随机Token   # 远程部署强烈建议开启
HBTRANS_ALLOW_LOCAL_PATH=false              # 远程禁止读取服务器本地路径，仅接受上传
HBTRANS_MAX_CONCURRENT_JOBS=1               # 8~16GB 显存保持 1 防止并发解析爆显存
HBTRANS_MAX_UPLOAD_MB=100                   # 单文件 PDF 上传上限（MB）
HBTRANS_JOB_TTL_HOURS=72                    # 自动清理超过 72 小时的旧任务产物
MINERU_MODEL_SOURCE=modelscope              # 国内走 modelscope，海外可改 huggingface
```

#### 第 3 步：构建并启动服务
```bash
docker compose up -d --build
docker compose logs -f hbtrans
```

#### 第 4 步：预下载 MinerU 模型权重（强烈建议）
首次启动后手动预下载一次标准模型，避免首位用户在客户端请求时长时间等待（模型保存在持久化卷 `mineru_models` 中，后续重建容器不会重复下载）：

```bash
docker compose exec hbtrans mineru-kit models download --tier standard
```

#### 第 5 步：验证服务与鉴权
```bash
# 1. 健康检查（无需 Token，应返回 status=ok、gpu_available=true、auth_required=true）
curl -s http://127.0.0.1:18765/api/v1/health

# 2. 鉴权拦截测试（不带 Token 应返回 401 Unauthorized）
curl -i http://127.0.0.1:18765/api/v1/config

# 3. 携带 Token 访问（应返回 200 且 api_key 仅脱敏展示）
curl -H "Authorization: Bearer 你的HBTRANS_API_TOKEN" http://127.0.0.1:18765/api/v1/config
```

#### 第 6 步：配置网络访问（二选一）
- **内网 / 快速测试（IP 直连）**：在云服务器安全组与系统防火墙放行 TCP `18765`，客户端填写 `http://<服务器IP>:18765`。
- **公网正式使用（强烈推荐 HTTPS，防 Token 明文传输）**：
  - 使用 **Caddy**（自动申请免费 Let's Encrypt 证书，最简单）：
    ```caddyfile
    hbtrans.yourdomain.com {
        reverse_proxy 127.0.0.1:18765 {
            flush_interval -1
        }
    }
    ```
  - 使用 **Nginx**：请直接使用 [DEPLOY.md](./DEPLOY.md#3-配置-https-反向代理nginx-示例支持-sse-与大-pdf-上传) 中的模板，**务必保留** `client_max_body_size 120M;`、`proxy_buffering off;` 和 `proxy_read_timeout 3600s;`，否则大 PDF 上传和 SSE 实时进度条会被拦截或断开。

> **纯 CPU Linux 服务器部署提示**：如果没有 NVIDIA 显卡，请注释掉 [docker-compose.yml](./docker-compose.yml) 中的 `deploy:` 显卡段，并在 `build:` 下添加 `args: { BASE_IMAGE: "python:3.12-slim" }` 后再执行 `docker compose up -d --build`。

---

### 方式 2：Windows 裸机部署（个人本机使用 / 实验室主机共享）

适合希望直接用自己的 Windows 独显电脑运行服务端（或搭配内网穿透当免费服务器）：

#### 第 1 步：准备 Python 3.12 环境并安装依赖
```powershell
git clone https://github.com/HooBea/HBTrans.git
cd HBTrans

# 推荐使用 uv 创建独立 Python 3.12 虚拟环境（也可使用标准 python -m venv .venv）
uv venv .venv --python 3.12
.\.venv\Scripts\Activate.ps1

# 1. 有 NVIDIA 显卡：安装 CUDA 版 PyTorch（按需匹配你的 CUDA 驱动版本）
uv pip install torch torchvision --index-url https://download.pytorch.org/whl/cu128
# （若纯 CPU，改为：uv pip install torch torchvision）

# 2. 安装服务端与排版依赖
uv pip install -r requirements-server.txt

# 3. 预下载 MinerU 标准模型（国内自动走 ModelScope）
$env:MINERU_MODEL_SOURCE = "modelscope"
mineru-kit models download --tier standard
```

#### 第 2 步：配置 `.env` 并启动
```powershell
Copy-Item .env.example .env
# 编辑 .env，填入 LLM_API_KEY / LLM_BASE_URL / LLM_MODEL
# • 仅本机使用：保持 HBTRANS_HOST=127.0.0.1，HBTRANS_API_TOKEN 可留空
# • 局域网/外网共享：设 HBTRANS_HOST=0.0.0.0、HBTRANS_ALLOW_LOCAL_PATH=false，并设置强随机 HBTRANS_API_TOKEN

# 启动服务端
.\.venv\Scripts\python.exe run_server.py
```

#### 第 3 步：验证与局域网/外网共享
- 浏览器访问 `http://127.0.0.1:18765/api/v1/health` 确认服务在线，访问 `http://127.0.0.1:18765/docs` 可查看交互式 API 文档。
- **局域网共享**：在 Windows 防火墙放行入站 TCP `18765` 端口，并用 `--host 0.0.0.0` 或 `--host <本机局域网IP>` 启动，局域网设备直接连 `http://<本机局域网IP>:18765`。指定具体局域网 IP 启动时，服务端会同时监听 `127.0.0.1`，本机客户端仍可正常连接。
- **公网穿透**：无需公网 IP，可通过 Tailscale、frp 或 Cloudflare Tunnel 将公网域名转发至 `127.0.0.1:18765`。

---

### 方式 3：仅命令行或轻量本地 Web 调试（可选）

如果只在本机临时翻译单篇 PDF，无需启动常驻服务：

```powershell
# 命令行翻译（支持 -m 指定模式、--pages 指定页码、--ocr-mode ocr 强制 OCR、--glossary 指定术语表）
.\.venv\Scripts\python.exe translate.py path\to\paper.pdf -o output_dir --skip-references

# 轻量 Gradio 调试页面（http://127.0.0.1:7866）
.\.venv\Scripts\python.exe webui.py
```

---

## 三、客户端与 Zotero 插件安装及连接

直接前往本仓库的 **[Releases 页面](https://github.com/HooBea/HBTrans/releases)** 下载对应版本的成品安装包：

- `HBTrans-Setup-1.0.1.exe`：Windows x64 桌面客户端安装版
- `HBTrans-Portable-1.0.1.exe`：Windows x64 桌面客户端绿色便携版（免安装）
- `zotero-hbtrans.xpi`：Zotero 8 / 9 / 10 插件安装包

### 1. HBTrans 桌面客户端连接步骤
1. 安装并打开 **HBTrans**（或直接双击绿色便携版）。
2. 点击左侧导航栏 **「节点与设置」**：
   - **连接远程服务器**：点击右上角切换至 **「远程服务器模式」**，填入服务端地址（如 `https://hbtrans.yourdomain.com` 或 `http://服务器IP:18765`）与 `API Token` → 点击 **「应用并保存节点」** → 点击 **「测试连接」**。
   - **连接本机引擎**：切换至 **「本机引擎模式」**（默认 `http://127.0.0.1:18765`）；如果本机已按「方式 2」配好 `.venv` 与 `run_server.py`，还可直接在页面中点击 **「一键启动本机引擎」**。
3. 当左下角状态显示绿色 **在线 + GPU 型号 + 模型名** 后：
   - 在 **「工作台」** 拖入一篇或多篇 PDF，勾选所需排版模式，点击 **「开始翻译」**。
   - 翻译完成后点击 **「双栏对比阅读」**，即可在软件内左右同步滚动对照原文与译文 PDF、切换流式双语 / Markdown 视图，并查看/收录自动提取的术语表。

### 2. Zotero 8 / 9 / 10 插件安装与连接步骤
1. 打开 Zotero → 顶部菜单 **工具 → 插件（Tools → Plugins）** → 点击右上角齿轮 → **从文件安装附加组件…（Install Plugin From File…）** → 选择 `zotero-hbtrans.xpi`。
   - *提示：若为覆盖更新插件且右键菜单未立刻刷新，重启一次 Zotero 即可清掉旧的本地化缓存。*
2. 打开 **Zotero 设置 → HBTrans**：
   - 填入与桌面端一致的 **服务器地址**（本机为 `http://127.0.0.1:18765`，远程为你的服务器 URL）和 **API Token**（服务端未开鉴权则留空）。
   - 按需设置默认翻译模式、目标语言、附件保存方式（**导入到 Zotero 存储目录支持云同步**，或**链接本地文件**）、自动标签与是否自动在阅读器打开。
   - 点击 **「测试连接」**，确认提示连接成功与鉴权通过。
3. 回到文献库，右键点击任意一篇或多篇文献（或直接右键 PDF 附件）→ **「HBTrans 翻译 PDF」** → 选择想要的排版模式，右下角会弹出实时进度窗口，完成后中文 PDF 会自动挂载到该文献下方。

---

## 四、支持的 6 种排版输出模式

| 模式标识 | 名称 | 产物文件 | 适用场景 |
| :--- | :--- | :--- | :--- |
| `fixed` | **原版排版译文 PDF** | `*_fixed_translated.pdf` | 精准保留原论文双栏、图表、公式、三线表与视觉布局，最适合沉浸式阅读原版格式 |
| `reflow_bilingual` | **流式双语重排 PDF** | `*_reflow_bilingual.pdf` | Typst 出版级重排，英中逐段上下对照、自动编号公式、表格完整翻译，最适合精读 |
| `bilingual_side` | **左右对照双语 PDF** | `*_bilingual_side_by_side.pdf` | 原文页在左、原版译文页在右拼接成宽幅双页，适合大屏/平板并排核对 |
| `reflow_translated` | **流式纯译文 PDF** | `*_reflow_translated.pdf` | Typst 纯中文单栏重排，字号舒适，适合手机/阅读器快速通读 |
| `bilingual_interleaved` | **逐页交替双语 PDF** | `*_bilingual_interleaved.pdf` | 原文页与译文页交替排列（第 1 页英 / 第 1 页中 …），适合双面打印或逐页翻阅 |
| `markdown` | **Markdown 文档** | `*_translated.md` / `*_bilingual.md` | 导出纯译文与双语 Markdown，方便导入 Obsidian / Notion / 笔记库 |

---

## 五、项目结构与核心环境变量

### 仓库目录

```text
HBTrans/
├── pdf_translator/          # 核心管线：MinerU 解析、LLM 异步翻译、术语表、PyMuPDF/Typst 渲染
├── server/                  # FastAPI 服务端：REST/SSE API、Bearer 鉴权、SQLite 持久化、GPU 队列
├── desktop/                 # Electron + Vite + React + TS 桌面客户端及 Windows 打包配置
├── zotero-plugin/           # Zotero 8/9/10 TypeScript 插件工程（构建产出 .xpi）
├── tests/                   # 后端自动化与端到端接口测试
├── run_server.py            # 后端启动入口
├── translate.py             # CLI 命令行翻译入口
├── webui.py                 # 本地 Gradio 调试入口
├── Dockerfile               # Linux CUDA / CPU 容器构建文件
├── docker-compose.yml       # Docker Compose 一键编排
├── requirements-server.txt  # 服务端 Python 依赖
├── .env.example             # 环境变量模板（切勿提交真实 .env）
├── glossary.example.json    # 自定义术语表示例
├── API_CONTRACT.md          # 三端统一 HTTP / SSE 接口契约
└── DEPLOY.md                # 详细生产部署与 Nginx 反向代理指南
```

### 常用环境变量速查

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `LLM_API_KEY` | 无（必填） | OpenAI 兼容大模型 API Key（仅服务端内部使用，永不回显） |
| `LLM_BASE_URL` | `https://hoobea.cn/v1` | OpenAI 兼容接口地址（仅填域名时自动补全 `/v1`） |
| `LLM_MODEL` | `minimax-m4` | 默认翻译模型名称 |
| `LLM_CONCURRENCY` | `4` | 单篇文档内 LLM 异步并发数（若遇网关 503/限流可调低至 2~4） |
| `HBTRANS_HOST` / `HBTRANS_PORT` | `127.0.0.1` / `18765` | 服务端监听地址与端口（Docker 默认 `0.0.0.0:18765`） |
| `HBTRANS_API_TOKEN` | 空（免鉴权） | 非空时启用全接口 Bearer / `?token=` 鉴权（`/api/v1/health` 除外） |
| `HBTRANS_ALLOW_LOCAL_PATH` | `true`（Docker 为 `false`） | 是否允许通过本地路径提交任务；远程服务器务必设为 `false` |
| `HBTRANS_MAX_CONCURRENT_JOBS` | `1` | 同时执行解析的任务数；单卡 8~16 GB 显存建议保持 `1` 防 OOM |
| `HBTRANS_JOB_TTL_HOURS` | `0`（Compose 为 `72`） | 自动清理超过指定小时数的已完成任务产物（`0` 表示不自动清理） |
| `MINERU_MODEL_SOURCE` | `modelscope` | MinerU 权重下载源（国内推荐 `modelscope`，海外可用 `huggingface`） |

---

## 六、源码二次开发与打包构建

### 1. 后端测试
```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

### 2. Electron 桌面端构建与打 Windows 安装包（详见 [desktop/README.md](./desktop/README.md)）
```powershell
cd desktop
# 国内网络建议加速 Electron 二进制下载
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"

npm install
npm run typecheck
npm run build
npm run dist:win   # 产物输出到 desktop/release/
```

### 3. Zotero 8/9/10 插件调试与打 `.xpi`（详见 [zotero-plugin/README.md](./zotero-plugin/README.md)）
```powershell
cd zotero-plugin
Copy-Item .env.example .env   # 填写本机 zotero.exe 路径与独立开发 Profile 目录
npm install
npm run lint:check
npm run build                 # 产物输出到 zotero-plugin/.scaffold/build/zotero-hbtrans.xpi
npm test                      # 在隔离 Zotero 沙箱中运行真机集成测试
```

---

## 七、常见问题排查（FAQ）

1. **客户端点击「测试连接」提示失败或超时？**
   - 检查服务端是否已启动，先在服务器本机执行 `curl http://127.0.0.1:18765/api/v1/health`。
   - 远程连接请核对云服务器安全组与系统防火墙是否已放行 `18765`（或反向代理 `443`）端口，且 `HBTRANS_HOST` 已设为 `0.0.0.0`。
2. **提示 `401 Unauthorized`？**
   - 服务端设置了 `HBTRANS_API_TOKEN`，请在桌面端「节点与设置」或 Zotero 插件设置页填入完全一致的 API Token。
3. **通过 Nginx 反向代理后大 PDF 上传失败（413）或进度条不动？**
   - 确认 Nginx 已设置 `client_max_body_size 120M;`、`proxy_buffering off;`、`proxy_read_timeout 3600s;`。
4. **部分老旧扫描版或连字编码损坏的 PDF 出现文字识别错误（如 `fi`/`fl`/`μ` 异常）？**
   - 在客户端或 Zotero 插件设置中，将 **OCR 解析模式** 从 `自动 (auto)` 切换为 `强制 OCR (ocr)` 即可绕过损坏的 PDF 文本层。
5. **GPU 服务器多用户同时提交任务会不会爆显存？**
   - 不会。只要保持 `HBTRANS_MAX_CONCURRENT_JOBS=1`，后端会自动将多个上传任务排入 SQLite 持久队列顺序解析，同时单篇内部保持 LLM 异步并发，稳定不 OOM。

---

## 相关文档

- 接口规范：[API_CONTRACT.md](./API_CONTRACT.md)
- 生产与反向代理部署指南：[DEPLOY.md](./DEPLOY.md)
- 桌面端说明：[desktop/README.md](./desktop/README.md)
- Zotero 插件说明：[zotero-plugin/README.md](./zotero-plugin/README.md)
