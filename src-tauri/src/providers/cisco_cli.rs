use crate::core::contracts::{
    IntranetProfile, IntranetProvider, IntranetProviderDescriptor, TunnelState,
};
use chrono::Utc;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::RwLock;

/// Generic adapter for Cisco Secure Client / AnyConnect CLI.
/// Does NOT bundle Cisco software or any corporate config; detects host CLI on demand.
pub struct CiscoCliProvider {
    state: RwLock<TunnelState>,
}

impl CiscoCliProvider {
    pub fn new() -> Self {
        Self {
            state: RwLock::new(TunnelState::Disconnected),
        }
    }

    pub fn detect_binary() -> Option<PathBuf> {
        #[cfg(target_os = "macos")]
        let candidates = [
            "/opt/cisco/secureclient/bin/vpn",
            "/opt/cisco/anyconnect/bin/vpn",
        ];
        #[cfg(target_os = "windows")]
        let candidates = [
            r"C:\Program Files (x86)\Cisco\Cisco Secure Client\vpncli.exe",
            r"C:\Program Files (x86)\Cisco\Cisco AnyConnect Secure Mobility Client\vpncli.exe",
        ];
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let candidates: [&str; 0] = [];

        candidates
            .iter()
            .map(PathBuf::from)
            .find(|p| p.exists())
    }

    fn is_auth_failure_output(output: &str) -> bool {
        let lower = output.to_ascii_lowercase();
        lower.contains("login failed")
            || lower.contains("authentication failed")
            || lower.contains("invalid username or password")
            || lower.contains("密码错误")
    }
}

impl Default for CiscoCliProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl IntranetProvider for CiscoCliProvider {
    fn descriptor(&self) -> IntranetProviderDescriptor {
        let installed = Self::detect_binary().is_some();
        IntranetProviderDescriptor {
            kind: "cisco-cli".to_string(),
            display_name: "Cisco Secure Client CLI".to_string(),
            requires_credentials: true,
            supports_group: true,
            extra_field_hints: vec![],
            installed,
            install_hint: if installed {
                String::new()
            } else {
                "未检测到本机 Cisco Secure Client / AnyConnect 客户端，请按需从官方/企业门户安装后使用".to_string()
            },
        }
    }

    fn query_state(&self) -> TunnelState {
        if let Some(bin) = Self::detect_binary() {
            if let Ok(out) = Command::new(bin).arg("state").output() {
                let text = String::from_utf8_lossy(&out.stdout);
                if text.contains("state: Connected") {
                    return TunnelState::Connected {
                        since_unix: Utc::now().timestamp(),
                    };
                }
            }
        }
        self.state
            .read()
            .map(|g| g.clone())
            .unwrap_or(TunnelState::Disconnected)
    }

    fn connect(&self, profile: &IntranetProfile, secret: Option<&str>) -> TunnelState {
        let Some(bin) = Self::detect_binary() else {
            return TunnelState::Failed {
                reason: "未检测到本机 Cisco 客户端，请先按需安装".to_string(),
                is_auth_error: false,
            };
        };
        let Some(password) = secret.filter(|s| !s.is_empty()) else {
            return TunnelState::Failed {
                reason: "尚未配置密码".to_string(),
                is_auth_error: false,
            };
        };

        let mut child = match Command::new(&bin)
            .args(["-s", "connect", profile.server.trim()])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
        {
            Ok(c) => c,
            Err(e) => {
                return TunnelState::Failed {
                    reason: format!("启动 Cisco CLI 失败: {e}"),
                    is_auth_error: false,
                }
            }
        };

        if let Some(mut stdin) = child.stdin.take() {
            let mut script = String::new();
            if !profile.group.trim().is_empty() {
                script.push_str(profile.group.trim());
                script.push('\n');
            }
            script.push_str(profile.username.trim());
            script.push('\n');
            script.push_str(password);
            script.push_str("\ny\n");
            let _ = stdin.write_all(script.as_bytes());
        }

        let next = match child.wait_with_output() {
            Ok(out) => {
                let combined = format!(
                    "{}\n{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                if combined.contains("state: Connected") {
                    TunnelState::Connected {
                        since_unix: Utc::now().timestamp(),
                    }
                } else if Self::is_auth_failure_output(&combined) {
                    TunnelState::Failed {
                        reason: "认证失败 · 已触发防锁号保护，请核对密码".to_string(),
                        is_auth_error: true,
                    }
                } else {
                    TunnelState::Failed {
                        reason: "Cisco 隧道连接未成功，请检查网关与网络".to_string(),
                        is_auth_error: false,
                    }
                }
            }
            Err(e) => TunnelState::Failed {
                reason: format!("执行 Cisco CLI 异常: {e}"),
                is_auth_error: false,
            },
        };

        if let Ok(mut g) = self.state.write() {
            *g = next.clone();
        }
        next
    }

    fn disconnect(&self) -> TunnelState {
        if let Some(bin) = Self::detect_binary() {
            let _ = Command::new(bin).arg("disconnect").status();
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
