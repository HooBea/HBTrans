import React from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

export interface ToastItem {
  id: number;
  kind: 'success' | 'error' | 'info';
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

export const ToastContainer: React.FC<{
  items: ToastItem[];
  onDismiss: (id: number) => void;
}> = ({ items, onDismiss }) => {
  if (items.length === 0) return null;
  return (
    <div className="toast-container">
      {items.map((item) => (
        <div key={item.id} className={`toast-item ${item.kind}`}>
          {item.kind === 'success' && <CheckCircle2 size={16} color="var(--success)" />}
          {item.kind === 'error' && <AlertCircle size={16} color="var(--danger)" />}
          {item.kind === 'info' && <Info size={16} color="var(--accent)" />}
          <span style={{ flex: 1 }}>{item.message}</span>
          {item.actionLabel && item.onAction && (
            <button
              className="btn btn-sm btn-soft"
              onClick={() => {
                item.onAction?.();
                onDismiss(item.id);
              }}
            >
              {item.actionLabel}
            </button>
          )}
          <button
            className="btn btn-ghost btn-icon"
            style={{ width: 22, height: 22 }}
            onClick={() => onDismiss(item.id)}
            aria-label="关闭"
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
};
