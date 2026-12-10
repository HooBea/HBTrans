import { app, BrowserWindow, Menu, nativeImage, Notification, Tray } from 'electron';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import { SettingsStore } from './settingsStore';

function resolveIconPath(): string {
  const candidates = [
    path.resolve(__dirname, '..', 'build', 'tray.png'),
    path.resolve(__dirname, '..', 'build', 'icon.png'),
    path.join(process.resourcesPath, 'build', 'tray.png'),
    path.join(process.resourcesPath, 'build', 'icon.png'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return '';
}

function checkHealthRaw(serverUrl: string): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve) => {
    try {
      const target = `${serverUrl.replace(/\/+$/, '')}/api/v1/health`;
      const mod = target.startsWith('https://') ? https : http;
      const req = mod.get(target, { timeout: 3000 }, (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk.toString('utf-8');
        });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            try {
              const data = JSON.parse(body) as {
                version?: string;
                gpu_name?: string;
                default_model?: string;
              };
              const gpu = data.gpu_name || 'CPU 模式';
              resolve({
                ok: true,
                text: `在线 v${data.version ?? '1.0'} · ${gpu} · ${data.default_model ?? ''}`,
              });
            } catch {
              resolve({ ok: true, text: '后端在线' });
            }
          } else {
            resolve({ ok: false, text: `HTTP ${res.statusCode}` });
          }
        });
      });
      req.on('error', (err) => resolve({ ok: false, text: err.message }));
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, text: '连接超时' });
      });
    } catch (err) {
      resolve({ ok: false, text: err instanceof Error ? err.message : '未知错误' });
    }
  });
}

export class AppTray {
  private tray: Tray | null = null;

  constructor(
    private getWindow: () => BrowserWindow | null,
    private settingsStore: SettingsStore,
    private onQuit: () => void,
  ) {}

  init() {
    const iconPath = resolveIconPath();
    const icon = iconPath
      ? nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
      : nativeImage.createEmpty();

    this.tray = new Tray(icon);
    this.tray.setToolTip('HBTrans — 学术文献翻译工作台');

    const showMainWindow = () => {
      const win = this.getWindow();
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    };

    const rebuildMenu = (statusLine = '点击检查后端状态') => {
      if (!this.tray) return;
      const menu = Menu.buildFromTemplate([
        {
          label: '打开主窗口',
          click: showMainWindow,
        },
        {
          label: `检查后端状态 (${statusLine})`,
          click: async () => {
            const settings = this.settingsStore.get();
            const active =
              settings.profiles.find((p) => p.id === settings.activeProfileId) ||
              settings.profiles[0];
            const res = await checkHealthRaw(active.url);
            rebuildMenu(res.ok ? '在线' : '离线');
            if (Notification.isSupported()) {
              new Notification({
                title: `HBTrans · ${active.name}`,
                body: res.ok ? res.text : `后端离线 (${res.text})`,
              }).show();
            }
            const win = this.getWindow();
            if (win && !win.isDestroyed()) {
              win.webContents.send('tray:checkHealth');
            }
          },
        },
        { type: 'separator' },
        {
          label: '退出 HBTrans',
          click: () => {
            this.onQuit();
            app.quit();
          },
        },
      ]);
      this.tray.setContextMenu(menu);
    };

    rebuildMenu();
    this.tray.on('click', showMainWindow);
    this.tray.on('double-click', showMainWindow);
  }

  destroy() {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}
