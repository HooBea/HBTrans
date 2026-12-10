export type PdfTranslationMode =
  "fixed" | "reflow_bilingual" | "bilingual_side" | "reflow_translated";

export type TranslationMode =
  PdfTranslationMode | "bilingual_interleaved" | "markdown";

export type OcrMode = "auto" | "ocr" | "txt";

export type AttachMode = "import" | "link";

export type TaskStatus =
  | "queued"
  | "parsing"
  | "glossary"
  | "translating"
  | "rendering"
  | "completed"
  | "failed"
  | "cancelled";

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

export interface ServerConfigResponse {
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
  modes: string[];
  target_lang: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  elapsed_sec: number;
  error: string | null;
  source_client: string | null;
  source_meta: Record<string, unknown>;
  stats: Record<string, unknown> | null;
  glossary: Record<string, string>;
  artifacts: Record<string, ArtifactInfo>;
  logs: string[];
}

export interface CreateTaskOptions {
  filename: string;
  fileBytes: Uint8Array;
  modes: TranslationMode[];
  targetLang: string;
  skipReferences: boolean;
  ocrMode: OcrMode;
  autoGlossary?: boolean;
  mock?: boolean;
  sourceMeta?: Record<string, unknown>;
}

export interface ConnectionTestResult {
  health: HealthResponse;
  config?: ServerConfigResponse;
  authStatus: "not_required" | "ok" | "missing" | "invalid";
}

export type ApiErrorCode =
  "offline" | "unauthorized" | "server" | "invalid_response";

export class ApiError extends Error {
  public readonly code: ApiErrorCode;
  public readonly status?: number;
  public readonly detail?: string;
  public readonly url?: string;

  constructor(
    code: ApiErrorCode,
    message: string,
    opts?: { status?: number; detail?: string; url?: string },
  ) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = opts?.status;
    this.detail = opts?.detail;
    this.url = opts?.url;
  }
}

export const DEFAULT_SERVER_URL = "http://127.0.0.1:18765";

export const MODE_TO_ARTIFACT_KEY: Record<PdfTranslationMode, string> = {
  fixed: "fixed_translated_pdf",
  reflow_bilingual: "reflow_bilingual_pdf",
  bilingual_side: "bilingual_side_pdf",
  reflow_translated: "reflow_translated_pdf",
};

