use crate::core::contracts::{
    IntranetProfile, IntranetProvider, IntranetProviderDescriptor, TunnelState,
};
use chrono::Utc;
use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, RwLock};

/// Generic adapter for open-source `openconnect` CLI (Cisco AnyConnect / Palo Alto GlobalProtect / Juniper compatible).
pub struct OpenConnectProvider {
    state: RwLock<TunnelState>,
    child: Mutex<Option<Child>>,
}

impl OpenConnectProvider {
    pub fn new() -> Self {
        Self {
            state: RwLock::new(TunnelState::Disconnected),
            child: Mutex::new(None),
        }
    }

    fn detect_binary() -> Option<String> {
        #[cfg(target_os = "windows")]
        {
            if let Some(paths) = std::env::var_os("PATH") {
                for dir in std::env::split_paths(&paths) {
                    let cand = dir.join("openconnect.exe");
                    if cand.is_file() {
                        return Some(cand.to_string_lossy().to_string());
                    }
                }
            }
            None
        }
        #[cfg(not(target_os = "windows"))]
        {
            for p in ["/opt/homebrew/bin/openconnect", "/usr/local/bin/openconnect"] {
                if std::path::Path::new(p).exists() {
                    return Some(p.to_string());
                }
            }
            None
        }
    }
}

impl Default for OpenConnectProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl IntranetProvider for OpenConnectProvider {
    fn descriptor(&self) -> IntranetProviderDescriptor {
        let installed = Self::detect_binary().is_some();
        IntranetProviderDescriptor {
            kind: "openconnect".to_string(),
            display_name: "OpenConnect".to_string(),
            requires_credentials: true,
            supports_group: true,
            extra_field_hints: vec![],
            installed,
            install_hint: if installed {
                String::new()
            } else {
                "未检测到本机 openconnect，请按需通过 brew install openconnect 或官方包安装".to_string()
            },
        }
    }

    fn query_state(&self) -> TunnelState {
        self.state
            .read()
            .map(|g| g.clone())
            .unwrap_or(TunnelState::Disconnected)
    }

    fn connect(&self, profile: &IntranetProfile, secret: Option<&str>) -> TunnelState {
        let Some(bin) = Self::detect_binary() else {
            return TunnelState::Failed {
                reason: "未检测到本机 openconnect，请先按需安装".to_string(),
                is_auth_error: false,
            };
        };
        let Some(password) = secret.filter(|s| !s.is_empty()) else {
            return TunnelState::Failed {
                reason: "尚未配置密码".to_string(),
                is_auth_error: false,
            };
        };

        let mut args = vec![
            "--passwd-on-stdin".to_string(),
            format!("--user={}", profile.username.trim()),
        ];
        if !profile.group.trim().is_empty() {
            args.push(format!("--authgroup={}", profile.group.trim()));
        }
        args.push(profile.server.trim().to_string());

        let next = match Command::new(&bin)
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            Ok(mut c) => {
                if let Some(mut stdin) = c.stdin.take() {
                    let _ = stdin.write_all(format!("{password}\n").as_bytes());
                }
                if let Ok(mut guard) = self.child.lock() {
                    *guard = Some(c);
                }
                TunnelState::Connected {
                    since_unix: Utc::now().timestamp(),
                }
            }
            Err(e) => TunnelState::Failed {
                reason: format!("启动 openconnect 失败: {e}"),
                is_auth_error: false,
            },
        };

        if let Ok(mut g) = self.state.write() {
            *g = next.clone();
        }
        next
    }

    fn disconnect(&self) -> TunnelState {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut c) = guard.take() {
                let _ = c.kill();
                let _ = c.wait();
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
