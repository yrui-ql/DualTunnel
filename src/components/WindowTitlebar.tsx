import type { ReactNode } from 'react';
import { isTauriRuntime } from '../services/bridge';

interface WindowTitlebarProps {
  title: string;
  isMac: boolean;
  onMinimize: () => void;
  onClose: () => void;
  closeTooltip: string;
  extraActions?: ReactNode;
}

export function WindowTitlebar({
  title,
  isMac,
  onMinimize,
  onClose,
  closeTooltip,
  extraActions,
}: WindowTitlebarProps) {
  if (isMac && isTauriRuntime()) {
    return (
      <div className="win-titlebar mac-native-overlay" data-tauri-drag-region>
        <span className="mac-native-spacer" data-tauri-drag-region />
        <span className="win-title-label" data-tauri-drag-region>
          {title}
        </span>
        <div className="mac-native-right">
          {extraActions ? <div className="titlebar-actions">{extraActions}</div> : <span className="mac-native-spacer" data-tauri-drag-region />}
        </div>
      </div>
    );
  }

  if (isMac) {
    return (
      <div className="win-titlebar">
        <div className="mac-lights">
          <button
            type="button"
            className="mac-dot close"
            title={closeTooltip}
            aria-label={closeTooltip}
            onClick={onClose}
          >
            <svg width="8" height="8" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <line x1="3" y1="3" x2="9" y2="9" />
              <line x1="9" y1="3" x2="3" y2="9" />
            </svg>
          </button>
          <button
            type="button"
            className="mac-dot min"
            title="最小化"
            aria-label="最小化"
            onClick={onMinimize}
          >
            <svg width="8" height="8" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <line x1="2.5" y1="6" x2="9.5" y2="6" />
            </svg>
          </button>
          <button
            type="button"
            className="mac-dot zoom"
            title="缩放窗口"
            aria-label="缩放窗口"
          >
            <svg width="7" height="7" viewBox="0 0 12 12" fill="currentColor">
              <polygon points="2.5,2.5 7.5,2.5 2.5,7.5" />
              <polygon points="9.5,9.5 4.5,9.5 9.5,4.5" />
            </svg>
          </button>
        </div>
        <span className="win-title-label" style={{ flex: 1, textAlign: 'center' }} data-tauri-drag-region>
          {title}
        </span>
        {extraActions ? <div className="titlebar-actions">{extraActions}</div> : <span style={{ width: 52 }} data-tauri-drag-region />}
      </div>
    );
  }

  // Windows: drag region strictly limited to left/middle title area so control buttons NEVER compete with dragging
  return (
    <div className="win-titlebar">
      <div className="win-title-brand" style={{ flex: 1, height: '100%' }} data-tauri-drag-region>
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          style={{ color: 'var(--accent-blue)', flexShrink: 0, pointerEvents: 'none' }}
        >
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        </svg>
        <span className="win-title-label" data-tauri-drag-region>
          {title}
        </span>
      </div>
      <div className="win-controls">
        {extraActions && (
          <>
            <div className="titlebar-actions">{extraActions}</div>
            <span className="titlebar-divider" aria-hidden="true" />
          </>
        )}
        <button
          type="button"
          className="win-ctrl-btn"
          title="最小化"
          aria-label="最小化"
          onClick={onMinimize}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style={{ pointerEvents: 'none' }}>
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        </button>
        <button
          type="button"
          className="win-ctrl-btn close"
          title={closeTooltip}
          aria-label={closeTooltip}
          onClick={onClose}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style={{ pointerEvents: 'none' }}>
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>
    </div>
  );
}
