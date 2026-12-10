import React from 'react';
import {
  CheckCircle2,
  Clock,
  FileSearch,
  BookOpenText,
  Languages,
  FileOutput,
  XCircle,
  Ban,
  LucideIcon,
} from 'lucide-react';
import { TaskStatus } from '../types/api';

const STATUS_CONFIG: Record<
  TaskStatus,
  { label: string; tone: string; Icon: LucideIcon; spin?: boolean }
> = {
  queued: { label: '排队中', tone: 'badge-neutral', Icon: Clock },
  parsing: { label: 'MinerU 解析', tone: 'badge-info', Icon: FileSearch },
  glossary: { label: '术语提取', tone: 'badge-info', Icon: BookOpenText },
  translating: { label: 'LLM 翻译中', tone: 'badge-accent', Icon: Languages },
  rendering: { label: 'PDF 排版中', tone: 'badge-warning', Icon: FileOutput },
  completed: { label: '已完成', tone: 'badge-success', Icon: CheckCircle2 },
  failed: { label: '失败', tone: 'badge-danger', Icon: XCircle },
  cancelled: { label: '已取消', tone: 'badge-neutral', Icon: Ban },
};

export const StatusBadge: React.FC<{ status: TaskStatus }> = ({ status }) => {
  const cfg = STATUS_CONFIG[status] || STATUS_CONFIG.queued;
  const Icon = cfg.Icon;
  return (
    <span className={`badge ${cfg.tone}`}>
      <Icon size={12} />
      {cfg.label}
    </span>
  );
};
