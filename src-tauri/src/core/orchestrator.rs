use crate::core::contracts::{
    IntranetProfile, NetworkEnv, ProviderRegistry, TunnelState,
};
use crate::core::secret_store::{SecretStatus, SecretStore};
use chrono::Utc;
use std::sync::{Arc, RwLock};

#[derive(Debug, Default)]
struct OrchestratorInner {
    env: Option<NetworkEnv>,
    tunnel_state: Option<TunnelState>,
    auth_failed_locked: bool,
}

/// Coordinates independent Intranet & Internet planes with auth-failure circuit breaker.
/// Intranet plane NEVER auto-dials unless the active profile explicitly sets
/// `enabled == true && auto_connect_when_external == true`.
pub struct CoexistenceOrchestrator {
    registry: Arc<ProviderRegistry>,
    secrets: Arc<SecretStore>,
    inner: RwLock<OrchestratorInner>,
}

impl CoexistenceOrchestrator {
    pub fn new(registry: Arc<ProviderRegistry>, secrets: Arc<SecretStore>) -> Self {
        Self {
            registry,
            secrets,
            inner: RwLock::new(OrchestratorInner {
                env: Some(NetworkEnv::Unknown),
                tunnel_state: Some(TunnelState::Disconnected),
                auth_failed_locked: false,
            }),
        }
    }

    pub fn is_auth_locked(&self) -> bool {
        self.inner
            .read()
            .map(|g| g.auth_failed_locked)
            .unwrap_or(false)
    }

    pub fn unlock_auth_circuit_breaker(&self) {
        if let Ok(mut g) = self.inner.write() {
            g.auth_failed_locked = false;
        }
    }

    pub fn current_state(&self) -> TunnelState {
        self.inner
            .read()
            .ok()
            .and_then(|g| g.tunnel_state.clone())
            .unwrap_or(TunnelState::Disconnected)
    }

    /// Reacts to a network environment change.
    /// - Disabled profile or `Intranet` env -> does NOT dial VPN.
    /// - `External` env -> only auto-dials if `profile.enabled && profile.auto_connect_when_external`
    ///   and circuit breaker is NOT tripped and credentials are valid.
    pub fn handle_network_env(
        &self,
        env: NetworkEnv,
        active_profile: Option<&IntranetProfile>,
    ) -> TunnelState {
        if let Ok(mut g) = self.inner.write() {
            g.env = Some(env.clone());
        }

        let Some(profile) = active_profile else {
            return self.current_state();
        };

        if !profile.enabled || !profile.auto_connect_when_external {
            return self.current_state();
        }

        if env != NetworkEnv::External || self.is_auth_locked() {
            return self.current_state();
        }

        if self.current_state().is_connected() || self.current_state().is_busy() {
            return self.current_state();
        }

        self.connect_profile(profile, false)
    }

    /// Connects a profile. `is_manual = true` resets the auth circuit breaker.
    pub fn connect_profile(&self, profile: &IntranetProfile, is_manual: bool) -> TunnelState {
        if is_manual {
            self.unlock_auth_circuit_breaker();
        } else if self.is_auth_locked() {
            return self.current_state();
        }

        let Some(provider) = self.registry.get_intranet(&profile.provider_kind) else {
            let st = TunnelState::Failed {
                reason: format!("未注册内网 Provider: {}", profile.provider_kind),
                is_auth_error: false,
            };
            self.set_state(st.clone());
            return st;
        };

        let secret = if provider.descriptor().requires_credentials {
            let (status, val) = self.secrets.load(&profile.id, Utc::now());
            match status {
                SecretStatus::Valid { .. } => val,
                SecretStatus::Expired => {
                    let st = TunnelState::Failed {
                        reason: "本地密码已过期并自动清除，请重新输入".into(),
                        is_auth_error: true,
                    };
                    self.trip_if_auth(&st);
                    self.set_state(st.clone());
                    return st;
                }
                SecretStatus::Missing => {
                    let st = TunnelState::Failed {
                        reason: "尚未配置密码，请在设置中输入".into(),
                        is_auth_error: false,
                    };
                    self.set_state(st.clone());
                    return st;
                }
            }
        } else {
            None
        };

        let result = provider.connect(profile, secret.as_deref());
        self.trip_if_auth(&result);
        self.set_state(result.clone());
        result
    }

