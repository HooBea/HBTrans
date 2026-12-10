import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Link2,
  Link2Off,
  BookOpen,
  Download,
  Plus,
  Check,
  X,
  FileText,
  Columns2,
} from 'lucide-react';
import { HBTransClient } from '../api/client';
import { PdfCanvasPane } from '../components/PdfCanvasPane';
import { TaskRecord } from '../types/api';

interface ReaderPageProps {
  client: HBTransClient;
  tasks: TaskRecord[];
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  globalGlossary: Record<string, string>;
  onPromoteTerms: (entries: Record<string, string>) => Promise<void>;
  onToast: (
    kind: 'success' | 'error' | 'info',
    message: string,
    action?: { label: string; onClick: () => void },
  ) => void;
}

const RIGHT_VIEW_ORDER: Array<{ key: string; label: string; kind: 'pdf' | 'markdown' }> = [
  { key: 'fixed_translated_pdf', label: '原版译文', kind: 'pdf' },
  { key: 'reflow_bilingual_pdf', label: '流式双语', kind: 'pdf' },
  { key: 'bilingual_side_pdf', label: '左右对照', kind: 'pdf' },
  { key: 'reflow_translated_pdf', label: '流式纯译文', kind: 'pdf' },
  { key: 'bilingual_interleaved_pdf', label: '逐页交替', kind: 'pdf' },
  { key: 'markdown_bilingual', label: 'Markdown 双语', kind: 'markdown' },
  { key: 'markdown_translated', label: 'Markdown 译文', kind: 'markdown' },
];

const MarkdownPreview: React.FC<{ content: string }> = ({ content }) => {
  const blocks = useMemo(() => content.split(/\n{2,}/), [content]);
  return (
    <div className="markdown-pane-scroll">
      {blocks.map((rawBlock, idx) => {
        const block = rawBlock.trim();
        if (!block) return null;
        if (block.startsWith('### ')) {
          return <h3 key={idx}>{block.slice(4)}</h3>;
        }
        if (block.startsWith('## ')) {
          return <h2 key={idx}>{block.slice(3)}</h2>;
        }
        if (block.startsWith('# ')) {
          return <h1 key={idx}>{block.slice(2)}</h1>;
        }
        if (block.startsWith('> ')) {
          return (
            <blockquote key={idx}>
              {block
                .split('\n')
                .map((l) => l.replace(/^>\s?/, ''))
                .join('\n')}
            </blockquote>
          );
        }
        if (block.startsWith('```')) {
          const lines = block.split('\n');
          const inner = lines.slice(1, lines[lines.length - 1].startsWith('```') ? -1 : undefined);
          return <pre key={idx}>{inner.join('\n')}</pre>;
        }
        return (
          <p key={idx} style={{ whiteSpace: 'pre-wrap' }}>
            {block}
          </p>
        );
      })}
    </div>
  );
};

