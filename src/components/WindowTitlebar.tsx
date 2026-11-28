interface WindowTitlebarProps {
  title: string;
  isMac: boolean;
  pinned?: boolean;
  showPin?: boolean;
  onTogglePin?: () => void;
  onMinimize: () => void;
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
  onClose,
  closeTooltip,
}: WindowTitlebarProps) {
  return (
    <div className="win-titlebar" data-tauri-drag-region>
      {isMac ? (
        <>
          <div className="mac-lights">
            <button type="button" className="mac-dot close" title={closeTooltip} onClick={onClose} />
            <button type="button" className="mac-dot min" title="最小化" onClick={onMinimize} />
          </div>
          <span className="win-title-label" data-tauri-drag-region>
            {title}
          </span>
          {showPin && onTogglePin ? (
            <button
              type="button"
              className={`win-ctrl-btn ${pinned ? 'pinned' : ''}`}
              title={pinned ? '取消置顶' : '窗口置顶'}
              onClick={onTogglePin}
            >
              📌
            </button>
          ) : (
            <span style={{ width: 26 }} />
          )}
        </>
      ) : (
        <>
          <span className="win-title-label" data-tauri-drag-region>
            {title}
          </span>
          <div className="win-controls">
            {showPin && onTogglePin && (
              <button
                type="button"
                className={`win-ctrl-btn ${pinned ? 'pinned' : ''}`}
                title={pinned ? '取消置顶' : '窗口置顶'}
                onClick={onTogglePin}
              >
                📌
              </button>
            )}
            <button type="button" className="win-ctrl-btn" title="最小化" onClick={onMinimize}>
              ─
            </button>
            <button type="button" className="win-ctrl-btn close" title={closeTooltip} onClick={onClose}>
              ✕
            </button>
          </div>
        </>
      )}
    </div>
  );
}
