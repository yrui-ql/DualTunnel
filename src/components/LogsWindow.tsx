import { useState } from 'react';
import { bridge } from '../services/bridge';
import { WindowTitlebar } from './WindowTitlebar';

type LogFilter = 'all' | 'intranet' | 'proxy' | 'sense';

interface LogEntry {
  time: string;
  tag: 'intranet' | 'proxy' | 'sense';
  msg: string;
}

export function LogsWindow({ isMac }: { isMac: boolean }) {
  const [filter, setFilter] = useState<LogFilter>('all');
  const [toast, setToast] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([
    { time: '启动', tag: 'proxy', msg: 'DualTunnel 代理引擎已就绪（日志复制自动脱敏 IP 与 Token）' },
  ]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 2000);
  };

  const filtered = filter === 'all' ? logs : logs.filter((l) => l.tag === filter);
  const labels = { intranet: '[内网]', proxy: '[代理]', sense: '[感知]' };

  return (
    <div className="logs-shell">
      {toast && <div className="toast-hud">{toast}</div>}
      <WindowTitlebar
        title="DualTunnel · 运行日志"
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
              ['proxy', '代理'],
              ['sense', '环境感知'],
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
              const raw = logs.map((l) => `${l.time} ${labels[l.tag]} ${l.msg}`);
              const safe = await bridge.sanitizeLogsForExport(raw);
              await navigator.clipboard?.writeText(safe.join('\n')).catch(() => {});
              showToast('已脱敏复制日志到剪贴板');
            }}
          >
            脱敏复制日志
          </button>
          <button className="btn-secondary" onClick={() => setLogs([])}>
            清空
          </button>
        </div>
      </div>
      <div className="log-stream">
        {filtered.length === 0 ? (
          <div style={{ color: 'var(--text-tertiary)', paddingTop: 12 }}>暂无日志记录</div>
        ) : (
          filtered.map((l, i) => (
            <div key={i} className="log-line">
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
