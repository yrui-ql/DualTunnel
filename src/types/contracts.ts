export type TunnelState =
  | { kind: 'disconnected' }
  | { kind: 'connecting' }
  | { kind: 'connected'; sinceUnix: number }
  | { kind: 'disconnecting' }
  | { kind: 'failed'; reason: string; isAuthError: boolean };

export type NetworkEnv =
  | { kind: 'unknown' }
  | { kind: 'intranet'; profileId: string; reason: string }
  | { kind: 'external' }
  | { kind: 'offline' };

export type ProxyMode = 'rule' | 'global' | 'direct';
export type PasswordRetention = 'threeMonths' | 'oneMonth' | 'forever' | 'sessionOnly';
export type ImportStrategy = 'merge' | 'replace';
export type LeakGuardMode = 'off' | 'failClosed' | 'strictKillSwitch';

export interface RelayExitConfig {
  enabled: boolean;
  entryGroup: string;
  exitProxyName: string;
}

export interface SafeRegionGroupConfig {
  enabled: boolean;
  groupName: string;
  candidateNodes: string[];
  healthCheckIntervalSec: number;
  strictDomains: string[];
}

export interface LeakGuardConfig {
  mode: LeakGuardMode;
  blockIpv6Leak: boolean;
  allowedExitCountries: string[];
  blockedExitCountries: string[];
  safeRegionGroup: SafeRegionGroupConfig;
  relayExit: RelayExitConfig;
  notifyOnBlock: boolean;
}

export type ExitCheckDecision =
  | { decision: 'allow' }
  | { decision: 'blockAndAlert'; reason: string };

export interface CoexistenceHints {
  gatewayDomains: string[];
  gatewayCidrs: string[];
  intranetDomains: string[];
  intranetDns: string[];
  pauseTunOnConnect: boolean;
}

export interface IntranetProfile {
  id: string;
  name: string;
  providerKind: string;
  server: string;
  group: string;
  username: string;
  extraOptions: Record<string, string>;
  coexistence: CoexistenceHints;
  trustedSsids: string[];
  probeAddress: string;
  autoConnectWhenExternal: boolean;
  enabled: boolean;
}

export type SubscriptionKind = 'remote' | 'local';

export interface SubscriptionProfile {
  id: string;
  name: string;
  url: string;
  kind: SubscriptionKind;
  enabled: boolean;
  updateIntervalHours: number;
  lastUpdatedUnix: number | null;
  nodeCount: number;
}

export interface CustomRule {
  id: string;
  ruleType: string;
  payload: string;
  action: string;
  enabled: boolean;
}

export interface ActiveRuleItem {
  ruleType: string;
  payload: string;
  proxy: string;
  isCustom: boolean;
}

export interface InternetSettings {
  enabled: boolean;
  mixedPort: number;
  proxyMode: ProxyMode;
  subscriptionUrl: string;
  subscriptions: SubscriptionProfile[];
  systemProxyEnabled: boolean;
  tunEnabled: boolean;
  selectedNodes?: Record<string, string>;
  customRules?: CustomRule[];
  chinaDirectGuard?: boolean;
  leakGuard: LeakGuardConfig;
}

export interface ActiveConnectionItem {
  id: string;
  host: string;
  network: string;
  rule: string;
  chain: string;
  upload: number;
  download: number;
}

export interface ConnectionsSnapshot {
  downloadTotal: number;
  uploadTotal: number;
  connections: ActiveConnectionItem[];
}

export interface AppConfig {
  schemaVersion: number;
  activeIntranetProfileId: string | null;
  intranetProfiles: IntranetProfile[];
  internet: InternetSettings;
}

export interface ProxyNode {
  name: string;
  protocolType: string;
  delayMs: number | null;
}

export interface ProxyGroup {
  name: string;
  groupType: string;
  selected: string;
  nodes: ProxyNode[];
}

export type ManageTab = 'subs' | 'rules' | 'intranet' | 'conns' | 'general';

export interface InternetSnapshot {
  isRunning: boolean;
  mode: ProxyMode;
  systemProxyEnabled: boolean;
  tunEnabled: boolean;
  tunHelperInstalled: boolean;
  mixedPort: number;
  groups: ProxyGroup[];
  primaryGroupName: string;
  lastError?: string | null;
}

export interface IntranetProviderDescriptor {
  kind: string;
  displayName: string;
  requiresCredentials: boolean;
  supportsGroup: boolean;
  extraFieldHints: Array<{ key: string; label: string; placeholder: string }>;
  installed: boolean;
  installHint: string;
}

export type SecretStatus =
  | { status: 'missing' }
  | { status: 'expired' }
  | {
      status: 'valid';
      retention: PasswordRetention;
      expiresAt: string | null;
      daysLeft: number | null;
    };

export type LogCategory = 'intranet' | 'proxy' | 'sense';

export interface RuntimeLogEntry {
  time: string;
  tag: LogCategory;
  msg: string;
}

export const CONFIG_SCHEMA_VERSION = 1;

export function createFreshConfig(): AppConfig {
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    activeIntranetProfileId: null,
    intranetProfiles: [],
    internet: {
      enabled: true,
      mixedPort: 7897,
      proxyMode: 'rule',
      subscriptionUrl: '',
      subscriptions: [],
      systemProxyEnabled: false,
      tunEnabled: false,
      customRules: [],
      chinaDirectGuard: true,
      leakGuard: {
        mode: 'failClosed',
        blockIpv6Leak: true,
        allowedExitCountries: [],
        blockedExitCountries: [],
        safeRegionGroup: {
          enabled: false,
          groupName: 'Safe-Region',
          candidateNodes: [],
          healthCheckIntervalSec: 30,
          strictDomains: [],
        },
        relayExit: {
          enabled: false,
          entryGroup: '',
          exitProxyName: '',
        },
        notifyOnBlock: true,
      },
    },
  };
}
