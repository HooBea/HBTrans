import React, { useMemo, useRef, useState } from 'react';
import {
  Upload,
  FolderOpen,
  FileText,
  X,
  Play,
  RefreshCw,
  Columns2,
  Download,
  Trash2,
  StopCircle,
  ChevronDown,
  ChevronUp,
  Search,
  Sparkles,
  BookOpen,
} from 'lucide-react';
import { HBTransClient } from '../api/client';
import { StatusBadge } from '../components/StatusBadge';
import {
  ARTIFACT_LABELS,
  ClientSettings,
  HealthResponse,
  MODE_META,
  OcrMode,
  PRIMARY_ARTIFACT_ORDER,
  TaskRecord,
  TERMINAL_STATUSES,
  TranslationMode,
} from '../types/api';

interface StagedPdf {
  id: string;
  name: string;
  size: number;
  file?: File;
  localPath?: string;
}

interface TranslatePageProps {
  client: HBTransClient;
  settings: ClientSettings;
  onUpdateSettings: (next: ClientSettings) => Promise<void>;
  health: HealthResponse | null;
  tasks: TaskRecord[];
  loadingTasks: boolean;
  onRefreshTasks: () => Promise<void>;
  onTaskCreated: (task: TaskRecord) => void;
  onTaskUpdated: (task: TaskRecord) => void;
  onTaskDeleted: (taskId: string) => void;
  onOpenInReader: (taskId: string) => void;
  onOpenGlossaryForTask: (taskId: string) => void;
  onToast: (
    kind: 'success' | 'error' | 'info',
    message: string,
    action?: { label: string; onClick: () => void },
  ) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatElapsed(sec: number): string {
  if (!sec || sec < 0) return '0s';
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${s}s`;
}

function isLocalhostUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '::1'
    );
  } catch {
    return false;
  }
}

export const TranslatePage: React.FC<TranslatePageProps> = ({
  client,
  settings,
  onUpdateSettings,
  health,
  tasks,
  loadingTasks,
  onRefreshTasks,
  onTaskCreated,
  onTaskUpdated,
  onTaskDeleted,
  onOpenInReader,
  onOpenGlossaryForTask,
  onToast,
}) => {
  const [staged, setStaged] = useState<StagedPdf[]>([]);
  const [dragging, setDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [modes, setModes] = useState<TranslationMode[]>(settings.defaultOptions.modes);
  const [targetLang, setTargetLang] = useState(settings.defaultOptions.targetLang);
  const [skipReferences, setSkipReferences] = useState(settings.defaultOptions.skipReferences);
  const [autoGlossary, setAutoGlossary] = useState(settings.defaultOptions.autoGlossary);
  const [ocrMode, setOcrMode] = useState<OcrMode>(settings.defaultOptions.ocrMode);
  const [pages, setPages] = useState(settings.defaultOptions.pages || 'all');

  const [filterTab, setFilterTab] = useState<'all' | 'active' | 'completed' | 'failed'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const persistOptions = (patch: Partial<ClientSettings['defaultOptions']>) => {
    void onUpdateSettings({
      ...settings,
      defaultOptions: {
        ...settings.defaultOptions,
        ...patch,
      },
    });
  };

  const toggleMode = (mode: TranslationMode) => {
    setModes((prev) => {
      const next = prev.includes(mode)
        ? prev.length > 1
          ? prev.filter((m) => m !== mode)
          : prev
        : [...prev, mode];
      persistOptions({ modes: next });
      return next;
    });
  };

  const addBrowserFiles = (fileList: FileList | File[]) => {
    const incoming: StagedPdf[] = [];
    for (const f of Array.from(fileList)) {
      if (!f.name.toLowerCase().endsWith('.pdf')) continue;
      const nativePath = window.hbtrans?.getPathForFile(f) || '';
      incoming.push({
        id: `${f.name}-${f.size}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: f.name,
        size: f.size,
        file: f,
        localPath: nativePath || undefined,
      });
    }
    if (incoming.length === 0) {
      onToast('info', '仅支持添加 PDF 格式学术文献');
      return;
    }
    setStaged((prev) => [...prev, ...incoming]);
  };

  const handlePickNativePdfs = async () => {
    if (window.hbtrans) {
      const picked = await window.hbtrans.pickPdfFiles();
      if (picked.length > 0) {
        setStaged((prev) => [
          ...prev,
          ...picked.map((p) => ({
            id: `${p.path}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: p.name,
            size: p.size,
            localPath: p.path,
          })),
        ]);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      addBrowserFiles(e.dataTransfer.files);
    }
  };

  const handleSubmitTasks = async () => {
    if (staged.length === 0) {
      onToast('info', '请先拖入或选择至少一篇 PDF 文献');
      return;
    }
    if (modes.length === 0) {
      onToast('info', '请至少选择一种输出模式');
      return;
    }

    setSubmitting(true);
    const useLocalFastPath = Boolean(
      health?.allow_local_path && isLocalhostUrl(client.getBaseUrl()),
    );

    let successCount = 0;
    const failedItems: StagedPdf[] = [];

    for (const item of staged) {
      try {
        let uploadBlob: File | Blob | undefined = item.file;
        let localPathArg: string | undefined;

        if (useLocalFastPath && item.localPath) {
          localPathArg = item.localPath;
          uploadBlob = undefined;
        } else if (!uploadBlob && item.localPath && window.hbtrans) {
          const bytes = await window.hbtrans.readLocalFile(item.localPath);
          const safeCopy = new Uint8Array(bytes.byteLength);
          safeCopy.set(bytes);
          uploadBlob = new Blob([safeCopy], { type: 'application/pdf' });
        }

        const record = await client.createTask({
          file: uploadBlob,
          filename: item.name,
          local_path: localPathArg,
          modes,
          target_lang: targetLang.trim() || '简体中文',
          pages: pages.trim() || 'all',
          skip_references: skipReferences,
          auto_glossary: autoGlossary,
          mineru_ocr_mode: ocrMode,
          fixed_translate_tables: settings.defaultOptions.fixedTranslateTables,
          source_client: 'desktop',
        });
        onTaskCreated(record);
        successCount += 1;
      } catch (err) {
        failedItems.push(item);
        onToast(
          'error',
          `提交 ${item.name} 失败: ${err instanceof Error ? err.message : '未知错误'}`,
        );
      }
    }

    setStaged(failedItems);
    setSubmitting(false);
    if (successCount > 0) {
      onToast('success', `已提交 ${successCount} 篇文献至翻译队列`);
    }
  };

  const handleCancel = async (taskId: string) => {
    try {
      const updated = await client.cancelTask(taskId);
      onTaskUpdated(updated);
      onToast('info', '已发送取消请求');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '取消任务失败');
    }
  };

  const handleDelete = async (taskId: string) => {
    try {
      await client.deleteTask(taskId);
      onTaskDeleted(taskId);
      onToast('success', '已删除任务记录与缓存产物');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '删除任务失败');
    }
  };

  const handleDownloadArtifact = async (task: TaskRecord, artifactKey: string) => {
    const info = task.artifacts[artifactKey];
    if (!info) return;
    const busyId = `${task.task_id}:${artifactKey}`;
    setDownloadingKey(busyId);
    try {
      const buf = await client.fetchArtifactArrayBuffer(task.task_id, artifactKey);
      const isMd =
        info.filename.toLowerCase().endsWith('.md') ||
        info.content_type.includes('markdown');
      if (window.hbtrans) {
        const res = await window.hbtrans.saveBinaryFile(
          info.filename,
          new Uint8Array(buf),
          isMd
            ? [{ name: 'Markdown 文档', extensions: ['md'] }]
            : [{ name: 'PDF 文档', extensions: ['pdf'] }],
        );
        if (res.saved && res.filePath) {
          const savedPath = res.filePath;
          onToast('success', `已保存 ${info.filename}`, {
            label: '打开所在文件夹',
            onClick: () => {
              void window.hbtrans?.showItemInFolder(savedPath);
            },
          });
        } else if (res.error) {
          onToast('error', res.error);
        }
      } else {
        const blob = new Blob([buf], { type: info.content_type || 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = info.filename;
        a.click();
        URL.revokeObjectURL(url);
        onToast('success', `开始下载 ${info.filename}`);
      }
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '下载失败');
    } finally {
      setDownloadingKey(null);
    }
  };

  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tasks.filter((t) => {
      if (filterTab === 'active' && TERMINAL_STATUSES.has(t.status)) return false;
      if (filterTab === 'completed' && t.status !== 'completed') return false;
      if (filterTab === 'failed' && t.status !== 'failed' && t.status !== 'cancelled') return false;
      if (q && !t.filename.toLowerCase().includes(q) && !t.task_id.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [tasks, filterTab, searchQuery]);

  const counts = useMemo(() => {
    let active = 0;
    let completed = 0;
    let failed = 0;
    for (const t of tasks) {
      if (!TERMINAL_STATUSES.has(t.status)) active += 1;
      else if (t.status === 'completed') completed += 1;
      else failed += 1;
    }
    return { all: tasks.length, active, completed, failed };
  }, [tasks]);

  return (
    <div className="page-scroll">
      <div className="page-container">
        <div className="page-header">
          <div>
            <h1 className="page-title">文献翻译工作台</h1>
            <p className="page-desc">
              上传或拖入学术 PDF，支持 MinerU 精准版面解析、术语自动对齐与多形态双语排版输出
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn" onClick={() => void onRefreshTasks()} disabled={loadingTasks}>
              <RefreshCw size={14} className={loadingTasks ? 'spin' : undefined} />
              刷新列表
            </button>
          </div>
        </div>

        {/* Upload & Translation Options Card */}
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <Sparkles size={15} color="var(--accent)" />
              新建翻译任务
            </h2>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {health?.gpu_available && health.gpu_name
                ? `加速节点：${health.gpu_name}`
                : health
                  ? '服务端在线'
                  : '服务端未连接（请先在「节点与设置」检查连接）'}
            </span>
          </div>

          <div className="card-body">
            <div
              className={`dropzone ${dragging ? 'dragging' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              onClick={() => void handlePickNativePdfs()}
            >
              <div className="dropzone-icon">
                <Upload size={20} />
              </div>
              <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
                拖拽多篇 PDF 文献至此，或点击选择文件
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                支持批量排队处理 · 保持公式/图表/参考文献结构完整 · 与远程 GPU 服务器无缝协同
              </div>
              <div style={{ marginTop: 4 }}>
                <button
                  type="button"
                  className="btn btn-sm btn-soft"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handlePickNativePdfs();
                  }}
                >
                  <FolderOpen size={13} />
                  浏览本地 PDF
                </button>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,application/pdf"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => {
                  if (e.target.files) addBrowserFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </div>

            {staged.length > 0 && (
              <div className="staged-list">
                {staged.map((item) => (
                  <div key={item.id} className="staged-chip">
                    <FileText size={14} color="var(--accent)" style={{ flexShrink: 0 }} />
                    <span className="staged-chip-name" title={item.localPath || item.name}>
                      {item.name}
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>
                      {formatBytes(item.size)}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      style={{ width: 20, height: 20 }}
                      onClick={() => setStaged((prev) => prev.filter((x) => x.id !== item.id))}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Output Modes */}
            <div style={{ marginTop: 16 }}>
              <div className="field-label" style={{ marginBottom: 8 }}>
                输出形态（可多选）
              </div>
              <div className="modes-grid">
                {MODE_META.map((m) => {
                  const checked = modes.includes(m.id);
                  return (
                    <label key={m.id} className={`mode-card ${checked ? 'selected' : ''}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleMode(m.id)}
                      />
                      <div>
                        <div className="mode-label">{m.label}</div>
                        <div className="mode-desc">{m.desc}</div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Quick Toggles & Params */}
            <div className="options-row">
              <label className="toggle-check">
                <input
                  type="checkbox"
                  checked={skipReferences}
                  onChange={(e) => {
                    setSkipReferences(e.target.checked);
                    persistOptions({ skipReferences: e.target.checked });
                  }}
                />
                跳过参考文献
              </label>

              <label className="toggle-check">
                <input
                  type="checkbox"
                  checked={autoGlossary}
                  onChange={(e) => {
                    setAutoGlossary(e.target.checked);
                    persistOptions({ autoGlossary: e.target.checked });
                  }}
                />
                自动提取术语
              </label>

              <div className="inline-param">
                <span>OCR 模式</span>
                <select
                  className="select"
                  value={ocrMode}
                  onChange={(e) => {
                    const val = e.target.value as OcrMode;
                    setOcrMode(val);
                    persistOptions({ ocrMode: val });
                  }}
                >
                  <option value="auto">自动 (auto)</option>
                  <option value="txt">文本优先 (txt)</option>
                  <option value="ocr">强制 OCR (ocr)</option>
                </select>
              </div>

              <div className="inline-param">
                <span>目标语言</span>
                <select
                  className="select"
                  value={targetLang}
                  onChange={(e) => {
                    setTargetLang(e.target.value);
                    persistOptions({ targetLang: e.target.value });
                  }}
                >
                  <option value="简体中文">简体中文</option>
                  <option value="繁体中文">繁体中文</option>
                  <option value="English">English</option>
                  <option value="日本語">日本語</option>
                </select>
              </div>

              <div className="inline-param">
                <span>页码范围</span>
                <input
                  className="input input-mono"
                  style={{ width: 96 }}
                  value={pages}
                  placeholder="all 或 1-3"
                  onChange={(e) => {
                    setPages(e.target.value);
                    persistOptions({ pages: e.target.value });
                  }}
                />
              </div>

              <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
                {staged.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => setStaged([])}
                    disabled={submitting}
                  >
                    清空待传
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleSubmitTasks()}
                  disabled={submitting || staged.length === 0}
                >
                  <Play size={14} />
                  {submitting
                    ? '正在提交...'
                    : staged.length > 0
                      ? `开始翻译 (${staged.length} 篇)`
                      : '开始翻译'}
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Task Queue & History */}
        <section className="card">
          <div className="card-header" style={{ flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <h2 className="card-title">任务队列与历史</h2>
              <div className="segmented">
                <button
                  className={`segmented-btn ${filterTab === 'all' ? 'active' : ''}`}
                  onClick={() => setFilterTab('all')}
                >
                  全部 ({counts.all})
                </button>
                <button
                  className={`segmented-btn ${filterTab === 'active' ? 'active' : ''}`}
                  onClick={() => setFilterTab('active')}
                >
                  进行中 ({counts.active})
                </button>
                <button
                  className={`segmented-btn ${filterTab === 'completed' ? 'active' : ''}`}
                  onClick={() => setFilterTab('completed')}
                >
                  已完成 ({counts.completed})
                </button>
                <button
                  className={`segmented-btn ${filterTab === 'failed' ? 'active' : ''}`}
                  onClick={() => setFilterTab('failed')}
                >
                  异常 ({counts.failed})
                </button>
              </div>
            </div>

            <div style={{ position: 'relative', width: 230 }}>
              <Search
                size={14}
                style={{
                  position: 'absolute',
                  left: 10,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--text-muted)',
                }}
              />
              <input
                className="input"
                style={{ paddingLeft: 30, height: 30 }}
                placeholder="筛选文件名或任务 ID..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
          </div>

          <div className="card-body">
            {filteredTasks.length === 0 ? (
              <div className="empty-state">
                <FileText size={32} strokeWidth={1.5} />
                <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--text-secondary)' }}>
                  {tasks.length === 0 ? '暂无翻译任务记录' : '没有符合当前筛选条件的任务'}
                </div>
                <div style={{ fontSize: 12 }}>
                  拖入 PDF 论文到上方区域，或在 Zotero 中右键触发 HBTrans 翻译
                </div>
              </div>
            ) : (
              <div className="task-list">
                {filteredTasks.map((task) => {
                  const isActive = !TERMINAL_STATUSES.has(task.status);
                  const logsOpen = Boolean(expandedLogs[task.task_id]);
                  const downloadableKeys = Object.keys(task.artifacts || {})
                    .filter((k) => k !== 'source_pdf' && k !== 'structured_json' && k !== 'glossary_json')
                    .sort((a, b) => {
                      const ia = PRIMARY_ARTIFACT_ORDER.indexOf(a);
                      const ib = PRIMARY_ARTIFACT_ORDER.indexOf(b);
                      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
                    });
                  const glossaryCount = Object.keys(task.glossary || {}).length;

                  return (
                    <div key={task.task_id} className="task-item">
                      <div className="task-top">
                        <div style={{ minWidth: 0 }}>
                          <div className="task-filename">
                            <FileText size={15} color="var(--accent)" style={{ flexShrink: 0 }} />
                            <span>{task.filename}</span>
                            {task.source_client === 'zotero' && (
                              <span className="badge badge-info">Zotero</span>
                            )}
                          </div>
                          <div className="task-meta">
                            <span>ID: {task.task_id}</span>
                            <span>目标: {task.target_lang}</span>
                            <span>创建于 {formatTime(task.created_at)}</span>
                            <span>耗时 {formatElapsed(task.elapsed_sec)}</span>
                            {task.modes.map((m) => {
                              const meta = MODE_META.find((x) => x.id === m);
                              return (
                                <span key={m} className="badge badge-neutral">
                                  {meta?.shortLabel || m}
                                </span>
                              );
                            })}
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                          <StatusBadge status={task.status} />
                        </div>
                      </div>

                      <div className="progress-track">
                        <div
                          className={`progress-fill ${
                            task.status === 'completed'
                              ? 'completed'
                              : task.status === 'failed'
                                ? 'failed'
                                : ''
                          }`}
                          style={{ width: `${Math.max(0, Math.min(100, task.progress || 0))}%` }}
                        />
                      </div>

                      <div className="task-stage-row">
                        <span style={{ color: task.error ? 'var(--danger)' : 'var(--text-secondary)' }}>
                          {task.error ? `错误: ${task.error}` : task.stage_message || '等待更新...'}
                        </span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                          {Math.round(task.progress || 0)}%
                        </span>
                      </div>

                      <div className="task-actions">
                        {task.status === 'completed' && (
                          <button
                            className="btn btn-sm btn-primary"
                            onClick={() => onOpenInReader(task.task_id)}
                          >
                            <Columns2 size={13} />
                            双栏对比阅读
                          </button>
                        )}

                        {task.status === 'completed' &&
                          downloadableKeys.map((key) => {
                            const busy = downloadingKey === `${task.task_id}:${key}`;
                            return (
                              <button
                                key={key}
                                className="btn btn-sm"
                                disabled={busy}
                                onClick={() => void handleDownloadArtifact(task, key)}
                              >
                                <Download size={12} />
                                {busy ? '保存中...' : ARTIFACT_LABELS[key] || key}
                              </button>
                            );
                          })}

                        {glossaryCount > 0 && (
                          <button
                            className="btn btn-sm btn-soft"
                            onClick={() => onOpenGlossaryForTask(task.task_id)}
                          >
                            <BookOpen size={12} />
                            术语 ({glossaryCount})
                          </button>
                        )}

                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() =>
                            setExpandedLogs((prev) => ({
                              ...prev,
                              [task.task_id]: !prev[task.task_id],
                            }))
                          }
                        >
                          {logsOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                          实时日志 ({task.logs?.length || 0})
                        </button>

                        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                          {isActive ? (
                            <button
                              className="btn btn-sm btn-danger-soft"
                              onClick={() => void handleCancel(task.task_id)}
                            >
                              <StopCircle size={13} />
                              取消
                            </button>
                          ) : (
                            <button
                              className="btn btn-sm btn-ghost"
                              style={{ color: 'var(--danger)' }}
                              onClick={() => void handleDelete(task.task_id)}
                              title="删除任务与磁盘文件"
                            >
                              <Trash2 size={13} />
                              删除
                            </button>
                          )}
                        </div>
                      </div>

                      {logsOpen && (
                        <div className="log-box">
                          {task.logs && task.logs.length > 0
                            ? task.logs.join('\n')
                            : '[暂无日志输出]'}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
