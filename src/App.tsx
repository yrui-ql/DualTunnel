import { useEffect, useMemo, useState } from 'react';
import { ManageWindow } from './components/ManageWindow';
import { WindowTitlebar } from './components/WindowTitlebar';
import { bridge } from './services/bridge';
import {
  AppConfig,
  createFreshConfig,
  InternetSnapshot,
  IntranetProfile,
  ManageTab,
  ProxyMode,
  TunnelState,
} from './types/contracts';

type PopTab = 'overview' | 'nodes';

export function App() {
  const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
  const params =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const windowKind = params?.get('window');

  if (windowKind === 'manage' || windowKind === 'settings' || windowKind === 'logs') {
    const rawTab = params?.get('tab');
    const initialTab: ManageTab =
      rawTab && ['subs', 'rules', 'intranet', 'conns', 'general'].includes(rawTab)
        ? (rawTab as ManageTab)
        : windowKind === 'logs'
          ? 'conns'
          : 'subs';
    return <ManageWindow isMac={isMac} initialTab={initialTab} />;
  }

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
    lastError: null,
  });
  const [tunnelState, setTunnelState] = useState<TunnelState>({ kind: 'disconnected' });
  const [selectedGroupName, setSelectedGroupName] = useState('');
  const [nodeSearch, setNodeSearch] = useState('');
  const [testingDelay, setTestingDelay] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 2400);
  };

  const refreshAll = async () => {
    const [cfg, snap, intraState] = await Promise.all([
      bridge.getConfig(),
      bridge.getInternetSnapshot(),
      bridge.getIntranetState(),
    ]);
    setConfig(cfg);
    setSnapshot(snap);
    setTunnelState(intraState);
  };

  useEffect(() => {
    void refreshAll();
    const t1 = window.setTimeout(() => void refreshAll(), 1000);
    const t2 = window.setTimeout(() => void refreshAll(), 2600);
    const poll = window.setInterval(() => {
      if (!document.hidden) void refreshAll();
    }, 6000);

    let unlisten: (() => void) | null = null;
    void bridge.subscribeStateChanged(() => void refreshAll()).then((fn) => {
      unlisten = fn;
    });

    const onFocus = () => void refreshAll();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void bridge.hideWindow();
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearInterval(poll);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('keydown', onKey);
      if (unlisten) unlisten();
    };
  }, []);

  const activeProfile: IntranetProfile | undefined = config.intranetProfiles.find(
    (p) => p.id === config.activeIntranetProfileId,
  );

  const activeGroup =
    snapshot.groups.find((g) => g.name === selectedGroupName) ?? snapshot.groups[0];
  const currentNodes = activeGroup?.nodes ?? [];
  const filteredNodes = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    if (!q) return currentNodes;
    return currentNodes.filter(
      (n) =>
        n.name.toLowerCase().includes(q) || n.protocolType.toLowerCase().includes(q),
    );
  }, [currentNodes, nodeSearch]);

  const selectedNodeName = activeGroup?.selected ?? currentNodes[0]?.name ?? '';
  const selectedNode = currentNodes.find((n) => n.name === selectedNodeName) ?? currentNodes[0];
  const hasSubscription =
    Boolean(config.internet.subscriptionUrl) || config.internet.subscriptions.length > 0;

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

  const intranetBadgeClass =
    tunnelState.kind === 'connected'
      ? 'active-intra'
      : tunnelState.kind === 'failed'
        ? 'failed-intra'
        : '';

  // Single crisp "管理" trigger in titlebar right (opens unified ManageWindow)
  const titlebarManageAction = (
    <button
      type="button"
      className="win-ctrl-btn manage-trigger"
      title="管理（订阅 · 规则 · 连接与日志 · 设置）"
      aria-label="打开管理窗口"
      onClick={() => void bridge.openManageWindow('subs')}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ pointerEvents: 'none' }}
      >
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
    </button>
  );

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
        extraActions={titlebarManageAction}
      />

      {/* Symmetrical 50:50 Top Tabs */}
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

      {/* Main Content Area — Zero Bottom Button Row */}
      <div className="pop-body">
        {tab === 'overview' && (
          <div className="dual-card-stack">
            {/* Card 1: 外网 */}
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
                    {snapshot.lastError ? (
                      <button
                        type="button"
                        className="peer-sub err error-sub-link"
                        onClick={() => void bridge.openManageWindow('general')}
                      >
                        {snapshot.lastError}（点此处理）
                      </button>
                    ) : (
                      <div className="peer-sub">
                        {snapshot.systemProxyEnabled
                          ? `已开启 · :${snapshot.mixedPort}`
                          : snapshot.tunEnabled
                            ? `TUN 已开启 · :${snapshot.mixedPort}`
                            : `待机 · :${snapshot.mixedPort}`}
                      </div>
                    )}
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

              <button
                type="button"
                className="node-shortcut"
                onClick={() => {
                  if (!hasSubscription) {
                    void bridge.openManageWindow('subs');
                  } else {
                    setTab('nodes');
                  }
                }}
              >
                <span className="node-name">
                  {selectedNode
                    ? selectedNode.name
                    : hasSubscription
                      ? '正在加载外网节点…'
                      : '前往添加外网订阅'}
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

            {/* Card 2: 内网 */}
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
                    onClick={() => void bridge.openManageWindow('intranet')}
                  >
                    配置
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: NODES (With Instant Search for 80+ Nodes) */}
        {tab === 'nodes' && (
          <div className="card nodes-card">
            <div className="node-toolbar">
              <select
                className="form-select node-group-sel"
                value={activeGroup?.name ?? ''}
                onChange={(e) => setSelectedGroupName(e.target.value)}
                aria-label="节点分组"
              >
                {snapshot.groups.length === 0 && <option value="">暂无分组</option>}
                {snapshot.groups.map((g) => (
                  <option key={g.name} value={g.name}>
                    {g.name}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="form-input node-search-input"
                placeholder="搜节点…"
                value={nodeSearch}
                onChange={(e) => setNodeSearch(e.target.value)}
              />
              <button
                type="button"
                className="btn-secondary node-test-btn"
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
                {testingDelay ? '…' : '测速'}
              </button>
            </div>

            <div className="hairline" />

            <div className="node-list">
              {filteredNodes.length === 0 ? (
                <div className="rule-empty">
                  {currentNodes.length === 0 ? '暂无节点，请点击右上角「管理」添加订阅' : '未找到匹配节点'}
                </div>
              ) : (
                filteredNodes.map((n) => (
                  <button
                    key={n.name}
                    type="button"
                    className={`node-row ${n.name === selectedNodeName ? 'selected' : ''}`}
                    onClick={async () => {
                      if (!activeGroup) return;
                      try {
                        setSnapshot(await bridge.selectProxyNode(activeGroup.name, n.name));
                        showToast(`已切换：${n.name}`);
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
    </div>
  );
}
