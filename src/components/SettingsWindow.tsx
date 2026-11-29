import { useEffect, useRef, useState } from 'react';
import { bridge, sendSystemNotification } from '../services/bridge';
import {
  AppConfig,
  createFreshConfig,
  IntranetProfile,
  IntranetProviderDescriptor,
  LeakGuardMode,
  PasswordRetention,
  SecretStatus,
} from '../types/contracts';
import { WindowTitlebar } from './WindowTitlebar';

type SettingsTab = 'internet' | 'intranet' | 'general';

function InfoTip({
  id,
  text,
  activeTip,
  onToggle,
}: {
  id: string;
  text: string;
  activeTip: string | null;
  onToggle: (id: string) => void;
}) {
  return (
    <span className="info-tip-wrap" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="info-tip-btn"
        aria-label="说明"
        aria-expanded={activeTip === id}
        onClick={() => onToggle(id)}
      >
        ?
      </button>
      {activeTip === id && (
        <span className="info-tip-pop" role="tooltip">
          {text}
        </span>
      )}
    </span>
  );
}

export function SettingsWindow({ isMac }: { isMac: boolean }) {
  const [tab, setTab] = useState<SettingsTab>('internet');
  const [config, setConfig] = useState<AppConfig>(createFreshConfig);
  const [providers, setProviders] = useState<IntranetProviderDescriptor[]>([]);
  const [dataDir, setDataDir] = useState('');
  const [secretStatus, setSecretStatus] = useState<SecretStatus>({ status: 'missing' });
  const [passwordDraft, setPasswordDraft] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [retention, setRetention] = useState<PasswordRetention>('threeMonths');
  const [coexOpen, setCoexOpen] = useState(false);
  const [includeSubOnExport, setIncludeSubOnExport] = useState(false);
  const [autostart, setAutostart] = useState(false);
  const [pullingSub, setPullingSub] = useState(false);
  const [busySubId, setBusySubId] = useState<string | null>(null);
  const [showAddSub, setShowAddSub] = useState(false);
  const [newSubName, setNewSubName] = useState('');
  const [newSubUrl, setNewSubUrl] = useState('');
  const [newSubInterval, setNewSubInterval] = useState(24);
  const [activeTip, setActiveTip] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const importInputRef = useRef<HTMLInputElement>(null);
  const yamlInputRef = useRef<HTMLInputElement>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 2400);
  };

  useEffect(() => {
    const closeTips = () => setActiveTip(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (activeTip) setActiveTip(null);
        else void bridge.closeCurrentWindow();
      }
    };
    window.addEventListener('click', closeTips);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', closeTips);
      window.removeEventListener('keydown', onKey);
    };
  }, [activeTip]);

  useEffect(() => {
    void (async () => {
      const [cfg, provs, dir, autoOn] = await Promise.all([
        bridge.getConfig(),
        bridge.listIntranetProviders(),
        bridge.getDataDir(),
        bridge.getLoginAutostart(),
      ]);
      setConfig(cfg);
      setProviders(provs);
      setDataDir(dir);
      setAutostart(autoOn);
    })();
  }, []);

  const activeProfile: IntranetProfile | undefined = config.intranetProfiles.find(
    (p) => p.id === config.activeIntranetProfileId,
  );
  const activeDescriptor = providers.find((p) => p.kind === activeProfile?.providerKind);

  useEffect(() => {
    if (!activeProfile) {
      setSecretStatus({ status: 'missing' });
      return;
    }
    void bridge.getSecretStatus(activeProfile.id).then(setSecretStatus);
  }, [activeProfile?.id]);

  const updateActiveProfile = (patch: Partial<IntranetProfile>) => {
    if (!activeProfile) return;
    setConfig({
      ...config,
      intranetProfiles: config.intranetProfiles.map((p) =>
        p.id === activeProfile.id ? { ...p, ...patch } : p,
      ),
    });
  };

  const handleAddProfile = async () => {
    const id = `profile-${Date.now()}`;
    const created: IntranetProfile = {
      id,
      name: `内网 ${config.intranetProfiles.length + 1}`,
      providerKind: 'cisco-cli',
      server: '',
      group: '',
      username: '',
      extraOptions: {},
      coexistence: {
        gatewayDomains: [],
        gatewayCidrs: [],
        intranetDomains: [],
        intranetDns: [],
        pauseTunOnConnect: false,
      },
      trustedSsids: [],
      probeAddress: '',
      autoConnectWhenExternal: false,
      enabled: true,
    };
    const next: AppConfig = {
      ...config,
      activeIntranetProfileId: id,
      intranetProfiles: [...config.intranetProfiles, created],
    };
    setConfig(next);
    await bridge.saveConfig(next);
    showToast('已新增内网配置');
  };

  const handleDeleteProfile = async () => {
    if (!activeProfile) return;
    const remain = config.intranetProfiles.filter((p) => p.id !== activeProfile.id);
    const next: AppConfig = {
      ...config,
      activeIntranetProfileId: remain[0]?.id ?? null,
      intranetProfiles: remain,
    };
    setConfig(next);
    await bridge.saveConfig(next);
    showToast('已删除内网配置');
  };

  const handleSave = async () => {
    await bridge.saveConfig(config);
    if (activeProfile && passwordDraft.length > 0) {
      await bridge.saveProfileSecret(activeProfile.id, passwordDraft, retention);
      setPasswordDraft('');
      setSecretStatus(await bridge.getSecretStatus(activeProfile.id));
    }
    setShowPassword(false);
    showToast('设置已保存');
  };

  const handleClearSecret = async () => {
    if (!activeProfile) return;
    await bridge.clearProfileSecret(activeProfile.id);
    setPasswordDraft('');
    setShowPassword(false);
    setSecretStatus({ status: 'missing' });
    showToast('已清除本地加密密码');
  };

  const toggleTip = (id: string) => setActiveTip((c) => (c === id ? null : id));

  return (
    <div className="settings-shell">
      {toast && (
        <div className="toast-hud" role="status" aria-live="polite">
          {toast}
        </div>
      )}

      <WindowTitlebar
        title="DualTunnel 设置"
        isMac={isMac}
        onMinimize={() => void bridge.minimizeWindow()}
        onClose={() => void bridge.closeCurrentWindow()}
        closeTooltip="关闭设置窗口"
      />

      {/* Brand Header matching prototype.html */}
      <div className="settings-header">
        <div className="settings-brand">
          <div className="state-orb sm connected">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            </svg>
          </div>
          <div>
            <div className="settings-title">DualTunnel</div>
            <div className="settings-subtitle">内网与外网分流助手</div>
          </div>
        </div>
        <div className="status-badge connected">
          <span className="env-dot" />
          <span>就绪</span>
        </div>
      </div>

      {/* 3 Orthogonal Tabs */}
      <div className="settings-tabs">
        <div className="segmented" role="tablist">
          <button className={`seg-btn ${tab === 'internet' ? 'active' : ''}`} onClick={() => setTab('internet')}>
            外网
          </button>
          <button className={`seg-btn ${tab === 'intranet' ? 'active' : ''}`} onClick={() => setTab('intranet')}>
            内网
          </button>
          <button className={`seg-btn ${tab === 'general' ? 'active' : ''}`} onClick={() => setTab('general')}>
            通用
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="settings-body">
        {tab === 'internet' && (
          <>
            <div className="s-card">
              <div className="s-card-title">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span>订阅管理</span>
                  <InfoTip
                    id="sub-tip"
                    text="支持同时启用多个订阅（自动合并节点并去重），可按订阅分别设置定时自动更新周期。"
                    activeTip={activeTip}
                    onToggle={toggleTip}
                  />
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    onClick={() => setShowAddSub((v) => !v)}
                  >
                    {showAddSub ? '收起' : '+ 添加'}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    onClick={() => yamlInputRef.current?.click()}
                  >
                    导入 YAML
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    disabled={pullingSub || config.internet.subscriptions.length === 0}
                    onClick={async () => {
                      setPullingSub(true);
                      try {
                        const [nextCfg, updated] = await bridge.refreshAllSubscriptions();
                        setConfig(nextCfg);
                        showToast(`已更新 ${updated} 个订阅`);
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : String(err));
                      } finally {
                        setPullingSub(false);
                      }
                    }}
                  >
                    {pullingSub ? '更新中…' : '全部更新'}
                  </button>
                </div>
              </div>

              <input
                ref={yamlInputRef}
                type="file"
                accept=".yaml,.yml,text/yaml"
                style={{ display: 'none' }}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  try {
                    const baseName = f.name.replace(/\.(ya?ml)$/i, '');
                    const [nextCfg, total] = await bridge.importLocalSubscription(
                      baseName,
                      await f.text(),
                    );
                    setConfig(nextCfg);
                    showToast(`已导入「${baseName}」（当前共 ${total} 个节点）`);
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : String(err));
                  } finally {
                    e.target.value = '';
                  }
                }}
              />

              {(showAddSub || config.internet.subscriptions.length === 0) && (
                <div className="sub-add-box">
                  <div className="form-row">
                    <label className="form-label">订阅名称</label>
                    <input
                      className="form-input"
                      placeholder="例如：主订阅 / 备用线路"
                      value={newSubName}
                      onChange={(e) => setNewSubName(e.target.value)}
                    />
                  </div>
                  <div className="form-row">
                    <label className="form-label">订阅地址</label>
                    <input
                      className="form-input"
                      placeholder="https://..."
                      value={newSubUrl}
                      onChange={(e) => setNewSubUrl(e.target.value)}
                    />
                  </div>
                  <div className="form-row">
                    <label className="form-label">自动更新</label>
                    <div className="inline-action">
                      <select
                        className="form-select"
                        style={{ flex: 1 }}
                        value={newSubInterval}
                        onChange={(e) => setNewSubInterval(Number(e.target.value))}
                      >
                        <option value={24}>每 24 小时</option>
                        <option value={12}>每 12 小时</option>
                        <option value={72}>每 3 天</option>
                        <option value={0}>仅手动更新</option>
                      </select>
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={pullingSub || !newSubUrl.trim()}
                        onClick={async () => {
                          setPullingSub(true);
                          try {
                            const [nextCfg, total] = await bridge.addSubscription(
                              newSubName.trim(),
                              newSubUrl.trim(),
                              newSubInterval,
                            );
                            setConfig(nextCfg);
                            setNewSubName('');
                            setNewSubUrl('');
                            setShowAddSub(false);
                            showToast(`订阅添加成功（当前共 ${total} 个节点）`);
                          } catch (err) {
                            showToast(err instanceof Error ? err.message : String(err));
                          } finally {
                            setPullingSub(false);
                          }
                        }}
                      >
                        {pullingSub ? '拉取中…' : '拉取并添加'}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {config.internet.subscriptions.length > 0 && (
                <div className="sub-list">
                  {config.internet.subscriptions.map((sub) => {
                    const updatedStr = sub.lastUpdatedUnix
                      ? new Date(sub.lastUpdatedUnix * 1000).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : '未更新';
                    return (
                      <div key={sub.id} className={`sub-row ${sub.enabled ? '' : 'disabled'}`}>
                        <button
                          type="button"
                          role="switch"
                          aria-label={`启用或停用 ${sub.name}`}
                          aria-checked={sub.enabled}
                          className={`toggle ${sub.enabled ? 'on' : ''}`}
                          onClick={async () => {
                            try {
                              setConfig(await bridge.toggleSubscription(sub.id, !sub.enabled));
                              showToast(`${sub.name} 已${!sub.enabled ? '启用' : '停用'}`);
                            } catch (err) {
                              showToast(err instanceof Error ? err.message : String(err));
                            }
                          }}
                        />
                        <div className="sub-info">
                          <div className="sub-name">{sub.name}</div>
                          <div className="sub-meta">
                            {sub.nodeCount} 节点 · {sub.kind === 'local' ? '本地' : `更新于 ${updatedStr}`}
                          </div>
                        </div>
                        {sub.kind === 'remote' && (
                          <select
                            className="form-select sub-sched"
                            aria-label="自动更新周期"
                            value={sub.updateIntervalHours}
                            onChange={async (e) => {
                              const hrs = Number(e.target.value);
                              setConfig(await bridge.updateSubscriptionSchedule(sub.id, hrs));
                              showToast(hrs > 0 ? `已设为每 ${hrs} 小时自动更新` : '已改为手动更新');
                            }}
                          >
                            <option value={0}>手动</option>
                            <option value={12}>12h</option>
                            <option value={24}>24h</option>
                            <option value={72}>72h</option>
                          </select>
                        )}
                        {sub.kind === 'remote' && (
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            disabled={busySubId === sub.id}
                            onClick={async () => {
                              setBusySubId(sub.id);
                              try {
                                const [nextCfg, total] = await bridge.refreshSubscription(sub.id);
                                setConfig(nextCfg);
                                showToast(`「${sub.name}」已更新（共 ${total} 节点）`);
                              } catch (err) {
                                showToast(err instanceof Error ? err.message : String(err));
                              } finally {
                                setBusySubId(null);
                              }
                            }}
                          >
                            {busySubId === sub.id ? '…' : '更新'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="sub-del-btn"
                          title="删除订阅"
                          aria-label={`删除 ${sub.name}`}
                          onClick={async () => {
                            setConfig(await bridge.deleteSubscription(sub.id));
                            showToast(`已删除「${sub.name}」`);
                          }}
                        >
                          ×
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="hairline" />

              <div className="form-row">
                <label className="form-label">混合端口</label>
                <div className="inline-action">
                  <input
                    className="form-input"
                    type="number"
                    style={{ width: 96 }}
                    value={config.internet.mixedPort}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        internet: { ...config.internet, mixedPort: Number(e.target.value) || 7897 },
                      })
                    }
                  />
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>HTTP + SOCKS5 共用</span>
                </div>
              </div>

              <div className="switch-row">
                <span>TUN 虚拟网卡（需管理员权限）</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={config.internet.tunEnabled}
                  className={`toggle lg ${config.internet.tunEnabled ? 'on' : ''}`}
                  onClick={async () => {
                    const next = !config.internet.tunEnabled;
                    try {
                      await bridge.setTunMode(next);
                      setConfig({
                        ...config,
                        internet: { ...config.internet, tunEnabled: next },
                      });
                      showToast(next ? 'TUN 模式已开启' : 'TUN 模式已关闭');
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : String(err));
                    }
                  }}
                />
              </div>
            </div>

            <div className="s-card">
              <div className="s-card-title">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span>防泄漏保护</span>
                  <InfoTip
                    id="lg-tip"
                    text="外网代理断开或出口地区异常时自动阻断流量，防止回落直连暴露真实 IP；网络恢复后自动重连。"
                    activeTip={activeTip}
                    onToggle={toggleTip}
                  />
                </span>
              </div>

              <div className="form-row">
                <label className="form-label">保护策略</label>
                <select
                  className="form-select"
                  value={config.internet.leakGuard.mode}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      internet: {
                        ...config.internet,
                        leakGuard: { ...config.internet.leakGuard, mode: e.target.value as LeakGuardMode },
                      },
                    })
                  }
                >
                  <option value="failClosed">异常时自动阻断（推荐）</option>
                  <option value="strictKillSwitch">严格断网保护</option>
                  <option value="off">关闭</option>
                </select>
              </div>

              <div className="form-row">
                <label className="form-label">允许出口地区</label>
                <input
                  className="form-input"
                  placeholder="国家/地区代码，如 JP, SG, US"
                  value={config.internet.leakGuard.allowedExitCountries.join(', ')}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      internet: {
                        ...config.internet,
                        leakGuard: {
                          ...config.internet.leakGuard,
                          allowedExitCountries: e.target.value
                            .split(',')
                            .map((s) => s.trim().toUpperCase())
                            .filter(Boolean),
                        },
                      },
                    })
                  }
                />
              </div>

              <div className="form-row">
                <label className="form-label">重点保护域名</label>
                <input
                  className="form-input"
                  placeholder="逗号分隔，如 openai.com, claude.ai"
                  value={config.internet.leakGuard.safeRegionGroup.strictDomains.join(', ')}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      internet: {
                        ...config.internet,
                        leakGuard: {
                          ...config.internet.leakGuard,
                          safeRegionGroup: {
                            ...config.internet.leakGuard.safeRegionGroup,
                            enabled: e.target.value.trim().length > 0,
                            strictDomains: e.target.value
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean),
                          },
                        },
                      },
                    })
                  }
                />
              </div>

              <div className="switch-row">
                <span>禁用 IPv6（防绕过代理）</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={config.internet.leakGuard.blockIpv6Leak}
                  className={`toggle lg ${config.internet.leakGuard.blockIpv6Leak ? 'on' : ''}`}
                  onClick={() =>
                    setConfig({
                      ...config,
                      internet: {
                        ...config.internet,
                        leakGuard: {
                          ...config.internet.leakGuard,
                          blockIpv6Leak: !config.internet.leakGuard.blockIpv6Leak,
                        },
                      },
                    })
                  }
                />
              </div>
            </div>
          </>
        )}

        {tab === 'intranet' && (
          <>
            <div className="inline-action">
              <select
                className="form-select"
                style={{ flex: 1 }}
                value={config.activeIntranetProfileId ?? ''}
                onChange={(e) =>
                  setConfig({ ...config, activeIntranetProfileId: e.target.value || null })
                }
              >
                {config.intranetProfiles.length === 0 && <option value="">未配置内网（点击 + 新增）</option>}
                {config.intranetProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button className="icon-sq-btn" title="新增内网配置" onClick={() => void handleAddProfile()}>
                +
              </button>
              <button
                className="icon-sq-btn"
                title="删除当前配置"
                disabled={!activeProfile}
                onClick={() => void handleDeleteProfile()}
              >
                −
              </button>
            </div>

            {activeProfile && (
              <>
                <div className="s-card">
                  <div className="s-card-title">
                    <span>账号与密码</span>
                  </div>

                  <div className="form-row">
                    <label className="form-label">连接方式</label>
                    <select
                      className="form-select"
                      value={activeProfile.providerKind}
                      onChange={(e) => updateActiveProfile({ providerKind: e.target.value })}
                    >
                      {providers
                        .filter((prov) => prov.kind !== 'mock' || activeProfile.providerKind === 'mock')
                        .map((prov) => (
                          <option key={prov.kind} value={prov.kind}>
                            {prov.displayName}
                            {prov.installed ? '' : '（未安装客户端）'}
                          </option>
                        ))}
                    </select>
                  </div>

                  {activeDescriptor && !activeDescriptor.installed && activeDescriptor.installHint && (
                    <div style={{ fontSize: 11, color: 'var(--lat-medium)' }}>
                      {activeDescriptor.installHint}
                    </div>
                  )}

                  <div className="form-row">
                    <label className="form-label">配置名称</label>
                    <input
                      className="form-input"
                      value={activeProfile.name}
                      onChange={(e) => updateActiveProfile({ name: e.target.value })}
                    />
                  </div>

                  <div className="form-row">
                    <label className="form-label">账号</label>
                    <input
                      className="form-input"
                      placeholder="用户名"
                      value={activeProfile.username}
                      onChange={(e) => updateActiveProfile({ username: e.target.value })}
                    />
                  </div>

                  <div className="form-row">
                    <label className="form-label">密码</label>
                    <div className="password-wrap">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        placeholder="留空保持已存密码"
                        value={passwordDraft}
                        onChange={(e) => setPasswordDraft(e.target.value)}
                      />
                      <button
                        type="button"
                        className="eye-btn"
                        aria-label="显示或隐藏密码"
                        onClick={() => setShowPassword((v) => !v)}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                          <circle cx="12" cy="12" r="3" />
                        </svg>
                      </button>
                    </div>
                  </div>

                  <div className="form-row">
                    <label className="form-label">保存时长</label>
                    <select
                      className="form-select"
                      value={retention}
                      onChange={(e) => setRetention(e.target.value as PasswordRetention)}
                    >
                      <option value="threeMonths">保存 3 个月（默认）</option>
                      <option value="oneMonth">保存 1 个月</option>
                      <option value="forever">长期保存</option>
                      <option value="sessionOnly">仅本次有效（不保存）</option>
                    </select>
                  </div>

                  <div style={{ fontSize: 11, color: 'var(--text-secondary)', paddingLeft: 122 }}>
                    {secretStatus.status === 'valid'
                      ? secretStatus.daysLeft != null
                        ? `已加密保存 · 剩余 ${secretStatus.daysLeft} 天`
                        : '已加密保存'
                      : secretStatus.status === 'expired'
                        ? '密码已过期并自动清除，请重新输入'
                        : '当前未保存密码'}
                  </div>
                </div>

                <div className="s-card">
                  <div className="s-card-title">
                    <span>连接与分流</span>
                  </div>

                  <div className="form-row">
                    <label className="form-label">服务器地址</label>
                    <input
                      className="form-input"
                      placeholder="vpn.example.org"
                      value={activeProfile.server}
                      onChange={(e) => updateActiveProfile({ server: e.target.value })}
                    />
                  </div>

                  <div className="form-row">
                    <label className="form-label">分组（可选）</label>
                    <input
                      className="form-input"
                      placeholder="留空使用默认分组"
                      value={activeProfile.group}
                      onChange={(e) => updateActiveProfile({ group: e.target.value })}
                    />
                  </div>

                  <div className="form-row">
                    <label className="form-label">内网 Wi-Fi</label>
                    <input
                      className="form-input"
                      placeholder="逗号分隔 Wi-Fi 名称"
                      value={activeProfile.trustedSsids.join(', ')}
                      onChange={(e) =>
                        updateActiveProfile({
                          trustedSsids: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                    />
                  </div>

                  <div className="form-row">
                    <label className="form-label">
                      <span>内网检测地址</span>
                      <InfoTip
                        id="probe-tip"
                        text="通过 850ms 快速直连探测判断当前是否已在内网，不调用定位权限。"
                        activeTip={activeTip}
                        onToggle={toggleTip}
                      />
                    </label>
                    <input
                      className="form-input"
                      placeholder="IP:端口"
                      value={activeProfile.probeAddress}
                      onChange={(e) => updateActiveProfile({ probeAddress: e.target.value })}
                    />
                  </div>

                  <div className="switch-row">
                    <span>在外网时自动连接</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={activeProfile.autoConnectWhenExternal}
                      className={`toggle lg ${activeProfile.autoConnectWhenExternal ? 'on' : ''}`}
                      onClick={() =>
                        updateActiveProfile({
                          autoConnectWhenExternal: !activeProfile.autoConnectWhenExternal,
                        })
                      }
                    />
                  </div>

                  <div className="hairline" />

                  <button
                    type="button"
                    className="disclosure-btn"
                    onClick={() => setCoexOpen((v) => !v)}
                  >
                    <span>高级分流规则</span>
                    <span>{coexOpen ? '▴' : '▾'}</span>
                  </button>

                  {coexOpen && (
                    <>
                      <div className="form-row">
                        <label className="form-label">服务器域名</label>
                        <input
                          className="form-input"
                          value={activeProfile.coexistence.gatewayDomains.join(', ')}
                          onChange={(e) =>
                            updateActiveProfile({
                              coexistence: {
                                ...activeProfile.coexistence,
                                gatewayDomains: e.target.value.split(',').map((s) => s.trim()).filter(Boolean),
                              },
                            })
                          }
                        />
                      </div>
                      <div className="form-row">
                        <label className="form-label">内网域名</label>
                        <input
                          className="form-input"
                          value={activeProfile.coexistence.intranetDomains.join(', ')}
                          onChange={(e) =>
                            updateActiveProfile({
                              coexistence: {
                                ...activeProfile.coexistence,
                                intranetDomains: e.target.value.split(',').map((s) => s.trim()).filter(Boolean),
                              },
                            })
                          }
                        />
                      </div>
                      <div className="form-row">
                        <label className="form-label">内网 DNS</label>
                        <input
                          className="form-input"
                          value={activeProfile.coexistence.intranetDns.join(', ')}
                          onChange={(e) =>
                            updateActiveProfile({
                              coexistence: {
                                ...activeProfile.coexistence,
                                intranetDns: e.target.value.split(',').map((s) => s.trim()).filter(Boolean),
                              },
                            })
                          }
                        />
                      </div>
                    </>
                  )}
                </div>
              </>
            )}
          </>
        )}

        {tab === 'general' && (
          <>
            <div className="s-card">
              <div className="s-card-title">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span>配置导入与导出</span>
                  <InfoTip
                    id="bk-tip"
                    text="包含内网、外网与防泄漏设置。导出文件不含密码，换机导入后补填即可。"
                    activeTip={activeTip}
                    onToggle={toggleTip}
                  />
                </span>
              </div>

              <div className="kv-row">
                <span className="kv-label">导出或导入全部配置（不含密码）</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button className="btn-secondary" onClick={() => importInputRef.current?.click()}>
                    导入…
                  </button>
                  <button
                    className="btn-secondary"
                    onClick={async () => {
                      try {
                        const outPath = await bridge.exportConfigToFile(includeSubOnExport);
                        showToast(`已导出至：${outPath}`);
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : String(err));
                      }
                    }}
                  >
                    导出 JSON
                  </button>
                  <input
                    ref={importInputRef}
                    type="file"
                    accept=".json,application/json"
                    style={{ display: 'none' }}
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      try {
                        const [next, added] = await bridge.importConfigJson(await f.text(), 'merge');
                        setConfig(next);
                        showToast(`导入成功（新增 ${added} 份内网配置）`);
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : '导入失败');
                      } finally {
                        e.target.value = '';
                      }
                    }}
                  />
                </div>
              </div>

              <div className="switch-row">
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>导出时包含订阅链接</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={includeSubOnExport}
                  className={`toggle lg ${includeSubOnExport ? 'on' : ''}`}
                  onClick={() => setIncludeSubOnExport((v) => !v)}
                />
              </div>
            </div>

            <div className="s-card">
              <div className="s-card-title">
                <span>本机数据与维护</span>
              </div>

              <div className="kv-row">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 12, fontWeight: 500 }}>配置存储目录</div>
                  <div
                    style={{
                      fontSize: 10.5,
                      fontFamily: 'var(--font-mono)',
                      color: 'var(--text-secondary)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                    title={dataDir}
                  >
                    {dataDir || '加载中…'}
                  </div>
                </div>
                <button
                  className="btn-secondary"
                  style={{ flexShrink: 0 }}
                  onClick={async () => {
                    await bridge.openDataDir();
                    showToast('已打开本机配置目录');
                  }}
                >
                  打开目录
                </button>
              </div>

              <div className="hairline" />

              <div className="switch-row">
                <span>开机自启动</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autostart}
                  className={`toggle lg ${autostart ? 'on' : ''}`}
                  onClick={async () => {
                    const next = !autostart;
                    await bridge.setLoginAutostart(next);
                    setAutostart(next);
                    showToast(next ? '已开启开机自启' : '已关闭开机自启');
                  }}
                />
              </div>

              <div className="kv-row">
                <span className="kv-label">系统代理异常恢复</span>
                <button
                  className="btn-secondary"
                  onClick={async () => {
                    await bridge.resetSystemProxy();
                    sendSystemNotification('DualTunnel', '系统代理已重置');
                    showToast('已重置系统代理');
                  }}
                >
                  重置系统代理
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Settings Footer matching prototype.html */}
      <div className="settings-footer">
        <button
          className="btn-secondary btn-danger-ghost"
          disabled={!activeProfile || secretStatus.status === 'missing'}
          onClick={() => void handleClearSecret()}
        >
          清除密码
        </button>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn-secondary" onClick={() => void bridge.closeCurrentWindow()}>
            取消
          </button>
          <button className="btn-primary" onClick={() => void handleSave()}>
            保存设置
          </button>
        </div>
      </div>
    </div>
  );
}
