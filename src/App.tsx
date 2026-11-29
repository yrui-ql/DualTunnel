import { useEffect, useMemo, useRef, useState } from 'react';
import { WindowTitlebar } from './components/WindowTitlebar';
import { bridge } from './services/bridge';
import {
  ActiveRuleItem,
  AppConfig,
  ConnectionsSnapshot,
  createFreshConfig,
  InternetSnapshot,
  IntranetProfile,
  IntranetProviderDescriptor,
  LeakGuardMode,
  PasswordRetention,
  ProxyMode,
  RuntimeLogEntry,
  SecretStatus,
  TunnelState,
} from './types/contracts';

type MainTab = 'overview' | 'nodes' | 'subs' | 'rules' | 'conns' | 'settings';

const RULE_TYPE_LABELS: Record<string, string> = {
  'DOMAIN-SUFFIX': '域名后缀',
  'DOMAIN-KEYWORD': '关键词',
  DOMAIN: '完整域名',
  'IP-CIDR': 'IP 段',
  GEOIP: '地区 IP',
};

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function fmtUpdated(unix: number | null): string {
  if (!unix) return '未更新';
  const diffMin = Math.max(0, Math.floor((Date.now() / 1000 - unix) / 60));
  if (diffMin < 2) return '刚刚更新';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const h = Math.floor(diffMin / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.floor(h / 24)} 天前`;
}

function extractHostOnly(hostWithPort: string): string {
  const cleaned = hostWithPort.trim();
  const idx = cleaned.lastIndexOf(':');
  if (idx > 0 && !cleaned.includes(']')) return cleaned.slice(0, idx);
  return cleaned;
}

export function App() {
  const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
  const [tab, setTab] = useState<MainTab>('overview');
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
  const [providers, setProviders] = useState<IntranetProviderDescriptor[]>([]);
  const [autostart, setAutostart] = useState(false);
  const [dataDir, setDataDir] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  // Nodes state
  const [selectedGroupName, setSelectedGroupName] = useState('');
  const [nodeSearch, setNodeSearch] = useState('');
  const [testingDelay, setTestingDelay] = useState(false);

  // Subscriptions state
  const [showAddSub, setShowAddSub] = useState(false);
  const [newSubName, setNewSubName] = useState('');
  const [newSubUrl, setNewSubUrl] = useState('');
  const [newSubInterval, setNewSubInterval] = useState(24);
  const [subBusyId, setSubBusyId] = useState<string | null>(null);
  const yamlInputRef = useRef<HTMLInputElement | null>(null);

  // Rules state (capped at 60 initially for instant <5ms rendering)
  const [activeRules, setActiveRules] = useState<ActiveRuleItem[]>([]);
  const [rulesLoaded, setRulesLoaded] = useState(false);
  const [ruleSearch, setRuleSearch] = useState('');
  const [ruleLimit, setRuleLimit] = useState(60);
  const [showAddRule, setShowAddRule] = useState(false);
  const [newRuleType, setNewRuleType] = useState('DOMAIN-SUFFIX');
  const [newRulePayload, setNewRulePayload] = useState('');
  const [newRuleAction, setNewRuleAction] = useState('DIRECT');
  const [ruleBusy, setRuleBusy] = useState(false);

  // Connections & Logs state
  const [connSubTab, setConnSubTab] = useState<'conns' | 'logs'>('conns');
  const [conns, setConns] = useState<ConnectionsSnapshot>({
    downloadTotal: 0,
    uploadTotal: 0,
    connections: [],
  });
  const [logs, setLogs] = useState<RuntimeLogEntry[]>([]);

  // Settings / Intranet state
  const [selectedProfileId, setSelectedProfileId] = useState('');
  const [passwordDraft, setPasswordDraft] = useState('');
  const [retention, setRetention] = useState<PasswordRetention>('threeMonths');
  const [secretStatus, setSecretStatus] = useState<SecretStatus>({ status: 'missing' });
  const [portDraft, setPortDraft] = useState('7897');
  const [tunBusy, setTunBusy] = useState(false);
  const [showLeakDetails, setShowLeakDetails] = useState(false);
  const importConfigRef = useRef<HTMLInputElement | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 2400);
  };

  const refreshCore = async () => {
    const [cfg, snap, intraState] = await Promise.all([
      bridge.getConfig(),
      bridge.getInternetSnapshot(),
      bridge.getIntranetState(),
    ]);
    setConfig(cfg);
    setSnapshot(snap);
    setTunnelState(intraState);
    setPortDraft(String(cfg.internet.mixedPort));
    const pid = cfg.activeIntranetProfileId ?? cfg.intranetProfiles[0]?.id ?? '';
    setSelectedProfileId((prev) => prev || pid);
  };

  const refreshRules = async () => {
    try {
      const list = await bridge.getActiveRules();
      setActiveRules(list);
      setRulesLoaded(true);
    } catch {
      // ignore if engine still booting
    }
  };

  const refreshConnsAndLogs = async () => {
    try {
      const [c, l] = await Promise.all([bridge.getConnections(), bridge.getRuntimeLogs()]);
      setConns(c);
      setLogs(l);
    } catch {
      // ignore
    }
  };

  // Initial mount: core state immediately, static settings metadata once in background
  useEffect(() => {
    void refreshCore();
    void Promise.all([
      bridge.listIntranetProviders(),
      bridge.getLoginAutostart(),
      bridge.getDataDir(),
    ]).then(([provs, autoOn, dir]) => {
      setProviders(provs);
      setAutostart(autoOn);
      setDataDir(dir);
    });

    const t1 = window.setTimeout(() => void refreshCore(), 1200);
    const t2 = window.setTimeout(() => {
      void refreshCore();
      void refreshRules();
    }, 2800);

    let unlistenState: (() => void) | null = null;
    void bridge.subscribeStateChanged(() => {
      void refreshCore();
      if (rulesLoaded) void refreshRules();
    }).then((fn) => {
      unlistenState = fn;
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void bridge.hideWindow();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener('keydown', onKey);
      if (unlistenState) unlistenState();
    };
  }, []);

  // Lazy background refresh ONLY when switching into heavy tabs (never blocks tab render!)
  useEffect(() => {
    if (tab === 'rules' && !rulesLoaded) {
      void refreshRules();
    }
    if (tab !== 'conns') return;
    void refreshConnsAndLogs();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshConnsAndLogs();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [tab, rulesLoaded]);

  const activeProfile: IntranetProfile | undefined = config.intranetProfiles.find(
    (p) => p.id === (selectedProfileId || config.activeIntranetProfileId),
  );

  useEffect(() => {
    if (!activeProfile) {
      setSecretStatus({ status: 'missing' });
      return;
    }
    void bridge.getSecretStatus(activeProfile.id).then(setSecretStatus);
  }, [activeProfile?.id]);

  const activeGroup =
    snapshot.groups.find((g) => g.name === selectedGroupName) ?? snapshot.groups[0];
  const currentNodes = activeGroup?.nodes ?? [];
  const filteredNodes = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    if (!q) return currentNodes;
    return currentNodes.filter(
      (n) => n.name.toLowerCase().includes(q) || n.protocolType.toLowerCase().includes(q),
    );
  }, [currentNodes, nodeSearch]);

  const selectedNodeName = activeGroup?.selected ?? currentNodes[0]?.name ?? '';
  const selectedNode = currentNodes.find((n) => n.name === selectedNodeName) ?? currentNodes[0];
  const hasSubscription =
    Boolean(config.internet.subscriptionUrl) || config.internet.subscriptions.length > 0;

  const customRules = config.internet.customRules ?? [];
  const chinaDirectGuard = config.internet.chinaDirectGuard ?? true;

  const filteredRulesAll = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    if (!q) return activeRules;
    return activeRules.filter(
      (r) =>
        r.payload.toLowerCase().includes(q) ||
        r.ruleType.toLowerCase().includes(q) ||
        r.proxy.toLowerCase().includes(q),
    );
  }, [activeRules, ruleSearch]);

  const visibleRules = useMemo(
    () => filteredRulesAll.slice(0, ruleLimit),
    [filteredRulesAll, ruleLimit],
  );

  const latClass = (ms: number | null) =>
    ms == null ? 'lat-none' : ms < 160 ? 'lat-fast' : ms < 400 ? 'lat-medium' : 'lat-slow';

  const ruleActionClass = (proxy: string) => {
    const p = proxy.toUpperCase();
    if (p === 'DIRECT') return 'direct';
    if (p === 'REJECT' || p === 'REJECT-DROP') return 'reject';
    return 'proxy';
  };

  const ruleActionText = (proxy: string) => {
    const p = proxy.toUpperCase();
    if (p === 'DIRECT') return '直连';
    if (p === 'REJECT' || p === 'REJECT-DROP') return '拦截';
    if (p === 'PROXY') return '代理';
    return proxy;
  };

  const handleModeChange = async (mode: ProxyMode) => {
    setSnapshot((s) => ({ ...s, mode }));
    await bridge.setProxyMode(mode);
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

  const handleAddSub = async () => {
    if (!newSubUrl.trim()) {
      showToast('请输入订阅链接');
      return;
    }
    setSubBusyId('add');
    try {
      const [next, total] = await bridge.addSubscription(newSubName, newSubUrl, newSubInterval);
      setConfig(next);
      setNewSubName('');
      setNewSubUrl('');
      setShowAddSub(false);
      void refreshCore();
      void refreshRules();
      showToast(`订阅已添加，共 ${total} 个节点`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSubBusyId(null);
    }
  };

  const handleAddRule = async () => {
    if (!newRulePayload.trim()) {
      showToast('请输入域名、关键词或 IP 段');
      return;
    }
    setRuleBusy(true);
    try {
      const next = await bridge.addCustomRule(newRuleType, newRulePayload, newRuleAction);
      setConfig(next);
      setNewRulePayload('');
      setShowAddRule(false);
      await refreshRules();
      showToast('自定义规则已生效');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setRuleBusy(false);
    }
  };

  const handleQuickRuleFromConn = async (hostWithPort: string, action: 'DIRECT' | 'PROXY') => {
    const host = extractHostOnly(hostWithPort);
    if (!host || host === '-') return;
    try {
      const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
      const next = await bridge.addCustomRule(
        isIp ? 'IP-CIDR' : 'DOMAIN-SUFFIX',
        isIp ? `${host}/32` : host,
        action,
      );
      setConfig(next);
      void refreshRules();
      showToast(`已将 ${host} 设为${action === 'DIRECT' ? '直连' : '代理'}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateIntranet = async () => {
    const id = `intra-${Date.now()}`;
    const nextProfile: IntranetProfile = {
      id,
      name: `内网 ${config.intranetProfiles.length + 1}`,
      providerKind: providers[0]?.kind ?? 'cisco',
      server: '',
      group: '',
      username: '',
      extraOptions: {},
      coexistence: {
        gatewayDomains: [],
        gatewayCidrs: [],
        intranetDomains: [],
        intranetDns: [],
        pauseTunOnConnect: true,
      },
      trustedSsids: [],
      probeAddress: '',
      autoConnectWhenExternal: false,
      enabled: true,
    };
    const nextCfg: AppConfig = {
      ...config,
      activeIntranetProfileId: id,
      intranetProfiles: [...config.intranetProfiles, nextProfile],
    };
    setConfig(nextCfg);
    setSelectedProfileId(id);
    await bridge.saveConfig(nextCfg);
    showToast('已新建内网配置');
  };

  const updateActiveProfile = (patch: Partial<IntranetProfile>) => {
    if (!activeProfile) return;
    setConfig((prev) => ({
      ...prev,
      intranetProfiles: prev.intranetProfiles.map((p) =>
        p.id === activeProfile.id ? { ...p, ...patch } : p,
      ),
    }));
  };

  const handleSaveIntranet = async () => {
    const nextCfg: AppConfig = {
      ...config,
      activeIntranetProfileId: activeProfile?.id ?? config.activeIntranetProfileId,
    };
    await bridge.saveConfig(nextCfg);
    if (activeProfile && passwordDraft.trim()) {
      await bridge.saveProfileSecret(activeProfile.id, passwordDraft.trim(), retention);
      setPasswordDraft('');
      setSecretStatus(await bridge.getSecretStatus(activeProfile.id));
    }
    showToast('内网配置已保存');
  };

  const handleSavePort = async () => {
    const parsed = Number(portDraft);
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      showToast('端口需在 1024 – 65535 之间');
      return;
    }
    const nextCfg: AppConfig = {
      ...config,
      internet: { ...config.internet, mixedPort: parsed },
    };
    setConfig(nextCfg);
    await bridge.saveConfig(nextCfg);
    showToast(`混合端口已切换为 :${parsed}`);
  };

  const intranetBadgeClass =
    tunnelState.kind === 'connected'
      ? 'active-intra'
      : tunnelState.kind === 'failed'
        ? 'failed-intra'
        : '';

  return (
    <div className="manage-shell single-app-shell">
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
        closeTooltip="隐藏到系统托盘（保持后台运行）"
      />

      <div className="manage-body">
        <aside className="manage-rail">
          <button
            type="button"
            className={`rail-item ${tab === 'overview' ? 'active' : ''}`}
            onClick={() => setTab('overview')}
          >
            <span>总览</span>
            <span className={`rail-dot ${snapshot.systemProxyEnabled ? 'on' : ''}`} />
          </button>
          <button
            type="button"
            className={`rail-item ${tab === 'nodes' ? 'active' : ''}`}
            onClick={() => setTab('nodes')}
          >
            <span>节点</span>
            <span className="rail-cnt">{currentNodes.length}</span>
          </button>
          <button
            type="button"
            className={`rail-item ${tab === 'subs' ? 'active' : ''}`}
            onClick={() => setTab('subs')}
          >
            <span>订阅</span>
            <span className="rail-cnt">{config.internet.subscriptions.length}</span>
          </button>
          <button
            type="button"
            className={`rail-item ${tab === 'rules' ? 'active' : ''}`}
            onClick={() => setTab('rules')}
          >
            <span>分流规则</span>
            <span className="rail-cnt">{activeRules.length || ''}</span>
          </button>
          <button
            type="button"
            className={`rail-item ${tab === 'conns' ? 'active' : ''}`}
            onClick={() => setTab('conns')}
          >
            <span>连接与日志</span>
            <span className="rail-cnt">{conns.connections.length || ''}</span>
          </button>
          <button
            type="button"
            className={`rail-item ${tab === 'settings' ? 'active' : ''}`}
            onClick={() => setTab('settings')}
          >
            <span>设置</span>
          </button>

          <div className="rail-foot">
            <div className="rail-meta">端口 :{snapshot.mixedPort} · v0.7.0</div>
            <button type="button" className="rail-quit" onClick={() => void bridge.quitApp()}>
              退出 DualTunnel
            </button>
          </div>
        </aside>

        <main className="manage-pane">
          {/* ==================== TAB 1: OVERVIEW ==================== */}
          {tab === 'overview' && (
            <>
              <div className="pane-head">
                <h2>总览</h2>
                <div className="segmented" style={{ width: 196 }}>
                  {(['rule', 'global', 'direct'] as ProxyMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`seg-btn ${snapshot.mode === m ? 'active' : ''}`}
                      style={{ flex: 1 }}
                      onClick={() => void handleModeChange(m)}
                    >
                      {m === 'rule' ? '规则' : m === 'global' ? '全局' : '直连'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overview-grid-2">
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
                            onClick={() => setTab('settings')}
                          >
                            {snapshot.lastError}（更换端口）
                          </button>
                        ) : (
                          <div className="peer-sub">
                            {snapshot.systemProxyEnabled
                              ? `系统代理已开启 · :${snapshot.mixedPort}`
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

                  <div className="hairline" />

                  <button
                    type="button"
                    className="node-shortcut"
                    onClick={() => setTab(hasSubscription ? 'nodes' : 'subs')}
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
                        <div className="peer-title">{activeProfile ? activeProfile.name : '内网'}</div>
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
                        onClick={() => setTab('settings')}
                      >
                        配置
                      </button>
                    )}
                  </div>

                  <div className="hairline" />

                  <div className="intranet-foot">
                    <span>
                      {activeProfile ? `${activeProfile.providerKind} · 独立按需启用` : '个人电脑可忽略，不影响外网'}
                    </span>
                    <button
                      type="button"
                      className="text-link-btn"
                      onClick={() => setTab('settings')}
                    >
                      管理内网 ›
                    </button>
                  </div>
                </div>
              </div>

              {/* Clean 3-Metric Quick Strip */}
              <div className="metric-grid-3">
                <button type="button" className="metric-tile" onClick={() => setTab('nodes')}>
                  <span className="mt-label">可用节点</span>
                  <span className="mt-val">{currentNodes.length}</span>
                </button>
                <button type="button" className="metric-tile" onClick={() => setTab('subs')}>
                  <span className="mt-label">已启用订阅</span>
                  <span className="mt-val">
                    {config.internet.subscriptions.filter((s) => s.enabled).length}
                  </span>
                </button>
                <button type="button" className="metric-tile" onClick={() => setTab('rules')}>
                  <span className="mt-label">国内直连兜底</span>
                  <span className={`mt-val ${chinaDirectGuard ? 'green' : ''}`}>
                    {chinaDirectGuard ? '已保护' : '未开启'}
                  </span>
                </button>
              </div>
            </>
          )}

          {/* ==================== TAB 2: NODES ==================== */}
          {tab === 'nodes' && (
            <>
              <div className="pane-head">
                <h2>节点选择</h2>
                <div className="pane-actions">
                  <select
                    className="form-select compact-sel"
                    style={{ minWidth: 140 }}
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
                  <input
                    type="text"
                    className="form-input"
                    style={{ width: 170, height: 28, fontSize: 12 }}
                    placeholder="搜索节点（港/新/日/美）…"
                    value={nodeSearch}
                    onChange={(e) => setNodeSearch(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn-primary compact-btn"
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
                    {testingDelay ? '测速中…' : '一键测速'}
                  </button>
                </div>
              </div>

              {filteredNodes.length === 0 ? (
                <div className="setting-group">
                  <div className="empty-pane-row">
                    {currentNodes.length === 0 ? '暂无节点，请前往「订阅」添加外网订阅' : '未找到匹配的节点'}
                  </div>
                </div>
              ) : (
                <div className="nodes-grid-2">
                  {filteredNodes.map((n) => (
                    <button
                      key={n.name}
                      type="button"
                      className={`node-card-item ${n.name === selectedNodeName ? 'selected' : ''}`}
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
                      <span className="node-card-name" title={n.name}>
                        {n.name === selectedNodeName ? '✓ ' : ''}
                        {n.name}
                      </span>
                      <div className="node-card-meta">
                        <span className="proto-badge">{n.protocolType}</span>
                        <span className={`latency-val ${latClass(n.delayMs)}`}>
                          {n.delayMs != null ? `${n.delayMs} ms` : '--'}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}

          {/* ==================== TAB 3: SUBSCRIPTIONS ==================== */}
          {tab === 'subs' && (
            <>
              <div className="pane-head">
                <h2>订阅管理</h2>
                <div className="pane-actions">
                  <input
                    ref={yamlInputRef}
                    type="file"
                    accept=".yaml,.yml"
                    style={{ display: 'none' }}
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (!f) return;
                      try {
                        const raw = await f.text();
                        const [next, total] = await bridge.importLocalSubscription(
                          f.name.replace(/\.(ya?ml)$/i, ''),
                          raw,
                        );
                        setConfig(next);
                        void refreshCore();
                        void refreshRules();
                        showToast(`已导入本地配置（共 ${total} 个节点）`);
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : String(err));
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn-secondary compact-btn"
                    onClick={() => yamlInputRef.current?.click()}
                  >
                    导入 YAML
                  </button>
                  {config.internet.subscriptions.some((s) => s.kind === 'remote') && (
                    <button
                      type="button"
                      className="btn-secondary compact-btn"
                      disabled={subBusyId !== null}
                      onClick={async () => {
                        setSubBusyId('all');
                        try {
                          const [next, cnt] = await bridge.refreshAllSubscriptions();
                          setConfig(next);
                          void refreshCore();
                          void refreshRules();
                          showToast(`已更新 ${cnt} 个订阅`);
                        } catch (err) {
                          showToast(err instanceof Error ? err.message : String(err));
                        } finally {
                          setSubBusyId(null);
                        }
                      }}
                    >
                      {subBusyId === 'all' ? '更新中…' : '全部更新'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-primary compact-btn"
                    onClick={() => setShowAddSub((v) => !v)}
                  >
                    {showAddSub ? '收起' : '+ 添加订阅'}
                  </button>
                </div>
              </div>

              {showAddSub && (
                <div className="inline-expand-card">
                  <div className="expand-grid-sub">
                    <input
                      type="text"
                      className="form-input"
                      placeholder="名称（可选）"
                      value={newSubName}
                      onChange={(e) => setNewSubName(e.target.value)}
                    />
                    <input
                      type="url"
                      className="form-input"
                      placeholder="订阅链接 https://..."
                      value={newSubUrl}
                      onChange={(e) => setNewSubUrl(e.target.value)}
                    />
                    <select
                      className="form-select"
                      value={newSubInterval}
                      onChange={(e) => setNewSubInterval(Number(e.target.value))}
                    >
                      <option value={0}>手动更新</option>
                      <option value={12}>每 12 小时</option>
                      <option value={24}>每 24 小时</option>
                      <option value={72}>每 3 天</option>
                    </select>
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={subBusyId !== null}
                      onClick={() => void handleAddSub()}
                    >
                      {subBusyId === 'add' ? '拉取中…' : '确定'}
                    </button>
                  </div>
                </div>
              )}

              <div className="setting-group">
                {config.internet.subscriptions.length === 0 ? (
                  <div className="empty-pane-row">
                    尚未添加外网订阅，点击右上角「+ 添加订阅」或「导入 YAML」开始使用
                  </div>
                ) : (
                  config.internet.subscriptions.map((sub) => (
                    <div key={sub.id} className="setting-row">
                      <div className="sr-meta">
                        <div className="sr-title">{sub.name}</div>
                        <div className="sr-sub">
                          {sub.nodeCount} 个节点 · {fmtUpdated(sub.lastUpdatedUnix)}
                        </div>
                      </div>
                      <div className="sr-controls">
                        {sub.kind === 'remote' && (
                          <>
                            <select
                              className="form-select compact-sel"
                              value={sub.updateIntervalHours}
                              onChange={async (e) => {
                                const next = await bridge.updateSubscriptionSchedule(
                                  sub.id,
                                  Number(e.target.value),
                                );
                                setConfig(next);
                              }}
                            >
                              <option value={0}>手动</option>
                              <option value={12}>12h</option>
                              <option value={24}>24h</option>
                              <option value={72}>3天</option>
                            </select>
                            <button
                              type="button"
                              className="btn-secondary compact-btn"
                              disabled={subBusyId !== null}
                              onClick={async () => {
                                setSubBusyId(sub.id);
                                try {
                                  const [next] = await bridge.refreshSubscription(sub.id);
                                  setConfig(next);
                                  void refreshCore();
                                  void refreshRules();
                                  showToast(`已更新「${sub.name}」`);
                                } catch (err) {
                                  showToast(err instanceof Error ? err.message : String(err));
                                } finally {
                                  setSubBusyId(null);
                                }
                              }}
                            >
                              {subBusyId === sub.id ? '…' : '更新'}
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          role="switch"
                          aria-checked={sub.enabled}
                          className={`toggle ${sub.enabled ? 'on' : ''}`}
                          onClick={async () => {
                            const next = await bridge.toggleSubscription(sub.id, !sub.enabled);
                            setConfig(next);
                            void refreshCore();
                            void refreshRules();
                          }}
                        />
                        <button
                          type="button"
                          className="rule-del-btn"
                          title="删除订阅"
                          onClick={async () => {
                            const next = await bridge.deleteSubscription(sub.id);
                            setConfig(next);
                            void refreshCore();
                            void refreshRules();
                            showToast(`已删除「${sub.name}」`);
                          }}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}

          {/* ==================== TAB 4: ROUTING RULES ==================== */}
          {tab === 'rules' && (
            <>
              <div className="pane-head">
                <h2>分流规则</h2>
                <button
                  type="button"
                  className="btn-primary compact-btn"
                  onClick={() => setShowAddRule((v) => !v)}
                >
                  {showAddRule ? '收起' : '+ 添加规则'}
                </button>
              </div>

              <div className="setting-group">
                <div className="setting-row">
                  <div className="sr-meta">
                    <div className="sr-title">国内站点直连兜底</div>
                    <div className="sr-sub">抖音、微信、支付宝等国内应用自动直连</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={chinaDirectGuard}
                    className={`toggle ${chinaDirectGuard ? 'on' : ''}`}
                    disabled={ruleBusy}
                    onClick={async () => {
                      setRuleBusy(true);
                      try {
                        const next = await bridge.setChinaDirectGuard(!chinaDirectGuard);
                        setConfig(next);
                        await refreshRules();
                        showToast(!chinaDirectGuard ? '已开启国内直连兜底' : '已关闭国内直连兜底');
                      } finally {
                        setRuleBusy(false);
                      }
                    }}
                  />
                </div>
              </div>

              {showAddRule && (
                <div className="inline-expand-card">
                  <div className="expand-grid-rule">
                    <select
                      className="form-select"
                      value={newRuleType}
                      onChange={(e) => setNewRuleType(e.target.value)}
                    >
                      <option value="DOMAIN-SUFFIX">域名后缀</option>
                      <option value="DOMAIN-KEYWORD">关键词</option>
                      <option value="DOMAIN">完整域名</option>
                      <option value="IP-CIDR">IP 段</option>
                    </select>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="例如 douyin.com、openai.com 或 10.0.0.0/8"
                      value={newRulePayload}
                      onChange={(e) => setNewRulePayload(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleAddRule();
                      }}
                    />
                    <select
                      className="form-select"
                      value={newRuleAction}
                      onChange={(e) => setNewRuleAction(e.target.value)}
                    >
                      <option value="DIRECT">直连</option>
                      <option value="PROXY">代理</option>
                      <option value="REJECT">拦截</option>
                    </select>
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={ruleBusy}
                      onClick={() => void handleAddRule()}
                    >
                      确定
                    </button>
                  </div>
                </div>
              )}

              {customRules.length > 0 && (
                <div className="setting-group">
                  {customRules.map((r) => (
                    <div key={r.id} className={`setting-row compact-row ${!r.enabled ? 'muted' : ''}`}>
                      <div className="sr-controls" style={{ flex: 1, minWidth: 0 }}>
                        <input
                          type="checkbox"
                          checked={r.enabled}
                          disabled={ruleBusy}
                          onChange={async () => {
                            setRuleBusy(true);
                            try {
                              const next = await bridge.toggleCustomRule(r.id, !r.enabled);
                              setConfig(next);
                              await refreshRules();
                            } finally {
                              setRuleBusy(false);
                            }
                          }}
                        />
                        <span className="rule-type-tag">{RULE_TYPE_LABELS[r.ruleType] ?? r.ruleType}</span>
                        <span className="rule-payload">{r.payload}</span>
                      </div>
                      <div className="sr-controls">
                        <span className="rule-custom-chip">自定义</span>
                        <span className={`rule-pill ${ruleActionClass(r.action)}`}>
                          {ruleActionText(r.action)}
                        </span>
                        <button
                          type="button"
                          className="rule-del-btn"
                          title="删除规则"
                          onClick={async () => {
                            setRuleBusy(true);
                            try {
                              const next = await bridge.deleteCustomRule(r.id);
                              setConfig(next);
                              await refreshRules();
                            } finally {
                              setRuleBusy(false);
                            }
                          }}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <input
                type="text"
                className="form-input"
                placeholder={`搜索当前生效规则（共 ${activeRules.length} 条，如 douyin、github、DIRECT）…`}
                value={ruleSearch}
                onChange={(e) => {
                  setRuleSearch(e.target.value);
                  setRuleLimit(60);
                }}
              />

              <div className="rule-table">
                <div className="rt-row head">
                  <span>类型</span>
                  <span>匹配目标</span>
                  <span>动作</span>
                  <span>来源</span>
                </div>
                <div className="rt-body">
                  {visibleRules.length === 0 ? (
                    <div className="empty-pane-row">
                      {activeRules.length === 0 ? '暂无生效规则，请先添加订阅' : '未找到匹配的规则'}
                    </div>
                  ) : (
                    <>
                      {visibleRules.map((r, idx) => (
                        <div key={`${r.ruleType}-${r.payload}-${idx}`} className="rt-row">
                          <span className="rt-muted">{RULE_TYPE_LABELS[r.ruleType] ?? r.ruleType}</span>
                          <span className="rt-mono" title={r.payload || '其余流量'}>
                            {r.payload || '其余全部流量'}
                          </span>
                          <span className={`rule-pill ${ruleActionClass(r.proxy)}`}>
                            {ruleActionText(r.proxy)}
                          </span>
                          <span className={r.isCustom ? 'rt-accent' : 'rt-muted'}>
                            {r.isCustom ? '自定义' : '订阅'}
                          </span>
                        </div>
                      ))}
                      {filteredRulesAll.length > ruleLimit && (
                        <div className="empty-pane-row" style={{ padding: 10 }}>
                          <button
                            type="button"
                            className="btn-secondary compact-btn"
                            onClick={() => setRuleLimit((n) => n + 100)}
                          >
                            加载更多（剩余 {filteredRulesAll.length - ruleLimit} 条）
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </>
          )}

          {/* ==================== TAB 5: CONNECTIONS & LOGS ==================== */}
          {tab === 'conns' && (
            <>
              <div className="pane-head">
                <div className="segmented" style={{ width: 176 }}>
                  <button
                    type="button"
                    className={`seg-btn ${connSubTab === 'conns' ? 'active' : ''}`}
                    style={{ flex: 1 }}
                    onClick={() => setConnSubTab('conns')}
                  >
                    实时连接
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${connSubTab === 'logs' ? 'active' : ''}`}
                    style={{ flex: 1 }}
                    onClick={() => setConnSubTab('logs')}
                  >
                    运行日志
                  </button>
                </div>

                {connSubTab === 'conns' ? (
                  <div className="pane-actions">
                    <span className="conn-summary-chip">
                      ↓ {fmtBytes(conns.downloadTotal)} · ↑ {fmtBytes(conns.uploadTotal)}
                    </span>
                    <button
                      type="button"
                      className="btn-secondary compact-btn"
                      onClick={async () => {
                        await bridge.closeAllConnections();
                        await refreshConnsAndLogs();
                        showToast('已断开全部连接');
                      }}
                    >
                      断开全部
                    </button>
                  </div>
                ) : (
                  <div className="pane-actions">
                    <button
                      type="button"
                      className="btn-secondary compact-btn"
                      onClick={async () => {
                        const lines = logs.map((l) => `[${l.time}] [${l.tag}] ${l.msg}`);
                        const safe = await bridge.sanitizeLogsForExport(lines);
                        await navigator.clipboard.writeText(safe.join('\n'));
                        showToast('已复制脱敏日志');
                      }}
                    >
                      复制脱敏日志
                    </button>
                    <button
                      type="button"
                      className="btn-secondary compact-btn"
                      onClick={async () => {
                        await bridge.clearRuntimeLogs();
                        setLogs([]);
                      }}
                    >
                      清空
                    </button>
                  </div>
                )}
              </div>

              {connSubTab === 'conns' ? (
                <div className="rule-table">
                  <div className="rt-row conn-grid head">
                    <span>目标主机</span>
                    <span>链路 / 命中</span>
                    <span>流量</span>
                    <span>快捷分流</span>
                  </div>
                  <div className="rt-body">
                    {conns.connections.length === 0 ? (
                      <div className="empty-pane-row">当前暂无活跃连接</div>
                    ) : (
                      conns.connections.map((c) => (
                        <div key={c.id} className="rt-row conn-grid">
                          <span className="rt-mono" title={c.host}>
                            {c.host}
                          </span>
                          <span className="rt-muted rt-mono" title={`${c.chain} · ${c.rule}`}>
                            {c.chain || c.rule}
                          </span>
                          <span className="rt-muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
                            {fmtBytes(c.download + c.upload)}
                          </span>
                          <div className="quick-rule-btns">
                            <button
                              type="button"
                              className="mini-act direct"
                              onClick={() => void handleQuickRuleFromConn(c.host, 'DIRECT')}
                            >
                              直连
                            </button>
                            <button
                              type="button"
                              className="mini-act proxy"
                              onClick={() => void handleQuickRuleFromConn(c.host, 'PROXY')}
                            >
                              代理
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ) : (
                <div className="log-box">
                  {logs.length === 0 ? (
                    <div className="empty-pane-row">暂无运行日志</div>
                  ) : (
                    logs.map((l, idx) => (
                      <div key={idx} className="log-line">
                        <span className="log-time">{l.time}</span>
                        <span className={`log-tag ${l.tag}`}>{l.tag}</span>
                        <span>{l.msg}</span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </>
          )}

          {/* ==================== TAB 6: SETTINGS (GENERAL + INTRANET) ==================== */}
          {tab === 'settings' && (
            <>
              <div className="pane-head">
                <h2>设置</h2>
              </div>

              <div className="setting-group">
                <div className="setting-row">
                  <div className="sr-title">开机自启动</div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autostart}
                    className={`toggle ${autostart ? 'on' : ''}`}
                    onClick={async () => {
                      const next = !autostart;
                      await bridge.setLoginAutostart(next);
                      setAutostart(next);
                      showToast(next ? '已开启开机自启动' : '已关闭开机自启动');
                    }}
                  />
                </div>

                <div className="setting-row">
                  <div className="sr-meta">
                    <div className="sr-title">混合代理端口</div>
                    <div className="sr-sub">HTTP + SOCKS5 共用</div>
                  </div>
                  <div className="sr-controls">
                    <input
                      type="number"
                      className="form-input"
                      style={{ width: 92, textAlign: 'center' }}
                      value={portDraft}
                      onChange={(e) => setPortDraft(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn-secondary compact-btn"
                      onClick={() => void handleSavePort()}
                    >
                      应用
                    </button>
                  </div>
                </div>

                <div className="setting-row">
                  <div className="sr-meta">
                    <div className="sr-title">TUN 虚拟网卡</div>
                    <div className="sr-sub">需管理员权限</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={config.internet.tunEnabled}
                    className={`toggle ${config.internet.tunEnabled ? 'on' : ''}`}
                    disabled={tunBusy}
                    onClick={async () => {
                      setTunBusy(true);
                      try {
                        const next = !config.internet.tunEnabled;
                        await bridge.setTunMode(next);
                        setConfig((prev) => ({
                          ...prev,
                          internet: { ...prev.internet, tunEnabled: next },
                        }));
                        showToast(next ? 'TUN 模式已开启' : 'TUN 模式已关闭');
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : String(err));
                      } finally {
                        setTunBusy(false);
                      }
                    }}
                  />
                </div>

                <div className="setting-row">
                  <div className="sr-meta">
                    <div className="sr-title">掉线防泄漏保护</div>
                    <div className="sr-sub">
                      {config.internet.leakGuard.mode === 'off'
                        ? '已关闭'
                        : '异常自动阻断 · 禁用 IPv6'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn-secondary compact-btn"
                    onClick={() => setShowLeakDetails((v) => !v)}
                  >
                    {showLeakDetails ? '收起' : '策略 ›'}
                  </button>
                </div>

                {showLeakDetails && (
                  <div className="setting-row" style={{ background: 'var(--surface-control)' }}>
                    <select
                      className="form-select"
                      style={{ width: 170 }}
                      value={config.internet.leakGuard.mode}
                      onChange={async (e) => {
                        const nextCfg: AppConfig = {
                          ...config,
                          internet: {
                            ...config.internet,
                            leakGuard: {
                              ...config.internet.leakGuard,
                              mode: e.target.value as LeakGuardMode,
                            },
                          },
                        };
                        setConfig(nextCfg);
                        await bridge.saveConfig(nextCfg);
                      }}
                    >
                      <option value="failClosed">异常自动阻断（推荐）</option>
                      <option value="strictKillSwitch">严格熔断</option>
                      <option value="off">关闭</option>
                    </select>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
                      <input
                        type="checkbox"
                        checked={config.internet.leakGuard.blockIpv6Leak}
                        onChange={async (e) => {
                          const nextCfg: AppConfig = {
                            ...config,
                            internet: {
                              ...config.internet,
                              leakGuard: {
                                ...config.internet.leakGuard,
                                blockIpv6Leak: e.target.checked,
                              },
                            },
                          };
                          setConfig(nextCfg);
                          await bridge.saveConfig(nextCfg);
                        }}
                      />
                      禁用 IPv6 防泄漏
                    </label>
                  </div>
                )}

                <div className="setting-row">
                  <div className="sr-meta">
                    <div className="sr-title">配置迁移与目录</div>
                    <div className="sr-sub rt-mono" style={{ maxWidth: 280 }}>
                      {dataDir || '导出文件永不含密码'}
                    </div>
                  </div>
                  <div className="sr-controls">
                    <input
                      ref={importConfigRef}
                      type="file"
                      accept=".json"
                      style={{ display: 'none' }}
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        e.target.value = '';
                        if (!f) return;
                        try {
                          const [next] = await bridge.importConfigJson(await f.text(), 'merge');
                          setConfig(next);
                          showToast('配置导入成功');
                        } catch (err) {
                          showToast(err instanceof Error ? err.message : String(err));
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn-secondary compact-btn"
                      onClick={() => importConfigRef.current?.click()}
                    >
                      导入
                    </button>
                    <button
                      type="button"
                      className="btn-secondary compact-btn"
                      onClick={async () => {
                        const path = await bridge.exportConfigToFile(false);
                        showToast(`已导出至 ${path}`);
                      }}
                    >
                      导出
                    </button>
                    <button
                      type="button"
                      className="btn-secondary compact-btn"
                      onClick={() => void bridge.openDataDir()}
                    >
                      打开目录
                    </button>
                    <button
                      type="button"
                      className="btn-secondary compact-btn"
                      onClick={async () => {
                        await bridge.resetSystemProxy();
                        showToast('已重置系统代理');
                      }}
                    >
                      重置代理
                    </button>
                  </div>
                </div>
              </div>

              {/* Intranet Section */}
              <div className="pane-head" style={{ marginTop: 4 }}>
                <h2 style={{ fontSize: 13.5 }}>企业内网配置（按需）</h2>
                <div className="pane-actions">
                  {config.intranetProfiles.length > 0 && (
                    <select
                      className="form-select compact-sel"
                      value={selectedProfileId}
                      onChange={(e) => setSelectedProfileId(e.target.value)}
                    >
                      {config.intranetProfiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    className="btn-secondary compact-btn"
                    onClick={() => void handleCreateIntranet()}
                  >
                    + 新建内网
                  </button>
                </div>
              </div>

              {!activeProfile ? (
                <div className="setting-group">
                  <div className="empty-pane-row">
                    尚未配置企业内网（支持 Cisco / WireGuard / OpenConnect），个人电脑可忽略
                  </div>
                </div>
              ) : (
                <div className="setting-group">
                  <div className="setting-row">
                    <span className="sr-title">名称 / 类型</span>
                    <div className="sr-controls">
                      <input
                        type="text"
                        className="form-input"
                        style={{ width: 140 }}
                        value={activeProfile.name}
                        onChange={(e) => updateActiveProfile({ name: e.target.value })}
                      />
                      <select
                        className="form-select compact-sel"
                        value={activeProfile.providerKind}
                        onChange={(e) => updateActiveProfile({ providerKind: e.target.value })}
                      >
                        {providers.map((p) => (
                          <option key={p.kind} value={p.kind}>
                            {p.displayName} {p.installed ? '' : '(未装)'}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="setting-row">
                    <span className="sr-title">服务器 / 账号</span>
                    <div className="sr-controls">
                      <input
                        type="text"
                        className="form-input"
                        style={{ width: 170 }}
                        placeholder="vpn.company.com"
                        value={activeProfile.server}
                        onChange={(e) => updateActiveProfile({ server: e.target.value })}
                      />
                      <input
                        type="text"
                        className="form-input"
                        style={{ width: 120 }}
                        placeholder="账号"
                        value={activeProfile.username}
                        onChange={(e) => updateActiveProfile({ username: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="setting-row">
                    <div className="sr-meta">
                      <div className="sr-title">密码</div>
                      <div className="sr-sub">
                        {secretStatus.status === 'valid' ? '已加密保存' : '未保存'}
                      </div>
                    </div>
                    <div className="sr-controls">
                      <input
                        type="password"
                        className="form-input"
                        style={{ width: 150 }}
                        placeholder="留空不变"
                        value={passwordDraft}
                        onChange={(e) => setPasswordDraft(e.target.value)}
                      />
                      <select
                        className="form-select compact-sel"
                        value={retention}
                        onChange={(e) => setRetention(e.target.value as PasswordRetention)}
                      >
                        <option value="threeMonths">90天</option>
                        <option value="oneMonth">30天</option>
                        <option value="sessionOnly">仅本次</option>
                        <option value="forever">长期</option>
                      </select>
                      <button
                        type="button"
                        className="btn-primary compact-btn"
                        onClick={() => void handleSaveIntranet()}
                      >
                        保存
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
