import { useEffect, useState } from 'react';
import { LogsWindow } from './components/LogsWindow';
import { SettingsWindow } from './components/SettingsWindow';
import { WindowTitlebar } from './components/WindowTitlebar';
import { bridge } from './services/bridge';
import {
  AppConfig,
  createFreshConfig,
  InternetSnapshot,
  IntranetProfile,
  ProxyMode,
  TunnelState,
} from './types/contracts';

type PopTab = 'overview' | 'nodes';

export function App() {
  const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
  const windowKind =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('window')
      : null;

  if (windowKind === 'settings') return <SettingsWindow isMac={isMac} />;
  if (windowKind === 'logs') return <LogsWindow isMac={isMac} />;

  return <ControlCenterPopover isMac={isMac} />;
}

function ControlCenterPopover({ isMac }: { isMac: boolean }) {
  const [tab, setTab] = useState<PopTab>('overview');
  const [config, setConfig] = useState<AppConfig>(createFreshConfig);
  const [snapshot, setSnapshot] = useState<InternetSnapshot>({
    isRunning: false,
    mode: 'rule',
    systemProxyEnabled: false,
    tunEnabled: false,
    tunHelperInstalled: false,
    mixedPort: 7897,
    groups: [],
    primaryGroupName: 'Proxy',
  });
  const [tunnelState, setTunnelState] = useState<TunnelState>({ kind: 'disconnected' });
  const [autostart, setAutostart] = useState(false);
  const [selectedGroupName, setSelectedGroupName] = useState('');
  const [testingDelay, setTestingDelay] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 2400);
  };

  const refreshAll = async () => {
    const [cfg, snap, intraState, autoOn] = await Promise.all([
      bridge.getConfig(),
      bridge.getInternetSnapshot(),
      bridge.getIntranetState(),
      bridge.getLoginAutostart(),
    ]);
    setConfig(cfg);
    setSnapshot(snap);
    setTunnelState(intraState);
    setAutostart(autoOn);
  };

  useEffect(() => {
    void refreshAll();
    // Re-sync as background mihomo finishes booting and initial group delay check completes
    const t1 = window.setTimeout(() => void refreshAll(), 1000);
    const t2 = window.setTimeout(() => void refreshAll(), 2600);
    const t3 = window.setTimeout(() => void refreshAll(), 5200);
    const poll = window.setInterval(() => {
      if (!document.hidden) void refreshAll();
    }, 6000);
    const onFocus = () => void refreshAll();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void bridge.hideWindow();
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      window.clearInterval(poll);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const activeProfile: IntranetProfile | undefined = config.intranetProfiles.find(
    (p) => p.id === config.activeIntranetProfileId,
  );

  const activeGroup =
    snapshot.groups.find((g) => g.name === selectedGroupName) ?? snapshot.groups[0];
  const currentNodes = activeGroup?.nodes ?? [];
  const selectedNodeName = activeGroup?.selected ?? currentNodes[0]?.name ?? '';
  const selectedNode = currentNodes.find((n) => n.name === selectedNodeName) ?? currentNodes[0];

  const latClass = (ms: number | null) =>
    ms == null ? 'lat-none' : ms < 160 ? 'lat-fast' : ms < 400 ? 'lat-medium' : 'lat-slow';

  const handleToggleVpn = async () => {
    if (!activeProfile) return;
    if (tunnelState.kind === 'connected') {
      setTunnelState(await bridge.disconnectIntranet(activeProfile.id));
      showToast(`已断开内网：${activeProfile.name}`);
      return;
    }
    const next = await bridge.connectIntranet(activeProfile.id);
    setTunnelState(next);
    if (next.kind === 'connected') showToast(`内网已连接：${activeProfile.name}`);
    else if (next.kind === 'failed') showToast(next.reason);
  };

  const handleModeChange = async (mode: ProxyMode) => {
    await bridge.setProxyMode(mode);
    setSnapshot((s) => ({ ...s, mode }));
    const label = mode === 'rule' ? '规则' : mode === 'global' ? '全局' : '直连';
    showToast(`外网模式：${label}`);
  };

  const handleToggleSysProxy = async () => {
    const next = !snapshot.systemProxyEnabled;
    try {
      await bridge.setSystemProxy(next);
      setSnapshot((s) => ({ ...s, systemProxyEnabled: next }));
      showToast(next ? `系统代理已开启 (:${snapshot.mixedPort})` : '系统代理已关闭');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const internetSubText = snapshot.systemProxyEnabled
    ? `系统代理已开启 · :${snapshot.mixedPort}`
    : snapshot.tunEnabled
      ? `TUN 模式已开启 · :${snapshot.mixedPort}`
      : `系统代理未开启 · :${snapshot.mixedPort}`;

  const intranetBadgeClass =
    tunnelState.kind === 'connected'
      ? 'active-intra'
      : tunnelState.kind === 'failed'
        ? 'failed-intra'
        : '';

  return (
    <div className="popover-shell">
      {toast && (
        <div className="toast-hud" role="status" aria-live="polite">
          {toast}
        </div>
      )}

      <WindowTitlebar
        title="DualTunnel"
        isMac={isMac}
        onMinimize={() => void bridge.minimizeWindow()}
        onClose={() => void bridge.hideWindow()}
        closeTooltip="隐藏到托盘（保持后台运行）"
      />

      {/* Full-Width 50% : 50% Symmetrical Top Tabs */}
      <div className="pop-top-tabs">
        <div className="segmented full-grid-2" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'overview'}
            className={`seg-btn ${tab === 'overview' ? 'active' : ''}`}
            onClick={() => setTab('overview')}
          >
            总览
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'nodes'}
            className={`seg-btn ${tab === 'nodes' ? 'active' : ''}`}
            onClick={async () => {
              setTab('nodes');
              setSnapshot(await bridge.getInternetSnapshot());
            }}
          >
            节点
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="pop-body">
        {tab === 'overview' && (
          <div className="dual-card-stack">
            {/* Card 1: 外网 (Symmetrical 34x34 Square Badge + Title/Sub + Switch) */}
            <div className="card">
              <div className="peer-card-head">
                <div className="peer-card-left">
                  <div
                    className={`peer-badge ${
                      snapshot.systemProxyEnabled || snapshot.tunEnabled ? 'active-ext' : ''
                    }`}
                  >
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10" />
                      <line x1="2" y1="12" x2="22" y2="12" />
                      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                    </svg>
                  </div>
                  <div className="peer-meta">
                    <div className="peer-title">外网</div>
                    <div className="peer-sub">{internetSubText}</div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label="开启或关闭系统代理"
                  aria-checked={snapshot.systemProxyEnabled}
                  className={`toggle lg ${snapshot.systemProxyEnabled ? 'on' : ''}`}
                  onClick={() => void handleToggleSysProxy()}
                />
              </div>

              {/* Full-Width 1:1:1 Symmetrical Mode Segmented Bar */}
              <div className="segmented full-grid-3">
                {(['rule', 'global', 'direct'] as ProxyMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`seg-btn ${snapshot.mode === m ? 'active' : ''}`}
                    onClick={() => void handleModeChange(m)}
                  >
                    {m === 'rule' ? '规则' : m === 'global' ? '全局' : '直连'}
                  </button>
                ))}
              </div>

              <div className="hairline" />

              {/* Aligned Current Node Row */}
              <button type="button" className="node-shortcut" onClick={() => setTab('nodes')}>
                <span className="node-name">
                  {selectedNode
                    ? selectedNode.name
                    : config.internet.subscriptionUrl || config.internet.subscriptions.length > 0
                      ? '正在加载外网节点…'
                      : '前往设置添加外网订阅'}
                </span>
                {selectedNode && <span className="proto-badge">{selectedNode.protocolType}</span>}
                {selectedNode && (
                  <span className={`latency-val ${latClass(selectedNode.delayMs)}`}>
                    {selectedNode.delayMs != null ? `${selectedNode.delayMs} ms` : '--'}
                  </span>
                )}
                <span className="node-chevron">›</span>
              </button>
            </div>

            {/* Card 2: 内网 (Exact Same 34x34 Square Badge + Title/Sub + Right Action Alignment) */}
            <div className="card">
              <div className="peer-card-head">
                <div className="peer-card-left">
                  <div className={`peer-badge ${intranetBadgeClass}`}>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                    </svg>
                  </div>
                  <div className="peer-meta">
                    <div className="peer-title">
                      {activeProfile ? activeProfile.name : '内网'}
                    </div>
                    <div className={`peer-sub ${tunnelState.kind === 'failed' ? 'err' : ''}`}>
                      {!activeProfile
                        ? '未配置 · 按需启用'
                        : tunnelState.kind === 'connected'
                          ? `已连接 · ${activeProfile.server || '已就绪'}`
                          : tunnelState.kind === 'failed'
                            ? tunnelState.reason
                            : `未连接 · ${activeProfile.server || '未填服务器'}`}
                    </div>
                  </div>
                </div>

                {activeProfile ? (
                  <button
                    type="button"
                    className={`peer-action-btn ${
                      tunnelState.kind === 'connected'
                        ? 'disconnect'
                        : tunnelState.kind === 'failed'
                          ? 'failed'
                          : 'connect'
                    }`}
                    disabled={!activeProfile.enabled}
                    onClick={() => void handleToggleVpn()}
                  >
                    {tunnelState.kind === 'connected'
                      ? '断开'
                      : tunnelState.kind === 'failed'
                        ? '重试'
                        : '连接'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="peer-action-btn neutral"
                    onClick={() => void bridge.openSettingsWindow()}
                  >
                    配置
                  </button>
                )}
              </div>

              {activeProfile && (
                <>
                  <div className="hairline" />
                  <div className="intranet-foot">
                    <span
                      style={{ cursor: 'pointer' }}
                      onClick={() => void bridge.openSettingsWindow()}
                    >
                      {activeProfile.username || '未填账号'} · {activeProfile.providerKind}
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span>外网自动连</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={activeProfile.autoConnectWhenExternal}
                        className={`toggle ${activeProfile.autoConnectWhenExternal ? 'on' : ''}`}
                        onClick={async () => {
                          const nextCfg: AppConfig = {
                            ...config,
                            intranetProfiles: config.intranetProfiles.map((p) =>
                              p.id === activeProfile.id
                                ? { ...p, autoConnectWhenExternal: !p.autoConnectWhenExternal }
                                : p,
                            ),
                          };
                          setConfig(nextCfg);
                          await bridge.saveConfig(nextCfg);
                          showToast(
                            `外网自动连已${!activeProfile.autoConnectWhenExternal ? '开启' : '关闭'}`,
                          );
                        }}
                      />
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: NODES */}
        {tab === 'nodes' && (
          <div className="card nodes-card">
            <div className="nodes-head">
              <select
                className="form-select"
                style={{ width: 'auto', minWidth: 148, height: 28, fontSize: 12.5 }}
                value={activeGroup?.name ?? ''}
                onChange={(e) => setSelectedGroupName(e.target.value)}
              >
                {snapshot.groups.length === 0 && <option value="">暂无分组</option>}
                {snapshot.groups.map((g) => (
                  <option key={g.name} value={g.name}>
                    {g.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn-secondary"
                style={{ height: 28, padding: '0 11px', fontSize: 12 }}
                disabled={testingDelay || !activeGroup}
                onClick={async () => {
                  if (!activeGroup) return;
                  setTestingDelay(true);
                  try {
                    setSnapshot(await bridge.testProxyGroupDelays(activeGroup.name));
                    showToast(`${activeGroup.name} 测速完成`);
                  } finally {
                    setTestingDelay(false);
                  }
                }}
              >
                {testingDelay ? '测速中…' : '测速'}
              </button>
            </div>

            <div className="hairline" />

            <div className="node-list">
              {currentNodes.length === 0 ? (
                <div
                  style={{
                    fontSize: 12.5,
                    color: 'var(--text-secondary)',
                    textAlign: 'center',
                    paddingTop: 32,
                  }}
                >
                  暂无节点，请前往「设置 → 外网」添加订阅
                </div>
              ) : (
                currentNodes.map((n) => (
                  <button
                    key={n.name}
                    type="button"
                    className={`node-row ${n.name === selectedNodeName ? 'selected' : ''}`}
                    onClick={async () => {
                      if (!activeGroup) return;
                      try {
                        setSnapshot(await bridge.selectProxyNode(activeGroup.name, n.name));
                        showToast(`已切换节点：${n.name}`);
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : '切换失败');
                      }
                    }}
                  >
                    <span className="node-check">{n.name === selectedNodeName ? '✓' : ''}</span>
                    <span className="node-name">{n.name}</span>
                    <span className="proto-badge">{n.protocolType}</span>
                    <span className={`latency-val ${latClass(n.delayMs)}`}>
                      {n.delayMs != null ? `${n.delayMs} ms` : '--'}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* Symmetrical 14px-Aligned 4-Pill Utility Dock (No Ugly Table Grid Lines) */}
      <div className="pop-footer-dock">
        <button
          type="button"
          className="dock-pill-btn"
          onClick={() => void bridge.openSettingsWindow()}
        >
          <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
          <span>设置</span>
        </button>
        <button
          type="button"
          className="dock-pill-btn"
          onClick={() => void bridge.openLogsWindow()}
        >
          <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="16" y1="13" x2="8" y2="13" />
            <line x1="16" y1="17" x2="8" y2="17" />
          </svg>
          <span>日志</span>
        </button>
        <button
          type="button"
          className={`dock-pill-btn ${autostart ? 'active-launch' : ''}`}
          onClick={async () => {
            const next = !autostart;
            await bridge.setLoginAutostart(next);
            setAutostart(next);
            showToast(next ? '已开启开机自启' : '已关闭开机自启');
          }}
        >
          <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
            <line x1="12" y1="2" x2="12" y2="12" />
          </svg>
          <span>自启</span>
        </button>
        <button
          type="button"
          className="dock-pill-btn danger-hover"
          onClick={() => void bridge.quitApp()}
        >
          <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
            <polyline points="16 17 21 12 16 7" />
            <line x1="21" y1="12" x2="9" y2="12" />
          </svg>
          <span>退出</span>
        </button>
      </div>
    </div>
  );
}
