import React, { useEffect, useRef, useState } from 'react';
import { bridge, sendSystemNotification } from './services/bridge';
import {
  AppConfig,
  createFreshConfig,
  InternetSnapshot,
  IntranetProfile,
  IntranetProviderDescriptor,
  LeakGuardMode,
  NetworkEnv,
  PasswordRetention,
  ProxyMode,
  TunnelState,
} from './types/contracts';

type MainTab = 'overview' | 'nodes' | 'settings';
type SettingsTab = 'intranet' | 'internet' | 'general';

function InfoTip({ id, text, activeTip, onToggle }: {
  id: string;
  text: string;
  activeTip: string | null;
  onToggle: (id: string) => void;
}) {
  return (
    <span className="dt-tip-wrap" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="dt-tip-btn"
        aria-label="说明"
        aria-expanded={activeTip === id}
        onClick={() => onToggle(id)}
      >
        ?
      </button>
      {activeTip === id && (
        <span className="dt-tip-pop" role="tooltip">
          {text}
        </span>
      )}
    </span>
  );
}

export function App() {
  const [mainTab, setMainTab] = useState<MainTab>('overview');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('internet');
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
  const [env, setEnv] = useState<NetworkEnv>({ kind: 'unknown' });
  const [providers, setProviders] = useState<IntranetProviderDescriptor[]>([]);
  const [dataDir, setDataDir] = useState<string>('');
  const [autostart, setAutostart] = useState<boolean>(false);
  const [pinned, setPinned] = useState<boolean>(false);
  const [selectedGroupName, setSelectedGroupName] = useState<string>('');
  const [testingDelay, setTestingDelay] = useState<boolean>(false);
  const [pullingSub, setPullingSub] = useState<boolean>(false);
  const [activeTip, setActiveTip] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [passwordDraft, setPasswordDraft] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [retention, setRetention] = useState<PasswordRetention>('threeMonths');
  const [includeSubOnExport, setIncludeSubOnExport] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);
  const yamlInputRef = useRef<HTMLInputElement>(null);

  const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
  const hotkeyLabel = isMac ? '⌥⌘V' : 'Ctrl+Alt+V';

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((curr) => (curr === msg ? null : curr)), 2400);
  };

  useEffect(() => {
    const closeTips = () => setActiveTip(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (activeTip) {
          setActiveTip(null);
        } else {
          void bridge.hideWindow();
        }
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
      const [cfg, snap, sensed, dir, provs] = await Promise.all([
        bridge.getConfig(),
        bridge.getInternetSnapshot(),
        bridge.probeNetworkEnv(),
        bridge.getDataDir(),
        bridge.listIntranetProviders(),
      ]);
      setConfig(cfg);
      setSnapshot(snap);
      setEnv(sensed);
      setDataDir(dir);
      setProviders(provs);
    })();
  }, []);

  const activeProfile: IntranetProfile | undefined = config.intranetProfiles.find(
    (p) => p.id === config.activeIntranetProfileId,
  );
  const activeDescriptor = providers.find((p) => p.kind === activeProfile?.providerKind);

  const toggleTip = (id: string) => setActiveTip((curr) => (curr === id ? null : id));

  const handleToggleVpn = async () => {
    if (!activeProfile) return;
    if (tunnelState.kind === 'connected') {
      const next = await bridge.disconnectIntranet(activeProfile.id);
      setTunnelState(next);
      showToast(`已断开：${activeProfile.name}`);
      return;
    }
    const next = await bridge.connectIntranet(activeProfile.id);
    setTunnelState(next);
    if (next.kind === 'connected') showToast(`已连接：${activeProfile.name}`);
    else if (next.kind === 'failed') showToast(next.reason);
  };

  const handleModeChange = async (mode: ProxyMode) => {
    await bridge.setProxyMode(mode);
    setSnapshot((s) => ({ ...s, mode }));
    const label = mode === 'rule' ? '规则' : mode === 'global' ? '全局' : '直连';
    showToast(`代理模式：${label}`);
  };

  const handleToggleSysProxy = async () => {
    const next = !snapshot.systemProxyEnabled;
    await bridge.setSystemProxy(next);
    setSnapshot((s) => ({ ...s, systemProxyEnabled: next }));
    showToast(next ? `系统代理已开启 (:${snapshot.mixedPort})` : '系统代理已关闭');
  };

  const handleCreateProfile = async () => {
    const id = `profile-${Date.now()}`;
    const created: IntranetProfile = {
      id,
      name: `内网 ${config.intranetProfiles.length + 1}`,
      providerKind: 'mock',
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
    const nextCfg: AppConfig = {
      ...config,
      activeIntranetProfileId: id,
      intranetProfiles: [...config.intranetProfiles, created],
    };
    await bridge.saveConfig(nextCfg);
    setConfig(nextCfg);
    showToast('已新建内网 Profile');
  };

  const handleExportConfig = async () => {
    const json = await bridge.exportConfigJson(includeSubOnExport);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'dualtunnel-config.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出整机配置（不含密码）');
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const [nextCfg, added] = await bridge.importConfigJson(await file.text(), 'merge');
      setConfig(nextCfg);
      showToast(`导入成功（新增 ${added} 份内网配置）`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导入失败');
    } finally {
      e.target.value = '';
    }
  };

  const handleSave = async () => {
    await bridge.saveConfig(config);
    if (activeProfile && passwordDraft.length > 0) {
      await bridge.saveProfileSecret(activeProfile.id, passwordDraft, retention);
      setPasswordDraft('');
    }
    setShowPassword(false);
    showToast('设置已保存');
    setMainTab('overview');
  };

  const orbClass =
    tunnelState.kind === 'connected'
      ? 'connected'
      : tunnelState.kind === 'connecting' || tunnelState.kind === 'disconnecting'
        ? 'connecting'
        : tunnelState.kind === 'failed'
          ? 'failed'
          : 'disconnected';

  const activeGroup =
    snapshot.groups.find((g) => g.name === selectedGroupName) ?? snapshot.groups[0];
  const currentNodes = activeGroup?.nodes ?? [];
  const selectedNodeName = activeGroup?.selected ?? currentNodes[0]?.name ?? '';
  const selectedNode = currentNodes.find((n) => n.name === selectedNodeName) ?? currentNodes[0];

  const latClass = (ms: number | null) =>
    ms == null ? '' : ms < 160 ? 'fast' : ms < 400 ? 'med' : 'slow';

  return (
    <div className="dt-shell">
      {toast && (
        <div className="dt-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}

      {/* Native-Style Draggable Window Titlebar (macOS Traffic Lights / Windows Controls) */}
      <div className="dt-titlebar" data-tauri-drag-region>
        {isMac ? (
          <>
            <div className="dt-mac-dots">
              <button
                type="button"
                className="dt-mac-dot close"
                title="隐藏到菜单栏"
                onClick={() => void bridge.hideWindow()}
              />
              <button
                type="button"
                className="dt-mac-dot min"
                title="最小化"
                onClick={() => void bridge.minimizeWindow()}
              />
            </div>
            <span className="dt-title-text" data-tauri-drag-region>DualTunnel</span>
            <button
              type="button"
              className={`dt-win-btn ${pinned ? 'pinned' : ''}`}
              title={pinned ? '取消窗口置顶' : '窗口置顶'}
              onClick={async () => {
                const next = !pinned;
                await bridge.setAlwaysOnTop(next);
                setPinned(next);
              }}
            >
              📌
            </button>
          </>
        ) : (
          <>
            <span className="dt-title-text" data-tauri-drag-region>DualTunnel</span>
            <div className="dt-win-btns">
              <button
                type="button"
                className={`dt-win-btn ${pinned ? 'pinned' : ''}`}
                title={pinned ? '取消置顶' : '窗口置顶'}
                onClick={async () => {
                  const next = !pinned;
                  await bridge.setAlwaysOnTop(next);
                  setPinned(next);
                }}
              >
                📌
              </button>
              <button
                type="button"
                className="dt-win-btn"
                title="最小化"
                onClick={() => void bridge.minimizeWindow()}
              >
                ─
              </button>
              <button
                type="button"
                className="dt-win-btn close"
                title="隐藏到系统托盘（Esc）"
                onClick={() => void bridge.hideWindow()}
              >
                ✕
              </button>
            </div>
          </>
        )}
      </div>

      {/* Fixed Header */}
      <div className="dt-row" style={{ flexShrink: 0 }}>
        <button
          className={`dt-pill ${
            env.kind === 'intranet' ? 'intranet' : env.kind === 'external' ? 'external' : 'neutral'
          }`}
          onClick={async () => {
            setEnv(await bridge.probeNetworkEnv());
            showToast('环境感知已刷新');
          }}
        >
          <span className="dt-dot" />
          <span>
            {env.kind === 'intranet' ? '内网直通' : env.kind === 'external' ? '外网环境' : '按需模式'}
          </span>
        </button>

        <div className="dt-seg" role="tablist">
          <button className={mainTab === 'overview' ? 'active' : ''} onClick={() => setMainTab('overview')}>
            总览
          </button>
          <button
            className={mainTab === 'nodes' ? 'active' : ''}
            onClick={async () => {
              setMainTab('nodes');
              setSnapshot(await bridge.getInternetSnapshot());
            }}
          >
            节点
          </button>
          <button className={mainTab === 'settings' ? 'active' : ''} onClick={() => setMainTab('settings')}>
            设置
          </button>
        </div>
      </div>

      {/* Single Scrollable Content Region */}
      <div className="dt-scroll-body">
        {mainTab === 'overview' && (
          <>
            {/* Intranet Card */}
            <div className="dt-card">
              <div className="dt-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                  <div className={`dt-orb ${orbClass}`}>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
                      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                    </svg>
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {activeProfile ? activeProfile.name : '内网隧道'}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {!activeProfile
                        ? '未配置 · 按需启用'
                        : tunnelState.kind === 'connected'
                          ? `已连接 · ${activeProfile.server || '已就绪'}`
                          : tunnelState.kind === 'failed'
                            ? tunnelState.reason
                            : `未连接 · ${activeProfile.server || '未填网关'}`}
                    </div>
                  </div>
                </div>
                {activeProfile ? (
                  <button
                    className={`dt-btn-pill ${tunnelState.kind === 'connected' ? 'disconnect' : 'connect'}`}
                    disabled={!activeProfile.enabled}
                    onClick={() => void handleToggleVpn()}
                  >
                    {tunnelState.kind === 'connected' ? '断开' : '连接'}
                  </button>
                ) : (
                  <button
                    className="dt-btn-sec"
                    onClick={() => {
                      setSettingsTab('intranet');
                      setMainTab('settings');
                    }}
                  >
                    配置
                  </button>
                )}
              </div>
            </div>

            {/* Internet Proxy Card */}
            <div className="dt-card">
              <div className="dt-row">
                <span style={{ fontSize: 13, fontWeight: 600 }}>外网代理</span>
                <div className="dt-seg">
                  {(['rule', 'global', 'direct'] as ProxyMode[]).map((m) => (
                    <button
                      key={m}
                      className={snapshot.mode === m ? 'active' : ''}
                      onClick={() => void handleModeChange(m)}
                    >
                      {m === 'rule' ? '规则' : m === 'global' ? '全局' : '直连'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="dt-tiles">
                <button
                  className={`dt-tile ${snapshot.systemProxyEnabled ? 'sys-on' : ''}`}
                  onClick={() => void handleToggleSysProxy()}
                >
                  <span className="dt-tile-icon">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <circle cx="12" cy="12" r="10" />
                      <line x1="2" y1="12" x2="22" y2="12" />
                    </svg>
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600 }}>系统代理</div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                      {snapshot.systemProxyEnabled ? `:${snapshot.mixedPort}` : '已关闭'}
                    </div>
                  </div>
                </button>
                <button
                  className={`dt-tile ${snapshot.tunEnabled ? 'tun-on' : ''}`}
                  onClick={() => showToast('TUN 虚拟网卡按需提权开启')}
                >
                  <span className="dt-tile-icon">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                    </svg>
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600 }}>TUN 模式</div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                      {snapshot.tunEnabled ? '已开启' : '已关闭'}
                    </div>
                  </div>
                </button>
              </div>

              {selectedNode && (
                <>
                  <div className="dt-hairline" />
                  <button className="dt-node-row" onClick={() => setMainTab('nodes')}>
                    <span style={{ flex: 1, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {selectedNode.name}
                    </span>
                    <span className="dt-badge">{selectedNode.protocolType}</span>
                    <span className={`dt-lat ${latClass(selectedNode.delayMs)}`}>
                      {selectedNode.delayMs != null ? `${selectedNode.delayMs} ms` : '--'}
                    </span>
                  </button>
                </>
              )}
            </div>
          </>
        )}

        {mainTab === 'nodes' && (
          <div className="dt-card">
            <div className="dt-row">
              <select
                className="dt-select"
                style={{ width: 'auto', minWidth: 140, height: 26, fontSize: 11.5 }}
                value={activeGroup?.name ?? ''}
                onChange={(e) => setSelectedGroupName(e.target.value)}
              >
                {snapshot.groups.map((g) => (
                  <option key={g.name} value={g.name}>
                    {g.name}
                  </option>
                ))}
              </select>
              <button
                className="dt-btn-sec"
                disabled={testingDelay || !activeGroup}
                onClick={async () => {
                  if (!activeGroup) return;
                  setTestingDelay(true);
                  try {
                    const next = await bridge.testProxyGroupDelays(activeGroup.name);
                    setSnapshot(next);
                    showToast(`${activeGroup.name} 测速完成`);
                  } finally {
                    setTestingDelay(false);
                  }
                }}
              >
                {testingDelay ? '测速中…' : '测速'}
              </button>
            </div>
            <div className="dt-hairline" />
            {currentNodes.length === 0 ? (
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', padding: '12px 0', textAlign: 'center' }}>
                正在等待代理内核就绪或尚未导入订阅
              </div>
            ) : (
              currentNodes.map((n) => (
                <button
                  key={n.name}
                  className={`dt-node-row ${n.name === selectedNodeName ? 'selected' : ''}`}
                  onClick={async () => {
                    if (!activeGroup) return;
                    try {
                      const next = await bridge.selectProxyNode(activeGroup.name, n.name);
                      setSnapshot(next);
                      showToast(`已切换节点：${n.name}`);
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : '切换节点失败');
                    }
                  }}
                >
                  <span style={{ width: 12 }}>{n.name === selectedNodeName ? '✓' : ''}</span>
                  <span style={{ flex: 1, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {n.name}
                  </span>
                  <span className="dt-badge">{n.protocolType}</span>
                  <span className={`dt-lat ${latClass(n.delayMs)}`}>
                    {n.delayMs != null ? `${n.delayMs} ms` : '--'}
                  </span>
                </button>
              ))
            )}
          </div>
        )}

        {mainTab === 'settings' && (
          <>
            <div className="dt-seg" style={{ width: '100%' }}>
              <button
                style={{ flex: 1 }}
                className={settingsTab === 'internet' ? 'active' : ''}
                onClick={() => setSettingsTab('internet')}
              >
                外网与订阅
              </button>
              <button
                style={{ flex: 1 }}
                className={settingsTab === 'intranet' ? 'active' : ''}
                onClick={() => setSettingsTab('intranet')}
              >
                内网隧道
              </button>
              <button
                style={{ flex: 1 }}
                className={settingsTab === 'general' ? 'active' : ''}
                onClick={() => setSettingsTab('general')}
              >
                通用与备份
              </button>
            </div>

            {settingsTab === 'intranet' && (
              <div className="dt-card">
                <div className="dt-row">
                  <select
                    className="dt-select"
                    value={config.activeIntranetProfileId ?? ''}
                    onChange={(e) =>
                      setConfig({ ...config, activeIntranetProfileId: e.target.value || null })
                    }
                  >
                    {config.intranetProfiles.length === 0 && <option value="">暂无内网 Profile</option>}
                    {config.intranetProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <button className="dt-btn-sec" style={{ flexShrink: 0 }} onClick={() => void handleCreateProfile()}>
                    + 新建
                  </button>
                </div>

                {activeProfile && (
                  <>
                    <div className="dt-field">
                      <label className="dt-label">协议类型</label>
                      <select
                        className="dt-select"
                        value={activeProfile.providerKind}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            intranetProfiles: config.intranetProfiles.map((p) =>
                              p.id === activeProfile.id ? { ...p, providerKind: e.target.value } : p,
                            ),
                          })
                        }
                      >
                        {providers.map((prov) => (
                          <option key={prov.kind} value={prov.kind}>
                            {prov.displayName}{prov.installed ? '' : '（未安装客户端）'}
                          </option>
                        ))}
                      </select>
                      {activeDescriptor && !activeDescriptor.installed && activeDescriptor.installHint && (
                        <div style={{ fontSize: 10.5, color: 'var(--lat-medium)' }}>
                          {activeDescriptor.installHint}
                        </div>
                      )}
                    </div>
                    <div className="dt-field">
                      <label className="dt-label">名称</label>
                      <input
                        className="dt-input"
                        value={activeProfile.name}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            intranetProfiles: config.intranetProfiles.map((p) =>
                              p.id === activeProfile.id ? { ...p, name: e.target.value } : p,
                            ),
                          })
                        }
                      />
                    </div>
                    <div className="dt-field">
                      <label className="dt-label">VPN 网关</label>
                      <input
                        className="dt-input"
                        placeholder="vpn.example.org"
                        value={activeProfile.server}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            intranetProfiles: config.intranetProfiles.map((p) =>
                              p.id === activeProfile.id ? { ...p, server: e.target.value } : p,
                            ),
                          })
                        }
                      />
                    </div>
                    <div className="dt-field">
                      <label className="dt-label">
                        <span>密码</span>
                        <InfoTip
                          id="pw-tip"
                          text="本地 AES-256-GCM 加密存储，无钥匙串弹窗，默认 90 天到期自动清除。"
                          activeTip={activeTip}
                          onToggle={toggleTip}
                        />
                      </label>
                      <div className="dt-pw-box">
                        <input
                          type={showPassword ? 'text' : 'password'}
                          placeholder="留空保持不变"
                          value={passwordDraft}
                          onChange={(e) => setPasswordDraft(e.target.value)}
                        />
                        <button
                          type="button"
                          className="dt-eye-btn"
                          aria-label="显示或隐藏密码"
                          onClick={() => setShowPassword((v) => !v)}
                        >
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                            <circle cx="12" cy="12" r="3" />
                          </svg>
                        </button>
                      </div>
                    </div>
                    <div className="dt-field">
                      <label className="dt-label">保存时长</label>
                      <select
                        className="dt-select"
                        value={retention}
                        onChange={(e) => setRetention(e.target.value as PasswordRetention)}
                      >
                        <option value="threeMonths">保存 3 个月（默认）</option>
                        <option value="oneMonth">保存 1 个月</option>
                        <option value="forever">长期保存</option>
                        <option value="sessionOnly">仅本次有效</option>
                      </select>
                    </div>
                  </>
                )}
              </div>
            )}

            {settingsTab === 'internet' && (
              <>
                <div className="dt-card">
                  <div className="dt-card-title">外网订阅与端口</div>
                  <div className="dt-field">
                    <label className="dt-label">订阅地址（Clash / mihomo YAML）</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="dt-input"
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
                        className="dt-btn-pri"
                        style={{ flexShrink: 0 }}
                        disabled={pullingSub}
                        onClick={async () => {
                          setPullingSub(true);
                          try {
                            const [count, nextSnap] = await bridge.pullSubscriptionUrl(
                              config.internet.subscriptionUrl,
                            );
                            setSnapshot(nextSnap);
                            showToast(`订阅更新成功（共 ${count} 个节点）`);
                          } catch (err) {
                            showToast(err instanceof Error ? err.message : '拉取订阅失败');
                          } finally {
                            setPullingSub(false);
                          }
                        }}
                      >
                        {pullingSub ? '更新中…' : '拉取'}
                      </button>
                    </div>
                  </div>

                  <div className="dt-row">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>混合端口</span>
                      <input
                        className="dt-input"
                        type="number"
                        style={{ width: 80, height: 26 }}
                        value={config.internet.mixedPort}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            internet: {
                              ...config.internet,
                              mixedPort: Number(e.target.value) || 7897,
                            },
                          })
                        }
                      />
                    </div>
                    <button
                      className="dt-btn-sec"
                      onClick={() => yamlInputRef.current?.click()}
                    >
                      导入本地 YAML…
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
                          const [count, nextSnap] = await bridge.importSubscriptionYaml(await f.text());
                          setSnapshot(nextSnap);
                          showToast(`已导入本地订阅（${count} 个节点）`);
                        } catch (err) {
                          showToast(err instanceof Error ? err.message : '导入 YAML 失败');
                        } finally {
                          e.target.value = '';
                        }
                      }}
                    />
                  </div>
                </div>

                <div className="dt-card">
                  <div className="dt-card-title">
                    <span>外网防泄漏熔断（LeakGuard）</span>
                    <InfoTip
                      id="lg-tip"
                      text="代理失效或出口漂移到禁止区域时触发 0ms 阻断（REJECT，永不回落直连）并发送系统通知；网络恢复自动重连。"
                      activeTip={activeTip}
                      onToggle={toggleTip}
                    />
                  </div>
                  <div className="dt-field">
                    <label className="dt-label">熔断策略</label>
                    <select
                      className="dt-select"
                      value={config.internet.leakGuard.mode}
                      onChange={(e) =>
                        setConfig({
                          ...config,
                          internet: {
                            ...config.internet,
                            leakGuard: {
                              ...config.internet.leakGuard,
                              mode: e.target.value as LeakGuardMode,
                            },
                          },
                        })
                      }
                    >
                      <option value="failClosed">Fail-Closed 阻断（推荐）</option>
                      <option value="strictKillSwitch">严格模式（崩溃时断网）</option>
                      <option value="off">关闭</option>
                    </select>
                  </div>
                  <div className="dt-field">
                    <label className="dt-label">允许出口区域</label>
                    <input
                      className="dt-input"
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
                  <div className="dt-field">
                    <label className="dt-label">严控防漏域名</label>
                    <input
                      className="dt-input"
                      placeholder="openai.com, claude.ai"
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
                  <div className="dt-row">
                    <span style={{ fontSize: 12 }}>禁用 IPv6 侧漏</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={config.internet.leakGuard.blockIpv6Leak}
                      className={`dt-toggle ${config.internet.leakGuard.blockIpv6Leak ? 'on' : ''}`}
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

            {settingsTab === 'general' && (
              <>
                <div className="dt-card">
                  <div className="dt-card-title">
                    <span>整机配置导入与导出</span>
                    <InfoTip
                      id="bk-tip"
                      text="覆盖内网 Profile、外网代理与防泄漏规则整体。导出文件永不含密码，换机导入后按需补填即可。"
                      activeTip={activeTip}
                      onToggle={toggleTip}
                    />
                  </div>
                  <div className="dt-row">
                    <span style={{ fontSize: 12 }}>整机备份</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button className="dt-btn-sec" onClick={() => importInputRef.current?.click()}>
                        导入…
                      </button>
                      <button className="dt-btn-sec" onClick={() => void handleExportConfig()}>
                        导出 JSON
                      </button>
                      <input
                        ref={importInputRef}
                        type="file"
                        accept=".json,application/json"
                        style={{ display: 'none' }}
                        onChange={(e) => void handleImportFile(e)}
                      />
                    </div>
                  </div>
                  <div className="dt-row">
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>导出包含订阅链接</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={includeSubOnExport}
                      className={`dt-toggle ${includeSubOnExport ? 'on' : ''}`}
                      onClick={() => setIncludeSubOnExport((v) => !v)}
                    />
                  </div>
                </div>

                <div className="dt-card">
                  <div className="dt-card-title">本机数据与维护</div>
                  <div className="dt-row">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 11.5, fontWeight: 500 }}>配置存储目录</div>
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
                      className="dt-btn-sec"
                      style={{ flexShrink: 0 }}
                      onClick={async () => {
                        await bridge.openDataDir();
                        showToast('已打开配置目录');
                      }}
                    >
                      打开目录
                    </button>
                  </div>
                  <div className="dt-hairline" />
                  <div className="dt-row">
                    <span style={{ fontSize: 12 }}>开机自启动</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autostart}
                      className={`dt-toggle ${autostart ? 'on' : ''}`}
                      onClick={async () => {
                        const next = !autostart;
                        await bridge.setLoginAutostart(next);
                        setAutostart(next);
                        showToast(next ? '已开启开机自启' : '已关闭开机自启');
                      }}
                    />
                  </div>
                  <div className="dt-row">
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>系统代理异常恢复</span>
                    <button
                      className="dt-btn-sec"
                      onClick={async () => {
                        await bridge.resetSystemProxy();
                        setSnapshot((s) => ({ ...s, systemProxyEnabled: false }));
                        sendSystemNotification('DualTunnel', '系统代理已重置');
                        showToast('已重置系统代理');
                      }}
                    >
                      重置
                    </button>
                  </div>
                </div>
              </>
            )}

            <div className="dt-row" style={{ justifyContent: 'flex-end' }}>
              <button className="dt-btn-pri" onClick={() => void handleSave()}>
                保存设置
              </button>
            </div>
          </>
        )}
      </div>

      {/* Fixed Footer (also draggable on blank area) */}
      <div className="dt-footer" data-tauri-drag-region>
        <div style={{ display: 'flex', gap: 2 }}>
          <button
            className={`dt-foot-btn ${mainTab === 'settings' ? 'active' : ''}`}
            onClick={() => setMainTab(mainTab === 'settings' ? 'overview' : 'settings')}
          >
            {mainTab === 'settings' ? '← 总览' : '⚙ 设置'}
          </button>
          <button
            className="dt-foot-btn"
            title="收起到系统托盘（保持后台运行）"
            onClick={() => void bridge.hideWindow()}
          >
            隐藏
          </button>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <span className="dt-kbd">{hotkeyLabel}</span>
          <button
            className="dt-foot-btn"
            title="安全退出并恢复系统代理"
            onClick={() => void bridge.quitApp()}
          >
            退出
          </button>
        </div>
      </div>
    </div>
  );
}
