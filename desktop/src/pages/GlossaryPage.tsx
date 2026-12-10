import React, { useEffect, useMemo, useState } from 'react';
import {
  BookMarked,
  Plus,
  Save,
  Upload,
  Download,
  Trash2,
  Search,
  Check,
  Sparkles,
  RefreshCw,
} from 'lucide-react';
import { TaskRecord } from '../types/api';

interface GlossaryPageProps {
  globalGlossary: Record<string, string>;
  loading: boolean;
  tasks: TaskRecord[];
  initialTaskId?: string | null;
  onReload: () => Promise<void>;
  onSaveGlobal: (next: Record<string, string>) => Promise<void>;
  onPromoteTerms: (entries: Record<string, string>) => Promise<void>;
  onToast: (kind: 'success' | 'error' | 'info', message: string) => void;
}

export const GlossaryPage: React.FC<GlossaryPageProps> = ({
  globalGlossary,
  loading,
  tasks,
  initialTaskId,
  onReload,
  onSaveGlobal,
  onPromoteTerms,
  onToast,
}) => {
  const [tab, setTab] = useState<'global' | 'extracted'>(initialTaskId ? 'extracted' : 'global');
  const [draft, setDraft] = useState<Record<string, string>>(globalGlossary);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');

  const [newSource, setNewSource] = useState('');
  const [newTarget, setNewTarget] = useState('');

  const tasksWithGlossary = useMemo(
    () => tasks.filter((t) => t.glossary && Object.keys(t.glossary).length > 0),
    [tasks],
  );
  const [selectedTaskId, setSelectedTaskId] = useState<string>(
    initialTaskId || tasksWithGlossary[0]?.task_id || '',
  );

  useEffect(() => {
    setDraft(globalGlossary);
    setDirty(false);
  }, [globalGlossary]);

  useEffect(() => {
    if (initialTaskId) {
      setTab('extracted');
      setSelectedTaskId(initialTaskId);
    }
  }, [initialTaskId]);

  useEffect(() => {
    if (!selectedTaskId && tasksWithGlossary[0]) {
      setSelectedTaskId(tasksWithGlossary[0].task_id);
    }
  }, [tasksWithGlossary, selectedTaskId]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return Object.entries(draft)
      .filter(([k, v]) => !q || k.toLowerCase().includes(q) || v.toLowerCase().includes(q))
      .sort(([a], [b]) => a.localeCompare(b));
  }, [draft, search]);

  const handleAddTerm = (e: React.FormEvent) => {
    e.preventDefault();
    const src = newSource.trim();
    const tgt = newTarget.trim();
    if (!src || !tgt) {
      onToast('info', '请输入完整的源术语和目标译文');
      return;
    }
    setDraft((prev) => ({ ...prev, [src]: tgt }));
    setDirty(true);
    setNewSource('');
    setNewTarget('');
  };

  const handleEditTarget = (src: string, nextVal: string) => {
    setDraft((prev) => ({ ...prev, [src]: nextVal }));
    setDirty(true);
  };

  const handleRemoveTerm = (src: string) => {
    setDraft((prev) => {
      const next = { ...prev };
      delete next[src];
      return next;
    });
    setDirty(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveGlobal(draft);
      setDirty(false);
    } finally {
      setSaving(false);
    }
  };

  const handleImportJson = async () => {
    try {
      let rawText = '';
      if (window.hbtrans) {
        const res = await window.hbtrans.pickJsonFile();
        if (res.canceled) return;
        if (res.error || !res.content) {
          onToast('error', res.error || '未能读取文件内容');
          return;
        }
        rawText = res.content;
      } else {
        const pasted = window.prompt('粘贴 JSON 术语表对象，例如 {"LIBS": "激光诱导击穿光谱"}');
        if (!pasted) return;
        rawText = pasted;
      }

      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      const sourceObj =
        parsed && typeof parsed.glossary === 'object' && parsed.glossary !== null
          ? (parsed.glossary as Record<string, unknown>)
          : parsed;

      const imported: Record<string, string> = {};
      for (const [k, v] of Object.entries(sourceObj)) {
        if (typeof k === 'string' && typeof v === 'string' && k.trim() && v.trim()) {
          imported[k.trim()] = v.trim();
        }
      }
      const count = Object.keys(imported).length;
      if (count === 0) {
        onToast('error', 'JSON 中未发现有效的字符串键值对');
        return;
      }
      setDraft((prev) => ({ ...prev, ...imported }));
      setDirty(true);
      onToast('success', `已导入 ${count} 条术语（请点击「保存到服务端」生效）`);
    } catch (err) {
      onToast('error', `JSON 解析失败: ${err instanceof Error ? err.message : '格式错误'}`);
    }
  };

  const handleExportJson = async () => {
    const content = JSON.stringify({ glossary: draft }, null, 2);
    if (window.hbtrans) {
      const res = await window.hbtrans.saveTextFile('hbtrans_glossary.json', content, [
        { name: 'JSON 文件', extensions: ['json'] },
      ]);
      if (res.saved) {
        onToast('success', `已导出术语表至 ${res.filePath}`);
      } else if (res.error) {
        onToast('error', res.error);
      }
    } else {
      const blob = new Blob([content], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'hbtrans_glossary.json';
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  const selectedTask =
    tasksWithGlossary.find((t) => t.task_id === selectedTaskId) || tasksWithGlossary[0] || null;

  return (
    <div className="page-scroll">
      <div className="page-container">
        <div className="page-header">
          <div>
            <h1 className="page-title">专业术语表管理</h1>
            <p className="page-desc">
              维护服务端全局领域词典（所有桌面端与 Zotero 翻译任务共享），并可将论文自动提取术语一键收录
            </p>
          </div>

          <div className="segmented">
            <button
              className={`segmented-btn ${tab === 'global' ? 'active' : ''}`}
              onClick={() => setTab('global')}
            >
              全局术语表 ({Object.keys(draft).length})
            </button>
            <button
              className={`segmented-btn ${tab === 'extracted' ? 'active' : ''}`}
              onClick={() => setTab('extracted')}
            >
              论文自动提取 ({tasksWithGlossary.length})
            </button>
          </div>
        </div>

        {tab === 'global' ? (
          <section className="card">
            <div className="card-header" style={{ flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <h2 className="card-title">
                  <BookMarked size={15} color="var(--accent)" />
                  服务端全局术语表
                </h2>
                {dirty && <span className="badge badge-warning">有未保存更改</span>}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ position: 'relative', width: 210 }}>
                  <Search
                    size={13}
                    style={{
                      position: 'absolute',
                      left: 9,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      color: 'var(--text-muted)',
                    }}
                  />
                  <input
                    className="input"
                    style={{ height: 30, paddingLeft: 28 }}
                    placeholder="搜索源词或译文..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <button className="btn btn-sm" onClick={() => void onReload()} disabled={loading}>
                  <RefreshCw size={12} className={loading ? 'spin' : undefined} />
                  同步
                </button>
                <button className="btn btn-sm" onClick={() => void handleImportJson()}>
                  <Upload size={12} />
                  导入 JSON
                </button>
                <button className="btn btn-sm" onClick={() => void handleExportJson()}>
                  <Download size={12} />
                  导出 JSON
                </button>
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() => void handleSave()}
                  disabled={saving || !dirty}
                >
                  <Save size={12} />
                  {saving ? '保存中...' : '保存到服务端'}
                </button>
              </div>
            </div>

            <div className="card-body">
              {/* Inline Add Form */}
              <form
                onSubmit={handleAddTerm}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr auto',
                  gap: 10,
                  marginBottom: 16,
                  padding: 12,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-surface-muted)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <input
                  className="input"
                  placeholder="源语言术语（例如：Laser-Induced Breakdown Spectroscopy）"
                  value={newSource}
                  onChange={(e) => setNewSource(e.target.value)}
                />
                <input
                  className="input"
                  placeholder="标准译文（例如：激光诱导击穿光谱）"
                  value={newTarget}
                  onChange={(e) => setNewTarget(e.target.value)}
                />
                <button type="submit" className="btn btn-soft">
                  <Plus size={14} />
                  添加术语
                </button>
              </form>

              {filteredEntries.length === 0 ? (
                <div className="empty-state">
                  <BookMarked size={30} strokeWidth={1.5} />
                  <div>{Object.keys(draft).length === 0 ? '全局术语表为空，可手动添加或导入 JSON' : '无匹配术语'}</div>
                </div>
              ) : (
                <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', overflow: 'hidden' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th style={{ width: '44%' }}>源术语 (Source Term)</th>
                        <th style={{ width: '46%' }}>标准译文 (Translation)</th>
                        <th style={{ width: '10%', textAlign: 'right' }}>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredEntries.map(([src, tgt]) => (
                        <tr key={src}>
                          <td style={{ fontWeight: 500, wordBreak: 'break-word' }}>{src}</td>
                          <td>
                            <input
                              className="input"
                              style={{ height: 28 }}
                              value={tgt}
                              onChange={(e) => handleEditTarget(src, e.target.value)}
                            />
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <button
                              className="btn btn-sm btn-ghost"
                              style={{ color: 'var(--danger)' }}
                              onClick={() => handleRemoveTerm(src)}
                              title="删除该术语"
                            >
                              <Trash2 size={13} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        ) : (
          <section className="card">
            <div className="card-header" style={{ flexWrap: 'wrap' }}>
              <h2 className="card-title">
                <Sparkles size={15} color="var(--accent)" />
                单篇任务自动提取术语
              </h2>
              {selectedTask && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <select
                    className="select"
                    style={{ width: 320, height: 30 }}
                    value={selectedTask.task_id}
                    onChange={(e) => setSelectedTaskId(e.target.value)}
                  >
                    {tasksWithGlossary.map((t) => (
                      <option key={t.task_id} value={t.task_id}>
                        {t.filename} ({Object.keys(t.glossary).length} 条)
                      </option>
                    ))}
                  </select>
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={() => void onPromoteTerms(selectedTask.glossary)}
                  >
                    <Plus size={13} />
                    全部收录至全局
                  </button>
                </div>
              )}
            </div>

            <div className="card-body">
              {!selectedTask ? (
                <div className="empty-state">
                  <Sparkles size={30} strokeWidth={1.5} />
                  <div>暂无包含自动提取术语的已完成任务</div>
                </div>
              ) : (
                <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', overflow: 'hidden' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th style={{ width: '36%' }}>自动提取源术语</th>
                        <th style={{ width: '34%' }}>建议译文</th>
                        <th style={{ width: '16%' }}>全局库状态</th>
                        <th style={{ width: '14%', textAlign: 'right' }}>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(selectedTask.glossary).map(([src, tgt]) => {
                        const existing = globalGlossary[src];
                        const isSame = existing === tgt;
                        return (
                          <tr key={src}>
                            <td style={{ fontWeight: 500 }}>{src}</td>
                            <td>{tgt}</td>
                            <td>
                              {isSame ? (
                                <span className="badge badge-success">
                                  <Check size={11} /> 已一致收录
                                </span>
                              ) : existing ? (
                                <span className="badge badge-warning" title={`全局当前：${existing}`}>
                                  已有不同译文
                                </span>
                              ) : (
                                <span className="badge badge-neutral">未收录</span>
                              )}
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <button
                                className="btn btn-sm btn-soft"
                                disabled={isSame}
                                onClick={() => void onPromoteTerms({ [src]: tgt })}
                              >
                                {isSame ? '已收录' : existing ? '覆盖收录' : '收录到全局'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