export const ReaderPage: React.FC<ReaderPageProps> = ({
  client,
  tasks,
  selectedTaskId,
  onSelectTask,
  globalGlossary,
  onPromoteTerms,
  onToast,
}) => {
  const completedTasks = useMemo(
    () => tasks.filter((t) => t.status === 'completed'),
    [tasks],
  );

  const activeTask = useMemo(() => {
    if (selectedTaskId) {
      const found = completedTasks.find((t) => t.task_id === selectedTaskId);
      if (found) return found;
    }
    return completedTasks[0] || null;
  }, [completedTasks, selectedTaskId]);

  const availableRightViews = useMemo(() => {
    if (!activeTask) return [];
    return RIGHT_VIEW_ORDER.filter((v) => Boolean(activeTask.artifacts?.[v.key]));
  }, [activeTask]);

  const [rightKey, setRightKey] = useState<string>('');
  const [sourceBuffer, setSourceBuffer] = useState<ArrayBuffer | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);

  const [rightBuffer, setRightBuffer] = useState<ArrayBuffer | null>(null);
  const [rightMarkdown, setRightMarkdown] = useState<string>('');
  const [rightLoading, setRightLoading] = useState(false);
  const [rightError, setRightError] = useState<string | null>(null);

  const [zoom, setZoom] = useState(1.0);
  const [fitWidth, setFitWidth] = useState(true);
  const [syncScroll, setSyncScroll] = useState(true);
  const [numPages, setNumPages] = useState(1);
  const [currentPage, setCurrentPage] = useState(1);
  const [jumpPage, setJumpPage] = useState<number | null>(null);
  const [leftSyncRatio, setLeftSyncRatio] = useState<number | null>(null);
  const [rightSyncRatio, setRightSyncRatio] = useState<number | null>(null);

  const [glossaryDrawerOpen, setGlossaryDrawerOpen] = useState(false);
  const [glossarySearch, setGlossarySearch] = useState('');
  const [promoting, setPromoting] = useState(false);

  // Keep rightKey valid when switching tasks
  useEffect(() => {
    if (!activeTask) {
      setRightKey('');
      return;
    }
    if (!availableRightViews.some((v) => v.key === rightKey)) {
      setRightKey(availableRightViews[0]?.key || '');
    }
  }, [activeTask, availableRightViews, rightKey]);

  // Fetch Source PDF via Bearer-authenticated client
  useEffect(() => {
    let cancelled = false;
    if (!activeTask || !activeTask.artifacts?.source_pdf) {
      setSourceBuffer(null);
      setSourceError(activeTask ? '任务未包含原版 PDF 产物' : null);
      return;
    }
    setSourceLoading(true);
    setSourceError(null);
    setCurrentPage(1);
    setJumpPage(1);
    setLeftSyncRatio(null);
    setRightSyncRatio(null);
    void client
      .fetchArtifactArrayBuffer(activeTask.task_id, 'source_pdf')
      .then((buf) => {
        if (!cancelled) {
          setSourceBuffer(buf);
          setSourceLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSourceBuffer(null);
          setSourceError(err instanceof Error ? err.message : '加载原版 PDF 失败');
          setSourceLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [client, activeTask?.task_id]);

  // Fetch Right Pane PDF or Markdown
  const activeRightMeta = availableRightViews.find((v) => v.key === rightKey) || null;
  useEffect(() => {
    let cancelled = false;
    if (!activeTask || !rightKey || !activeRightMeta) {
      setRightBuffer(null);
      setRightMarkdown('');
      setRightError(null);
      return;
    }

    setRightLoading(true);
    setRightError(null);

    if (activeRightMeta.kind === 'markdown') {
      void client
        .fetchArtifactText(activeTask.task_id, rightKey)
        .then((txt) => {
          if (!cancelled) {
            setRightMarkdown(txt);
            setRightBuffer(null);
            setRightLoading(false);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setRightError(err instanceof Error ? err.message : '加载 Markdown 失败');
            setRightLoading(false);
          }
        });
    } else {
      void client
        .fetchArtifactArrayBuffer(activeTask.task_id, rightKey)
        .then((buf) => {
          if (!cancelled) {
            setRightBuffer(buf);
            setRightMarkdown('');
            setRightLoading(false);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setRightError(err instanceof Error ? err.message : '加载译文 PDF 失败');
            setRightLoading(false);
          }
        });
    }

    return () => {
      cancelled = true;
    };
  }, [client, activeTask?.task_id, rightKey, activeRightMeta?.kind]);

  const goToPage = (p: number) => {
    const clamped = Math.max(1, Math.min(numPages, p));
    setCurrentPage(clamped);
    setJumpPage(clamped);
  };

  const handleDownloadCurrent = async () => {
    if (!activeTask || !rightKey) return;
    const info = activeTask.artifacts?.[rightKey];
    if (!info) return;
    try {
      const buf = await client.fetchArtifactArrayBuffer(activeTask.task_id, rightKey);
      const isMd = activeRightMeta?.kind === 'markdown';
      if (window.hbtrans) {
        const res = await window.hbtrans.saveBinaryFile(
          info.filename,
          new Uint8Array(buf),
          isMd
            ? [{ name: 'Markdown 文档', extensions: ['md'] }]
            : [{ name: 'PDF 文档', extensions: ['pdf'] }],
        );
        if (res.saved && res.filePath) {
          const p = res.filePath;
          onToast('success', `已保存 ${info.filename}`, {
            label: '打开文件夹',
            onClick: () => void window.hbtrans?.showItemInFolder(p),
          });
        }
      } else {
        const blob = new Blob([buf], { type: info.content_type || 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = info.filename;
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '下载失败');
    }
  };

  const taskGlossaryEntries = useMemo(() => {
    if (!activeTask?.glossary) return [];
    const q = glossarySearch.trim().toLowerCase();
    return Object.entries(activeTask.glossary).filter(([src, tgt]) => {
      if (!q) return true;
      return src.toLowerCase().includes(q) || tgt.toLowerCase().includes(q);
    });
  }, [activeTask, glossarySearch]);

  const handlePromoteAll = async () => {
    if (!activeTask?.glossary || Object.keys(activeTask.glossary).length === 0) return;
    setPromoting(true);
    try {
      await onPromoteTerms(activeTask.glossary);
    } finally {
      setPromoting(false);
    }
  };

  if (completedTasks.length === 0) {
    return (
      <div className="page-scroll" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div className="empty-state">
          <Columns2 size={42} strokeWidth={1.4} color="var(--accent)" />
          <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-primary)' }}>
            双栏对比阅读器
          </div>
          <div style={{ maxWidth: 420 }}>
            完成任意 PDF 文献翻译任务后，即可在此并排对照阅读原版 PDF 与译文 PDF、流式双语或 Markdown，并同步翻页与收录专业术语。
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="reader-shell">
      {/* Reader Top Bar */}
      <div className="reader-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 160, maxWidth: 215 }}>
          <FileText size={14} color="var(--accent)" style={{ flexShrink: 0 }} />
          <select
            className="select"
            style={{ height: 28, fontSize: 12 }}
            value={activeTask?.task_id || ''}
            onChange={(e) => onSelectTask(e.target.value)}
          >
            {completedTasks.map((t) => (
              <option key={t.task_id} value={t.task_id}>
                {t.filename}
              </option>
            ))}
          </select>
        </div>

        {/* Right pane output mode switcher */}
        <div className="segmented">
          {availableRightViews.map((v) => (
            <button
              key={v.key}
              className={`segmented-btn ${rightKey === v.key ? 'active' : ''}`}
              onClick={() => setRightKey(v.key)}
            >
              {v.label}
            </button>
          ))}
        </div>

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
          {/* Page navigation */}
          <button
            className="btn btn-sm btn-icon"
            onClick={() => goToPage(currentPage - 1)}
            disabled={currentPage <= 1}
            title="上一页"
          >
            <ChevronLeft size={14} />
          </button>
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 12,
              minWidth: 52,
              textAlign: 'center',
              color: 'var(--text-secondary)',
            }}
          >
            {currentPage} / {numPages}
          </span>
          <button
            className="btn btn-sm btn-icon"
            onClick={() => goToPage(currentPage + 1)}
            disabled={currentPage >= numPages}
            title="下一页"
          >
            <ChevronRight size={14} />
          </button>

          {/* Zoom */}
          <button
            className="btn btn-sm btn-icon"
            onClick={() => {
              setFitWidth(false);
              setZoom((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))));
            }}
            title="缩小"
          >
            <ZoomOut size={14} />
          </button>
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 12,
              minWidth: 42,
              textAlign: 'center',
              color: 'var(--text-secondary)',
            }}
          >
            {Math.round(zoom * 100)}%
          </span>
          <button
            className="btn btn-sm btn-icon"
            onClick={() => {
              setFitWidth(false);
              setZoom((z) => Math.min(2.2, Number((z + 0.15).toFixed(2))));
            }}
            title="放大"
          >
            <ZoomIn size={14} />
          </button>
          <button
            className={`btn btn-sm ${fitWidth ? 'btn-soft' : ''}`}
            onClick={() => {
              setFitWidth(true);
              setZoom(1.0);
            }}
            title="适应栏宽"
          >
            <Maximize2 size={12} />
            适宽
          </button>

          {/* Sync Scroll */}
          <button
            className={`btn btn-sm ${syncScroll ? 'btn-soft' : ''}`}
            onClick={() => setSyncScroll((s) => !s)}
            title="开启/关闭左右双栏同步滚动"
          >
            {syncScroll ? <Link2 size={13} /> : <Link2Off size={13} />}
            同步滚动
          </button>

          {/* Download current */}
          <button
            className="btn btn-sm"
            onClick={() => void handleDownloadCurrent()}
            disabled={!rightKey}
            title="下载右侧当前文档"
          >
            <Download size={13} />
            导出
          </button>

          {/* Glossary drawer toggle */}
          <button
            className={`btn btn-sm ${glossaryDrawerOpen ? 'btn-primary' : ''}`}
            onClick={() => setGlossaryDrawerOpen((v) => !v)}
          >
            <BookOpen size={13} />
            术语表 ({Object.keys(activeTask?.glossary || {}).length})
          </button>
        </div>
      </div>

      {/* Main Split Reader + Optional Glossary Drawer */}
      <div className="reader-body">
        <div className="reader-panes">
          {/* Left Pane: Original PDF */}
          <div className="reader-pane">
            <div className="reader-pane-header">
              <span>原版 PDF · {activeTask?.filename}</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>SOURCE</span>
            </div>
            <PdfCanvasPane
              data={sourceBuffer}
              loading={sourceLoading}
              error={sourceError}
              zoom={zoom}
              fitWidth={fitWidth}
              targetPage={jumpPage}
              scrollRatioExternal={syncScroll ? leftSyncRatio : null}
              onNumPages={setNumPages}
              onVisiblePageChange={setCurrentPage}
              onScrollRatioChange={(ratio) => {
                if (syncScroll) setRightSyncRatio(ratio);
              }}
            />
          </div>

          <div className="reader-divider" />

          {/* Right Pane: Translated PDF or Markdown */}
          <div className="reader-pane">
            <div className="reader-pane-header">
              <span>
                {activeRightMeta ? activeRightMeta.label : '译文视图'} ·{' '}
                {activeTask?.artifacts?.[rightKey]?.filename || ''}
              </span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                {activeRightMeta?.kind === 'markdown' ? 'MARKDOWN' : 'TRANSLATED'}
              </span>
            </div>

            {activeRightMeta?.kind === 'markdown' ? (
              rightLoading ? (
                <div className="empty-state" style={{ flex: 1, justifyContent: 'center' }}>
                  <span>正在加载 Markdown 内容...</span>
                </div>
              ) : rightError ? (
                <div className="empty-state" style={{ flex: 1, justifyContent: 'center' }}>
                  <span style={{ color: 'var(--danger)' }}>{rightError}</span>
                </div>
              ) : (
                <MarkdownPreview content={rightMarkdown} />
              )
            ) : (
              <PdfCanvasPane
                data={rightBuffer}
                loading={rightLoading}
                error={rightError}
                zoom={zoom}
                fitWidth={fitWidth}
                targetPage={jumpPage}
                scrollRatioExternal={syncScroll ? rightSyncRatio : null}
                onScrollRatioChange={(ratio) => {
                  if (syncScroll) setLeftSyncRatio(ratio);
                }}
              />
            )}
          </div>
        </div>

        {/* Slide-over Glossary Drawer */}
        {glossaryDrawerOpen && (
          <aside className="glossary-drawer">
            <div className="glossary-drawer-header">
              <strong style={{ fontSize: 13.5 }}>本文自动提取术语</strong>
              <button
                className="btn btn-ghost btn-icon"
                onClick={() => setGlossaryDrawerOpen(false)}
              >
                <X size={14} />
              </button>
            </div>

            <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <input
                className="input"
                style={{ height: 30 }}
                placeholder="搜索术语..."
                value={glossarySearch}
                onChange={(e) => setGlossarySearch(e.target.value)}
              />
              {Object.keys(activeTask?.glossary || {}).length > 0 && (
                <button
                  className="btn btn-sm btn-soft"
                  style={{ width: '100%' }}
                  disabled={promoting}
                  onClick={() => void handlePromoteAll()}
                >
                  <Plus size={13} />
                  {promoting ? '正在收录...' : '全部收录到全局术语表'}
                </button>
              )}
            </div>

            <div className="glossary-drawer-list">
              {taskGlossaryEntries.length === 0 ? (
                <div className="empty-state" style={{ padding: '24px 12px' }}>
                  <span style={{ fontSize: 12.5 }}>该任务暂无自动提取的术语条目</span>
                </div>
              ) : (
                taskGlossaryEntries.map(([src, tgt]) => {
                  const alreadyExact = globalGlossary[src] === tgt;
                  return (
                    <div key={src} className="glossary-drawer-item">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                        <div style={{ fontWeight: 600, fontSize: 12.5, wordBreak: 'break-word' }}>
                          {src}
                        </div>
                        {alreadyExact ? (
                          <span className="badge badge-success" style={{ flexShrink: 0 }}>
                            <Check size={10} /> 已收录
                          </span>
                        ) : (
                          <button
                            className="btn btn-sm btn-soft"
                            style={{ height: 22, padding: '0 7px', fontSize: 11, flexShrink: 0 }}
                            onClick={() => void onPromoteTerms({ [src]: tgt })}
                          >
                            + 收录
                          </button>
                        )}
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 3 }}>
                        {tgt}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
};
