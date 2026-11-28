use crate::core::contracts::{
    ExtraFieldHint, IntranetProfile, IntranetProvider, IntranetProviderDescriptor, TunnelState,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::RwLock;

/// Zero-recompile dynamic plugin manifest placed by users under `<data_dir>/providers/*.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalPluginManifest {
    pub kind: String,
    pub display_name: String,
    #[serde(default)]
    pub requires_credentials: bool,
    #[serde(default)]
    pub supports_group: bool,
    #[serde(default)]
    pub extra_field_hints: Vec<ExtraFieldHint>,
    /// Command executable to run on connect (receives DUALTUNNEL_SERVER / DUALTUNNEL_USER env vars).
    pub connect_cmd: String,
    #[serde(default)]
    pub connect_args: Vec<String>,
    pub disconnect_cmd: String,
    #[serde(default)]
    pub disconnect_args: Vec<String>,
    #[serde(default)]
    pub install_hint: String,
}

/// Dynamic IntranetProvider loaded at runtime from user-local `providers/*.json`.
pub struct ExternalPluginProvider {
    manifest: ExternalPluginManifest,
    state: RwLock<TunnelState>,
}

impl ExternalPluginProvider {
    pub fn new(manifest: ExternalPluginManifest) -> Self {
        Self {
            manifest,
            state: RwLock::new(TunnelState::Disconnected),
        }
    }
}

impl IntranetProvider for ExternalPluginProvider {
    fn descriptor(&self) -> IntranetProviderDescriptor {
        IntranetProviderDescriptor {
            kind: self.manifest.kind.clone(),
            display_name: format!("{} (插件)", self.manifest.display_name),
            requires_credentials: self.manifest.requires_credentials,
            supports_group: self.manifest.supports_group,
            extra_field_hints: self.manifest.extra_field_hints.clone(),
            installed: true,
            install_hint: self.manifest.install_hint.clone(),
        }
    }

    fn query_state(&self) -> TunnelState {
        self.state
            .read()
            .map(|g| g.clone())
            .unwrap_or(TunnelState::Disconnected)
    }

    fn connect(&self, profile: &IntranetProfile, secret: Option<&str>) -> TunnelState {
        let mut cmd = Command::new(&self.manifest.connect_cmd);
        cmd.args(&self.manifest.connect_args)
            .env("DUALTUNNEL_SERVER", &profile.server)
            .env("DUALTUNNEL_GROUP", &profile.group)
            .env("DUALTUNNEL_USER", &profile.username);
        if let Some(pw) = secret {
            cmd.env("DUALTUNNEL_SECRET", pw);
        }

        let next = match cmd.status() {
            Ok(s) if s.success() => TunnelState::Connected {
                since_unix: Utc::now().timestamp(),
            },
            Ok(s) => TunnelState::Failed {
                reason: format!("外部插件退出码 {:?}", s.code()),
                is_auth_error: s.code() == Some(401),
            },
            Err(e) => TunnelState::Failed {
                reason: format!("启动外部插件失败: {e}"),
                is_auth_error: false,
            },
        };
        if let Ok(mut g) = self.state.write() {
            *g = next.clone();
        }
        next
    }

    fn disconnect(&self) -> TunnelState {
        let _ = Command::new(&self.manifest.disconnect_cmd)
            .args(&self.manifest.disconnect_args)
            .status();
        if let Ok(mut g) = self.state.write() {
            *g = TunnelState::Disconnected;
        }
        TunnelState::Disconnected
    }

    fn shutdown(&self) {
        let _ = self.disconnect();
    }
}

/// Dynamically scans `<data_dir>/providers/*.json` and returns valid plugin providers.
pub fn load_external_plugins(providers_dir: &Path) -> Vec<ExternalPluginProvider> {
    let Ok(entries) = fs::read_dir(providers_dir) else {
        return Vec::new();
    };
    let mut loaded = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(manifest) = serde_json::from_str::<ExternalPluginManifest>(&raw) {
                if !manifest.kind.trim().is_empty() && !manifest.connect_cmd.trim().is_empty() {
                    loaded.push(ExternalPluginProvider::new(manifest));
                }
            }
        }
    }
    loaded
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn dynamically_loads_json_plugin_manifests_from_user_dir() {
        let dir = tempdir().unwrap();
        let manifest = r#"{
          "kind": "custom-tailscale",
          "displayName": "Tailscale CLI",
          "requiresCredentials": false,
          "connectCmd": "tailscale",
          "connectArgs": ["up"],
          "disconnectCmd": "tailscale",
          "disconnectArgs": ["down"]
        }"#;
        fs::write(dir.path().join("tailscale.json"), manifest).unwrap();
        fs::write(dir.path().join("broken.json"), "not-json").unwrap();

        let plugins = load_external_plugins(dir.path());
        assert_eq!(plugins.len(), 1);
        assert_eq!(plugins[0].descriptor().kind, "custom-tailscale");
    }
}
