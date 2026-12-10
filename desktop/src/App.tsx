import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HBTransClient } from './api/client';
import { NavTab, Sidebar } from './components/Sidebar';
import { ToastContainer, ToastItem } from './components/Toast';
import { GlossaryPage } from './pages/GlossaryPage';
import { ReaderPage } from './pages/ReaderPage';
import { SettingsPage } from './pages/SettingsPage';
import { TranslatePage } from './pages/TranslatePage';
import {
  AppInfo,
  ClientSettings,
  HealthResponse,
  LocalBackendStatus,
  TaskRecord,
  TERMINAL_STATUSES,
} from './types/api';

const FALLBACK_SETTINGS: ClientSettings = {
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
  localEngineDir: '',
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

function readInitialTab(): NavTab {
  try {
    const hash = window.location.hash.replace(/^#\/?/, '').trim();
    if (hash === 'translate' || hash === 'reader' || hash === 'glossary' || hash === 'settings') {
      return hash;
    }
  } catch {
    // ignore
  }
  return 'translate';
}

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<NavTab>(readInitialTab);
  const [settings, setSettings] = useState<ClientSettings>(FALLBACK_SETTINGS);
  const [settingsReady, setSettingsReady] = useState(false);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [localStatus, setLocalStatus] = useState<LocalBackendStatus | null>(null);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);

  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [loadingTasks, setLoadingTasks] = useState(false);

  const [globalGlossary, setGlobalGlossary] = useState<Record<string, string>>({});
  const [loadingGlossary, setLoadingGlossary] = useState(false);

  const [readerTaskId, setReaderTaskId] = useState<string | null>(null);
  const [glossaryTaskId, setGlossaryTaskId] = useState<string | null>(null);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeqRef = useRef(1);
  const sseUnsubsRef = useRef<Map<string, () => void>>(new Map());

  const [systemDark, setSystemDark] = useState(() =>
    window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)').matches : false,
  );

  const pushToast = useCallback(
    (
      kind: 'success' | 'error' | 'info',
      message: string,
      action?: { label: string; onClick: () => void },
    ) => {
      const id = toastSeqRef.current++;
      setToasts((prev) => [
        ...prev.slice(-3),
        {
          id,
          kind,
          message,
          actionLabel: action?.label,
          onAction: action?.onClick,
        },
      ]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, action ? 6500 : 3800);
    },
    [],
  );

  // Sync URL hash changes (handy for deep-linking / automated views)
  useEffect(() => {
    const onHashChange = () => setActiveTab(readInitialTab());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // Track system dark mode
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  // Load persisted Electron settings & subscribe IPC listeners
  useEffect(() => {
    let unsubBackend: (() => void) | undefined;
    let unsubTray: (() => void) | undefined;

    const init = async () => {
      if (window.hbtrans) {
        try {
          const [loaded, info, backendSt] = await Promise.all([
            window.hbtrans.getSettings(),
            window.hbtrans.getAppInfo(),
            window.hbtrans.getLocalBackendStatus(),
          ]);
          setSettings(loaded);
          setAppInfo(info);
          setLocalStatus(backendSt);
        } catch {
          // fallback defaults
        }
        unsubBackend = window.hbtrans.onLocalBackendStatus((st) => {
          setLocalStatus(st);
        });
      } else {
        try {
          const raw = localStorage.getItem('hbtrans_client_settings');
          if (raw) {
            setSettings({ ...FALLBACK_SETTINGS, ...(JSON.parse(raw) as Partial<ClientSettings>) });
          }
        } catch {
          // ignore
        }
      }
      setSettingsReady(true);
    };

    void init();
    return () => {
      unsubBackend?.();
      unsubTray?.();
    };
  }, []);

  const effectiveTheme: 'light' | 'dark' =
    settings.theme === 'system' ? (systemDark ? 'dark' : 'light') : settings.theme;

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', effectiveTheme);
  }, [effectiveTheme]);

  const activeProfile = useMemo(
    () => settings.profiles.find((p) => p.id === settings.activeProfileId) || settings.profiles[0],
    [settings],
  );

  const client = useMemo(
    () => new HBTransClient(activeProfile.url, activeProfile.token),
    [activeProfile.url, activeProfile.token],
  );

  const saveSettings = useCallback(async (next: ClientSettings) => {
    setSettings(next);
    if (window.hbtrans) {
      await window.hbtrans.saveSettings(next);
    } else {
      try {
        localStorage.setItem('hbtrans_client_settings', JSON.stringify(next));
      } catch {
        // ignore
      }
    }
  }, []);

  const refreshHealth = useCallback(async () => {
    setCheckingHealth(true);
    try {
      const h = await client.getHealth();
      setHealth(h);
    } catch {
      setHealth(null);
    } finally {
      setCheckingHealth(false);
    }
  }, [client]);

  const refreshTasks = useCallback(async () => {
    setLoadingTasks(true);
    try {
      const res = await client.listTasks(50, 0);
      setTasks(res.tasks || []);
    } catch {
      // Keep UI clean if backend offline
    } finally {
      setLoadingTasks(false);
    }
  }, [client]);

  const refreshGlossary = useCallback(async () => {
    setLoadingGlossary(true);
    try {
      const res = await client.getGlossary();
      setGlobalGlossary(res.glossary || {});
    } catch {
      // offline or unauthorized
    } finally {
      setLoadingGlossary(false);
    }
  }, [client]);

  // Initial fetch & periodic health heartbeat when client/profile changes
  useEffect(() => {
    if (!settingsReady) return;
    // Clear previous SSE subscriptions when switching servers
    for (const unsub of sseUnsubsRef.current.values()) unsub();
    sseUnsubsRef.current.clear();

    void refreshHealth();
    void refreshTasks();
    void refreshGlossary();

    const heartbeat = window.setInterval(() => {
      void refreshHealth();
    }, 15000);

    const unsubTray = window.hbtrans?.onTrayCheckHealth(() => {
      void refreshHealth();
      void refreshTasks();
    });

    return () => {
      window.clearInterval(heartbeat);
      unsubTray?.();
    };
  }, [settingsReady, client, refreshHealth, refreshTasks, refreshGlossary]);

  // Subscribe to SSE (`GET /api/v1/tasks/{id}/events`) for every active task
  useEffect(() => {
    const activeIds = new Set(
      tasks.filter((t) => !TERMINAL_STATUSES.has(t.status)).map((t) => t.task_id),
    );

    // Unsubscribe finished or removed tasks
    for (const [id, unsub] of sseUnsubsRef.current.entries()) {
      if (!activeIds.has(id)) {
        unsub();
        sseUnsubsRef.current.delete(id);
      }
    }

    // Subscribe newly active tasks
    for (const id of activeIds) {
      if (!sseUnsubsRef.current.has(id)) {
        const unsub = client.subscribeTaskEvents(id, (updated) => {
          setTasks((prev) => {
            const exists = prev.some((t) => t.task_id === updated.task_id);
            if (!exists) return [updated, ...prev];
            return prev.map((t) => (t.task_id === updated.task_id ? updated : t));
          });
          if (TERMINAL_STATUSES.has(updated.status)) {
            const fn = sseUnsubsRef.current.get(id);
            if (fn) {
              fn();
              sseUnsubsRef.current.delete(id);
            }
            void refreshHealth();
          }
        });
        sseUnsubsRef.current.set(id, unsub);
      }
    }
  }, [tasks, client, refreshHealth]);

  useEffect(() => {
    return () => {
      for (const unsub of sseUnsubsRef.current.values()) unsub();
      sseUnsubsRef.current.clear();
    };
  }, []);

  const handleTaskCreated = useCallback((task: TaskRecord) => {
    setTasks((prev) => [task, ...prev.filter((t) => t.task_id !== task.task_id)]);
  }, []);

  const handleTaskUpdated = useCallback((task: TaskRecord) => {
    setTasks((prev) => prev.map((t) => (t.task_id === task.task_id ? task : t)));
  }, []);

  const handleTaskDeleted = useCallback((taskId: string) => {
    setTasks((prev) => prev.filter((t) => t.task_id !== taskId));
  }, []);

  const handleSaveGlobalGlossary = useCallback(
    async (next: Record<string, string>) => {
      try {
        const res = await client.updateGlossary(next);
        setGlobalGlossary(res.glossary || next);
        pushToast('success', `已保存 ${Object.keys(res.glossary || next).length} 条全局术语`);
      } catch (err) {
        pushToast('error', err instanceof Error ? err.message : '保存术语表失败');
        throw err;
      }
    },
    [client, pushToast],
  );

  const handlePromoteTerms = useCallback(
    async (entries: Record<string, string>) => {
      const merged = { ...globalGlossary, ...entries };
      await handleSaveGlobalGlossary(merged);
    },
    [globalGlossary, handleSaveGlobalGlossary],
  );

  const activeCount = useMemo(
    () => tasks.filter((t) => !TERMINAL_STATUSES.has(t.status)).length,
    [tasks],
  );

  const handleToggleTheme = () => {
    const nextTheme = effectiveTheme === 'dark' ? 'light' : 'dark';
    void saveSettings({ ...settings, theme: nextTheme });
  };

  if (!settingsReady) {
    return null;
  }

  return (
    <div className="app-shell">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        activeCount={activeCount}
        profile={activeProfile}
        health={health}
        checkingHealth={checkingHealth}
        onRefreshHealth={() => void refreshHealth()}
        effectiveTheme={effectiveTheme}
        onToggleTheme={handleToggleTheme}
        appVersion={appInfo?.version || '1.0.0'}
      />

      <main className="main-area">
        {activeTab === 'translate' && (
          <TranslatePage
            client={client}
            settings={settings}
            onUpdateSettings={saveSettings}
            health={health}
            tasks={tasks}
            loadingTasks={loadingTasks}
            onRefreshTasks={refreshTasks}
            onTaskCreated={handleTaskCreated}
            onTaskUpdated={handleTaskUpdated}
            onTaskDeleted={handleTaskDeleted}
            onOpenInReader={(id) => {
              setReaderTaskId(id);
              setActiveTab('reader');
            }}
            onOpenGlossaryForTask={(id) => {
              setGlossaryTaskId(id);
              setActiveTab('glossary');
            }}
            onToast={pushToast}
          />
        )}

        {activeTab === 'reader' && (
          <ReaderPage
            client={client}
            tasks={tasks}
            selectedTaskId={readerTaskId}
            onSelectTask={setReaderTaskId}
            globalGlossary={globalGlossary}
            onPromoteTerms={handlePromoteTerms}
            onToast={pushToast}
          />
        )}

        {activeTab === 'glossary' && (
          <GlossaryPage
            globalGlossary={globalGlossary}
            loading={loadingGlossary}
            tasks={tasks}
            initialTaskId={glossaryTaskId}
            onReload={refreshGlossary}
            onSaveGlobal={handleSaveGlobalGlossary}
            onPromoteTerms={handlePromoteTerms}
            onToast={pushToast}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsPage
            client={client}
            settings={settings}
            appInfo={appInfo}
            localStatus={localStatus}
            onSaveSettings={saveSettings}
            onRefreshHealth={refreshHealth}
            onToast={pushToast}
          />
        )}
      </main>

      <ToastContainer
        items={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
};
