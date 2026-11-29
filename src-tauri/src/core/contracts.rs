use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, RwLock};

/// Intranet tunnel lifecycle state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TunnelState {
    Disconnected,
    Connecting,
    Connected { since_unix: i64 },
    Disconnecting,
    /// When `is_auth_error == true`, orchestrator MUST trip the circuit breaker
    /// and refuse background retries to prevent enterprise AD account lockout.
    Failed {
        reason: String,
        is_auth_error: bool,
    },
}

impl TunnelState {
    pub fn is_connected(&self) -> bool {
        matches!(self, TunnelState::Connected { .. })
    }

    pub fn is_busy(&self) -> bool {
        matches!(self, TunnelState::Connecting | TunnelState::Disconnecting)
    }
}

/// Local network topology sense result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum NetworkEnv {
    Unknown,
    Intranet { profile_id: String, reason: String },
    External,
    Offline,
}

/// Coexistence hints merged dynamically into mihomo's `runtime.yaml`.
/// Original `subscription.yaml` is NEVER mutated.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoexistenceHints {
    #[serde(default)]
    pub gateway_domains: Vec<String>,
    #[serde(default)]
    pub gateway_cidrs: Vec<String>,
    #[serde(default)]
    pub intranet_domains: Vec<String>,
    #[serde(default)]
    pub intranet_dns: Vec<String>,
    #[serde(default)]
    pub pause_tun_on_connect: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PasswordRetention {
    ThreeMonths = 90,
    OneMonth = 30,
    Forever = -1,
    SessionOnly = 0,
}

impl Default for PasswordRetention {
    fn default() -> Self {
        Self::ThreeMonths
    }
}

impl PasswordRetention {
    pub fn days(self) -> Option<i64> {
        match self {
            Self::ThreeMonths => Some(90),
            Self::OneMonth => Some(30),
            Self::Forever | Self::SessionOnly => None,
        }
    }
}

/// User-configured intranet profile.
/// Stored ONLY in user-local OS data directory; never bundled in repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntranetProfile {
    pub id: String,
    pub name: String,
    pub provider_kind: String,
    pub server: String,
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub extra_options: HashMap<String, String>,
    #[serde(default)]
    pub coexistence: CoexistenceHints,
    #[serde(default)]
    pub trusted_ssids: Vec<String>,
    #[serde(default)]
    pub probe_address: String,
    /// Opt-in only: defaults to false so personal machines never auto-dial corporate VPN.
    #[serde(default)]
    pub auto_connect_when_external: bool,
    /// Independent plane toggle: user explicitly enables this profile on machines that need it.
    #[serde(default)]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtraFieldHint {
    pub key: String,
    pub label: String,
    pub placeholder: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntranetProviderDescriptor {
    pub kind: String,
    pub display_name: String,
    pub requires_credentials: bool,
    pub supports_group: bool,
    pub extra_field_hints: Vec<ExtraFieldHint>,
    /// True if the required host CLI/client is detected on this machine (lazy check, never bundled).
    #[serde(default = "default_true")]
    pub installed: bool,
    /// Short user-facing hint when the required host client is not installed yet.
    #[serde(default)]
    pub install_hint: String,
}

fn default_true() -> bool {
    true
}

/// Pluggable Intranet Provider contract.
/// Drop custom implementations under `src-tauri/src/extensions/` and register in `extensions::register_all`.
pub trait IntranetProvider: Send + Sync {
    fn descriptor(&self) -> IntranetProviderDescriptor;
    fn query_state(&self) -> TunnelState;
    fn connect(&self, profile: &IntranetProfile, secret: Option<&str>) -> TunnelState;
    fn disconnect(&self) -> TunnelState;
    fn shutdown(&self);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProxyMode {
    Rule,
    Global,
    Direct,
}

impl Default for ProxyMode {
    fn default() -> Self {
        Self::Rule
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyNode {
    pub name: String,
    pub protocol_type: String,
    pub delay_ms: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyGroup {
    pub name: String,
    pub group_type: String,
    pub selected: String,
    pub nodes: Vec<ProxyNode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InternetSnapshot {
    pub is_running: bool,
    pub mode: ProxyMode,
    pub system_proxy_enabled: bool,
    pub tun_enabled: bool,
    pub tun_helper_installed: bool,
    pub mixed_port: u16,
    pub groups: Vec<ProxyGroup>,
    pub primary_group_name: String,
    #[serde(default)]
    pub last_error: Option<String>,
}

impl Default for InternetSnapshot {
    fn default() -> Self {
        Self {
            is_running: false,
            mode: ProxyMode::Rule,
            system_proxy_enabled: false,
            tun_enabled: false,
            tun_helper_installed: false,
            mixed_port: 7897,
            groups: Vec::new(),
            primary_group_name: "Proxy".to_string(),
            last_error: None,
        }
    }
}

/// Pluggable Internet Proxy Provider contract (default: Route A managed `mihomo`).
pub trait InternetProvider: Send + Sync {
    fn kind(&self) -> &'static str;
    fn display_name(&self) -> &'static str;
    fn snapshot(&self) -> InternetSnapshot;
    fn start(&self, subscription_yaml_path: &str, hints: &CoexistenceHints) -> Result<(), String>;
    fn stop(&self);
    fn set_mode(&self, mode: ProxyMode) -> Result<(), String>;
    fn set_system_proxy(&self, enabled: bool) -> Result<(), String>;
    fn set_tun(&self, enabled: bool) -> Result<(), String>;
    fn select_node(&self, group: &str, node: &str) -> Result<(), String>;
    fn apply_coexistence_hints(&self, hints: &CoexistenceHints) -> Result<(), String>;
}

/// Registry holding all registered Intranet and Internet providers.
#[derive(Default)]
pub struct ProviderRegistry {
    intranet: RwLock<HashMap<String, Arc<dyn IntranetProvider>>>,
    internet: RwLock<HashMap<String, Arc<dyn InternetProvider>>>,
}

impl ProviderRegistry {
    pub fn register_intranet(&self, provider: Arc<dyn IntranetProvider>) {
        let kind = provider.descriptor().kind;
        if let Ok(mut map) = self.intranet.write() {
            map.insert(kind, provider);
        }
    }

    pub fn get_intranet(&self, kind: &str) -> Option<Arc<dyn IntranetProvider>> {
        self.intranet.read().ok()?.get(kind).cloned()
    }

    pub fn list_intranet_descriptors(&self) -> Vec<IntranetProviderDescriptor> {
        let mut list: Vec<_> = self
            .intranet
            .read()
            .map(|m| m.values().map(|p| p.descriptor()).collect())
            .unwrap_or_default();
        list.sort_by(|a, b| a.display_name.cmp(&b.display_name));
        list
    }

    pub fn register_internet(&self, provider: Arc<dyn InternetProvider>) {
        let kind = provider.kind().to_string();
        if let Ok(mut map) = self.internet.write() {
            map.insert(kind, provider);
        }
    }

    pub fn get_internet(&self, kind: &str) -> Option<Arc<dyn InternetProvider>> {
        self.internet.read().ok()?.get(kind).cloned()
    }
}
