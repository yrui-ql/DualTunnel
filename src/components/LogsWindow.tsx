import { useEffect, useState } from 'react';
import { bridge } from '../services/bridge';
import { ConnectionsSnapshot, LogCategory, RuntimeLogEntry } from '../types/contracts';
import { WindowTitlebar } from './WindowTitlebar';

type ViewMode = 'logs' | 'connections';
type LogFilter = 'all' | LogCategory;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function LogsWindow({ isMac }: { isMac: boolean }) {
  const [view, setView] = useState<ViewMode>('logs');
  const [filter, setFilter] = useState<LogFilter>('all');
  const [toast, setToast] = useState<string | null>(null);
  const [logs, setLogs] = useState<RuntimeLogEntry[]>([]);
  const [connSnap, setConnSnap] = useState<ConnectionsSnapshot>({
    downloadTotal: 0,
    uploadTotal: 0,
    connections: [],
  });

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 2000);
  };

  const loadCurrent = async () => {
    if (view === 'logs') {
      setLogs(await bridge.getRuntimeLogs());
    } else {
      try {
        setConnSnap(await bridge.getConnections());
      } catch {
        // Ignore transient controller polling errors
      }
    }
  };

  useEffect(() => {
    void loadCurrent();
    const timer = window.setInterval(() => {
      void loadCurrent();
    }, 1500);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void bridge.closeCurrentWindow();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [view]);

  const filtered = filter === 'all' ? logs : logs.filter((l) => l.tag === filter);
  const labels: Record<LogCategory, string> = {
    intranet: '[内网]',
    proxy: '[外网]',
    sense: '[检测]',
  };

  return (
    <div className="logs-shell">
      {toast && <div className="toast-hud">{toast}</div>}
      <WindowTitlebar
        title="DualTunnel 日志与连接"
        isMac={isMac}
        onMinimize={() => void bridge.minimizeWindow()}
        onClose={() => void bridge.closeCurrentWindow()}
        closeTooltip="关闭日志窗口"
      />

      <div className="log-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div className="segmented compact">
            <button
              type="button"
              className={`seg-btn ${view === 'logs' ? 'active' : ''}`}
              onClick={() => setView('logs')}
            >
              运行日志
            </button>
            <button
              type="button"
              className={`seg-btn ${view === 'connections' ? 'active' : ''}`}
              onClick={() => setView('connections')}
            >
              实时连接
            </button>
          </div>

          {view === 'logs' ? (
            <div className="segmented compact">
              {(
                [
                  ['all', '全部'],
                  ['intranet', '内网'],
                  ['proxy', '外网'],
                  ['sense', '网络检测'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`seg-btn ${filter === key ? 'active' : ''}`}
                  onClick={() => setFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : (
            <div className="conn-summary">
              <span>活跃 {connSnap.connections.length}</span>
              <span>↑ {formatBytes(connSnap.uploadTotal)}</span>
              <span>↓ {formatBytes(connSnap.downloadTotal)}</span>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 6 }}>
          {view === 'logs' ? (
            <>
              <button
                type="button"
                className="btn-secondary btn-xs"
                onClick={async () => {
                  await loadCurrent();
                  showToast('日志已刷新');
                }}
              >
                刷新
              </button>
              <button
                type="button"
                className="btn-secondary btn-xs"
                onClick={async () => {
                  const raw = filtered.map((l) => `${l.time} ${labels[l.tag]} ${l.msg}`);
                  const safe = await bridge.sanitizeLogsForExport(raw);
                  await navigator.clipboard?.writeText(safe.join('\n')).catch(() => {});
                  showToast('已脱敏复制日志到剪贴板');
                }}
              >
                脱敏复制
              </button>
              <button
                type="button"
                className="btn-secondary btn-xs"
                onClick={async () => {
                  await bridge.clearRuntimeLogs();
                  setLogs([]);
                  showToast('日志已清空');
                }}
              >
                清空
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn-secondary btn-xs"
              onClick={async () => {
                await bridge.closeAllConnections();
                await loadCurrent();
                showToast('已断开全部活跃连接');
              }}
            >
              断开全部
            </button>
          )}
        </div>
      </div>

      {view === 'logs' ? (
        <div className="log-stream">
          {filtered.length === 0 ? (
            <div style={{ color: 'var(--text-tertiary)', paddingTop: 12 }}>暂无日志记录</div>
          ) : (
            filtered.map((l, i) => (
              <div key={`${l.time}-${i}`} className="log-line">
                <span className="log-time">{l.time}</span>
                <span className={`log-tag ${l.tag}`}>{labels[l.tag]}</span>
                <span>{l.msg}</span>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="log-stream">
          {connSnap.connections.length === 0 ? (
            <div style={{ color: 'var(--text-tertiary)', paddingTop: 12 }}>当前无活跃连接</div>
          ) : (
            <div className="conn-table">
              <div className="conn-row conn-head">
                <span>目标主机</span>
                <span>规则</span>
                <span>出口链路</span>
                <span style={{ textAlign: 'right' }}>流量</span>
              </div>
              {connSnap.connections.map((c) => (
                <div key={c.id} className="conn-row">
                  <span className="conn-cell-ellipsis" title={c.host}>
                    {c.host}
                  </span>
                  <span className="conn-cell-ellipsis conn-muted" title={c.rule}>
                    {c.rule || '-'}
                  </span>
                  <span className="conn-cell-ellipsis conn-chain" title={c.chain}>
                    {c.chain || '-'}
                  </span>
                  <span className="conn-bytes">
                    {formatBytes(c.upload + c.download)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
