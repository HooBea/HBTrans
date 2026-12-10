export type ServerMode = 'local' | 'remote';
export type ThemeMode = 'light' | 'dark' | 'system';
export type TranslationMode =
  | 'fixed'
  | 'reflow_bilingual'
  | 'reflow_translated'
  | 'bilingual_side'
  | 'bilingual_interleaved'
  | 'markdown';
export type OcrMode = 'auto' | 'ocr' | 'txt';

export interface ServerProfile {
  id: string;
  name: string;
  mode: ServerMode;
  url: string;
  token: string;
}

export interface DefaultTranslationOptions {
  modes: TranslationMode[];
  targetLang: string;
  skipReferences: boolean;
  autoGlossary: boolean;
  ocrMode: OcrMode;
  pages: string;
  fixedTranslateTables: boolean;
}

export interface ClientSettings {
  activeProfileId: string;
  profiles: ServerProfile[];
  localEngineDir: string;
  localPythonPath: string;
  localHost: string;
  localPort: number;
  minimizeToTray: boolean;
  theme: ThemeMode;
  defaultOptions: DefaultTranslationOptions;
  downloadDir: string;
}

export interface LocalBackendDetection {
  available: boolean;
  engineDir: string;
  pythonPath: string;
  serverScriptPath: string;
  reason?: string;
}

export interface LocalBackendStatus {
  state: 'stopped' | 'starting' | 'running' | 'error';
  pid: number | null;
  url: string;
  engineDir: string;
  logs: string[];
  lastError: string | null;
}

export interface PickedFile {
  path: string;
  name: string;
  size: number;
}

export interface SaveResult {
  saved: boolean;
  canceled: boolean;
  filePath?: string;
  error?: string;
}

export interface JsonImportResult {
  canceled: boolean;
  filePath?: string;
  content?: string;
  error?: string;
}

export interface AppInfo {
  version: string;
  userDataPath: string;
  platform: string;
  defaultLocalDir: string;
  isPackaged: boolean;
}
