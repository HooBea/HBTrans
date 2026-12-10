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

export type TaskStatus =
  | 'queued'
  | 'parsing'
  | 'glossary'
  | 'translating'
  | 'rendering'
  | 'completed'
  | 'failed'
  | 'cancelled';

export const TERMINAL_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'completed',
  'failed',
  'cancelled',
]);

export const MODE_META: Array<{
  id: TranslationMode;
  label: string;
  shortLabel: string;
  desc: string;
  artifactKey: string;
}> = [
  {
    id: 'fixed',
    label: '原版排版译文',
    shortLabel: '原版译文',
    desc: '精准保留原论文双栏/图表/公式版式',
    artifactKey: 'fixed_translated_pdf',
  },
  {
    id: 'reflow_bilingual',
    label: '流式双语重排',
    shortLabel: '流式双语',
    desc: 'Typst 出版级重排，英中逐段对照',
    artifactKey: 'reflow_bilingual_pdf',
  },
  {
    id: 'bilingual_side',
    label: '左右对照双语',
    shortLabel: '左右对照',
    desc: '左栏原文与右栏译文并排合成',
    artifactKey: 'bilingual_side_pdf',
  },
  {
    id: 'reflow_translated',
    label: '流式纯译文',
    shortLabel: '流式纯译文',
    desc: 'Typst 重排沉浸式纯中文阅读',
    artifactKey: 'reflow_translated_pdf',
  },
  {
    id: 'bilingual_interleaved',
    label: '逐页交替',
    shortLabel: '逐页交替',
    desc: '原文页与译文页交替排列',
    artifactKey: 'bilingual_interleaved_pdf',
  },
  {
    id: 'markdown',
    label: 'Markdown',
    shortLabel: 'Markdown',
    desc: '导出双语与纯译文 Markdown 文档',
    artifactKey: 'markdown_bilingual',
  },
];

export const ARTIFACT_LABELS: Record<string, string> = {
  source_pdf: '原版 PDF',
  fixed_translated_pdf: '原版译文 PDF',
  reflow_bilingual_pdf: '流式双语 PDF',
  bilingual_side_pdf: '左右对照 PDF',
  reflow_translated_pdf: '流式纯译文 PDF',
  bilingual_interleaved_pdf: '逐页交替 PDF',
  markdown_bilingual: '双语 Markdown',
  markdown_translated: '纯译文 Markdown',
  glossary_json: '术语 JSON',
  structured_json: '结构化 JSON',
};

export const PRIMARY_ARTIFACT_ORDER: string[] = [
  'fixed_translated_pdf',
  'reflow_bilingual_pdf',
  'bilingual_side_pdf',
  'reflow_translated_pdf',
  'bilingual_interleaved_pdf',
  'markdown_bilingual',
  'markdown_translated',
];

export interface HealthResponse {
  status: string;
  service: string;
  version: string;
  auth_required: boolean;
  gpu_available: boolean;
  gpu_name: string | null;
  default_model: string;
  default_target_lang: string;
  queue_pending: number;
  queue_running: number;
  allow_local_path: boolean;
}

export interface ServerConfig {
  base_url: string;
  model: string;
  target_lang: string;
  concurrency: number;
  temperature: number;
  timeout: number;
  auto_glossary: boolean;
  skip_references: boolean;
  fixed_translate_tables: boolean;
  mineru_tier: string;
  mineru_ocr_mode: OcrMode;
  api_key_configured: boolean;
  api_key_preview: string;
  allow_local_path: boolean;
}

export interface ServerConfigUpdate {
  base_url?: string;
  model?: string;
  api_key?: string;
  target_lang?: string;
  concurrency?: number;
  temperature?: number;
  timeout?: number;
  auto_glossary?: boolean;
  skip_references?: boolean;
  fixed_translate_tables?: boolean;
  mineru_tier?: string;
  mineru_ocr_mode?: OcrMode;
}

export interface GlossaryPayload {
  glossary: Record<string, string>;
}

export interface ArtifactInfo {
  key: string;
  filename: string;
  size: number;
  content_type: string;
  url: string;
}

export interface TaskRecord {
  task_id: string;
  filename: string;
  status: TaskStatus;
  progress: number;
  stage_message: string;
  modes: TranslationMode[];
  target_lang: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  elapsed_sec: number;
  error: string | null;
  source_client: string;
  source_meta: Record<string, unknown>;
  stats: Record<string, unknown> | null;
  glossary: Record<string, string>;
  artifacts: Record<string, ArtifactInfo>;
  logs: string[];
}

export interface TaskListResponse {
  tasks: TaskRecord[];
  total: number;
}

export interface DeleteTaskResponse {
  deleted: boolean;
  task_id: string;
}

export interface CreateTaskParams {
  file?: File | Blob;
  filename?: string;
  local_path?: string;
  modes: TranslationMode[];
  target_lang?: string;
  pages?: string;
  skip_references?: boolean;
  fixed_translate_tables?: boolean;
  mineru_ocr_mode?: OcrMode;
  auto_glossary?: boolean;
  glossary_json?: Record<string, string>;
  force_parse?: boolean;
  use_cache?: boolean;
  mock?: boolean;
  source_client?: string;
  source_meta?: Record<string, unknown>;
}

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

export interface HBTransBridge {
  getAppInfo: () => Promise<AppInfo>;
  getSettings: () => Promise<ClientSettings>;
  saveSettings: (settings: ClientSettings) => Promise<ClientSettings>;
  pickPdfFiles: () => Promise<PickedFile[]>;
  pickDirectory: (title?: string, defaultPath?: string) => Promise<string | null>;
  readLocalFile: (filePath: string) => Promise<Uint8Array>;
  saveBinaryFile: (
    defaultName: string,
    data: Uint8Array,
    filters?: Array<{ name: string; extensions: string[] }>,
  ) => Promise<SaveResult>;
  saveTextFile: (
    defaultName: string,
    content: string,
    filters?: Array<{ name: string; extensions: string[] }>,
  ) => Promise<SaveResult>;
  pickJsonFile: () => Promise<JsonImportResult>;
  showItemInFolder: (filePath: string) => Promise<void>;
  openPath: (filePath: string) => Promise<string>;
  openExternal: (url: string) => Promise<void>;
  copyText: (text: string) => Promise<boolean>;
  detectLocalBackend: (
    engineDir: string,
    pythonOverride?: string,
  ) => Promise<LocalBackendDetection>;
  getLocalBackendStatus: () => Promise<LocalBackendStatus>;
  startLocalBackend: (
    engineDir: string,
    host: string,
    port: number,
    pythonOverride?: string,
  ) => Promise<LocalBackendStatus>;
  stopLocalBackend: () => Promise<LocalBackendStatus>;
  onLocalBackendStatus: (callback: (status: LocalBackendStatus) => void) => () => void;
  onTrayCheckHealth: (callback: () => void) => () => void;
  getPathForFile: (file: File) => string;
}

declare global {
  interface Window {
    hbtrans?: HBTransBridge;
  }
}
