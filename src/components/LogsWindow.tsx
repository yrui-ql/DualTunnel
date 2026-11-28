import { useEffect, useState } from 'react';
import { bridge } from '../services/bridge';
import { LogCategory, RuntimeLogEntry } from '../types/contracts';
import { WindowTitlebar } from './WindowTitlebar';

type LogFilter = 'all' | LogCategory;

export function LogsWindow({ isMac }: { isMac: boolean }) {
  const [filter, setFilter] = useState<LogFilter>('all');
  const [toast, setToast] = useState<string | null>(null);
  const [logs, setLogs] = useState<RuntimeLogEntry[]>([]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 2000);
  };

  const loadLogs = async () => {
    const items = await bridge.getRuntimeLogs();
    setLogs(items);
  };

  useEffect(() => {
    void loadLogs();
    const timer = window.setInterval(() => {
      void loadLogs();
    }, 1500);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void bridge.closeCurrentWindow();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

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
        title="DualTunnel 日志"
        isMac={isMac}
        onMinimize={() => void bridge.minimizeWindow()}
        onClose={() => void bridge.closeCurrentWindow()}
        closeTooltip="关闭日志窗口"
      />
      <div className="log-toolbar">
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
              className={`seg-btn ${filter === key ? 'active' : ''}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            className="btn-secondary"
            onClick={async () => {
              await loadLogs();
              showToast('日志已刷新');
            }}
          >
            刷新
          </button>
          <button
            className="btn-secondary"
            onClick={async () => {
              const raw = filtered.map((l) => `${l.time} ${labels[l.tag]} ${l.msg}`);
              const safe = await bridge.sanitizeLogsForExport(raw);
              await navigator.clipboard?.writeText(safe.join('\n')).catch(() => {});
              showToast('已脱敏复制日志到剪贴板');
            }}
          >
            复制日志（自动脱敏）
          </button>
          <button
            className="btn-secondary"
            onClick={async () => {
              await bridge.clearRuntimeLogs();
              setLogs([]);
              showToast('日志已清空');
            }}
          >
            清空
          </button>
        </div>
      </div>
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
    </div>
  );
}