    pub fn disconnect_profile(&self, profile: &IntranetProfile) -> TunnelState {
        if let Some(provider) = self.registry.get_intranet(&profile.provider_kind) {
            let st = provider.disconnect();
            self.set_state(st.clone());
            return st;
        }
        TunnelState::Disconnected
    }

    fn trip_if_auth(&self, st: &TunnelState) {
        if let TunnelState::Failed {
            is_auth_error: true,
            ..
        } = st
        {
            if let Ok(mut g) = self.inner.write() {
                g.auth_failed_locked = true;
            }
        }
    }

    fn set_state(&self, st: TunnelState) {
        if let Ok(mut g) = self.inner.write() {
            g.tunnel_state = Some(st);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::contracts::{CoexistenceHints, PasswordRetention};
    use crate::providers::mock_intranet::MockIntranetProvider;
    use std::collections::HashMap;
    use tempfile::tempdir;

    fn test_profile(enabled: bool, auto_connect: bool) -> IntranetProfile {
        IntranetProfile {
            id: "corp".into(),
            name: "Corp".into(),
            provider_kind: "mock".into(),
            server: "vpn.example.org".into(),
            group: String::new(),
            username: "alice".into(),
            extra_options: HashMap::new(),
            coexistence: CoexistenceHints::default(),
            trusted_ssids: vec!["Office-5G".into()],
            probe_address: "10.0.0.1:443".into(),
            auto_connect_when_external: auto_connect,
            enabled,
        }
    }

    #[test]
    fn disabled_or_intranet_never_auto_connects() {
        let dir = tempdir().unwrap();
        let registry = Arc::new(ProviderRegistry::default());
        registry.register_intranet(Arc::new(MockIntranetProvider::new()));
        let secrets = Arc::new(SecretStore::new(dir.path().to_path_buf()).unwrap());
        secrets
            .save("corp", "good-pass", PasswordRetention::ThreeMonths, Utc::now())
            .unwrap();

        let orch = CoexistenceOrchestrator::new(registry, secrets);

        // Personal machine: profile disabled -> never connects on external network
        let disabled = test_profile(false, true);
        assert_eq!(
            orch.handle_network_env(NetworkEnv::External, Some(&disabled)),
            TunnelState::Disconnected
        );

        // Office network: even when enabled -> never dials VPN
        let enabled = test_profile(true, true);
        assert_eq!(
            orch.handle_network_env(
                NetworkEnv::Intranet {
                    profile_id: "corp".into(),
                    reason: "Wi-Fi".into()
                },
                Some(&enabled)
            ),
            TunnelState::Disconnected
        );

        // External network + enabled + auto_connect -> dials VPN
        assert!(orch
            .handle_network_env(NetworkEnv::External, Some(&enabled))
            .is_connected());
    }

    #[test]
    fn auth_error_trips_circuit_breaker_and_blocks_background_retry() {
        let dir = tempdir().unwrap();
        let registry = Arc::new(ProviderRegistry::default());
        registry.register_intranet(Arc::new(MockIntranetProvider::new()));
        let secrets = Arc::new(SecretStore::new(dir.path().to_path_buf()).unwrap());
        // MockIntranetProvider treats "wrong-password" as an auth failure.
        secrets
            .save("corp", "wrong-password", PasswordRetention::ThreeMonths, Utc::now())
            .unwrap();

        let orch = CoexistenceOrchestrator::new(registry, secrets);
        let profile = test_profile(true, true);

        let st = orch.handle_network_env(NetworkEnv::External, Some(&profile));
        assert!(matches!(
            st,
            TunnelState::Failed {
                is_auth_error: true,
                ..
            }
        ));
        assert!(orch.is_auth_locked());

        // Subsequent external sense events MUST NOT retry automatically.
        let st2 = orch.handle_network_env(NetworkEnv::External, Some(&profile));
        assert_eq!(st2, st);
    }
}
