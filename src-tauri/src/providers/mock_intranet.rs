use crate::core::contracts::{
    IntranetProfile, IntranetProvider, IntranetProviderDescriptor, TunnelState,
};
use chrono::Utc;
use std::sync::RwLock;

/// Built-in deterministic IntranetProvider for local development, CI, and UI preview.
/// Never connects to any real corporate VPN server.
/// - Secret == `"wrong-password"` -> simulates `Failed { is_auth_error: true }`
/// - Secret == `"timeout"` -> simulates transient network timeout (`is_auth_error: false`)
/// - Any other non-empty secret -> connects cleanly
pub struct MockIntranetProvider {
    state: RwLock<TunnelState>,
}

impl MockIntranetProvider {
    pub fn new() -> Self {
        Self {
            state: RwLock::new(TunnelState::Disconnected),
        }
    }
}

impl Default for MockIntranetProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl IntranetProvider for MockIntranetProvider {
    fn descriptor(&self) -> IntranetProviderDescriptor {
        IntranetProviderDescriptor {
            kind: "mock".to_string(),
            display_name: "Mock（演示测试桩）".to_string(),
            requires_credentials: true,
            supports_group: true,
            extra_field_hints: vec![],
            installed: true,
            install_hint: String::new(),
        }
    }

    fn query_state(&self) -> TunnelState {
        self.state
            .read()
            .map(|g| g.clone())
            .unwrap_or(TunnelState::Disconnected)
    }

    fn connect(&self, _profile: &IntranetProfile, secret: Option<&str>) -> TunnelState {
        let next = match secret {
            Some("wrong-password") => TunnelState::Failed {
                reason: "认证失败（模拟）· 已熔断自动重试".to_string(),
                is_auth_error: true,
            },
            Some("timeout") => TunnelState::Failed {
                reason: "网关连接超时（模拟）".to_string(),
                is_auth_error: false,
            },
            Some(s) if !s.is_empty() => TunnelState::Connected {
                since_unix: Utc::now().timestamp(),
            },
            _ => TunnelState::Failed {
                reason: "密码为空".to_string(),
                is_auth_error: false,
            },
        };
        if let Ok(mut g) = self.state.write() {
            *g = next.clone();
        }
        next
    }

    fn disconnect(&self) -> TunnelState {
        if let Ok(mut g) = self.state.write() {
            *g = TunnelState::Disconnected;
        }
        TunnelState::Disconnected
    }

    fn shutdown(&self) {
        let _ = self.disconnect();
    }
}
