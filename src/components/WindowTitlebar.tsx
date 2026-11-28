interface WindowTitlebarProps {
  title: string;
  isMac: boolean;
  pinned?: boolean;
  showPin?: boolean;
  onTogglePin?: () => void;
  onMinimize: () => void;
  onHideToTray?: () => void;
  onClose: () => void;
  closeTooltip: string;
}

export function WindowTitlebar({
  title,
  isMac,
  pinned = false,
  showPin = false,
  onTogglePin,
  onMinimize,
  onHideToTray,
  onClose,
  closeTooltip,
}: WindowTitlebarProps) {
  return (
    <div className="win-titlebar" data-tauri-drag-region>
      {isMac ? (
        <>
          <div className="mac-lights">
            <button
              type="button"
              className="mac-dot close"
              title={closeTooltip}
              aria-label={closeTooltip}
              onClick={onClose}
            />
            <button
              type="button"
              className="mac-dot min"
              title="最小化（缩小到程序坞）"
              aria-label="最小化"
              onClick={onMinimize}
            />
            {onHideToTray && (
              <button
                type="button"
                className="mac-dot tray"
                title="隐藏到菜单栏托盘"
                aria-label="隐藏到菜单栏"
                onClick={onHideToTray}
              />
            )}
          </div>
          <span className="win-title-label" data-tauri-drag-region>
            {title}
          </span>
          <div className="win-controls">
            {showPin && onTogglePin && (
              <button
                type="button"
                className={`win-ctrl-btn ${pinned ? 'pinned' : ''}`}
                title={pinned ? '取消窗口置顶' : '窗口置顶'}
                aria-label="切换窗口置顶"
                onClick={onTogglePin}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill={pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="17" x2="12" y2="22" />
                  <path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" />
                </svg>
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="win-title-brand" data-tauri-drag-region>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" style={{ color: 'var(--accent-blue)', flexShrink: 0 }}>
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            </svg>
            <span className="win-title-label" data-tauri-drag-region>
              {title}
            </span>
          </div>
          <div className="win-controls">
            {showPin && onTogglePin && (
              <button
                type="button"
                className={`win-ctrl-btn ${pinned ? 'pinned' : ''}`}
                title={pinned ? '取消置顶' : '固定在最前'}
                aria-label="窗口置顶"
                onClick={onTogglePin}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill={pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="17" x2="12" y2="22" />
                  <path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" />
                </svg>
              </button>
            )}
            {onHideToTray && (
              <button
                type="button"
                className="win-ctrl-btn"
                title="隐藏到系统托盘（后台继续运行）"
                aria-label="隐藏到托盘"
                onClick={onHideToTray}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="6 9 12 15 18 9" />
                  <line x1="5" y1="19" x2="19" y2="19" />
                </svg>
              </button>
            )}
            <button
              type="button"
              className="win-ctrl-btn"
              title="最小化到任务栏"
              aria-label="最小化"
              onClick={onMinimize}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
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
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </>
      )}
    </div>
  );
}
