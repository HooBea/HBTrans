import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  shell,
} from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { detectLocalEngine, LocalBackendManager } from './localBackend';
import { inferDefaultLocalEngineDir, SettingsStore } from './settingsStore';
import { AppTray } from './tray';
import { ClientSettings, JsonImportResult, PickedFile, SaveResult } from './types';

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
let settingsStore: SettingsStore;
let localBackend: LocalBackendManager;
let appTray: AppTray | null = null;

function resolveAppIcon(): string {
  const candidates = [
    path.resolve(__dirname, '..', 'build', 'icon.png'),
    path.join(process.resourcesPath, 'build', 'icon.png'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return '';
}

function createMainWindow() {
  const settings = settingsStore.get();
  const iconPath = resolveAppIcon();

  mainWindow = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 1120,
    minHeight: 720,
    title: 'HBTrans',
    icon: iconPath ? nativeImage.createFromPath(iconPath) : undefined,
    backgroundColor: settings.theme === 'dark' ? '#0f1117' : '#f7f8fa',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('close', (event) => {
    const current = settingsStore.get();
    if (!isQuitting && current.minimizeToTray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.resolve(__dirname, '..', 'dist', 'index.html'));
  }
}

function registerIpcHandlers() {
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    userDataPath: app.getPath('userData'),
    platform: process.platform,
    defaultLocalDir: inferDefaultLocalEngineDir(),
    isPackaged: app.isPackaged,
  }));

  ipcMain.handle('settings:get', () => settingsStore.get());
  ipcMain.handle('settings:save', (_event, next: ClientSettings) => settingsStore.save(next));

  ipcMain.handle('dialog:pickPdfs', async (): Promise<PickedFile[]> => {
    const opts: Electron.OpenDialogOptions = {
      title: '选择待翻译的 PDF 学术文献',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, opts)
      : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) return [];
    return result.filePaths.map((filePath) => {
      let size = 0;
      try {
        size = fs.statSync(filePath).size;
      } catch {
        size = 0;
      }
      return {
        path: filePath,
        name: path.basename(filePath),
        size,
      };
    });
  });

  ipcMain.handle(
    'dialog:pickDirectory',
    async (_event, title?: string, defaultPath?: string): Promise<string | null> => {
      const opts: Electron.OpenDialogOptions = {
        title: title || '选择文件夹',
        defaultPath: defaultPath || undefined,
        properties: ['openDirectory'],
      };
      const result = mainWindow
        ? await dialog.showOpenDialog(mainWindow, opts)
        : await dialog.showOpenDialog(opts);
      if (result.canceled || result.filePaths.length === 0) return null;
      return result.filePaths[0];
    },
  );

  ipcMain.handle('fs:readLocalFile', async (_event, filePath: string): Promise<Uint8Array> => {
    const buf = await fs.promises.readFile(filePath);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  });

  ipcMain.handle(
    'fs:saveBuffer',
    async (
      _event,
      defaultName: string,
      data: Uint8Array,
      filters?: Array<{ name: string; extensions: string[] }>,
    ): Promise<SaveResult> => {
      const settings = settingsStore.get();
      const baseDir = settings.downloadDir || app.getPath('downloads');
      const opts: Electron.SaveDialogOptions = {
        title: '保存翻译产物',
        defaultPath: path.join(baseDir, defaultName),
        filters: filters && filters.length > 0 ? filters : undefined,
      };
      const result = mainWindow
        ? await dialog.showSaveDialog(mainWindow, opts)
        : await dialog.showSaveDialog(opts);
      if (result.canceled || !result.filePath) {
        return { saved: false, canceled: true };
      }
      try {
        await fs.promises.writeFile(result.filePath, Buffer.from(data));
        settingsStore.save({ ...settings, downloadDir: path.dirname(result.filePath) });
        return { saved: true, canceled: false, filePath: result.filePath };
      } catch (err) {
        return {
          saved: false,
          canceled: false,
          error: err instanceof Error ? err.message : '写入文件失败',
        };
      }
    },
  );

  ipcMain.handle(
    'fs:saveText',
    async (
      _event,
      defaultName: string,
      content: string,
      filters?: Array<{ name: string; extensions: string[] }>,
    ): Promise<SaveResult> => {
      const settings = settingsStore.get();
      const baseDir = settings.downloadDir || app.getPath('downloads');
      const opts: Electron.SaveDialogOptions = {
        title: '导出文件',
        defaultPath: path.join(baseDir, defaultName),
        filters: filters && filters.length > 0 ? filters : undefined,
      };
      const result = mainWindow
        ? await dialog.showSaveDialog(mainWindow, opts)
        : await dialog.showSaveDialog(opts);
      if (result.canceled || !result.filePath) {
        return { saved: false, canceled: true };
      }
      try {
        await fs.promises.writeFile(result.filePath, content, 'utf-8');
        settingsStore.save({ ...settings, downloadDir: path.dirname(result.filePath) });
        return { saved: true, canceled: false, filePath: result.filePath };
      } catch (err) {
        return {
          saved: false,
          canceled: false,
          error: err instanceof Error ? err.message : '导出失败',
        };
      }
    },
  );

  ipcMain.handle('fs:pickJsonFile', async (): Promise<JsonImportResult> => {
    const opts: Electron.OpenDialogOptions = {
      title: '导入 JSON 术语表',
      properties: ['openFile'],
      filters: [{ name: 'JSON 文件', extensions: ['json'] }],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, opts)
      : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true };
    }
    const filePath = result.filePaths[0];
    try {
      const content = await fs.promises.readFile(filePath, 'utf-8');
      return { canceled: false, filePath, content };
    } catch (err) {
      return {
        canceled: false,
        filePath,
        error: err instanceof Error ? err.message : '读取 JSON 失败',
      };
    }
  });

  ipcMain.handle('shell:showItemInFolder', (_event, filePath: string) => {
    shell.showItemInFolder(filePath);
  });

  ipcMain.handle('shell:openPath', (_event, filePath: string) => shell.openPath(filePath));

  ipcMain.handle('shell:openExternal', (_event, url: string) => shell.openExternal(url));

  ipcMain.handle('clipboard:writeText', (_event, text: string) => {
    clipboard.writeText(text);
    return true;
  });

  ipcMain.handle('backend:detect', (_event, engineDir: string, pythonOverride?: string) =>
    detectLocalEngine(engineDir, pythonOverride),
  );
  ipcMain.handle('backend:status', () => localBackend.getStatus());
  ipcMain.handle(
    'backend:start',
    (_event, engineDir: string, host: string, port: number, pythonOverride?: string) =>
      localBackend.start(engineDir, host, port, pythonOverride),
  );
  ipcMain.handle('backend:stop', () => localBackend.stop());
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('app.hbtrans.desktop');
    settingsStore = new SettingsStore();
    localBackend = new LocalBackendManager();
    localBackend.on('status', (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('backend:status', status);
      }
    });

    registerIpcHandlers();
    createMainWindow();

    appTray = new AppTray(
      () => mainWindow,
      settingsStore,
      () => {
        isQuitting = true;
      },
    );
    appTray.init();
  });

  app.on('before-quit', async () => {
    isQuitting = true;
    appTray?.destroy();
    await localBackend?.stop();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
