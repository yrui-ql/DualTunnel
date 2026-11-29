use crate::core::contracts::{IntranetProfile, ProxyMode};
use crate::core::leak_guard::LeakGuardConfig;
use crate::core::subscription_store::SubscriptionProfile;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

pub const CONFIG_SCHEMA_VERSION: u32 = 1;

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomRule {
    pub id: String,
    pub rule_type: String,
    pub payload: String,
    pub action: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InternetSettings {
    /// Independent plane toggle: user may run internet proxy without any intranet profile.
    pub enabled: bool,
    pub mixed_port: u16,
    pub proxy_mode: ProxyMode,
    pub subscription_url: String,
    #[serde(default)]
    pub subscriptions: Vec<SubscriptionProfile>,
    pub system_proxy_enabled: bool,
    pub tun_enabled: bool,
    #[serde(default)]
    pub selected_nodes: HashMap<String, String>,
    #[serde(default)]
    pub custom_rules: Vec<CustomRule>,
    #[serde(default = "default_true")]
    pub china_direct_guard: bool,
    #[serde(default)]
    pub leak_guard: LeakGuardConfig,
}

impl Default for InternetSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            mixed_port: 7897,
            proxy_mode: ProxyMode::Rule,
            subscription_url: String::new(),
            subscriptions: Vec::new(),
            system_proxy_enabled: false,
            tun_enabled: false,
            selected_nodes: HashMap::new(),
            custom_rules: Vec::new(),
            china_direct_guard: true,
            leak_guard: LeakGuardConfig::default(),
        }
    }
}

/// Complete user-local configuration. Starts empty on fresh install (zero bundled private data).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub schema_version: u32,
    pub active_intranet_profile_id: Option<String>,
    pub intranet_profiles: Vec<IntranetProfile>,
    pub internet: InternetSettings,
}

impl AppConfig {
    pub fn fresh() -> Self {
        Self {
            schema_version: CONFIG_SCHEMA_VERSION,
            active_intranet_profile_id: None,
            intranet_profiles: Vec::new(),
            internet: InternetSettings::default(),
        }
    }
}

/// Portable export bundle. NEVER contains secrets or ciphertexts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportedConfig {
    pub schema_version: u32,
    pub exported_at: DateTime<Utc>,
    pub intranet_profiles: Vec<IntranetProfile>,
    pub internet: InternetSettings,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportStrategy {
    Merge,
    Replace,
}

pub struct ConfigStore {
    config_path: PathBuf,
}

