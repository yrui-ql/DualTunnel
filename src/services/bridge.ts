import {
  ActiveRuleItem,
  AppConfig,
  CONFIG_SCHEMA_VERSION,
  ConnectionsSnapshot,
  createFreshConfig,
  ExitCheckDecision,
  ImportStrategy,
  InternetSnapshot,
  IntranetProviderDescriptor,
  ManageTab,
  NetworkEnv,
  PasswordRetention,
  ProxyMode,
  RuntimeLogEntry,
  SecretStatus,
  TunnelState,
} from '../types/contracts';

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
}

async function callBackend<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

// Local browser fallback state (used only during `pnpm dev` outside Tauri host; zero private data)
let fallbackConfig: AppConfig = createFreshConfig();
let fallbackSnapshot: InternetSnapshot = {
  isRunning: true,
  mode: 'rule',
  systemProxyEnabled: false,
  tunEnabled: false,
  tunHelperInstalled: false,
  mixedPort: 7897,
  primaryGroupName: 'Proxy',
  groups: [
    {
      name: 'Proxy',
      groupType: 'Selector',
      selected: 'Demo-HK-01',
      nodes: [
        { name: 'Demo-HK-01', protocolType: 'TROJAN', delayMs: 65 },
        { name: 'Demo-SG-02', protocolType: 'VLESS', delayMs: 118 },
        { name: 'Demo-US-03', protocolType: 'HY2', delayMs: 210 },
      ],
    },
  ],
};
const fallbackSecrets = new Map<string, { value: string; retention: PasswordRetention }>();
let fallbackAutostart = false;
let fallbackLogs: RuntimeLogEntry[] = [
  { time: '12:00:00', tag: 'proxy', msg: 'DualTunnel 已启动（演示环境）' },
];

function pushFallbackLog(tag: RuntimeLogEntry['tag'], msg: string) {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  fallbackLogs = [...fallbackLogs.slice(-499), { time: `${hh}:${mm}:${ss}`, tag, msg }];
}