export function normalizeServerUrl(raw?: string): string {
  const trimmed = (raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) {
    return DEFAULT_SERVER_URL;
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return trimmed;
}

function getTextEncoder(): TextEncoder {
  const globalCtor = (
    globalThis as unknown as { TextEncoder?: new () => TextEncoder }
  ).TextEncoder;
  if (globalCtor) {
    return new globalCtor();
  }
  const winCtor = (
    Zotero.getMainWindow() as unknown as { TextEncoder: new () => TextEncoder }
  ).TextEncoder;
  return new winCtor();
}

function getTextDecoder(): TextDecoder {
  const globalCtor = (
    globalThis as unknown as {
      TextDecoder?: new (label?: string) => TextDecoder;
    }
  ).TextDecoder;
  if (globalCtor) {
    return new globalCtor("utf-8");
  }
  const winCtor = (
    Zotero.getMainWindow() as unknown as {
      TextDecoder: new (label?: string) => TextDecoder;
    }
  ).TextDecoder;
  return new winCtor("utf-8");
}

function sanitizeHeaderFilename(name: string): string {
  return name.replace(/[\r\n"]/g, "_").trim() || "document.pdf";
}

/**
 * Build a standards-compliant RFC 7578 multipart/form-data payload as Uint8Array.
 * Avoids cross-compartment Blob/FormData XrayWrapper issues inside Gecko sandboxes.
 */
export function buildMultipartBody(
  fields: Record<string, string>,
  file: {
    fieldName: string;
    filename: string;
    contentType: string;
    data: Uint8Array;
  },
): { body: Uint8Array; contentType: string } {
  const encoder = getTextEncoder();
  const boundary = `----HBTransBoundary${Date.now().toString(36)}${Math.random()
    .toString(36)
    .slice(2, 10)}`;

  const chunks: Uint8Array[] = [];
  const pushStr = (s: string) => chunks.push(encoder.encode(s));

  for (const [key, value] of Object.entries(fields)) {
    pushStr(`--${boundary}\r\n`);
    pushStr(`Content-Disposition: form-data; name="${key}"\r\n\r\n`);
    pushStr(`${value}\r\n`);
  }

  const safeFilename = sanitizeHeaderFilename(file.filename);
  const encodedFilename = encodeURIComponent(safeFilename);
  pushStr(`--${boundary}\r\n`);
  pushStr(
    `Content-Disposition: form-data; name="${file.fieldName}"; filename="${safeFilename}"; filename*=UTF-8''${encodedFilename}\r\n`,
  );
  pushStr(`Content-Type: ${file.contentType}\r\n\r\n`);
  chunks.push(file.data);
  pushStr(`\r\n--${boundary}--\r\n`);

  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.byteLength;
  }
  const body = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    body,
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function buildAuthHeaders(
  apiToken?: string,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  const token = (apiToken || "").trim();
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

/**
 * Convert an XHR binary response (which in Gecko/Zotero 8-10 may be an
 * ArrayBuffer or TypedArray created in another JS compartment/realm) into a
 * local-realm Uint8Array.
 */
export function toUint8Array(resp: unknown): Uint8Array | null {
  if (!resp || typeof resp !== "object") {
    return null;
  }
  if (ArrayBuffer.isView(resp)) {
    return new Uint8Array(
      new Uint8Array(resp.buffer, resp.byteOffset, resp.byteLength),
    );
  }
  const tag = Object.prototype.toString.call(resp);
  if (
    tag === "[object ArrayBuffer]" ||
    typeof (resp as { byteLength?: unknown }).byteLength === "number"
  ) {
    return new Uint8Array(new Uint8Array(resp as ArrayBufferLike));
  }
  return null;
}

function extractResponseText(
  xhr: XMLHttpRequest,
  isArrayBuffer: boolean,
): string {
  if (isArrayBuffer) {
    const bytes = toUint8Array(xhr.response);
    if (bytes) {
      return getTextDecoder().decode(bytes);
    }
    return "";
  }
  return typeof xhr.responseText === "string" ? xhr.responseText : "";
}

function parseErrorDetail(bodyText: string, statusText: string): string {
  const trimmed = bodyText.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as { detail?: unknown };
      if (typeof parsed.detail === "string" && parsed.detail.trim()) {
        return parsed.detail.trim();
      }
      if (parsed.detail !== undefined) {
        return JSON.stringify(parsed.detail);
      }
    } catch {
      return trimmed.slice(0, 300);
    }
  }
  return statusText || "Unknown error";
}

async function sendRequest(
  method: string,
  url: string,
  options: {
    headers?: Record<string, string>;
    body?: string | Uint8Array;
    responseType?: "arraybuffer";
    timeout?: number;
  } = {},
): Promise<XMLHttpRequest> {
  let xhr: XMLHttpRequest;
  try {
    xhr = await Zotero.HTTP.request(method, url, {
      headers: options.headers,
      body: options.body,
      responseType: options.responseType,
      noCache: true,
      successCodes: false,
      timeout: options.timeout ?? 20000,
      errorDelayMax: 0,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ApiError("offline", msg, { url });
  }

  if (xhr.status === 0) {
    throw new ApiError("offline", "Network unreachable", { url, status: 0 });
  }

  return xhr;
}

function parseJsonResponse<T>(
  xhr: XMLHttpRequest,
  url: string,
  allowedStatuses: number[] = [200],
): T {
  const text = extractResponseText(xhr, false);
  if (xhr.status === 401) {
    throw new ApiError("unauthorized", parseErrorDetail(text, xhr.statusText), {
      status: 401,
      detail: parseErrorDetail(text, xhr.statusText),
      url,
    });
  }
  if (!allowedStatuses.includes(xhr.status)) {
    const detail = parseErrorDetail(text, xhr.statusText);
    throw new ApiError("server", detail, {
      status: xhr.status,
      detail,
      url,
    });
  }

  try {
    return JSON.parse(text) as T;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ApiError("invalid_response", `Invalid JSON response: ${msg}`, {
      status: xhr.status,
      url,
    });
  }
}

export async function getHealth(serverUrl: string): Promise<HealthResponse> {
  const base = normalizeServerUrl(serverUrl);
  const url = `${base}/api/v1/health`;
  const xhr = await sendRequest("GET", url, { timeout: 10000 });
  return parseJsonResponse<HealthResponse>(xhr, url, [200]);
}

export async function getConfig(
  serverUrl: string,
  apiToken?: string,
): Promise<ServerConfigResponse> {
  const base = normalizeServerUrl(serverUrl);
  const url = `${base}/api/v1/config`;
  const xhr = await sendRequest("GET", url, {
    headers: buildAuthHeaders(apiToken),
    timeout: 10000,
  });
  return parseJsonResponse<ServerConfigResponse>(xhr, url, [200]);
}

export async function testConnection(
  serverUrl: string,
  apiToken?: string,
): Promise<ConnectionTestResult> {
  const health = await getHealth(serverUrl);
  const trimmedToken = (apiToken || "").trim();

  if (!health.auth_required && !trimmedToken) {
    return {
      health,
      authStatus: "not_required",
    };
  }

  if (health.auth_required && !trimmedToken) {
    return {
      health,
      authStatus: "missing",
    };
  }

  try {
    const config = await getConfig(serverUrl, trimmedToken);
    return {
      health,
      config,
      authStatus: "ok",
    };
  } catch (err) {
    if (err instanceof ApiError && err.code === "unauthorized") {
      return {
        health,
        authStatus: "invalid",
      };
    }
    throw err;
  }
}

export async function createTask(
  serverUrl: string,
  apiToken: string | undefined,
  opts: CreateTaskOptions,
): Promise<TaskRecord> {
  const base = normalizeServerUrl(serverUrl);
  const url = `${base}/api/v1/tasks`;

  const fields: Record<string, string> = {
    modes: JSON.stringify(opts.modes),
    target_lang: opts.targetLang,
    skip_references: String(opts.skipReferences),
    mineru_ocr_mode: opts.ocrMode,
    auto_glossary: String(opts.autoGlossary ?? true),
    source_client: "zotero",
    source_meta: JSON.stringify(opts.sourceMeta ?? {}),
  };
  if (opts.mock !== undefined) {
    fields.mock = String(opts.mock);
  }

  const { body, contentType } = buildMultipartBody(fields, {
    fieldName: "file",
    filename: opts.filename,
    contentType: "application/pdf",
    data: opts.fileBytes,
  });

  const xhr = await sendRequest("POST", url, {
    headers: buildAuthHeaders(apiToken, { "Content-Type": contentType }),
    body,
    timeout: 180000,
  });

  return parseJsonResponse<TaskRecord>(xhr, url, [200, 201, 202]);
}

export async function getTask(
  serverUrl: string,
  apiToken: string | undefined,
  taskId: string,
): Promise<TaskRecord> {
  const base = normalizeServerUrl(serverUrl);
  const url = `${base}/api/v1/tasks/${encodeURIComponent(taskId)}`;
  const xhr = await sendRequest("GET", url, {
    headers: buildAuthHeaders(apiToken),
    timeout: 15000,
  });
  return parseJsonResponse<TaskRecord>(xhr, url, [200]);
}

export async function cancelTask(
  serverUrl: string,
  apiToken: string | undefined,
  taskId: string,
): Promise<TaskRecord> {
  const base = normalizeServerUrl(serverUrl);
  const url = `${base}/api/v1/tasks/${encodeURIComponent(taskId)}/cancel`;
  const xhr = await sendRequest("POST", url, {
    headers: buildAuthHeaders(apiToken),
    timeout: 15000,
  });
  return parseJsonResponse<TaskRecord>(xhr, url, [200]);
}

export async function downloadArtifactBytes(
  serverUrl: string,
  apiToken: string | undefined,
  taskId: string,
  artifactKey: string,
): Promise<Uint8Array> {
  const base = normalizeServerUrl(serverUrl);
  const url = `${base}/api/v1/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(artifactKey)}?download=1`;
  const xhr = await sendRequest("GET", url, {
    headers: buildAuthHeaders(apiToken),
    responseType: "arraybuffer",
    timeout: 180000,
  });

  if (xhr.status === 401) {
    const text = extractResponseText(xhr, true);
    throw new ApiError("unauthorized", parseErrorDetail(text, xhr.statusText), {
      status: 401,
      detail: parseErrorDetail(text, xhr.statusText),
      url,
    });
  }
  if (xhr.status !== 200) {
    const text = extractResponseText(xhr, true);
    const detail = parseErrorDetail(text, xhr.statusText);
    throw new ApiError("server", detail, {
      status: xhr.status,
      detail,
      url,
    });
  }

  const bytes = toUint8Array(xhr.response);
  if (!bytes) {
    throw new ApiError(
      "invalid_response",
      "Expected binary artifact response",
      {
        status: xhr.status,
        url,
      },
    );
  }

  return bytes;
}

export async function downloadArtifactText(
  serverUrl: string,
  apiToken: string | undefined,
  taskId: string,
  artifactKey: string,
): Promise<string> {
  const bytes = await downloadArtifactBytes(
    serverUrl,
    apiToken,
    taskId,
    artifactKey,
  );
  return getTextDecoder().decode(bytes);
}
