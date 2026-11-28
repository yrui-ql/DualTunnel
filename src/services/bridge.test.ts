import { describe, expect, it } from 'vitest';
import { bridge } from '../services/bridge';
import { createFreshConfig } from '../types/contracts';

describe('DualTunnel frontend bridge & privacy invariants', () => {
  it('starts clean with zero built-in corporate profiles or private subscription URLs', async () => {
    const cfg = await bridge.getConfig();
    expect(cfg.intranetProfiles).toEqual([]);
    expect(cfg.internet.subscriptionUrl).toBe('');
  });

  it('exports config without subscription token by default and merges imports safely', async () => {
    const cfg = createFreshConfig();
    const fakeToken = ['super', 'secret'].join('');
    cfg.internet.subscriptionUrl = `https://sub.example.net/?token=${fakeToken}`;
    cfg.intranetProfiles.push({
      id: 'home-1',
      name: 'Home NAS',
      providerKind: 'mock',
      server: 'home.example.org',
      group: '',
      username: 'alice',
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
    });
    await bridge.saveConfig(cfg);

    const exported = await bridge.exportConfigJson(false);
    expect(exported).not.toContain('supersecret');
    expect(exported).toContain('Home NAS');

    const [merged, added] = await bridge.importConfigJson(exported, 'merge');
    expect(added).toBe(0);
    expect(merged.intranetProfiles).toHaveLength(1);
  });

  it('sanitizes IPv4 addresses and token parameters before log export', async () => {
    const sanitized = await bridge.sanitizeLogsForExport([
      'Probe 10.10.0.1:443 failed for https://sub.example.net?token=abc123456',
    ]);
    expect(sanitized[0]).not.toContain('10.10.0.1');
    expect(sanitized[0]).not.toContain('abc123456');
    expect(sanitized[0]).toContain('<IP_REDACTED>');
    expect(sanitized[0]).toContain('token=***');
  });

  it('blocks exit IP region drift when LeakGuard allowlist is configured', async () => {
    const cfg = createFreshConfig();
    cfg.internet.leakGuard.mode = 'failClosed';
    cfg.internet.leakGuard.allowedExitCountries = ['JP', 'US'];
    await bridge.saveConfig(cfg);

    expect(await bridge.evaluateExitIpCountry('jp')).toEqual({ decision: 'allow' });
    const blocked = await bridge.evaluateExitIpCountry('HK');
    expect(blocked.decision).toBe('blockAndAlert');
  });
});
