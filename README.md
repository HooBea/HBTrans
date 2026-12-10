# HBTrans

面向学术论文与科研文献的 **PDF 精准解析、大模型翻译与双模式排版套件**，采用完全解耦的三端架构：**可迁移 FastAPI 后端（本机 / Linux GPU 服务器） + Electron 桌面客户端 + Zotero 8/9/10 插件**。

```text
  [HBTrans 桌面客户端 (Electron)]         [HBTrans Zotero 8/9/10 插件 (.xpi)]
  • 多 PDF 拖放队列 & SSE 实时日志          • 文献右键单篇 / 批量一键翻译
  • 原文 / 译文双栏 pdf.js 同步对照阅读     • 进度浮窗 + 自动回挂中文 PDF 子附件
  • 全局与论文术语表管理 / 节点切换         • 支持导入同步或本地链接 / 自动标签笔记
               │                                           │
               └────────── HTTP/HTTPS + Bearer Token ──────┘
                                     ▼
            ┌────────────────────────────────────────────────┐
            │        HBTrans FastAPI 后端 (可迁移上云)        │
            │  • MinerU 4.4 版面/公式/图表解析 (单 GPU 队列)  │
            │  • OpenAI 兼容 LLM 异步流式翻译 + 自动术语对齐  │
            │  • 双排版引擎：PyMuPDF 原版保留 + Typst 流式重排 │
            │  • SQLite 翻译缓存 / 任务持久化 / Docker GPU   │
            └────────────────────────────────────────────────┘
```

---

## 目录结构

```text
.
├── pdf_translator/          # 核心引擎：MinerU 解析、LLM 异步翻译、术语表、PyMuPDF 原版排版、Typst 流式排版
├── server/                  # 可迁移 FastAPI 服务：REST/SSE 接口、Bearer 鉴权、SQLite 持久化、GPU 任务队列
├── desktop/                 # Electron + Vite + React + TS 桌面端及 Windows (NSIS / Portable) 打包配置
├── zotero-plugin/           # Zotero 8 / 9 / 10 TypeScript 插件工程（构建产物 .xpi）
├── tests/                   # 后端自动化接口与 E2E 测试套件
├── run_server.py            # FastAPI 后端本地启动入口
├── translate.py             # 命令行批量翻译工具
├── webui.py                 # 轻量 Gradio 本地 Web 调试页
├── Dockerfile               # Linux CUDA GPU / CPU 容器构建文件
├── docker-compose.yml       # 一键容器编排（含模型与数据持久化卷）
├── requirements-server.txt  # 服务端 Python 依赖清单
├── .env.example             # 环境变量模板（复制为 .env 使用，切勿提交密钥）
├── glossary.example.json    # 自定义术语表示例
├── API_CONTRACT.md          # 三端统一 HTTP / SSE 接口契约
└── DEPLOY.md                # 本地 Windows、Linux GPU Docker 与 Nginx/Caddy HTTPS 部署指南
```

---

## 快速开始

### 1. 配置环境变量（后端）

复制模板并填写模型 API 信息（详见 [.env.example](./.env.example)）：

```powershell
Copy-Item .env.example .env
# 编辑 .env，填入 LLM_API_KEY / LLM_BASE_URL / LLM_MODEL
# 若对外网或局域网开放，务必设置强随机 HBTRANS_API_TOKEN 并将 HBTRANS_ALLOW_LOCAL_PATH 设为 false
```

### 2. 启动后端服务

- **本机 Windows 启动**（默认监听 `http://127.0.0.1:18765`）：
  ```powershell
  .\.venv\Scripts\python.exe run_server.py
  ```
- **Linux GPU 服务器 Docker 部署**（完整步骤与 HTTPS 反代配置见 [DEPLOY.md](./DEPLOY.md)）：
  ```bash
  docker compose up -d --build
  docker compose exec hbtrans mineru-kit models download --tier standard
  ```
- **运行后端自动化测试**：
  ```powershell
  .\.venv\Scripts\python.exe -m unittest discover -s tests -v
  ```

### 3. 构建与打包 Electron 桌面端

详细说明见 [desktop/README.md](./desktop/README.md)：

```powershell
cd desktop
npm install
npm run typecheck
npm run build
npm run dist:win   # 生成 Windows NSIS 安装包与 Portable 便携版到 desktop/release/
```

### 4. 开发与构建 Zotero 8/9/10 插件

详细说明见 [zotero-plugin/README.md](./zotero-plugin/README.md)：

```powershell
cd zotero-plugin
Copy-Item .env.example .env   # 配置本机 zotero.exe 与独立开发 profile 路径
npm install
npm run lint:check
npm run build                 # 生成 zotero-plugin/.scaffold/build/zotero-hbtrans.xpi
npm test                      # 在独立 Zotero 沙箱中运行真机集成测试
```

### 5. 命令行直接使用（可选）

```powershell
.\.venv\Scripts\python.exe translate.py path\to\paper.pdf -o output_dir --skip-references
```

---

## 安全与仓库约定

- **严禁提交密钥与运行数据**：`.env`、`zotero-plugin/.env`、`data/`、`*.sqlite3`、`sample/` 等已加入 `.gitignore`。
- **接口契约单一事实来源**：三端所有接口变更以 [API_CONTRACT.md](./API_CONTRACT.md) 为准。
