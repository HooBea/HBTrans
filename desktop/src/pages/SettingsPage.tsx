import React, { useEffect, useState } from 'react';
import {
  Server,
  Laptop,
  Globe,
  PlugZap,
  Play,
  Square,
  FolderSearch,
  RefreshCw,
  Plus,
  Trash2,
  Eye,
  EyeOff,
  Save,
  Copy,
  Check,
  Sliders,
  Monitor,
  BookOpenCheck,
  Terminal,
} from 'lucide-react';
import { ConnectionTestResult, HBTransClient } from '../api/client';
import {
  AppInfo,
  ClientSettings,
  LocalBackendDetection,
  LocalBackendStatus,
  OcrMode,
  ServerConfig,
  ServerConfigUpdate,
  ServerMode,
  ServerProfile,
  ThemeMode,
} from '../types/api';

interface SettingsPageProps {
  client: HBTransClient;
  settings: ClientSettings;
  appInfo: AppInfo | null;
  localStatus: LocalBackendStatus | null;
  onSaveSettings: (next: ClientSettings) => Promise<void>;
  onRefreshHealth: () => Promise<void>;
  onToast: (kind: 'success' | 'error' | 'info', message: string) => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  client,
  settings,
  appInfo,
  localStatus,
  onSaveSettings,
  onRefreshHealth,
  onToast,
}) => {
  const activeProfile =
    settings.profiles.find((p) => p.id === settings.activeProfileId) || settings.profiles[0];

  const [profileName, setProfileName] = useState(activeProfile.name);
  const [profileMode, setProfileMode] = useState<ServerMode>(activeProfile.mode);
  const [profileUrl, setProfileUrl] = useState(activeProfile.url);
  const [profileToken, setProfileToken] = useState(activeProfile.token);
  const [showToken, setShowToken] = useState(false);

  const [localEngineDir, setLocalEngineDir] = useState(settings.localEngineDir);
  const [localHost, setLocalHost] = useState(settings.localHost || '127.0.0.1');
  const [localPort, setLocalPort] = useState(settings.localPort || 18765);
  const [detection, setDetection] = useState<LocalBackendDetection | null>(null);
  const [showBackendLogs, setShowBackendLogs] = useState(false);
  const [backendBusy, setBackendBusy] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);

  // Server LLM config state (`GET/PUT /api/v1/config`)
  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);

  const [cfgBaseUrl, setCfgBaseUrl] = useState('');
  const [cfgModel, setCfgModel] = useState('');
  const [cfgApiKeyInput, setCfgApiKeyInput] = useState('');
  const [cfgTargetLang, setCfgTargetLang] = useState('简体中文');
  const [cfgConcurrency, setCfgConcurrency] = useState(4);
  const [cfgTemperature, setCfgTemperature] = useState(0.2);
  const [cfgTimeout, setCfgTimeout] = useState(180);
  const [cfgOcrMode, setCfgOcrMode] = useState<OcrMode>('auto');
  const [cfgMinerUTier, setCfgMinerUTier] = useState('standard');
  const [cfgAutoGlossary, setCfgAutoGlossary] = useState(true);
  const [cfgSkipReferences, setCfgSkipReferences] = useState(true);
  const [cfgFixedTables, setCfgFixedTables] = useState(false);

  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    setProfileName(activeProfile.name);
    setProfileMode(activeProfile.mode);
    setProfileUrl(activeProfile.url);
    setProfileToken(activeProfile.token);
  }, [activeProfile.id, activeProfile.name, activeProfile.mode, activeProfile.url, activeProfile.token]);

  useEffect(() => {
    setLocalEngineDir(settings.localEngineDir);
    setLocalHost(settings.localHost || '127.0.0.1');
    setLocalPort(settings.localPort || 18765);
  }, [settings.localEngineDir, settings.localHost, settings.localPort]);

  const runDetectLocal = async (dir: string) => {
    if (!window.hbtrans) return;
    const res = await window.hbtrans.detectLocalBackend(dir, settings.localPythonPath);
    setDetection(res);
  };

  useEffect(() => {
    if (profileMode === 'local') {
      void runDetectLocal(localEngineDir);
    }
  }, [profileMode, localEngineDir]);

  const loadServerConfig = async (customClient?: HBTransClient) => {
    const target = customClient || client;
    setLoadingConfig(true);
    setConfigError(null);
    try {
      const cfg = await target.getConfig();
      setServerConfig(cfg);
      setCfgBaseUrl(cfg.base_url || '');
      setCfgModel(cfg.model || '');
      setCfgApiKeyInput('');
      setCfgTargetLang(cfg.target_lang || '简体中文');
      setCfgConcurrency(cfg.concurrency ?? 4);
      setCfgTemperature(cfg.temperature ?? 0.2);
      setCfgTimeout(cfg.timeout ?? 180);
      setCfgOcrMode(cfg.mineru_ocr_mode || 'auto');
      setCfgMinerUTier(cfg.mineru_tier || 'standard');
      setCfgAutoGlossary(Boolean(cfg.auto_glossary));
      setCfgSkipReferences(Boolean(cfg.skip_references));
      setCfgFixedTables(Boolean(cfg.fixed_translate_tables));
    } catch (err) {
      setServerConfig(null);
      setConfigError(err instanceof Error ? err.message : '无法读取服务端配置');
    } finally {
      setLoadingConfig(false);
    }
  };

  useEffect(() => {
    void loadServerConfig();
  }, [client]);

  const handleSelectProfile = async (profileId: string) => {
    setTestResult(null);
    await onSaveSettings({ ...settings, activeProfileId: profileId });
  };

  const handleAddProfile = async () => {
    const id = `node-${Date.now().toString(36)}`;
    const nextProfile: ServerProfile = {
      id,
      name: `远程节点 ${settings.profiles.length + 1}`,
      mode: 'remote',
      url: 'https://hbtrans.example.com',
      token: '',
    };
    await onSaveSettings({
      ...settings,
      activeProfileId: id,
      profiles: [...settings.profiles, nextProfile],
    });
    onToast('info', '已创建新服务器节点配置');
  };

  const handleDeleteProfile = async (id: string) => {
    if (settings.profiles.length <= 1) {
      onToast('info', '至少需要保留一个连接节点');
      return;
    }
    const remaining = settings.profiles.filter((p) => p.id !== id);
    await onSaveSettings({
      ...settings,
      activeProfileId: remaining[0].id,
      profiles: remaining,
    });
    onToast('success', '已移除节点配置');
  };

  const handleSaveConnection = async () => {
    const cleanUrl = profileUrl.trim().replace(/\/+$/, '');
    if (!cleanUrl) {
      onToast('error', 'Server URL 不能为空');
      return;
    }
    const updatedProfiles = settings.profiles.map((p) =>
      p.id === activeProfile.id
        ? {
            ...p,
            name: profileName.trim() || p.name,
            mode: profileMode,
            url: cleanUrl,
            token: profileToken.trim(),
          }
        : p,
    );
    await onSaveSettings({
      ...settings,
      profiles: updatedProfiles,
      localEngineDir: localEngineDir.trim(),
      localHost: hostOrDefault(localHost),
      localPort: portOrDefault(localPort),
    });
    onToast('success', '已保存连接配置');
    await onRefreshHealth();
    const probeClient = new HBTransClient(cleanUrl, profileToken.trim());
    await loadServerConfig(probeClient);
  };

  const handleTestConnection = async () => {
    const cleanUrl = profileUrl.trim().replace(/\/+$/, '');
    if (!cleanUrl) {
      onToast('error', '请先填写 Server URL');
      return;
    }
    setTesting(true);
    try {
      const probe = new HBTransClient(cleanUrl, profileToken.trim());
      const res = await probe.testConnection();
      setTestResult(res);
      if (res.online && res.authOk) {
        onToast('success', `连接成功 (${res.latencyMs}ms)`);
        await loadServerConfig(probe);
      } else if (res.online && !res.authOk) {
        onToast('error', res.authMessage);
      } else {
        onToast('error', res.error || '无法连接到目标节点');
      }
    } finally {
      setTesting(false);
    }
  };

  const handleBrowseEngineDir = async () => {
    if (!window.hbtrans) return;
    const picked = await window.hbtrans.pickDirectory('选择 HBTrans 本机引擎目录', localEngineDir);
    if (picked) {
      setLocalEngineDir(picked);
      await runDetectLocal(picked);
    }
  };

  const hostOrDefault = (value: string) => value.trim() || '127.0.0.1';
  const portOrDefault = (value: number) => Number(value) || 18765;
  const buildLocalUrl = (hostValue: string, portValue: number) =>
    `http://${hostOrDefault(hostValue)}:${portOrDefault(portValue)}`;

  // In 本机引擎模式 the profile URL is derived from 监听地址/端口. Keeping it
  // aligned prevents the client from still calling 127.0.0.1 after the engine
  // was bound to a LAN IP.
  const handleLocalHostChange = (value: string) => {
    setLocalHost(value);
    if (profileMode === 'local') {
      setProfileUrl(buildLocalUrl(value, localPort));
    }
  };

  const handleLocalPortChange = (value: number) => {
    setLocalPort(value);
    if (profileMode === 'local') {
      setProfileUrl(buildLocalUrl(localHost, value));
    }
  };

  const handleStartLocalBackend = async () => {
    if (!window.hbtrans) return;
    setBackendBusy(true);
    setShowBackendLogs(true);
    try {
      const host = hostOrDefault(localHost);
      const port = portOrDefault(localPort);
      const localUrl = buildLocalUrl(host, port);
      const activeUrl = (activeProfile.url || '').trim().replace(/\/+$/, '');
      const shouldSyncProfileUrl = profileMode === 'local' && activeUrl !== localUrl;
      if (shouldSyncProfileUrl) {
        setProfileUrl(localUrl);
        const updatedProfiles = settings.profiles.map((p) =>
          p.id === activeProfile.id ? { ...p, mode: 'local' as ServerMode, url: localUrl } : p,
        );
        await onSaveSettings({
          ...settings,
          profiles: updatedProfiles,
          localEngineDir: localEngineDir.trim(),
          localHost: host,
          localPort: port,
        });
      } else if (localEngineDir.trim() !== settings.localEngineDir || host !== settings.localHost || port !== settings.localPort) {
        await onSaveSettings({
          ...settings,
          localEngineDir: localEngineDir.trim(),
          localHost: host,
          localPort: port,
        });
      }
      const st = await window.hbtrans.startLocalBackend(
        localEngineDir.trim(),
        host,
        port,
        settings.localPythonPath,
      );
      if (st.state === 'error' && st.lastError) {
        onToast('error', st.lastError);
      } else {
        onToast('info', '正在启动本机 HBTrans 引擎...');
        window.setTimeout(() => {
          void onRefreshHealth();
          void loadServerConfig();
        }, 2500);
      }
    } finally {
      setBackendBusy(false);
    }
  };

  const handleStopLocalBackend = async () => {
    if (!window.hbtrans) return;
    setBackendBusy(true);
    try {
      await window.hbtrans.stopLocalBackend();
      onToast('info', '已停止本机引擎');
      window.setTimeout(() => void onRefreshHealth(), 600);
    } finally {
      setBackendBusy(false);
    }
  };

  const handleSaveServerConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    try {
      const patch: ServerConfigUpdate = {
        base_url: cfgBaseUrl.trim(),
        model: cfgModel.trim(),
        target_lang: cfgTargetLang.trim() || '简体中文',
        concurrency: Number(cfgConcurrency) || 4,
        temperature: Number(cfgTemperature),
        timeout: Number(cfgTimeout) || 180,
        mineru_ocr_mode: cfgOcrMode,
        mineru_tier: cfgMinerUTier,
        auto_glossary: cfgAutoGlossary,
        skip_references: cfgSkipReferences,
        fixed_translate_tables: cfgFixedTables,
      };
      if (cfgApiKeyInput.trim()) {
        patch.api_key = cfgApiKeyInput.trim();
      }
      const updated = await client.updateConfig(patch);
      setServerConfig(updated);
      setCfgApiKeyInput('');
      onToast('success', '服务端 LLM 与翻译引擎参数已更新并持久化');
      await onRefreshHealth();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '更新服务端配置失败');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleCopy = async (id: string, value: string, label: string) => {
    if (!value) {
      onToast('info', `${label}为空`);
      return;
    }
    try {
      if (window.hbtrans) {
        await window.hbtrans.copyText(value);
      } else {
        await navigator.clipboard.writeText(value);
      }
      setCopiedId(id);
      onToast('success', `已复制${label}`);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      onToast('error', '复制失败');
    }
  };

  const handleThemeChange = async (theme: ThemeMode) => {
    await onSaveSettings({ ...settings, theme });
  };

  const handleMinimizeToTrayChange = async (checked: boolean) => {
    await onSaveSettings({ ...settings, minimizeToTray: checked });
  };

  const isLocalRunning = localStatus?.state === 'running' || localStatus?.state === 'starting';

  return (
    <div className="page-scroll">
      <div className="page-container">
        <div className="page-header">
          <div>
            <h1 className="page-title">节点与设置</h1>
            <p className="page-desc">
              支持纯客户端直连远程 GPU 服务器（零 Python/CUDA 依赖），亦可一键托管本机 HBTrans 翻译引擎
            </p>
          </div>
        </div>

        {/* 1. Connection & Server Profiles Card */}
        <section className="card">
          <div className="card-header" style={{ flexWrap: 'wrap' }}>
            <h2 className="card-title">
              <Server size={15} color="var(--accent)" />
              服务端连接配置
            </h2>
            <div className="segmented">
              <button
                type="button"
                className={`segmented-btn ${profileMode === 'local' ? 'active' : ''}`}
                onClick={() => {
                  setProfileMode('local');
                  // Always follow the configured listen address/port so the
                  // client does not stay pinned to 127.0.0.1 after the engine
                  // was bound to a LAN IP.
                  setProfileUrl(buildLocalUrl(localHost, localPort));
                }}
              >
                <Laptop size={12} style={{ marginRight: 5, verticalAlign: '-2px' }} />
                本机引擎模式
              </button>
              <button
                type="button"
                className={`segmented-btn ${profileMode === 'remote' ? 'active' : ''}`}
                onClick={() => setProfileMode('remote')}
              >
                <Globe size={12} style={{ marginRight: 5, verticalAlign: '-2px' }} />
                远程服务器模式
              </button>
            </div>
          </div>

          <div className="card-body">
            {/* Saved Server Profiles */}
            <div className="profile-pill-row">
              {settings.profiles.map((p) => (
                <div
                  key={p.id}
                  className={`profile-pill ${p.id === activeProfile.id ? 'active' : ''}`}
                  onClick={() => void handleSelectProfile(p.id)}
                >
                  {p.mode === 'local' ? <Laptop size={13} /> : <Globe size={13} />}
                  <span>{p.name}</span>
                  {settings.profiles.length > 1 && p.id === activeProfile.id && (
                    <Trash2
                      size={12}
                      style={{ marginLeft: 4, opacity: 0.7 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteProfile(p.id);
                      }}
                    />
                  )}
                </div>
              ))}
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void handleAddProfile()}>
                <Plus size={13} />
                新建节点
              </button>
            </div>

            <div className="form-grid-3">
              <div>
                <label className="field-label">节点名称</label>
                <input
                  className="input"
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  placeholder="例如：实验室 RTX 4090 节点"
                />
              </div>

              <div>
                <label className="field-label">Server URL</label>
                <input
                  className="input input-mono"
                  value={profileUrl}
                  onChange={(e) => setProfileUrl(e.target.value)}
                  placeholder="http://127.0.0.1:18765 或 https://..."
                />
              </div>

              <div>
                <label className="field-label">API Token（Bearer 鉴权，可选）</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input input-mono"
                    type={showToken ? 'text' : 'password'}
                    value={profileToken}
                    onChange={(e) => setProfileToken(e.target.value)}
                    placeholder="服务端未设 Token 时留空"
                  />
                  <button
                    type="button"
                    className="btn btn-icon"
                    onClick={() => setShowToken((v) => !v)}
                    title={showToken ? '隐藏 Token' : '显示 Token'}
                  >
                    {showToken ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14 }}>
              <button type="button" className="btn btn-primary" onClick={() => void handleSaveConnection()}>
                <Save size={14} />
                应用并保存节点
              </button>
              <button
                type="button"
                className="btn btn-soft"
                onClick={() => void handleTestConnection()}
                disabled={testing}
              >
                <PlugZap size={14} className={testing ? 'spin' : undefined} />
                {testing ? '正在检测...' : '测试连接'}
              </button>
            </div>

            {/* Live Connection Test Diagnostics */}
            {testResult && (
              <div className="diag-grid">
                <div className="diag-item">
                  <div className="diag-label">连通性 & 延迟</div>
                  <div
                    className="diag-value"
                    style={{ color: testResult.online ? 'var(--success)' : 'var(--danger)' }}
                  >
                    {testResult.online
                      ? `在线 · ${testResult.latencyMs}ms (v${testResult.health?.version || '1.0'})`
                      : `离线 (${testResult.error || '不可达'})`}
                  </div>
                </div>
                <div className="diag-item">
                  <div className="diag-label">GPU 硬件加速</div>
                  <div className="diag-value">
                    {testResult.health
                      ? testResult.health.gpu_available
                        ? testResult.health.gpu_name || 'CUDA GPU 可用'
                        : 'CPU 模式'
                      : '—'}
                  </div>
                </div>
                <div className="diag-item">
                  <div className="diag-label">鉴权状态</div>
                  <div
                    className="diag-value"
                    style={{ color: testResult.authOk ? 'var(--success)' : 'var(--danger)' }}
                  >
                    {testResult.authMessage}
                  </div>
                </div>
                <div className="diag-item">
                  <div className="diag-label">默认模型 / 队列</div>
                  <div className="diag-value">
                    {testResult.health
                      ? `${testResult.health.default_model} · 运行 ${testResult.health.queue_running} / 等待 ${testResult.health.queue_pending}`
                      : '—'}
                  </div>
                </div>
              </div>
            )}

            {/* Local Backend One-Click Launcher */}
            {profileMode === 'local' && (
              <div
                style={{
                  marginTop: 18,
                  padding: 15,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-surface-muted)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    marginBottom: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Terminal size={15} color="var(--accent)" />
                    <strong style={{ fontSize: 13.5 }}>本机引擎一键托管（可选）</strong>
                    <span
                      className={`badge ${
                        localStatus?.state === 'running'
                          ? 'badge-success'
                          : localStatus?.state === 'starting'
                            ? 'badge-warning'
                            : localStatus?.state === 'error'
                              ? 'badge-danger'
                              : 'badge-neutral'
                      }`}
                    >
                      {localStatus?.state === 'running'
                        ? `运行中${localStatus.pid ? ` (PID ${localStatus.pid})` : ''}`
                        : localStatus?.state === 'starting'
                          ? '启动中...'
                          : localStatus?.state === 'error'
                            ? '启动异常'
                            : '未托管运行'}
                    </span>
                  </div>

                  <div style={{ display: 'flex', gap: 8 }}>
                    {isLocalRunning ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger-soft"
                        onClick={() => void handleStopLocalBackend()}
                        disabled={backendBusy}
                      >
                        <Square size={12} />
                        停止本机引擎
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => void handleStartLocalBackend()}
                        disabled={backendBusy || (detection !== null && !detection.available)}
                      >
                        <Play size={12} />
                        一键启动本机引擎
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setShowBackendLogs((v) => !v)}
                    >
                      {showBackendLogs ? '收起日志' : '引擎日志'}
                    </button>
                  </div>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 130px 96px',
                    gap: 10,
                    alignItems: 'end',
                  }}
                >
                  <div>
                    <label className="field-label">本机引擎根目录（包含 run_server.py 与 .venv）</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input input-mono"
                        value={localEngineDir}
                        onChange={(e) => setLocalEngineDir(e.target.value)}
                        placeholder="例如：C:\Users\Administrator\mineru-env"
                      />
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void handleBrowseEngineDir()}
                      >
                        <FolderSearch size={14} />
                        选择
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="field-label">监听地址</label>
                    <input
                      className="input input-mono"
                      value={localHost}
                      onChange={(e) => handleLocalHostChange(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">端口</label>
                    <input
                      className="input input-mono"
                      type="number"
                      value={localPort}
                      onChange={(e) => handleLocalPortChange(Number(e.target.value))}
                    />
                  </div>
                </div>

                {detection && (
                  <div
                    className="field-hint"
                    style={{
                      marginTop: 8,
                      color: detection.available ? 'var(--success)' : 'var(--warning)',
                    }}
                  >
                    {detection.available
                      ? `已检测到可用本机环境：${detection.pythonPath}`
                      : `检测提示：${detection.reason}（如使用远程 GPU 服务器，请切换上方「远程服务器模式」）`}
                  </div>
                )}

                {showBackendLogs && (
                  <div className="log-box" style={{ marginTop: 10 }}>
                    {localStatus?.logs && localStatus.logs.length > 0
                      ? localStatus.logs.join('\n')
                      : '[尚未启动本机托管进程]'}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* 2. Server LLM & Translation Engine Config (`GET/PUT /api/v1/config`) */}
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <Sliders size={15} color="var(--accent)" />
              服务端模型与排版引擎参数
            </h2>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void loadServerConfig()}
              disabled={loadingConfig}
            >
              <RefreshCw size={12} className={loadingConfig ? 'spin' : undefined} />
              刷新服务端参数
            </button>
          </div>

          <div className="card-body">
            {configError ? (
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--warning-soft)',
                  border: '1px solid var(--warning-border)',
                  color: 'var(--warning)',
                  fontSize: 13,
                }}
              >
                暂无法读取服务端配置：{configError}。请先确保目标 HBTrans 服务端已启动并完成鉴权。
              </div>
            ) : (
              <form onSubmit={(e) => void handleSaveServerConfig(e)}>
                <div className="form-grid-3">
                  <div>
                    <label className="field-label">LLM Base URL</label>
                    <input
                      className="input input-mono"
                      value={cfgBaseUrl}
                      onChange={(e) => setCfgBaseUrl(e.target.value)}
                      placeholder="https://api.openai.com/v1"
                    />
                  </div>

                  <div>
                    <label className="field-label">模型名称 (Model)</label>
                    <input
                      className="input input-mono"
                      value={cfgModel}
                      onChange={(e) => setCfgModel(e.target.value)}
                      placeholder="minimax-m4 / gpt-4o-mini / deepseek-chat"
                    />
                  </div>

                  <div>
                    <label className="field-label">
                      LLM API Key（仅写入不回显）
                      {serverConfig?.api_key_configured && (
                        <span
                          className="badge badge-success"
                          style={{ marginLeft: 6, fontSize: 10.5 }}
                        >
                          已配置 {serverConfig.api_key_preview}
                        </span>
                      )}
                    </label>
                    <input
                      className="input input-mono"
                      type="password"
                      value={cfgApiKeyInput}
                      onChange={(e) => setCfgApiKeyInput(e.target.value)}
                      placeholder="留空则保持服务端现有密钥不变"
                    />
                  </div>

                  <div>
                    <label className="field-label">并发请求数 (Concurrency)</label>
                    <input
                      className="input input-mono"
                      type="number"
                      min={1}
                      max={32}
                      value={cfgConcurrency}
                      onChange={(e) => setCfgConcurrency(Number(e.target.value))}
                    />
                  </div>

                  <div>
                    <label className="field-label">采样温度 (Temperature)</label>
                    <input
                      className="input input-mono"
                      type="number"
                      step={0.05}
                      min={0}
                      max={1.5}
                      value={cfgTemperature}
                      onChange={(e) => setCfgTemperature(Number(e.target.value))}
                    />
                  </div>

                  <div>
                    <label className="field-label">单请求超时 (秒)</label>
                    <input
                      className="input input-mono"
                      type="number"
                      min={15}
                      max={600}
                      value={cfgTimeout}
                      onChange={(e) => setCfgTimeout(Number(e.target.value))}
                    />
                  </div>

                  <div>
                    <label className="field-label">默认目标语言</label>
                    <input
                      className="input"
                      value={cfgTargetLang}
                      onChange={(e) => setCfgTargetLang(e.target.value)}
                    />
                  </div>

                  <div>
                    <label className="field-label">默认 OCR 模式</label>
                    <select
                      className="select"
                      value={cfgOcrMode}
                      onChange={(e) => setCfgOcrMode(e.target.value as OcrMode)}
                    >
                      <option value="auto">auto（自动判定扫描件/电子版）</option>
                      <option value="txt">txt（电子版文本层优先）</option>
                      <option value="ocr">ocr（强制全页 OCR）</option>
                    </select>
                  </div>

                  <div>
                    <label className="field-label">MinerU 算力档位</label>
                    <select
                      className="select"
                      value={cfgMinerUTier}
                      onChange={(e) => setCfgMinerUTier(e.target.value)}
                    >
                      <option value="standard">standard（标准精度）</option>
                      <option value="fast">fast（轻量高速）</option>
                      <option value="high">high（高精度显存优先）</option>
                    </select>
                  </div>
                </div>

                <div className="options-row">
                  <label className="toggle-check">
                    <input
                      type="checkbox"
                      checked={cfgAutoGlossary}
                      onChange={(e) => setCfgAutoGlossary(e.target.checked)}
                    />
                    默认自动提取术语
                  </label>

                  <label className="toggle-check">
                    <input
                      type="checkbox"
                      checked={cfgSkipReferences}
                      onChange={(e) => setCfgSkipReferences(e.target.checked)}
                    />
                    默认跳过参考文献
                  </label>

                  <label className="toggle-check">
                    <input
                      type="checkbox"
                      checked={cfgFixedTables}
                      onChange={(e) => setCfgFixedTables(e.target.checked)}
                    />
                    原版排版翻译表格单元格
                  </label>

                  <div style={{ marginLeft: 'auto' }}>
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={savingConfig || !serverConfig}
                    >
                      <Save size={14} />
                      {savingConfig ? '正在保存...' : '保存到服务端'}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        </section>

        {/* 3. Desktop Client Preferences */}
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <Monitor size={15} color="var(--accent)" />
              桌面客户端偏好
            </h2>
          </div>
          <div className="card-body">
            <div className="form-grid-2" style={{ alignItems: 'center' }}>
              <div>
                <div className="field-label">外观主题</div>
                <div className="segmented">
                  {(['light', 'dark', 'system'] as ThemeMode[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={`segmented-btn ${settings.theme === t ? 'active' : ''}`}
                      onClick={() => void handleThemeChange(t)}
                    >
                      {t === 'light' ? '浅色' : t === 'dark' ? '深色' : '跟随系统'}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="field-label">系统托盘行为</div>
                <label className="toggle-check" style={{ marginTop: 4 }}>
                  <input
                    type="checkbox"
                    checked={settings.minimizeToTray}
                    onChange={(e) => void handleMinimizeToTrayChange(e.target.checked)}
                  />
                  关闭窗口时最小化到系统托盘（后台继续追踪翻译进度）
                </label>
              </div>
            </div>

            {appInfo && (
              <div className="field-hint" style={{ marginTop: 12, fontFamily: 'var(--font-mono)' }}>
                客户端配置文件：{appInfo.userDataPath}\settings.json
              </div>
            )}
          </div>
        </section>

        {/* 4. Zotero 8/9/10 Plugin One-Click Integration Card */}
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <BookOpenCheck size={15} color="var(--accent)" />
              Zotero 8 / 9 / 10 插件一键接入指南
            </h2>
            <span className="badge badge-accent">zotero-hbtrans.xpi</span>
          </div>

          <div className="card-body">
            <div className="zotero-steps">
              <div className="zotero-step">
                <div className="zotero-step-num">1</div>
                <div style={{ fontWeight: 600, fontSize: 13 }}>安装 HBTrans 扩展</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                  打开 Zotero 8/9/10，进入「工具 → 插件 → 齿轮图标 → Install Add-on From File…」，选择{' '}
                  <code>zotero-hbtrans.xpi</code> 完成安装。
                </div>
              </div>
              <div className="zotero-step">
                <div className="zotero-step-num">2</div>
                <div style={{ fontWeight: 600, fontSize: 13 }}>填入当前节点地址与密钥</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                  在 Zotero「设置 → HBTrans」中粘贴下方 <strong>Server URL</strong> 与{' '}
                  <strong>API Token</strong>，点击「测试连接」确认就绪。
                </div>
              </div>
              <div className="zotero-step">
                <div className="zotero-step-num">3</div>
                <div style={{ fontWeight: 600, fontSize: 13 }}>右键论文一键翻译并回挂</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                  右键任意文献条目选择「HBTrans 翻译 PDF」，译文 PDF 将自动挂载为子附件并在 Zotero 阅读器中打开，所有任务同步显示在本桌面端工作台。
                </div>
              </div>
            </div>

            <div className="copy-strip">
              <div style={{ flex: 1, minWidth: 240 }}>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>当前节点 Server URL</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 600 }}>
                  {activeProfile.url}
                </div>
              </div>
              <div style={{ minWidth: 160 }}>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>API Token</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>
                  {activeProfile.token ? '••••••••••••（已配置）' : '未设置（本地开放模式）'}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-sm btn-soft"
                  onClick={() => void handleCopy('url', activeProfile.url, 'Server URL')}
                >
                  {copiedId === 'url' ? <Check size={13} /> : <Copy size={13} />}
                  复制 Server URL
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handleCopy('token', activeProfile.token, 'API Token')}
                  disabled={!activeProfile.token}
                >
                  {copiedId === 'token' ? <Check size={13} /> : <Copy size={13} />}
                  复制 Token
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    void handleCopy(
                      'bundle',
                      `Server URL: ${activeProfile.url}\nAPI Token: ${activeProfile.token || '(未设置)'}`,
                      '完整接入信息',
                    )
                  }
                >
                  {copiedId === 'bundle' ? <Check size={13} /> : <Copy size={13} />}
                  复制全部
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
