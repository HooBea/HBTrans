import { contextBridge, ipcRenderer, webUtils } from 'electron';
import {
  AppInfo,
  ClientSettings,
  JsonImportResult,
  LocalBackendDetection,
  LocalBackendStatus,
  PickedFile,
  SaveResult,
} from './types';

const api = {
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke('app:info'),

  getSettings: (): Promise<ClientSettings> => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings: ClientSettings): Promise<ClientSettings> =>
    ipcRenderer.invoke('settings:save', settings),

  pickPdfFiles: (): Promise<PickedFile[]> => ipcRenderer.invoke('dialog:pickPdfs'),
  pickDirectory: (title?: string, defaultPath?: string): Promise<string | null> =>
    ipcRenderer.invoke('dialog:pickDirectory', title, defaultPath),
  readLocalFile: (filePath: string): Promise<Uint8Array> =>
    ipcRenderer.invoke('fs:readLocalFile', filePath),

  saveBinaryFile: (
    defaultName: string,
    data: Uint8Array,
    filters?: Array<{ name: string; extensions: string[] }>,
  ): Promise<SaveResult> => ipcRenderer.invoke('fs:saveBuffer', defaultName, data, filters),

  saveTextFile: (
    defaultName: string,
    content: string,
    filters?: Array<{ name: string; extensions: string[] }>,
  ): Promise<SaveResult> => ipcRenderer.invoke('fs:saveText', defaultName, content, filters),

  pickJsonFile: (): Promise<JsonImportResult> => ipcRenderer.invoke('fs:pickJsonFile'),

  showItemInFolder: (filePath: string): Promise<void> =>
    ipcRenderer.invoke('shell:showItemInFolder', filePath),
  openPath: (filePath: string): Promise<string> => ipcRenderer.invoke('shell:openPath', filePath),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:openExternal', url),

  copyText: (text: string): Promise<boolean> => ipcRenderer.invoke('clipboard:writeText', text),

  detectLocalBackend: (
    engineDir: string,
    pythonOverride?: string,
  ): Promise<LocalBackendDetection> =>
    ipcRenderer.invoke('backend:detect', engineDir, pythonOverride),
  getLocalBackendStatus: (): Promise<LocalBackendStatus> => ipcRenderer.invoke('backend:status'),
  startLocalBackend: (
    engineDir: string,
    host: string,
    port: number,
    pythonOverride?: string,
  ): Promise<LocalBackendStatus> =>
    ipcRenderer.invoke('backend:start', engineDir, host, port, pythonOverride),
  stopLocalBackend: (): Promise<LocalBackendStatus> => ipcRenderer.invoke('backend:stop'),

  onLocalBackendStatus: (callback: (status: LocalBackendStatus) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: LocalBackendStatus) => {
      callback(status);
    };
    ipcRenderer.on('backend:status', listener);
    return () => ipcRenderer.removeListener('backend:status', listener);
  },

  onTrayCheckHealth: (callback: () => void): (() => void) => {
    const listener = () => callback();
    ipcRenderer.on('tray:checkHealth', listener);
    return () => ipcRenderer.removeListener('tray:checkHealth', listener);
  },

  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
};

contextBridge.exposeInMainWorld('hbtrans', api);

export type HBTransBridge = typeof api;