impl ConfigStore {
    pub fn new(base_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&base_dir).map_err(|e| format!("create config dir failed: {e}"))?;
        Ok(Self {
            config_path: base_dir.join("profiles.json"),
        })
    }

    pub fn load(&self) -> AppConfig {
        let Ok(raw) = fs::read_to_string(&self.config_path) else {
            return AppConfig::fresh();
        };
        serde_json::from_str(raw.trim_start_matches('\u{feff}')).unwrap_or_else(|_| AppConfig::fresh())
    }

    pub fn save(&self, config: &AppConfig) -> Result<(), String> {
        let json = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
        fs::write(&self.config_path, json).map_err(|e| format!("write config failed: {e}"))
    }

    /// Exports configuration to JSON. Pass `include_subscription_url = false` by default
    /// so private subscription tokens are stripped unless explicitly opted in.
    pub fn export_json(config: &AppConfig, include_subscription_url: bool) -> Result<String, String> {
        let mut internet = config.internet.clone();
        if !include_subscription_url {
            internet.subscription_url.clear();
            for sub in &mut internet.subscriptions {
                sub.url.clear();
            }
        }
        let bundle = ExportedConfig {
            schema_version: CONFIG_SCHEMA_VERSION,
            exported_at: Utc::now(),
            intranet_profiles: config.intranet_profiles.clone(),
            internet,
        };
        serde_json::to_string_pretty(&bundle).map_err(|e| e.to_string())
    }

    /// Imports configuration from JSON with schema validation and Merge/Replace strategy.
    pub fn import_json(
        current: &AppConfig,
        raw_json: &str,
        strategy: ImportStrategy,
    ) -> Result<(AppConfig, usize), String> {
        let bundle: ExportedConfig =
            serde_json::from_str(raw_json).map_err(|e| format!("invalid config JSON: {e}"))?;
        if bundle.schema_version != CONFIG_SCHEMA_VERSION {
            return Err(format!(
                "unsupported schemaVersion {}, expected {}",
                bundle.schema_version, CONFIG_SCHEMA_VERSION
            ));
        }

        let mut next = current.clone();
        let added_count;

        match strategy {
            ImportStrategy::Replace => {
                added_count = bundle.intranet_profiles.len();
                next.intranet_profiles = bundle.intranet_profiles;
                next.active_intranet_profile_id =
                    next.intranet_profiles.first().map(|p| p.id.clone());
                next.internet = bundle.internet;
            }
            ImportStrategy::Merge => {
                let mut added = 0;
                for incoming in bundle.intranet_profiles {
                    if !next.intranet_profiles.iter().any(|p| p.id == incoming.id) {
                        next.intranet_profiles.push(incoming);
                        added += 1;
                    }
                }
                if next.active_intranet_profile_id.is_none() {
                    next.active_intranet_profile_id =
                        next.intranet_profiles.first().map(|p| p.id.clone());
                }
                if !bundle.internet.subscription_url.is_empty()
                    && next.internet.subscription_url.is_empty()
                {
                    next.internet.subscription_url = bundle.internet.subscription_url;
                }
                for incoming_sub in bundle.internet.subscriptions {
                    if !next.internet.subscriptions.iter().any(|s| s.id == incoming_sub.id) {
                        next.internet.subscriptions.push(incoming_sub);
                    }
                }
                next.internet.mixed_port = bundle.internet.mixed_port;
                next.internet.proxy_mode = bundle.internet.proxy_mode;
                added_count = added;
            }
        }

        Ok((next, added_count))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::contracts::CoexistenceHints;
    use std::collections::HashMap;
    use tempfile::tempdir;

    fn sample_profile(id: &str, name: &str) -> IntranetProfile {
        IntranetProfile {
            id: id.to_string(),
            name: name.to_string(),
            provider_kind: "mock".to_string(),
            server: "vpn.example.org".to_string(),
            group: String::new(),
            username: "alice".to_string(),
            extra_options: HashMap::new(),
            coexistence: CoexistenceHints::default(),
            trusted_ssids: vec!["Office-5G".to_string()],
            probe_address: "10.0.0.1:443".to_string(),
            auto_connect_when_external: false,
            enabled: true,
        }
    }

    #[test]
    fn fresh_install_contains_zero_private_profiles() {
        let dir = tempdir().unwrap();
        let store = ConfigStore::new(dir.path().to_path_buf()).unwrap();
        let cfg = store.load();
        assert!(cfg.intranet_profiles.is_empty());
        assert!(cfg.internet.subscription_url.is_empty());
    }

    #[test]
    fn export_strips_subscription_by_default_and_merge_import_deduplicates() {
        let mut cfg = AppConfig::fresh();
        cfg.intranet_profiles.push(sample_profile("p1", "Corp"));
        cfg.internet.subscription_url = "https://sub.example.net/?token=secret123".to_string();

        let exported = ConfigStore::export_json(&cfg, false).unwrap();
        assert!(!exported.contains("secret123"));

        let mut target = AppConfig::fresh();
        target.intranet_profiles.push(sample_profile("p1", "Existing"));
        let (merged, added) =
            ConfigStore::import_json(&target, &exported, ImportStrategy::Merge).unwrap();
        assert_eq!(added, 0);
        assert_eq!(merged.intranet_profiles.len(), 1);
        assert_eq!(merged.intranet_profiles[0].name, "Existing");
    }
}
