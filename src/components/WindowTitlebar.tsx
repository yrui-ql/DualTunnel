import { isTauriRuntime } from '../services/bridge';

interface WindowTitlebarProps {
  title: string;
  isMac: boolean;
  onMinimize: () => void;
  onClose: () => void;
  closeTooltip: string;
}

export function WindowTitlebar({
  title,
  isMac,
  onMinimize,
  onClose,
  closeTooltip,
}: WindowTitlebarProps) {
  // On real macOS Tauri runtime, OS renders genuine native 3-button traffic lights (× / − / +)
  // via `TitleBarStyle::Overlay`. We simply reserve 74px on the left and center the title.
  if (isMac && isTauriRuntime()) {
    return (
      <div className="win-titlebar mac-native-overlay" data-tauri-drag-region>
        <span className="mac-native-spacer" data-tauri-drag-region />
        <span className="win-title-label" data-tauri-drag-region>
          {title}
        </span>
        <span className="mac-native-spacer" data-tauri-drag-region />
      </div>
    );
  }

  // Web preview fallback on macOS: authentic 3 traffic lights with real × / − / ⤢ glyphs inside
  if (isMac) {
    return (
      <div className="win-titlebar" data-tauri-drag-region>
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
        <span className="win-title-label" data-tauri-drag-region>
          {title}
        </span>
        <span style={{ width: 52 }} data-tauri-drag-region />
      </div>
    );
  }

  // Windows: clean, standard Windows 11 titlebar (brand left, Minimize ─ & Close × right; no clutter)
  return (
    <div className="win-titlebar" data-tauri-drag-region>
      <div className="win-title-brand" data-tauri-drag-region>
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          style={{ color: 'var(--accent-blue)', flexShrink: 0 }}
        >
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        </svg>
        <span className="win-title-label" data-tauri-drag-region>
          {title}
        </span>
      </div>
      <div className="win-controls">
        <button
          type="button"
          className="win-ctrl-btn"
          title="最小化"
          aria-label="最小化"
          onClick={onMinimize}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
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
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>
    </div>
  );
}
