use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LeakGuardMode {
    /// Disable leak guard; closing/crashing proxy restores direct internet.
    Off,
    /// Recommended default: 0ms Fail-Closed (REJECT fallback + keep proxy pointer on crash) + OS notification.
    FailClosed,
    /// High-security opt-in: Fail-Closed plus disabling active physical interface if proxy core dies unexpectedly.
    StrictKillSwitch,
}

impl Default for LeakGuardMode {
    fn default() -> Self {
        Self::FailClosed
    }
}

/// Optional two-hop relay ("dialer-proxy") so sensitive sites always see a dedicated clean exit IP.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayExitConfig {
    pub enabled: bool,
    /// Upstream fast transit group/node name (e.g. "Transit-Group").
    pub entry_group: String,
    /// Dedicated clean residential/static exit proxy name in subscription.
    pub exit_proxy_name: String,
}

/// Region-locked auto-failover group that NEVER falls back to DIRECT.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafeRegionGroupConfig {
    pub enabled: bool,
    pub group_name: String,
    /// Candidate node names locked to approved regions.
    pub candidate_nodes: Vec<String>,
    /// Health-check interval in seconds for automatic failover & recovery.
    pub health_check_interval_sec: u32,
    /// Domains strictly pinned to this safe group (e.g. ["openai.com", "claude.ai"]).
    pub strict_domains: Vec<String>,
}

impl Default for SafeRegionGroupConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            group_name: "Safe-Region".to_string(),
            candidate_nodes: Vec::new(),
            health_check_interval_sec: 30,
            strict_domains: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeakGuardConfig {
    pub mode: LeakGuardMode,
    /// Forces `ipv6: false` in runtime.yaml to prevent IPv6 real-IP leakage.
    pub block_ipv6_leak: bool,
    /// ISO-3166-1 alpha-2 country codes allowed for exit IP (empty = skip country check).
    pub allowed_exit_countries: Vec<String>,
    /// ISO-3166-1 alpha-2 country codes explicitly forbidden for exit IP.
    pub blocked_exit_countries: Vec<String>,
    pub safe_region_group: SafeRegionGroupConfig,
    pub relay_exit: RelayExitConfig,
    pub notify_on_block: bool,
}

impl Default for LeakGuardConfig {
    fn default() -> Self {
        Self {
            mode: LeakGuardMode::FailClosed,
            block_ipv6_leak: true,
            allowed_exit_countries: Vec::new(),
            blocked_exit_countries: Vec::new(),
            safe_region_group: SafeRegionGroupConfig::default(),
            relay_exit: RelayExitConfig::default(),
            notify_on_block: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "decision", rename_all = "camelCase")]
pub enum ExitCheckDecision {
    Allow,
    BlockAndAlert { reason: String },
}

/// Evaluates whether the observed proxy exit country complies with user policy.
pub fn evaluate_exit_country(cfg: &LeakGuardConfig, observed_country: &str) -> ExitCheckDecision {
    if cfg.mode == LeakGuardMode::Off {
        return ExitCheckDecision::Allow;
    }

    let cc = observed_country.trim().to_ascii_uppercase();
    if cc.is_empty() {
        return ExitCheckDecision::BlockAndAlert {
            reason: "无法确认出口国家，防泄漏护盾已触发阻断".to_string(),
        };
    }

    if cfg
        .blocked_exit_countries
        .iter()
        .any(|b| b.trim().eq_ignore_ascii_case(&cc))
    {
        return ExitCheckDecision::BlockAndAlert {
            reason: format!("出口 IP 漂移至禁止区域 ({cc})，已触发防泄漏阻断"),
        };
    }

    if !cfg.allowed_exit_countries.is_empty()
        && !cfg
            .allowed_exit_countries
            .iter()
            .any(|a| a.trim().eq_ignore_ascii_case(&cc))
    {
        return ExitCheckDecision::BlockAndAlert {
            reason: format!("出口区域 ({cc}) 不在允许白名单内，已触发防泄漏阻断"),
        };
    }

    ExitCheckDecision::Allow
}

/// Critical invariant: when LeakGuard is active (`FailClosed` / `StrictKillSwitch`),
/// crash recovery MUST NOT silently disable system proxy and expose real IP.
pub fn should_auto_restore_system_proxy(mode: LeakGuardMode) -> bool {
    mode == LeakGuardMode::Off
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fail_closed_blocks_silent_proxy_restore_after_crash() {
        assert!(should_auto_restore_system_proxy(LeakGuardMode::Off));
        assert!(!should_auto_restore_system_proxy(LeakGuardMode::FailClosed));
        assert!(!should_auto_restore_system_proxy(
            LeakGuardMode::StrictKillSwitch
        ));
    }

    #[test]
    fn exit_country_policy_detects_region_drift() {
        let mut cfg = LeakGuardConfig::default();
        cfg.allowed_exit_countries = vec!["JP".into(), "SG".into(), "US".into()];
        cfg.blocked_exit_countries = vec!["CN".into(), "HK".into()];

        assert_eq!(evaluate_exit_country(&cfg, "jp"), ExitCheckDecision::Allow);
        assert!(matches!(
            evaluate_exit_country(&cfg, "HK"),
            ExitCheckDecision::BlockAndAlert { .. }
        ));
        assert!(matches!(
            evaluate_exit_country(&cfg, "DE"),
            ExitCheckDecision::BlockAndAlert { .. }
        ));
    }
}
