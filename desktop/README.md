# HBTrans Desktop (Electron + Vite + React + TypeScript)

HBTrans 桌面端是一款面向科研与学术阅读的独立 Windows 桌面应用，完全与 Python / CUDA 解耦：
- **远程服务器模式**：无 GPU 的轻薄本也可通过 HTTP/HTTPS + Bearer Token 直连实验室或云端 HBTrans GPU 服务器。
- **本机引擎模式**：若本机已部署 `run_server.py` 与 `.venv`，支持在桌面端内一键启停本机引擎，并在 localhost 上启用零拷贝直传。

## 目录结构
- `electron/`：Electron 主进程 (`main.ts`)、安全 IPC 预加载桥 (`preload.ts`)、系统托盘 (`tray.ts`)、本机引擎托管 (`localBackend.ts`)、配置持久化 (`settingsStore.ts`)
- `src/`：Vite + React + TypeScript 渲染进程（`api/client.ts`、`components/`、`pages/`、`styles/`、`types/`）
- `build/`：Windows 桌面与托盘图标（`icon.png`、`icon.ico`、`tray.png`）
- `electron-builder.yml`：NSIS 安装包与 Portable 绿色版打包配置

## 开发与构建
```powershell
cd C:\Users\Administrator\mineru-env\desktop

# 安装依赖（中国大陆网络建议设置 Electron 镜像加速）
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
npm install

# 类型检查
npm run typecheck

# 编译渲染进程与 Electron 主进程
npm run build

# 打包未压缩目录（快速验证）
npm run pack

# 构建 Windows NSIS 安装程序与 Portable 绿色版
npm run dist:win
```

产物位于 `desktop/release/` 目录。
