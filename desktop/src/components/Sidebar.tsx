import React from 'react';
import {
  FileText,
  Columns2,
  BookMarked,
  Settings,
  Cpu,
  Sparkles,
  Sun,
  Moon,
  RefreshCw,
  LucideIcon,
} from 'lucide-react';
import { HealthResponse, ServerProfile } from '../types/api';

export type NavTab = 'translate' | 'reader' | 'glossary' | 'settings';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  activeCount: number;
  profile: ServerProfile;
  health: HealthResponse | null;
  checkingHealth: boolean;
  onRefreshHealth: () => void;
  effectiveTheme: 'light' | 'dark';
  onToggleTheme: () => void;
  appVersion: string;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  activeCount,
  profile,
  health,
  checkingHealth,
  onRefreshHealth,
  effectiveTheme,
  onToggleTheme,
  appVersion,
}) => {
  const navItems: Array<{
    id: NavTab;
    label: string;
    Icon: LucideIcon;
    badge?: number;
  }> = [
    { id: 'translate', label: '工作台', Icon: FileText, badge: activeCount > 0 ? activeCount : undefined },
    { id: 'reader', label: '双栏阅读', Icon: Columns2 },
    { id: 'glossary', label: '术语表', Icon: BookMarked },
    { id: 'settings', label: '节点与设置', Icon: Settings },
  ];

  const isOnline = health !== null && health.status === 'ok';
  const gpuLabel = health
    ? health.gpu_available && health.gpu_name
      ? health.gpu_name.replace(/^NVIDIA\s+GeForce\s+/i, '')
      : 'CPU 推理模式'
    : '等待连接';

  return (
    <aside className="sidebar">
      <div className="brand-header">
        <div className="brand-logo" aria-hidden="true">
          <svg viewBox="0 0 64 64" width="34" height="34">
            <defs>
              <linearGradient id="hbGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#172554" />
                <stop offset="100%" stopColor="#2563eb" />
              </linearGradient>
            </defs>
            <rect width="64" height="64" rx="14" fill="url(#hbGrad)" />
            <rect x="11" y="14" width="19" height="36" rx="4" fill="#f8fafc" />
            <rect x="14.5" y="20" width="9" height="2.6" rx="1.3" fill="#2563eb" />
            <rect x="14.5" y="26" width="12" height="2.4" rx="1.2" fill="#64748b" />
            <rect x="14.5" y="31.5" width="10.5" height="2.4" rx="1.2" fill="#64748b" />
            <rect x="14.5" y="37" width="12" height="2.4" rx="1.2" fill="#64748b" />
            <rect
              x="34"
              y="14"
              width="19"
              height="36"
              rx="4"
              fill="rgba(255,255,255,0.16)"
              stroke="rgba(255,255,255,0.78)"
              strokeWidth="1.5"
            />
            <rect x="37.5" y="20" width="9.5" height="2.6" rx="1.3" fill="#7dd3fc" />
            <rect x="37.5" y="26" width="12" height="2.4" rx="1.2" fill="rgba(255,255,255,0.9)" />
            <rect x="37.5" y="31.5" width="10" height="2.4" rx="1.2" fill="rgba(255,255,255,0.9)" />
            <rect x="37.5" y="37" width="12" height="2.4" rx="1.2" fill="rgba(255,255,255,0.9)" />
            <circle cx="32" cy="32" r="6.8" fill="#0ea5e9" stroke="#ffffff" strokeWidth="1.5" />
            <path d="M29.2 32h5m0 0l-2-2m2 2l-2 2" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          </svg>
        </div>
        <div>
          <div className="brand-title">HBTrans</div>
          <div className="brand-sub">学术文献翻译工作台</div>
        </div>
      </div>

      <nav className="nav-list" aria-label="主导航">
        {navItems.map(({ id, label, Icon, badge }) => (
          <button
            key={id}
            className={`nav-item ${activeTab === id ? 'active' : ''}`}
            onClick={() => onSelectTab(id)}
          >
            <Icon size={17} />
            <span>{label}</span>
            {badge !== undefined && <span className="nav-badge">{badge}</span>}
          </button>
        ))}
      </nav>

      <div className="sidebar-footer">
        <div
          className="status-card"
          onClick={() => onSelectTab('settings')}
          title="点击管理后端节点连接与配置"
        >
          <div className="status-card-top">
            <div className="status-dot-wrap">
              <span
                className={`status-dot ${
                  checkingHealth ? 'checking' : isOnline ? 'online' : 'offline'
                }`}
              />
              <span className="status-profile-name">{profile.name}</span>
            </div>
            <button
              className="btn btn-ghost btn-icon"
              style={{ width: 22, height: 22 }}
              onClick={(e) => {
                e.stopPropagation();
                onRefreshHealth();
              }}
              title="刷新后端连接状态"
            >
              <RefreshCw size={12} className={checkingHealth ? 'spin' : undefined} />
            </button>
          </div>

          <div className="status-meta-row">
            <Cpu size={12} style={{ flexShrink: 0 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {isOnline ? gpuLabel : '后端离线 · 点击配置'}
            </span>
          </div>

          <div className="status-meta-row">
            <Sparkles size={12} style={{ flexShrink: 0 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {isOnline && health?.default_model
                ? `${health.default_model}${
                    health.queue_running + health.queue_pending > 0
                      ? ` · 队列 ${health.queue_running}/${health.queue_pending}`
                      : ''
                  }`
                : profile.mode === 'local'
                  ? '本机引擎模式'
                  : '远程服务器模式'}
            </span>
          </div>
        </div>

        <div className="sidebar-theme-row">
          <span className="sidebar-version">v{appVersion}</span>
          <button
            className="btn btn-ghost btn-sm"
            onClick={onToggleTheme}
            title={effectiveTheme === 'dark' ? '切换浅色外观' : '切换深色外观'}
          >
            {effectiveTheme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
            <span>{effectiveTheme === 'dark' ? '浅色' : '深色'}</span>
          </button>
        </div>
      </div>
    </aside>
  );
};