export const bridge = {
  async getConfig(): Promise<AppConfig> {
    if (isTauriRuntime()) return callBackend<AppConfig>('get_config');
    return structuredClone(fallbackConfig);
  },

  async saveConfig(config: AppConfig): Promise<void> {
    if (isTauriRuntime()) {
      await callBackend<void>('save_config', { config });
      return;
    }
    fallbackConfig = structuredClone(config);
  },

  async exportConfigJson(includeSubscriptionUrl: boolean): Promise<string> {
    if (isTauriRuntime()) {
      return callBackend<string>('export_config_json', { includeSubscriptionUrl });
    }
    const safeInternet = {
      ...fallbackConfig.internet,
      subscriptionUrl: includeSubscriptionUrl ? fallbackConfig.internet.subscriptionUrl : '',
    };
    return JSON.stringify(
      {
        schemaVersion: CONFIG_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        intranetProfiles: fallbackConfig.intranetProfiles,
        internet: safeInternet,
      },
      null,
      2,
    );
  },

  async exportConfigToFile(includeSubscriptionUrl: boolean): Promise<string> {
    if (isTauriRuntime()) {
      return callBackend<string>('export_config_to_file', { includeSubscriptionUrl });
    }
    const json = await this.exportConfigJson(includeSubscriptionUrl);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'dualtunnel-config.json';
    a.click();
    URL.revokeObjectURL(url);
    pushFallbackLog('proxy', '已导出整机配置文件（不含密码）');
    return 'dualtunnel-config.json';
  },

  async importConfigJson(
    rawJson: string,
    strategy: ImportStrategy,
  ): Promise<[AppConfig, number]> {
    if (isTauriRuntime()) {
      return callBackend<[AppConfig, number]>('import_config_json', { rawJson, strategy });
    }
    const parsed = JSON.parse(rawJson) as Partial<AppConfig>;
    if (parsed.schemaVersion !== CONFIG_SCHEMA_VERSION || !Array.isArray(parsed.intranetProfiles)) {
      throw new Error('无效的配置文件格式或 Schema 版本');
    }
    let added = 0;
    if (strategy === 'replace') {
      fallbackConfig.intranetProfiles = parsed.intranetProfiles;
      fallbackConfig.activeIntranetProfileId = parsed.intranetProfiles[0]?.id ?? null;
      added = parsed.intranetProfiles.length;
    } else {
      for (const p of parsed.intranetProfiles) {
        if (!fallbackConfig.intranetProfiles.some((x) => x.id === p.id)) {
          fallbackConfig.intranetProfiles.push(p);
          added += 1;
        }
      }
      if (!fallbackConfig.activeIntranetProfileId) {
        fallbackConfig.activeIntranetProfileId = fallbackConfig.intranetProfiles[0]?.id ?? null;
      }
    }
    if (parsed.internet) {
      fallbackConfig.internet.mixedPort = parsed.internet.mixedPort ?? fallbackConfig.internet.mixedPort;
      fallbackConfig.internet.proxyMode = parsed.internet.proxyMode ?? fallbackConfig.internet.proxyMode;
    }
    return [structuredClone(fallbackConfig), added];
  },

  async listIntranetProviders(): Promise<IntranetProviderDescriptor[]> {
    if (isTauriRuntime()) return callBackend<IntranetProviderDescriptor[]>('list_intranet_providers');
    return [
      {
        kind: 'cisco-cli',
        displayName: 'Cisco Secure Client',
        requiresCredentials: true,
        supportsGroup: true,
        extraFieldHints: [],
        installed: false,
        installHint: '未检测到本机 Cisco 客户端，请按需从官方或企业门户安装',
      },
      {
        kind: 'wireguard',
        displayName: 'WireGuard',
        requiresCredentials: false,
        supportsGroup: false,
        extraFieldHints: [
          { key: 'configPath', label: 'WireGuard 配置文件', placeholder: '/path/to/tunnel.conf' },
        ],
        installed: false,
        installHint: '未检测到本机 WireGuard，请按需安装',
      },
      {
        kind: 'openconnect',
        displayName: 'OpenConnect',
        requiresCredentials: true,
        supportsGroup: true,
        extraFieldHints: [],
        installed: false,
        installHint: '未检测到本机 OpenConnect，请按需安装',
      },
      {
        kind: 'mock',
        displayName: 'Mock（演示测试桩）',
        requiresCredentials: true,
        supportsGroup: true,
        extraFieldHints: [],
        installed: true,
        installHint: '',
      },
    ];
  },

  async saveProfileSecret(
    profileId: string,
    secret: string,
    retention: PasswordRetention,
  ): Promise<void> {
    if (isTauriRuntime()) {
      await callBackend<void>('save_profile_secret', { profileId, secret, retention });
      return;
    }
    fallbackSecrets.set(profileId, { value: secret, retention });
  },

  async clearProfileSecret(profileId: string): Promise<void> {
    if (isTauriRuntime()) {
      await callBackend<void>('clear_profile_secret', { profileId });
      return;
    }
    fallbackSecrets.delete(profileId);
  },

  async getSecretStatus(profileId: string): Promise<SecretStatus> {
    if (isTauriRuntime()) return callBackend<SecretStatus>('get_secret_status', { profileId });
    const entry = fallbackSecrets.get(profileId);
    if (!entry) return { status: 'missing' };
    return {
      status: 'valid',
      retention: entry.retention,
      expiresAt: null,
      daysLeft: entry.retention === 'threeMonths' ? 90 : entry.retention === 'oneMonth' ? 30 : null,
    };
  },

  async getIntranetState(): Promise<TunnelState> {
    if (isTauriRuntime()) return callBackend<TunnelState>('get_intranet_state');
    return { kind: 'disconnected' };
  },

  async connectIntranet(profileId: string): Promise<TunnelState> {
    if (isTauriRuntime()) return callBackend<TunnelState>('connect_intranet', { profileId });
    const sec = fallbackSecrets.get(profileId)?.value;
    if (sec === 'wrong-password') {
      return { kind: 'failed', reason: '认证失败（模拟）· 已熔断自动重试', isAuthError: true };
    }
    if (!sec) {
      return { kind: 'failed', reason: '尚未配置密码，请在设置中输入', isAuthError: false };
    }
    return { kind: 'connected', sinceUnix: Math.floor(Date.now() / 1000) };
  },

  async disconnectIntranet(profileId: string): Promise<TunnelState> {
    if (isTauriRuntime()) return callBackend<TunnelState>('disconnect_intranet', { profileId });
    return { kind: 'disconnected' };
  },

  async probeNetworkEnv(): Promise<NetworkEnv> {
    if (isTauriRuntime()) return callBackend<NetworkEnv>('probe_network_env');
    if (!fallbackConfig.activeIntranetProfileId) return { kind: 'unknown' };
    return { kind: 'external' };
  },

  async getInternetSnapshot(): Promise<InternetSnapshot> {
    if (isTauriRuntime()) return callBackend<InternetSnapshot>('get_internet_snapshot');
    return structuredClone(fallbackSnapshot);
  },

  async selectProxyNode(group: string, node: string): Promise<InternetSnapshot> {
    if (isTauriRuntime()) {
      return callBackend<InternetSnapshot>('select_proxy_node', { group, node });
    }
    const grp = fallbackSnapshot.groups.find((g) => g.name === group);
    if (grp) grp.selected = node;
    return structuredClone(fallbackSnapshot);
  },

  async testProxyGroupDelays(group: string): Promise<InternetSnapshot> {
    if (isTauriRuntime()) {
      return callBackend<InternetSnapshot>('test_proxy_group_delays', { group });
    }
    return structuredClone(fallbackSnapshot);
  },

  async pullSubscriptionUrl(url: string): Promise<[number, InternetSnapshot]> {
    if (isTauriRuntime()) {
      return callBackend<[number, InternetSnapshot]>('pull_subscription_url', { url });
    }
    fallbackConfig.internet.subscriptionUrl = url;
    return [fallbackSnapshot.groups[0]?.nodes.length ?? 0, structuredClone(fallbackSnapshot)];
  },

  async importSubscriptionYaml(rawYaml: string): Promise<[number, InternetSnapshot]> {
    if (isTauriRuntime()) {
      return callBackend<[number, InternetSnapshot]>('update_subscription_yaml', { rawYaml });
    }
    return [fallbackSnapshot.groups[0]?.nodes.length ?? 0, structuredClone(fallbackSnapshot)];
  },

  async addSubscription(
    name: string,
    url: string,
    updateIntervalHours: number,
  ): Promise<[AppConfig, number]> {
    if (isTauriRuntime()) {
      return callBackend<[AppConfig, number]>('add_subscription', {
        name,
        url,
        updateIntervalHours,
      });
    }
    fallbackConfig.internet.subscriptions.push({
      id: `sub-${Date.now()}`,
      name: name || '新订阅',
      url,
      kind: 'remote',
      enabled: true,
      updateIntervalHours,
      lastUpdatedUnix: Math.floor(Date.now() / 1000),
      nodeCount: 3,
    });
    return [structuredClone(fallbackConfig), 3];
  },

  async importLocalSubscription(name: string, rawYaml: string): Promise<[AppConfig, number]> {
    if (isTauriRuntime()) {
      return callBackend<[AppConfig, number]>('import_local_subscription', { name, rawYaml });
    }
    fallbackConfig.internet.subscriptions.push({
      id: `local-${Date.now()}`,
      name: name || '本地配置',
      url: '',
      kind: 'local',
      enabled: true,
      updateIntervalHours: 0,
      lastUpdatedUnix: Math.floor(Date.now() / 1000),
      nodeCount: 3,
    });
    return [structuredClone(fallbackConfig), 3];
  },

  async refreshSubscription(id: string): Promise<[AppConfig, number]> {
    if (isTauriRuntime()) {
      return callBackend<[AppConfig, number]>('refresh_subscription', { id });
    }
    const sub = fallbackConfig.internet.subscriptions.find((s) => s.id === id);
    if (sub) sub.lastUpdatedUnix = Math.floor(Date.now() / 1000);
    return [structuredClone(fallbackConfig), sub?.nodeCount ?? 3];
  },

  async refreshAllSubscriptions(): Promise<[AppConfig, number]> {
    if (isTauriRuntime()) {
      return callBackend<[AppConfig, number]>('refresh_all_subscriptions');
    }
    return [structuredClone(fallbackConfig), fallbackConfig.internet.subscriptions.length];
  },

  async toggleSubscription(id: string, enabled: boolean): Promise<AppConfig> {
    if (isTauriRuntime()) {
      return callBackend<AppConfig>('toggle_subscription', { id, enabled });
    }
    const sub = fallbackConfig.internet.subscriptions.find((s) => s.id === id);
    if (sub) sub.enabled = enabled;
    return structuredClone(fallbackConfig);
  },

  async updateSubscriptionSchedule(id: string, updateIntervalHours: number): Promise<AppConfig> {
    if (isTauriRuntime()) {
      return callBackend<AppConfig>('update_subscription_schedule', { id, updateIntervalHours });
    }
    const sub = fallbackConfig.internet.subscriptions.find((s) => s.id === id);
    if (sub) sub.updateIntervalHours = updateIntervalHours;
    return structuredClone(fallbackConfig);
  },

  async deleteSubscription(id: string): Promise<AppConfig> {
    if (isTauriRuntime()) {
      return callBackend<AppConfig>('delete_subscription', { id });
    }
    fallbackConfig.internet.subscriptions = fallbackConfig.internet.subscriptions.filter(
      (s) => s.id !== id,
    );
    return structuredClone(fallbackConfig);
  },

  async getConnections(): Promise<ConnectionsSnapshot> {
    if (isTauriRuntime()) {
      return callBackend<ConnectionsSnapshot>('get_connections');
    }
    return {
      downloadTotal: 14_820_000,
      uploadTotal: 2_310_000,
      connections: [
        {
          id: 'demo-1',
          host: 'github.com:443',
          network: 'TCP',
          rule: 'DOMAIN-SUFFIX(github.com)',
          chain: 'Proxy → Demo-HK-01',
          upload: 12_400,
          download: 248_900,
        },
      ],
    };
  },

  async closeAllConnections(): Promise<void> {
    if (isTauriRuntime()) {
      await callBackend<void>('close_all_connections');
    }
  },

  async setProxyMode(mode: ProxyMode): Promise<void> {
    if (isTauriRuntime()) {
      await callBackend<void>('set_proxy_mode', { mode });
      return;
    }
    fallbackSnapshot.mode = mode;
  },

  async setSystemProxy(enabled: boolean): Promise<void> {
    if (isTauriRuntime()) {
      await callBackend<void>('set_system_proxy', { enabled });
      return;
    }
    fallbackSnapshot.systemProxyEnabled = enabled;
    pushFallbackLog('proxy', enabled ? `系统代理已开启 (:${fallbackSnapshot.mixedPort})` : '系统代理已关闭');
  },

  async setTunMode(enabled: boolean): Promise<void> {
    if (isTauriRuntime()) {
      await callBackend<void>('set_tun_mode', { enabled });
      return;
    }
    fallbackSnapshot.tunEnabled = enabled;
    pushFallbackLog('proxy', enabled ? 'TUN 模式已开启' : 'TUN 模式已关闭');
  },

  async resetSystemProxy(): Promise<void> {
    if (isTauriRuntime()) {
      await callBackend<void>('reset_system_proxy');
      return;
    }
    fallbackSnapshot.systemProxyEnabled = false;
    pushFallbackLog('proxy', '已手动重置系统代理');
  },

  async getActiveRules(): Promise<ActiveRuleItem[]> {
    if (isTauriRuntime()) {
      return callBackend<ActiveRuleItem[]>('get_active_rules');
    }
    const custom: ActiveRuleItem[] = (fallbackConfig.internet.customRules ?? [])
      .filter((r) => r.enabled)
      .map((r) => ({
        ruleType: r.ruleType,
        payload: r.payload,
        proxy: r.action === 'PROXY' ? fallbackSnapshot.primaryGroupName || 'Proxy' : r.action,
        isCustom: true,
      }));
    const demoBase: ActiveRuleItem[] = [
      { ruleType: 'GEOIP', payload: 'LAN', proxy: 'DIRECT', isCustom: false },
      { ruleType: 'DOMAIN-SUFFIX', payload: 'douyin.com', proxy: 'DIRECT', isCustom: false },
      { ruleType: 'DOMAIN-SUFFIX', payload: 'weixin.qq.com', proxy: 'DIRECT', isCustom: false },
      { ruleType: 'DOMAIN-SUFFIX', payload: 'github.com', proxy: 'Proxy', isCustom: false },
      { ruleType: 'DOMAIN-SUFFIX', payload: 'google.com', proxy: 'Proxy', isCustom: false },
      { ruleType: 'GEOIP', payload: 'CN', proxy: 'DIRECT', isCustom: false },
      { ruleType: 'MATCH', payload: '', proxy: 'Proxy', isCustom: false },
    ];
    return [...custom, ...demoBase];
  },

  async addCustomRule(ruleType: string, payload: string, action: string): Promise<AppConfig> {
    if (isTauriRuntime()) {
      return callBackend<AppConfig>('add_custom_rule', { ruleType, payload, action });
    }
    const trimmed = payload.trim();
    if (!trimmed) throw new Error('规则匹配内容不能为空');
    const nextRule = {
      id: `rule-${Date.now()}`,
      ruleType: ruleType.trim().toUpperCase(),
      payload: trimmed,
      action: action.trim().toUpperCase(),
      enabled: true,
    };
    fallbackConfig = {
      ...fallbackConfig,
      internet: {
        ...fallbackConfig.internet,
        customRules: [nextRule, ...(fallbackConfig.internet.customRules ?? [])],
      },
    };
    return structuredClone(fallbackConfig);
  },

  async toggleCustomRule(id: string, enabled: boolean): Promise<AppConfig> {
    if (isTauriRuntime()) {
      return callBackend<AppConfig>('toggle_custom_rule', { id, enabled });
    }
    fallbackConfig = {
      ...fallbackConfig,
      internet: {
        ...fallbackConfig.internet,
        customRules: (fallbackConfig.internet.customRules ?? []).map((r) =>
          r.id === id ? { ...r, enabled } : r,
        ),
      },
    };
    return structuredClone(fallbackConfig);
  },

  async deleteCustomRule(id: string): Promise<AppConfig> {
    if (isTauriRuntime()) {
      return callBackend<AppConfig>('delete_custom_rule', { id });
    }
    fallbackConfig = {
      ...fallbackConfig,
      internet: {
        ...fallbackConfig.internet,
        customRules: (fallbackConfig.internet.customRules ?? []).filter((r) => r.id !== id),
      },
    };
    return structuredClone(fallbackConfig);
  },

  async setChinaDirectGuard(enabled: boolean): Promise<AppConfig> {
    if (isTauriRuntime()) {
      return callBackend<AppConfig>('set_china_direct_guard', { enabled });
    }
    fallbackConfig = {
      ...fallbackConfig,
      internet: {
        ...fallbackConfig.internet,
        chinaDirectGuard: enabled,
      },
    };
    return structuredClone(fallbackConfig);
  },

  async getRuntimeLogs(): Promise<RuntimeLogEntry[]> {
    if (isTauriRuntime()) return callBackend<RuntimeLogEntry[]>('get_runtime_logs');
    return [...fallbackLogs];
  },

  async clearRuntimeLogs(): Promise<void> {
    if (isTauriRuntime()) {
      await callBackend<void>('clear_runtime_logs');
      return;
    }
    fallbackLogs = [];
  },

  async sanitizeLogsForExport(lines: string[]): Promise<string[]> {
    if (isTauriRuntime()) return callBackend<string[]>('sanitize_logs_for_export', { lines });
    return lines.map((l) =>
      l
        .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, '<IP_REDACTED>')
        .replace(/(token|password|secret)=[^&\s]+/gi, '$1=***'),
    );
  },

  async evaluateExitIpCountry(countryCode: string): Promise<ExitCheckDecision> {
    if (isTauriRuntime()) {
      return callBackend<ExitCheckDecision>('evaluate_exit_ip_country', { countryCode });
    }
    const lg = fallbackConfig.internet.leakGuard;
    if (lg.mode === 'off') return { decision: 'allow' };
    const cc = countryCode.trim().toUpperCase();
    if (!cc) return { decision: 'blockAndAlert', reason: '无法确认出口国家，防泄漏护盾已触发阻断' };
    if (lg.blockedExitCountries.some((c) => c.trim().toUpperCase() === cc)) {
      return { decision: 'blockAndAlert', reason: `出口 IP 漂移至禁止区域 (${cc})，已触发防泄漏阻断` };
    }
    if (
      lg.allowedExitCountries.length > 0 &&
      !lg.allowedExitCountries.some((c) => c.trim().toUpperCase() === cc)
    ) {
      return { decision: 'blockAndAlert', reason: `出口区域 (${cc}) 不在允许白名单内，已触发防泄漏阻断` };
    }
    return { decision: 'allow' };
  },

  async getDataDir(): Promise<string> {
    if (isTauriRuntime()) return callBackend<string>('get_data_dir');
    const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
    return isMac
      ? '~/Library/Application Support/com.dualtunnel.DualTunnel'
      : '%LOCALAPPDATA%\\dualtunnel\\DualTunnel\\data';
  },

  async openDataDir(): Promise<void> {
    if (isTauriRuntime()) {
      await callBackend<void>('open_data_dir');
    }
  },

  async getLoginAutostart(): Promise<boolean> {
    if (isTauriRuntime()) {
      return callBackend<boolean>('get_login_autostart');
    }
    return fallbackAutostart;
  },

  async setLoginAutostart(enabled: boolean): Promise<void> {
    if (isTauriRuntime()) {
      await callBackend<void>('set_login_autostart', { enabled });
      return;
    }
    fallbackAutostart = enabled;
  },

  async minimizeWindow(): Promise<void> {
    if (!isTauriRuntime()) return;
    await callBackend<void>('minimize_window');
  },

  async hideWindow(): Promise<void> {
    if (!isTauriRuntime()) return;
    await callBackend<void>('hide_window');
  },

  async setAlwaysOnTop(flag: boolean): Promise<void> {
    if (!isTauriRuntime()) return;
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setAlwaysOnTop(flag);
  },

  async quitApp(): Promise<void> {
    if (isTauriRuntime()) {
      await callBackend<void>('quit_app');
    }
  },

  async openManageWindow(tab: ManageTab = 'subs'): Promise<void> {
    if (isTauriRuntime()) {
      await callBackend<void>('open_manage_window', { tab });
      return;
    }
    if (typeof window !== 'undefined') {
      window.open(`/?window=manage&tab=${tab}`, '_blank');
    }
  },

  async openSettingsWindow(): Promise<void> {
    await this.openManageWindow('subs');
  },

  async openLogsWindow(): Promise<void> {
    await this.openManageWindow('conns');
  },

  async subscribeStateChanged(cb: () => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    const { listen } = await import('@tauri-apps/api/event');
    const unlisten = await listen('state-changed', () => cb());
    return unlisten;
  },

  async subscribeManageTab(cb: (tab: ManageTab) => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    const { listen } = await import('@tauri-apps/api/event');
    const unlisten = await listen<string>('manage-tab', (ev) => {
      const t = ev.payload as ManageTab;
      if (['subs', 'rules', 'intranet', 'conns', 'general'].includes(t)) {
        cb(t);
      }
    });
    return unlisten;
  },

  async closeCurrentWindow(): Promise<void> {
    if (!isTauriRuntime()) return;
    await callBackend<void>('close_window');
  },
};

export function sendSystemNotification(title: string, body: string): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    new Notification(title, { body });
  } else if (Notification.permission === 'default') {
    void Notification.requestPermission().then((perm) => {
      if (perm === 'granted') new Notification(title, { body });
    });
  }
}
