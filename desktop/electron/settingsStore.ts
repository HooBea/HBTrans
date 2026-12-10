import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { ClientSettings } from './types';

export function inferDefaultLocalEngineDir(): string {
  const candidates = [
    path.resolve(__dirname, '..', '..'),
    path.resolve(process.cwd(), '..'),
    process.cwd(),
    path.resolve(path.dirname(process.execPath), '..'),
    path.resolve(path.dirname(process.execPath), '..', '..'),
    path.resolve(path.dirname(process.execPath), '..', '..', '..'),
  ];

  for (const dir of candidates) {
    try {
      if (
        fs.existsSync(path.join(dir, 'run_server.py')) &&
        (fs.existsSync(path.join(dir, '.venv', 'Scripts', 'python.exe')) ||
          fs.existsSync(path.join(dir, '.venv', 'bin', 'python')))
      ) {
        return dir;
      }
    } catch {
      // ignore inaccessible paths
    }
  }
  return '';
}

export function createDefaultSettings(): ClientSettings {
  return {
    activeProfileId: 'local-default',
    profiles: [
      {
        id: 'local-default',
        name: '本机节点',
        mode: 'local',
        url: 'http://127.0.0.1:18765',
        token: '',
      },
      {
        id: 'lab-gpu',
        name: '实验室 GPU 服务器',
        mode: 'remote',
        url: 'http://192.168.1.100:18765',
        token: '',
      },
    ],
    localEngineDir: inferDefaultLocalEngineDir(),
    localPythonPath: '',
    localHost: '127.0.0.1',
    localPort: 18765,
    minimizeToTray: true,
    theme: 'light',
    defaultOptions: {
      modes: ['fixed', 'reflow_bilingual'],
      targetLang: '简体中文',
      skipReferences: true,
      autoGlossary: true,
      ocrMode: 'auto',
      pages: 'all',
      fixedTranslateTables: false,
    },
    downloadDir: '',
  };
}

export class SettingsStore {
  private filePath: string;
  private cache: ClientSettings | null = null;

  constructor() {
    this.filePath = path.join(app.getPath('userData'), 'settings.json');
  }

  getPath(): string {
    return this.filePath;
  }

  get(): ClientSettings {
    if (this.cache) {
      return this.cache;
    }
    const defaults = createDefaultSettings();
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<ClientSettings>;
        const merged: ClientSettings = {
          ...defaults,
          ...parsed,
          profiles:
            Array.isArray(parsed.profiles) && parsed.profiles.length > 0
              ? parsed.profiles
              : defaults.profiles,
          defaultOptions: {
            ...defaults.defaultOptions,
            ...(parsed.defaultOptions ?? {}),
          },
        };
        if (!merged.profiles.some((p) => p.id === merged.activeProfileId)) {
          merged.activeProfileId = merged.profiles[0].id;
        }
        this.cache = merged;
        return merged;
      }
    } catch {
      // fallback to defaults if corrupt
    }
    this.cache = defaults;
    return defaults;
  }

  save(next: ClientSettings): ClientSettings {
    const defaults = createDefaultSettings();
    const sanitized: ClientSettings = {
      ...defaults,
      ...next,
      profiles:
        Array.isArray(next.profiles) && next.profiles.length > 0
          ? next.profiles
          : defaults.profiles,
      defaultOptions: {
        ...defaults.defaultOptions,
        ...(next.defaultOptions ?? {}),
      },
    };
    if (!sanitized.profiles.some((p) => p.id === sanitized.activeProfileId)) {
      sanitized.activeProfileId = sanitized.profiles[0].id;
    }

    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(sanitized, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
    this.cache = sanitized;
    return sanitized;
  }
}
