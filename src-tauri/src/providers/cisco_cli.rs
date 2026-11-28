use crate::core::contracts::{
    IntranetProfile, IntranetProvider, IntranetProviderDescriptor, TunnelState,
};
use chrono::Utc;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, RwLock};
use std::time::Duration;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

/// Generic adapter for Cisco Secure Client / AnyConnect CLI.
/// Hardened for real-world corporate gateways:
/// 1. Kills conflicting GUI lock processes before connecting (never kills `vpnagentd`).
/// 2. Uses prompt-driven matching (never blindly dumps stdin -> prevents username/password shift).
/// 3. On macOS, runs inside a real PTY via system `/usr/bin/expect` and stays resident so the
///    tunnel does not drop after 1-2 minutes; credentials are passed strictly via env vars (never argv).
/// 4. Immediately returns `is_auth_error: true` on login failure to prevent AD lockout.
pub struct CiscoCliProvider {
    state: RwLock<TunnelState>,
    resident_child: Mutex<Option<Child>>,
}

impl CiscoCliProvider {
    pub fn new() -> Self {
        Self {
            state: RwLock::new(TunnelState::Disconnected),
            resident_child: Mutex::new(None),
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

        candidates.iter().map(PathBuf::from).find(|p| p.exists())
    }

    /// Releases the Cisco GUI lock ("Connect capability is unavailable") without touching `vpnagentd`.
    fn release_gui_lock() {
        #[cfg(target_os = "macos")]
        {
            for pattern in [
                "Cisco Secure Client.app/Contents/MacOS/Cisco Secure Client",
                "Cisco AnyConnect Secure Mobility Client.app/Contents/MacOS/",
            ] {
                let _ = Command::new("/usr/bin/pkill").args(["-f", pattern]).status();
            }
            std::thread::sleep(Duration::from_millis(300));
        }
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            for img in ["csc_ui.exe", "vpnui.exe"] {
                let _ = Command::new("taskkill")
                    .args(["/IM", img, "/F"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
            std::thread::sleep(Duration::from_millis(300));
        }
    }

    pub fn classify_prompt(line: &str) -> PromptKind {
        let lower = line.to_ascii_lowercase();
        if lower.contains("state: connected") || lower.contains("notice: connected") {
            return PromptKind::Connected;
        }
        if lower.contains("login failed")
            || lower.contains("authentication failed")
            || lower.contains("invalid username or password")
            || lower.contains("too many failed")
        {
            return PromptKind::AuthFailed;
        }
        if lower.contains("connect capability is unavailable") {
            return PromptKind::GuiLocked;
        }
        if lower.contains("group:") {
            return PromptKind::Group;
        }
        if lower.contains("username:") {
            return PromptKind::Username;
        }
        if lower.contains("password:") {
            return PromptKind::Password;
        }
        if lower.contains("accept?") || lower.contains("continue? [y/n]") {
            return PromptKind::AcceptBanner;
        }
        PromptKind::Other
    }

    fn kill_resident(&self) {
        if let Ok(mut guard) = self.resident_child.lock() {
            if let Some(mut c) = guard.take() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }

    #[cfg(target_os = "macos")]
    fn connect_platform(
        &self,
        bin: &PathBuf,
        profile: &IntranetProfile,
        password: &str,
    ) -> TunnelState {
        // Expect script runs `vpn -s connect <server>` inside a real PTY, matches exact prompts,
        // emits marker `DUALTUNNEL_CONNECTED` and stays resident to keep the tunnel alive.
        let expect_script = r#"
log_user 1
set timeout 30
set bin $env(DT_VPN_BIN)
set server $env(DT_SERVER)
set grp $env(DT_GROUP)
set user $env(DT_USER)
set pass $env(DT_PASS)
set sent_pass 0

spawn -noecho $bin -s connect $server

expect {
  -re "(?i)Group:" {
    if {$grp ne ""} { send -- "$grp\r" } else { send -- "\r" }
    exp_continue
  }
  -re "(?i)Username:" {
    if {$sent_pass == 1} {
      puts "DUALTUNNEL_AUTH_FAILED"
      exit 41
    }
    send -- "$user\r"
    exp_continue
  }
  -re "(?i)Password:" {
    if {$sent_pass == 1} {
      puts "DUALTUNNEL_AUTH_FAILED"
      exit 41
    }
    set sent_pass 1
    send -- "$pass\r"
    exp_continue
  }
  -re "(?i)(accept\\?|continue\\? \\[y/n\\])" {
    send -- "y\r"
    exp_continue
  }
  -re "(?i)(login failed|authentication failed|invalid username)" {
    puts "DUALTUNNEL_AUTH_FAILED"
    exit 41
  }
  -re "(?i)Connect capability is unavailable" {
    puts "DUALTUNNEL_GUI_LOCKED"
    exit 42
  }
  -re "(?i)state: Connected" {
    puts "DUALTUNNEL_CONNECTED"
    flush stdout
  }
  timeout {
    puts "DUALTUNNEL_TIMEOUT"
    exit 43
  }
  eof {
    puts "DUALTUNNEL_EOF"
    exit 44
  }
}

# Stay resident in PTY so gateway does not drop tunnel after 1-2 minutes
set timeout -1
expect eof
"#;

        let mut child = match Command::new("/usr/bin/expect")
            .arg("-c")
            .arg(expect_script)
            .env("DT_VPN_BIN", bin)
            .env("DT_SERVER", profile.server.trim())
            .env("DT_GROUP", profile.group.trim())
            .env("DT_USER", profile.username.trim())
            .env("DT_PASS", password)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
        {
            Ok(c) => c,
            Err(e) => {
                return TunnelState::Failed {
                    reason: format!("启动 PTY 守护失败: {e}"),
                    is_auth_error: false,
                }
            }
        };

        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            return TunnelState::Failed {
                reason: "无法读取 PTY 输出".to_string(),
                is_auth_error: false,
            };
        };

        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let deadline = std::time::Instant::now() + Duration::from_secs(35);

        while std::time::Instant::now() < deadline {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) => {
                    if line.contains("DUALTUNNEL_CONNECTED") {
                        if let Ok(mut guard) = self.resident_child.lock() {
                            *guard = Some(child);
                        }
                        return TunnelState::Connected {
                            since_unix: Utc::now().timestamp(),
                        };
                    }
                    if line.contains("DUALTUNNEL_AUTH_FAILED") {
                        let _ = child.kill();
                        return TunnelState::Failed {
                            reason: "认证失败 · 已触发防锁号保护，请核对密码".to_string(),
                            is_auth_error: true,
                        };
                    }
                    if line.contains("DUALTUNNEL_GUI_LOCKED") {
                        let _ = child.kill();
                        return TunnelState::Failed {
                            reason: "Cisco GUI 占用连接锁，请关闭 Cisco 窗口后重试".to_string(),
                            is_auth_error: false,
                        };
                    }
                    if line.contains("DUALTUNNEL_TIMEOUT") {
                        let _ = child.kill();
                        return TunnelState::Failed {
                            reason: "Cisco 网关连接超时".to_string(),
                            is_auth_error: false,
                        };
                    }
                }
                Err(_) => break,
            }
        }

        let _ = child.kill();
        TunnelState::Failed {
            reason: "Cisco 隧道建连未完成".to_string(),
            is_auth_error: false,
        }
    }

    #[cfg(not(target_os = "macos"))]
    fn connect_platform(
        &self,
        bin: &PathBuf,
        profile: &IntranetProfile,
        password: &str,
    ) -> TunnelState {
        let mut cmd = Command::new(bin);
        cmd.args(["-s", "connect", profile.server.trim()])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                return TunnelState::Failed {
                    reason: format!("启动 Cisco CLI 失败: {e}"),
                    is_auth_error: false,
                }
            }
        };

