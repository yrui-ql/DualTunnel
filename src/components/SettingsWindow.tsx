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
      const [cfg, provs, dir] = await Promise.all([
        bridge.getConfig(),
        bridge.listIntranetProviders(),
        bridge.getDataDir(),
      ]);
      setConfig(cfg);
      setProviders(provs);
      setDataDir(dir);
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
    showToast('已新建内网 Profile');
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
    showToast('已删除内网 Profile');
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
            <div className="settings-subtitle">双隧道共存网络助手 · 本地 AES-256-GCM 加密</div>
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
            外网与订阅
          </button>
          <button className={`seg-btn ${tab === 'intranet' ? 'active' : ''}`} onClick={() => setTab('intranet')}>
            内网隧道
          </button>
          <button className={`seg-btn ${tab === 'general' ? 'active' : ''}`} onClick={() => setTab('general')}>
            通用与备份
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="settings-body">
        {tab === 'internet' && (
          <>
            <div className="s-card">
              <div className="s-card-title">
                <span>订阅与内核</span>
                <span style={{ fontWeight: 400, fontSize: 11, color: 'var(--text-tertiary)' }}>
                  原始订阅只读保护
                </span>
              </div>

              <div className="form-row">
                <label className="form-label">订阅地址</label>
                <div className="inline-action">
                  <input
                    className="form-input"
                    placeholder="https://..."
                    value={config.internet.subscriptionUrl}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        internet: { ...config.internet, subscriptionUrl: e.target.value },
                      })
                    }
                  />
                  <button
                    className="btn-secondary"
                    style={{ flexShrink: 0 }}
                    disabled={pullingSub}
                    onClick={async () => {
                      setPullingSub(true);
                      try {
                        const [count] = await bridge.pullSubscriptionUrl(config.internet.subscriptionUrl);
                        showToast(`订阅更新成功（共 ${count} 个节点）`);
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : '拉取订阅失败');
                      } finally {
                        setPullingSub(false);
                      }
                    }}
                  >
                    {pullingSub ? '更新中…' : '更新'}
                  </button>
                </div>
              </div>

              <div className="kv-row">
                <span className="kv-label">本地配置导入（Clash / mihomo YAML）</span>
                <button className="btn-secondary" onClick={() => yamlInputRef.current?.click()}>
                  导入 YAML…
                </button>
                <input
                  ref={yamlInputRef}
                  type="file"
                  accept=".yaml,.yml,text/yaml"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    try {
                      const [count] = await bridge.importSubscriptionYaml(await f.text());
                      showToast(`已导入本地订阅（${count} 个节点）`);
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : '导入失败');
                    } finally {
                      e.target.value = '';
                    }
                  }}
                />
              </div>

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
            </div>

            <div className="s-card">
              <div className="s-card-title">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span>外网防泄漏熔断（LeakGuard）</span>
                  <InfoTip
                    id="lg-tip"
                    text="代理失效或出口漂移到禁止区域时触发 0ms 阻断（REJECT，永不回落直连）并发送系统通知；网络恢复后自动重连。"
                    activeTip={activeTip}
                    onToggle={toggleTip}
                  />
                </span>
              </div>

              <div className="form-row">
                <label className="form-label">熔断策略</label>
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
                  <option value="failClosed">Fail-Closed 阻断（推荐）</option>
                  <option value="strictKillSwitch">严格模式（崩溃时断网）</option>
                  <option value="off">关闭</option>
                </select>
              </div>

              <div className="form-row">
                <label className="form-label">允许出口区域</label>
                <input
                  className="form-input"
                  placeholder="ISO 代码，如 JP, SG, US"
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
                <label className="form-label">严控防漏域名</label>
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
                <span>禁用 IPv6 防直连侧漏</span>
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
                {config.intranetProfiles.length === 0 && <option value="">未配置内网（点击 + 新建）</option>}
                {config.intranetProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button className="icon-sq-btn" title="新增内网 Profile" onClick={() => void handleAddProfile()}>
                +
              </button>
              <button
                className="icon-sq-btn"
                title="删除当前 Profile"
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
                    <span>账号与凭据</span>
                    <span style={{ fontWeight: 400, fontSize: 11, color: 'var(--text-tertiary)' }}>
                      零 Keychain 弹窗
                    </span>
                  </div>

                  <div className="form-row">
                    <label className="form-label">Provider 类型</label>
                    <select
                      className="form-select"
                      value={activeProfile.providerKind}
                      onChange={(e) => updateActiveProfile({ providerKind: e.target.value })}
                    >
                      {providers.map((prov) => (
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
                        ? `已本地加密保存 · 剩余 ${secretStatus.daysLeft} 天`
                        : '已保存'
                      : secretStatus.status === 'expired'
                        ? '密码已过期并自动清除，请重新输入'
                        : '当前未保存密码'}
                  </div>
                </div>

                <div className="s-card">
                  <div className="s-card-title">
                    <span>网关、环境感知与共存</span>
                  </div>

                  <div className="form-row">
                    <label className="form-label">VPN 网关</label>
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
                      placeholder="逗号分隔 SSID"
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
                      <span>内网探活地址</span>
                      <InfoTip
                        id="probe-tip"
                        text="850ms 非阻塞直连 TCP 探测判断当前是否在内网，不调用任何定位或地图 API。"
                        activeTip={activeTip}
                        onToggle={toggleTip}
                      />
                    </label>
                    <input
                      className="form-input"
                      placeholder="IP:Port"
                      value={activeProfile.probeAddress}
                      onChange={(e) => updateActiveProfile({ probeAddress: e.target.value })}
                    />
                  </div>

                  <div className="switch-row">
                    <span>外网环境自动连接该内网</span>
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
                    <span>高级共存路由（CoexistenceHints）</span>
                    <span>{coexOpen ? '▴' : '▾'}</span>
                  </button>

                  {coexOpen && (
                    <>
                      <div className="form-row">
                        <label className="form-label">网关域名</label>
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
                  <span>整机配置导入与导出</span>
                  <InfoTip
                    id="bk-tip"
                    text="覆盖内网 Profile、外网代理与防泄漏规则整体。导出文件永不含密码，换机导入后按需补填即可。"
                    activeTip={activeTip}
                    onToggle={toggleTip}
                  />
                </span>
              </div>

              <div className="kv-row">
                <span className="kv-label">整机配置备份（内网 + 外网 + 防泄漏）</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button className="btn-secondary" onClick={() => importInputRef.current?.click()}>
                    导入…
                  </button>
                  <button
                    className="btn-secondary"
                    onClick={async () => {
                      const json = await bridge.exportConfigJson(includeSubOnExport);
                      const blob = new Blob([json], { type: 'application/json' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = 'dualtunnel-config.json';
                      a.click();
                      URL.revokeObjectURL(url);
                      showToast('已导出整机配置（永不含密码）');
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
