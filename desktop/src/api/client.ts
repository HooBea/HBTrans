import {
  CreateTaskParams,
  DeleteTaskResponse,
  GlossaryPayload,
  HealthResponse,
  ServerConfig,
  ServerConfigUpdate,
  TaskListResponse,
  TaskRecord,
  TERMINAL_STATUSES,
} from '../types/api';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly detail?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ConnectionTestResult {
  online: boolean;
  health?: HealthResponse;
  authOk: boolean;
  authMessage: string;
  latencyMs: number;
  error?: string;
}

export class HBTransClient {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(baseUrl: string, token = '') {
    this.baseUrl = baseUrl.trim().replace(/\/+$/, '');
    this.token = token.trim();
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  getToken(): string {
    return this.token;
  }

  private authHeaders(extra?: HeadersInit): Headers {
    const headers = new Headers(extra);
    if (this.token) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }
    return headers;
  }

  private withTokenQuery(path: string, extraParams?: Record<string, string>): string {
    const url = new URL(`${this.baseUrl}${path}`);
    if (extraParams) {
      for (const [k, v] of Object.entries(extraParams)) {
        url.searchParams.set(k, v);
      }
    }
    if (this.token) {
      url.searchParams.set('token', this.token);
    }
    return url.toString();
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit = {},
    includeAuth = true,
  ): Promise<T> {
    const controller = new AbortController();
    const timeoutMs = init.method === 'POST' ? 120000 : 20000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = includeAuth ? this.authHeaders(init.headers) : new Headers(init.headers);
      const res = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        signal: init.signal ?? controller.signal,
      });

      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const data = (await res.json()) as { detail?: string };
          if (data && typeof data.detail === 'string') {
            detail = data.detail;
          }
        } catch {
          const txt = await res.text().catch(() => '');
          if (txt) detail = txt.slice(0, 200);
        }
        const msg =
          res.status === 401
            ? '鉴权失败 (401 Unauthorized)，请检查 API Token'
            : `${detail} (HTTP ${res.status})`;
        throw new ApiError(msg, res.status, detail);
      }
      return (await res.json()) as T;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new ApiError('请求超时，请检查服务端是否可达', 0);
      }
      throw new ApiError(
        err instanceof Error ? `无法连接服务端: ${err.message}` : '无法连接服务端',
        0,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async getHealth(): Promise<HealthResponse> {
    return this.requestJson<HealthResponse>('/api/v1/health', { method: 'GET' }, false);
  }

  async testConnection(): Promise<ConnectionTestResult> {
    const started = performance.now();
    try {
      const health = await this.getHealth();
      const latencyMs = Math.round(performance.now() - started);

      if (!health.auth_required && !this.token) {
        return {
          online: true,
          health,
          authOk: true,
          authMessage: '服务端未开启鉴权（开放访问）',
          latencyMs,
        };
      }

      try {
        await this.getConfig();
        return {
          online: true,
          health,
          authOk: true,
          authMessage: health.auth_required ? 'Bearer Token 鉴权通过' : '连接与配置读写正常',
          latencyMs,
        };
      } catch (authErr) {
        const is401 = authErr instanceof ApiError && authErr.status === 401;
        return {
          online: true,
          health,
          authOk: false,
          authMessage: is401
            ? '服务端要求鉴权，当前 API Token 无效或未填写'
            : authErr instanceof Error
              ? authErr.message
              : '鉴权校验失败',
          latencyMs,
        };
      }
    } catch (err) {
      return {
        online: false,
        authOk: false,
        authMessage: '未连接',
        latencyMs: Math.round(performance.now() - started),
        error: err instanceof Error ? err.message : '连接失败',
      };
    }
  }

  async getConfig(): Promise<ServerConfig> {
    return this.requestJson<ServerConfig>('/api/v1/config', { method: 'GET' });
  }

  async updateConfig(patch: ServerConfigUpdate): Promise<ServerConfig> {
    return this.requestJson<ServerConfig>('/api/v1/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  }

  async getGlossary(): Promise<GlossaryPayload> {
    return this.requestJson<GlossaryPayload>('/api/v1/glossary', { method: 'GET' });
  }

  async updateGlossary(glossary: Record<string, string>): Promise<GlossaryPayload> {
    return this.requestJson<GlossaryPayload>('/api/v1/glossary', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glossary }),
    });
  }

  async listTasks(limit = 50, offset = 0): Promise<TaskListResponse> {
    return this.requestJson<TaskListResponse>(
      `/api/v1/tasks?limit=${limit}&offset=${offset}`,
      { method: 'GET' },
    );
  }

  async getTask(taskId: string): Promise<TaskRecord> {
    return this.requestJson<TaskRecord>(`/api/v1/tasks/${encodeURIComponent(taskId)}`, {
      method: 'GET',
    });
  }

  async createTask(params: CreateTaskParams): Promise<TaskRecord> {
    const form = new FormData();
    if (params.file) {
      form.append('file', params.file, params.filename || (params.file instanceof File ? params.file.name : 'paper.pdf'));
    } else if (params.local_path) {
      form.append('local_path', params.local_path);
    }

    form.append('modes', JSON.stringify(params.modes));
    if (params.target_lang) form.append('target_lang', params.target_lang);
    if (params.pages && params.pages.trim()) form.append('pages', params.pages.trim());
    if (params.skip_references !== undefined) {
      form.append('skip_references', params.skip_references ? 'true' : 'false');
    }
    if (params.fixed_translate_tables !== undefined) {
      form.append('fixed_translate_tables', params.fixed_translate_tables ? 'true' : 'false');
    }
    if (params.mineru_ocr_mode) {
      form.append('mineru_ocr_mode', params.mineru_ocr_mode);
    }
    if (params.auto_glossary !== undefined) {
      form.append('auto_glossary', params.auto_glossary ? 'true' : 'false');
    }
    if (params.glossary_json && Object.keys(params.glossary_json).length > 0) {
      form.append('glossary_json', JSON.stringify(params.glossary_json));
    }
    if (params.force_parse !== undefined) {
      form.append('force_parse', params.force_parse ? 'true' : 'false');
    }
    if (params.use_cache !== undefined) {
      form.append('use_cache', params.use_cache ? 'true' : 'false');
    }
    if (params.mock !== undefined) {
      form.append('mock', params.mock ? 'true' : 'false');
    }
    form.append('source_client', params.source_client || 'desktop');
    if (params.source_meta) {
      form.append('source_meta', JSON.stringify(params.source_meta));
    }

    return this.requestJson<TaskRecord>('/api/v1/tasks', {
      method: 'POST',
      body: form,
    });
  }

  async cancelTask(taskId: string): Promise<TaskRecord> {
    return this.requestJson<TaskRecord>(`/api/v1/tasks/${encodeURIComponent(taskId)}/cancel`, {
      method: 'POST',
    });
  }

  async deleteTask(taskId: string): Promise<DeleteTaskResponse> {
    return this.requestJson<DeleteTaskResponse>(`/api/v1/tasks/${encodeURIComponent(taskId)}`, {
      method: 'DELETE',
    });
  }

  getArtifactUrl(taskId: string, artifactKey: string, download = false): string {
    return this.withTokenQuery(
      `/api/v1/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(artifactKey)}`,
      download ? { download: '1' } : undefined,
    );
  }

  async fetchArtifactArrayBuffer(taskId: string, artifactKey: string): Promise<ArrayBuffer> {
    const res = await fetch(
      `${this.baseUrl}/api/v1/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(artifactKey)}`,
      {
        method: 'GET',
        headers: this.authHeaders(),
      },
    );
    if (!res.ok) {
      throw new ApiError(`获取文件失败 (HTTP ${res.status})`, res.status);
    }
    return res.arrayBuffer();
  }

  async fetchArtifactText(taskId: string, artifactKey: string): Promise<string> {
    const res = await fetch(
      `${this.baseUrl}/api/v1/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(artifactKey)}`,
      {
        method: 'GET',
        headers: this.authHeaders(),
      },
    );
    if (!res.ok) {
      throw new ApiError(`获取文本失败 (HTTP ${res.status})`, res.status);
    }
    return res.text();
  }

  /**
   * Subscribe to task updates via SSE (`GET /api/v1/tasks/{task_id}/events`)
   * with automatic polling fallback if SSE fails or disconnects prematurely.
   */
  subscribeTaskEvents(
    taskId: string,
    onUpdate: (task: TaskRecord) => void,
    onError?: (err: Error) => void,
  ): () => void {
    let closed = false;
    let es: EventSource | null = null;
    let pollTimer: number | null = null;

    const cleanup = () => {
      closed = true;
      if (es) {
        es.close();
        es = null;
      }
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const handleRecord = (record: TaskRecord) => {
      if (closed) return;
      onUpdate(record);
      if (TERMINAL_STATUSES.has(record.status)) {
        cleanup();
      }
    };

    const startPollingFallback = () => {
      if (closed || pollTimer !== null) return;
      if (es) {
        es.close();
        es = null;
      }
      const tick = async () => {
        if (closed) return;
        try {
          const rec = await this.getTask(taskId);
          handleRecord(rec);
        } catch (err) {
          onError?.(err instanceof Error ? err : new Error('轮询任务状态失败'));
        }
      };
      void tick();
      pollTimer = window.setInterval(() => {
        void tick();
      }, 1500);
    };

    try {
      const sseUrl = this.withTokenQuery(`/api/v1/tasks/${encodeURIComponent(taskId)}/events`);
      es = new EventSource(sseUrl);

      const parseEvent = (event: MessageEvent) => {
        try {
          const parsed = JSON.parse(event.data) as TaskRecord;
          handleRecord(parsed);
        } catch {
          // ignore non-JSON heartbeat/comment frames
        }
      };

      es.addEventListener('update', parseEvent as EventListener);
      es.onmessage = parseEvent;
      es.onerror = () => {
        if (!closed) {
          startPollingFallback();
        }
      };
    } catch {
      startPollingFallback();
    }

    return cleanup;
  }
}