        let Some(mut stdin) = child.stdin.take() else {
            let _ = child.kill();
            return TunnelState::Failed {
                reason: "无法打开 Cisco CLI stdin".to_string(),
                is_auth_error: false,
            };
        };
        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            return TunnelState::Failed {
                reason: "无法读取 Cisco CLI 输出".to_string(),
                is_auth_error: false,
            };
        };

        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let mut sent_password = false;

        loop {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) => match Self::classify_prompt(&line) {
                    PromptKind::Group => {
                        let _ = writeln!(stdin, "{}", profile.group.trim());
                        let _ = stdin.flush();
                    }
                    PromptKind::Username => {
                        if sent_password {
                            let _ = child.kill();
                            return TunnelState::Failed {
                                reason: "认证失败 · 已触发防锁号保护，请核对密码".to_string(),
                                is_auth_error: true,
                            };
                        }
                        let _ = writeln!(stdin, "{}", profile.username.trim());
                        let _ = stdin.flush();
                    }
                    PromptKind::Password => {
                        if sent_password {
                            let _ = child.kill();
                            return TunnelState::Failed {
                                reason: "认证失败 · 已触发防锁号保护，请核对密码".to_string(),
                                is_auth_error: true,
                            };
                        }
                        sent_password = true;
                        let _ = writeln!(stdin, "{password}");
                        let _ = stdin.flush();
                    }
                    PromptKind::AcceptBanner => {
                        let _ = writeln!(stdin, "y");
                        let _ = stdin.flush();
                    }
                    PromptKind::Connected => {
                        if let Ok(mut guard) = self.resident_child.lock() {
                            *guard = Some(child);
                        }
                        return TunnelState::Connected {
                            since_unix: Utc::now().timestamp(),
                        };
                    }
                    PromptKind::AuthFailed => {
                        let _ = child.kill();
                        return TunnelState::Failed {
                            reason: "认证失败 · 已触发防锁号保护，请核对密码".to_string(),
                            is_auth_error: true,
                        };
                    }
                    PromptKind::GuiLocked => {
                        let _ = child.kill();
                        return TunnelState::Failed {
                            reason: "Cisco GUI 占用连接锁，请关闭 Cisco 窗口后重试".to_string(),
                            is_auth_error: false,
                        };
                    }
                    PromptKind::Other => {}
                },
                Err(_) => break,
            }
        }

        let _ = child.kill();
        TunnelState::Failed {
            reason: "Cisco 隧道建连未成功，请检查网关与网络".to_string(),
            is_auth_error: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PromptKind {
    Group,
    Username,
    Password,
    AcceptBanner,
    Connected,
    AuthFailed,
    GuiLocked,
    Other,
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
            let mut cmd = Command::new(bin);
            cmd.arg("state");
            #[cfg(target_os = "windows")]
            {
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }
            if let Ok(out) = cmd.output() {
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

        self.kill_resident();
        Self::release_gui_lock();

        let next = self.connect_platform(&bin, profile, password);
        if let Ok(mut g) = self.state.write() {
            *g = next.clone();
        }
        next
    }

    fn disconnect(&self) -> TunnelState {
        self.kill_resident();
        if let Some(bin) = Self::detect_binary() {
            let mut cmd = Command::new(bin);
            cmd.arg("disconnect");
            #[cfg(target_os = "windows")]
            {
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }
            let _ = cmd.status();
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_cisco_prompts_accurately_to_prevent_field_shift() {
        assert_eq!(CiscoCliProvider::classify_prompt("Group: [Default]"), PromptKind::Group);
        assert_eq!(CiscoCliProvider::classify_prompt("Username: "), PromptKind::Username);
        assert_eq!(CiscoCliProvider::classify_prompt("Password: "), PromptKind::Password);
        assert_eq!(CiscoCliProvider::classify_prompt("accept? [y/n]: "), PromptKind::AcceptBanner);
        assert_eq!(CiscoCliProvider::classify_prompt("  >> state: Connected"), PromptKind::Connected);
        assert_eq!(CiscoCliProvider::classify_prompt("  >> error: Login failed."), PromptKind::AuthFailed);
        assert_eq!(
            CiscoCliProvider::classify_prompt("Connect capability is unavailable because another app is running"),
            PromptKind::GuiLocked
        );
    }
}
