import { useEffect, useMemo, useRef, useState } from 'react';
import { bridge } from '../services/bridge';
import {
  ActiveRuleItem,
  AppConfig,
  ConnectionsSnapshot,
  createFreshConfig,
  IntranetProfile,
  IntranetProviderDescriptor,
  LeakGuardMode,
  ManageTab,
  PasswordRetention,
  RuntimeLogEntry,
  SecretStatus,
} from '../types/contracts';
import { WindowTitlebar } from './WindowTitlebar';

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
  if (idx > 0 && !cleaned.includes(']')) {
    return cleaned.slice(0, idx);
  }
  return cleaned;
}

export function ManageWindow({
  isMac,
  initialTab = 'subs',
}: {
  isMac: boolean;
  initialTab?: ManageTab;
}) {
  const [tab, setTab] = useState<ManageTab>(initialTab);
  const [config, setConfig] = useState<AppConfig>(createFreshConfig);
  const [providers, setProviders] = useState<IntranetProviderDescriptor[]>([]);
  const [autostart, setAutostart] = useState(false);
  const [dataDir, setDataDir] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  // Subscriptions state
  const [showAddSub, setShowAddSub] = useState(false);
  const [newSubName, setNewSubName] = useState('');
  const [newSubUrl, setNewSubUrl] = useState('');
  const [newSubInterval, setNewSubInterval] = useState(24);
  const [subBusyId, setSubBusyId] = useState<string | null>(null);
  const yamlInputRef = useRef<HTMLInputElement | null>(null);

  // Rules state
  const [activeRules, setActiveRules] = useState<ActiveRuleItem[]>([]);
  const [ruleSearch, setRuleSearch] = useState('');
  const [showAddRule, setShowAddRule] = useState(false);
  const [newRuleType, setNewRuleType] = useState('DOMAIN-SUFFIX');
  const [newRulePayload, setNewRulePayload] = useState('');
  const [newRuleAction, setNewRuleAction] = useState('DIRECT');
  const [ruleBusy, setRuleBusy] = useState(false);

  // Intranet state
  const [selectedProfileId, setSelectedProfileId] = useState('');
  const [passwordDraft, setPasswordDraft] = useState('');
  const [retention, setRetention] = useState<PasswordRetention>('threeMonths');
  const [secretStatus, setSecretStatus] = useState<SecretStatus>({ status: 'missing' });

  // Connections & Logs state
  const [connSubTab, setConnSubTab] = useState<'conns' | 'logs'>('conns');
  const [conns, setConns] = useState<ConnectionsSnapshot>({
    downloadTotal: 0,
    uploadTotal: 0,
    connections: [],
  });
  const [logs, setLogs] = useState<RuntimeLogEntry[]>([]);

  // General state
  const [portDraft, setPortDraft] = useState('7897');
  const [tunBusy, setTunBusy] = useState(false);
  const [showLeakDetails, setShowLeakDetails] = useState(false);
  const importConfigRef = useRef<HTMLInputElement | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 2500);
  };

  const loadAll = async () => {
    const [cfg, provs, autoOn, dir] = await Promise.all([
      bridge.getConfig(),
      bridge.listIntranetProviders(),
      bridge.getLoginAutostart(),
      bridge.getDataDir(),
    ]);
    setConfig(cfg);
    setProviders(provs);
    setAutostart(autoOn);
    setDataDir(dir);
    setPortDraft(String(cfg.internet.mixedPort));
    const pid = cfg.activeIntranetProfileId ?? cfg.intranetProfiles[0]?.id ?? '';
    setSelectedProfileId((prev) => prev || pid);
  };

  const refreshRules = async () => {
    try {
      setActiveRules(await bridge.getActiveRules());
    } catch {
      // ignore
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

  useEffect(() => {
    void loadAll();
    void refreshRules();
    void refreshConnsAndLogs();

    let unlistenState: (() => void) | null = null;
    let unlistenTab: (() => void) | null = null;
    void bridge.subscribeStateChanged(() => {
      void loadAll();
      void refreshRules();
    }).then((fn) => {
      unlistenState = fn;
    });
    void bridge.subscribeManageTab((nextTab) => {
      setTab(nextTab);
    }).then((fn) => {
      unlistenTab = fn;
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void bridge.closeCurrentWindow();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (unlistenState) unlistenState();
      if (unlistenTab) unlistenTab();
    };
  }, []);

  useEffect(() => {
    if (tab === 'rules') void refreshRules();
    if (tab !== 'conns') return;
    void refreshConnsAndLogs();
    const timer = window.setInterval(() => void refreshConnsAndLogs(), 2000);
    return () => window.clearInterval(timer);
  }, [tab]);

  const activeProfile: IntranetProfile | undefined = config.intranetProfiles.find(
    (p) => p.id === selectedProfileId,
  );

  useEffect(() => {
    if (!activeProfile) {
      setSecretStatus({ status: 'missing' });
      return;
    }
    void bridge.getSecretStatus(activeProfile.id).then(setSecretStatus);
  }, [activeProfile?.id]);

  const customRules = config.internet.customRules ?? [];
  const chinaDirectGuard = config.internet.chinaDirectGuard ?? true;

  const filteredRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    const list = q
      ? activeRules.filter(
          (r) =>
            r.payload.toLowerCase().includes(q) ||
            r.ruleType.toLowerCase().includes(q) ||
            r.proxy.toLowerCase().includes(q),
        )
      : activeRules;
    return list.slice(0, 180);
  }, [activeRules, ruleSearch]);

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
      await refreshRules();
      showToast(`订阅已添加，当前共 ${total} 个节点`);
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
      await refreshRules();
      showToast(`已将 ${host} 设为${action === 'DIRECT' ? '直连' : '代理'}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateIntranet = async () => {
    const id = `intra-${Date.now()}`;
    const defaultKind = providers[0]?.kind ?? 'cisco';
    const nextProfile: IntranetProfile = {
      id,
      name: `内网 ${config.intranetProfiles.length + 1}`,
      providerKind: defaultKind,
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

  return (
    <div className="manage-shell">
      {toast && (
        <div className="toast-hud" role="status" aria-live="polite">
          {toast}
        </div>
      )}

      <WindowTitlebar
        title="DualTunnel 管理"
        isMac={isMac}
        onMinimize={() => void bridge.minimizeWindow()}
        onClose={() => void bridge.closeCurrentWindow()}
        closeTooltip="关闭管理窗口"
      />

      <div className="manage-body">
        <aside className="manage-rail">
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
            <span className="rail-cnt">{activeRules.length}</span>
          </button>
          <button
            type="button"
            className={`rail-item ${tab === 'intranet' ? 'active' : ''}`}
            onClick={() => setTab('intranet')}
          >
            <span>内网</span>
            <span className="rail-cnt">{config.intranetProfiles.length}</span>
          </button>
          <button
            type="button"
            className={`rail-item ${tab === 'conns' ? 'active' : ''}`}
            onClick={() => setTab('conns')}
          >
            <span>连接与日志</span>
            <span className="rail-cnt">{conns.connections.length}</span>
          </button>
          <button
            type="button"
            className={`rail-item ${tab === 'general' ? 'active' : ''}`}
            onClick={() => setTab('general')}
          >
            <span>通用与安全</span>
          </button>

          <div className="rail-foot">
            <div className="rail-meta">端口 :{config.internet.mixedPort} · v0.6.1</div>
            <button
              type="button"
              className="rail-quit"
              onClick={() => void bridge.quitApp()}
            >
              退出 DualTunnel
            </button>
          </div>
        </aside>

        <main className="manage-pane">
          {/* ==================== TAB 1: SUBSCRIPTIONS ==================== */}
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
                        await refreshRules();
                        showToast(`已导入本地配置（共 ${total} 个节点）`);
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : String(err));
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => yamlInputRef.current?.click()}
                  >
                    导入 YAML
                  </button>
                  {config.internet.subscriptions.some((s) => s.kind === 'remote') && (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={subBusyId !== null}
                      onClick={async () => {
                        setSubBusyId('all');
                        try {
                          const [next, cnt] = await bridge.refreshAllSubscriptions();
                          setConfig(next);
                          await refreshRules();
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
                    className="btn-primary"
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
                                  await refreshRules();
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
                            await refreshRules();
                          }}
                        />
                        <button
                          type="button"
                          className="rule-del-btn"
                          title="删除订阅"
                          onClick={async () => {
                            const next = await bridge.deleteSubscription(sub.id);
                            setConfig(next);
                            await refreshRules();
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

          {/* ==================== TAB 2: ROUTING RULES ==================== */}
          {tab === 'rules' && (
            <>
              <div className="pane-head">
                <h2>分流规则</h2>
                <button
                  type="button"
                  className="btn-primary"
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
                onChange={(e) => setRuleSearch(e.target.value)}
              />

              <div className="rule-table">
                <div className="rt-row head">
                  <span>类型</span>
                  <span>匹配目标</span>
                  <span>动作</span>
                  <span>来源</span>
                </div>
                <div className="rt-body">
                  {filteredRules.length === 0 ? (
                    <div className="empty-pane-row">
                      {activeRules.length === 0 ? '暂无生效规则，请先添加订阅' : '未找到匹配的规则'}
                    </div>
                  ) : (
                    filteredRules.map((r, idx) => (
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
                    ))
                  )}
                </div>
              </div>
            </>
          )}

          {/* ==================== TAB 3: INTRANET ==================== */}
          {tab === 'intranet' && (
            <>
              <div className="pane-head">
                <h2>内网配置</h2>
                <div className="pane-actions">
                  {config.intranetProfiles.length > 0 && (
                    <select
                      className="form-select compact-sel"
                      style={{ minWidth: 130 }}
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
                  <button type="button" className="btn-primary" onClick={() => void handleCreateIntranet()}>
                    + 新建内网
                  </button>
                </div>
              </div>

              {!activeProfile ? (
                <div className="setting-group">
                  <div className="empty-pane-row">
                    尚未配置企业内网（支持 Cisco Secure Client / WireGuard / OpenConnect），个人电脑可忽略
                  </div>
                </div>
              ) : (
                <>
                  <div className="setting-group">
                    <div className="setting-row">
                      <span className="sr-title">名称</span>
                      <input
                        type="text"
                        className="form-input field-w"
                        value={activeProfile.name}
                        onChange={(e) => updateActiveProfile({ name: e.target.value })}
                      />
                    </div>
                    <div className="setting-row">
                      <span className="sr-title">客户端类型</span>
                      <select
                        className="form-select field-w"
                        value={activeProfile.providerKind}
                        onChange={(e) => updateActiveProfile({ providerKind: e.target.value })}
                      >
                        {providers.map((p) => (
                          <option key={p.kind} value={p.kind}>
                            {p.displayName} {p.installed ? '' : '（未检测到）'}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="setting-row">
                      <span className="sr-title">服务器地址</span>
                      <input
                        type="text"
                        className="form-input field-w"
                        placeholder="vpn.company.com"
                        value={activeProfile.server}
                        onChange={(e) => updateActiveProfile({ server: e.target.value })}
                      />
                    </div>
                    <div className="setting-row">
                      <span className="sr-title">账号</span>
                      <input
                        type="text"
                        className="form-input field-w"
                        value={activeProfile.username}
                        onChange={(e) => updateActiveProfile({ username: e.target.value })}
                      />
                    </div>
                    <div className="setting-row">
                      <div className="sr-meta">
                        <div className="sr-title">密码</div>
                        <div className="sr-sub">
                          {secretStatus.status === 'valid' ? '已本地加密保存' : '未保存'}
                        </div>
                      </div>
                      <div className="sr-controls">
                        <input
                          type="password"
                          className="form-input"
                          style={{ width: 170 }}
                          placeholder="留空保持不变"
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
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={async () => {
                        const nextList = config.intranetProfiles.filter(
                          (p) => p.id !== activeProfile.id,
                        );
                        const nextCfg: AppConfig = {
                          ...config,
                          activeIntranetProfileId: nextList[0]?.id ?? null,
                          intranetProfiles: nextList,
                        };
                        setConfig(nextCfg);
                        setSelectedProfileId(nextList[0]?.id ?? '');
                        await bridge.saveConfig(nextCfg);
                        showToast('已删除该内网配置');
                      }}
                    >
                      删除配置
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => void handleSaveIntranet()}
                    >
                      保存内网配置
                    </button>
                  </div>
                </>
              )}
            </>
          )}

          {/* ==================== TAB 4: CONNECTIONS & LOGS ==================== */}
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

          {/* ==================== TAB 5: GENERAL & SECURITY ==================== */}
          {tab === 'general' && (
            <>
              <div className="pane-head">
                <h2>通用与安全</h2>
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
                    <div className="sr-title">配置迁移</div>
                    <div className="sr-sub">导出文件永不含密码</div>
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
                  </div>
                </div>

                <div className="setting-row">
                  <div className="sr-meta">
                    <div className="sr-title">本地数据目录</div>
                    <div className="sr-sub rt-mono" style={{ maxWidth: 320 }}>
                      {dataDir || '本地应用目录'}
                    </div>
                  </div>
                  <div className="sr-controls">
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
            </>
          )}
        </main>
      </div>
    </div>
  );
}
