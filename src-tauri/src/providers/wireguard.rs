use crate::core::contracts::{
    ExtraFieldHint, IntranetProfile, IntranetProvider, IntranetProviderDescriptor, TunnelState,
};
use chrono::Utc;
use std::process::Command;
use std::sync::RwLock;

/// Generic adapter for WireGuard (`wg-quick` on macOS / `wireguard.exe` on Windows).
/// Does NOT bundle WireGuard binaries; detects host installation on demand.
pub struct WireGuardProvider {
    state: RwLock<TunnelState>,
    active_config: RwLock<Option<String>>,
}

impl WireGuardProvider {
    pub fn new() -> Self {
        Self {
            state: RwLock::new(TunnelState::Disconnected),
            active_config: RwLock::new(None),
        }
    }

    fn detect_binary() -> Option<String> {
        #[cfg(target_os = "windows")]
        {
            let default_path = r"C:\Program Files\WireGuard\wireguard.exe";
            if std::path::Path::new(default_path).exists() {
                return Some(default_path.to_string());
            }
            if let Some(paths) = std::env::var_os("PATH") {
                for dir in std::env::split_paths(&paths) {
                    let cand = dir.join("wireguard.exe");
                    if cand.is_file() {
                        return Some(cand.to_string_lossy().to_string());
                    }
                }
            }
            None
        }
        #[cfg(not(target_os = "windows"))]
        {
            for p in ["/opt/homebrew/bin/wg-quick", "/usr/local/bin/wg-quick"] {
                if std::path::Path::new(p).exists() {
                    return Some(p.to_string());
                }
            }
            None
        }
    }
}

impl Default for WireGuardProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl IntranetProvider for WireGuardProvider {
    fn descriptor(&self) -> IntranetProviderDescriptor {
        let installed = Self::detect_binary().is_some();
        IntranetProviderDescriptor {
            kind: "wireguard".to_string(),
            display_name: "WireGuard".to_string(),
            requires_credentials: false,
            supports_group: false,
            extra_field_hints: vec![ExtraFieldHint {
                key: "configPath".to_string(),
                label: "WireGuard 配置文件".to_string(),
                placeholder: "/path/to/tunnel.conf".to_string(),
            }],
            installed,
            install_hint: if installed {
                String::new()
            } else {
                "未检测到本机 WireGuard，请按需从 wireguard.com 或 brew install wireguard-tools 安装".to_string()
            },
        }
    }

    fn query_state(&self) -> TunnelState {
        self.state
            .read()
            .map(|g| g.clone())
            .unwrap_or(TunnelState::Disconnected)
    }

    fn connect(&self, profile: &IntranetProfile, _secret: Option<&str>) -> TunnelState {
        let Some(bin) = Self::detect_binary() else {
            return TunnelState::Failed {
                reason: "未检测到本机 WireGuard，请先按需安装".to_string(),
                is_auth_error: false,
            };
        };
        let Some(cfg_path) = profile
            .extra_options
            .get("configPath")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
        else {
            return TunnelState::Failed {
                reason: "请在扩展配置中填写 WireGuard 配置文件路径".to_string(),
                is_auth_error: false,
            };
        };

        #[cfg(target_os = "windows")]
        let status = Command::new(&bin)
            .args(["/installtunnelservice", cfg_path])
            .status();
        #[cfg(not(target_os = "windows"))]
        let status = Command::new(&bin).args(["up", cfg_path]).status();

        let next = match status {
            Ok(s) if s.success() => {
                if let Ok(mut ac) = self.active_config.write() {
                    *ac = Some(cfg_path.to_string());
                }
                TunnelState::Connected {
                    since_unix: Utc::now().timestamp(),
                }
            }
            _ => TunnelState::Failed {
                reason: "WireGuard 建连失败（可能需要管理员权限或检查 .conf 文件）".to_string(),
                is_auth_error: false,
            },
        };

        if let Ok(mut g) = self.state.write() {
            *g = next.clone();
        }
        next
    }

    fn disconnect(&self) -> TunnelState {
        if let (Some(bin), Ok(mut ac)) = (Self::detect_binary(), self.active_config.write()) {
            if let Some(cfg_path) = ac.take() {
                #[cfg(target_os = "windows")]
                {
                    let name = std::path::Path::new(&cfg_path)
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("wg0");
                    let _ = Command::new(&bin)
                        .args(["/uninstalltunnelservice", name])
                        .status();
                }
                #[cfg(not(target_os = "windows"))]
                {
                    let _ = Command::new(&bin).args(["down", &cfg_path]).status();
                }
            }
        }
        if let Ok(mut g) = self.state.write() {
            *g = TunnelState::Disconnected;
        }
        TunnelState::Disconnected
    }

    fn shutdown(&self) {
        let _ = self.disconnect();
    }
}
