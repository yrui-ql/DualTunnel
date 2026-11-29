use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const WIN_PROXY_BYPASS: &str = "localhost;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.20.*;172.21.*;172.22.*;172.23.*;172.24.*;172.25.*;172.26.*;172.27.*;172.28.*;172.29.*;172.30.*;172.31.*;192.168.*;<local>";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProxyRuntimeState {
    owned_by_app: bool,
    mixed_port: u16,
    #[serde(default)]
    prev_enabled: bool,
    #[serde(default)]
    prev_server: String,
}

/// Cross-platform system proxy manager with crash-recovery marker, lossless previous-proxy
/// restoration, anti-hijack detection, and TTL-cached OS proxy queries (zero UI lag).
pub struct SystemProxyManager {
    state_path: PathBuf,
    os_cache: Mutex<Option<(Instant, bool, String)>>,
}

impl SystemProxyManager {
    pub fn new(base_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&base_dir).map_err(|e| e.to_string())?;
        Ok(Self {
            state_path: base_dir.join("runtime-state.json"),
            os_cache: Mutex::new(None),
        })
    }

    fn invalidate_cache(&self) {
        if let Ok(mut g) = self.os_cache.lock() {
            *g = None;
        }
    }

    fn cached_os_proxy_state(&self) -> (bool, String) {
        if let Ok(g) = self.os_cache.lock() {
            if let Some((at, en, ref srv)) = *g {
                if at.elapsed() < Duration::from_secs(2) {
                    return (en, srv.clone());
                }
            }
        }
        let fresh = query_os_proxy_state();
        if let Ok(mut g) = self.os_cache.lock() {
            *g = Some((Instant::now(), fresh.0, fresh.1.clone()));
        }
        fresh
    }

    pub fn recover_if_dirty(&self) -> Result<bool, String> {
        let state = self.load_state();
        if state.owned_by_app {
            self.disable()?;
            return Ok(true);
        }
        Ok(false)
    }

    /// Returns `Some(server)` if another proxy client (not pointing to `my_port`) currently owns OS proxy.
    pub fn is_another_proxy_active(&self, my_port: u16) -> Option<String> {
        let (enabled, server) = self.cached_os_proxy_state();
        if enabled && !server.is_empty() && !server.contains(&format!(":{my_port}")) {
            Some(server)
        } else {
            None
        }
    }

    pub fn enable(&self, mixed_port: u16) -> Result<(), String> {
        let existing = self.load_state();
        let (prev_enabled, prev_server) = if existing.owned_by_app {
            (existing.prev_enabled, existing.prev_server)
        } else {
            let (en, srv) = query_os_proxy_state();
            if en && !srv.contains(&format!(":{mixed_port}")) {
                (true, srv)
            } else {
                (false, String::new())
            }
        };
        apply_os_proxy_server(true, &format!("127.0.0.1:{mixed_port}"))?;
        self.invalidate_cache();
        self.save_state(&ProxyRuntimeState {
            owned_by_app: true,
            mixed_port,
            prev_enabled,
            prev_server,
        })
    }

    pub fn disable(&self) -> Result<(), String> {
        let existing = self.load_state();
        if existing.owned_by_app && existing.prev_enabled && !existing.prev_server.is_empty() {
            apply_os_proxy_server(true, &existing.prev_server)?;
        } else {
            apply_os_proxy_server(false, "")?;
        }
        self.invalidate_cache();
        self.save_state(&ProxyRuntimeState {
            owned_by_app: false,
            mixed_port: 0,
            prev_enabled: false,
            prev_server: String::new(),
        })
    }

    pub fn restore_if_owned(&self) {
        if self.load_state().owned_by_app {
            let _ = self.disable();
        }
    }

    /// Reads OS proxy settings (2s cached) to confirm whether OS traffic points to `127.0.0.1:<port>`.
    pub fn is_os_proxy_pointing_to(&self, port: u16) -> bool {
        let (enabled, server) = self.cached_os_proxy_state();
        enabled && server.contains(&format!(":{port}"))
    }

    fn load_state(&self) -> ProxyRuntimeState {
        fs::read_to_string(&self.state_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    fn save_state(&self, st: &ProxyRuntimeState) -> Result<(), String> {
        let raw = serde_json::to_string_pretty(st).map_err(|e| e.to_string())?;
        fs::write(&self.state_path, raw).map_err(|e| e.to_string())
    }
}

#[cfg(target_os = "macos")]
fn apply_os_proxy_server(enable: bool, server: &str) -> Result<(), String> {
    use std::process::Command;

    let out = Command::new("/usr/sbin/networksetup")
        .arg("-listallnetworkservices")
        .output()
        .map_err(|e| format!("networksetup failed: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let services: Vec<&str> = stdout
        .lines()
        .skip(1)
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with('*') && !s.contains("Thunderbolt Bridge"))
        .collect();

    let (host, port_str) = server.rsplit_once(':').unwrap_or(("127.0.0.1", "7897"));
    for svc in services {
        if enable {
            let _ = Command::new("/usr/sbin/networksetup")
                .args([
                    "-setproxybypassdomains",
                    svc,
                    "127.0.0.1",
                    "localhost",
                    "192.168.0.0/16",
                    "10.0.0.0/8",
                    "172.16.0.0/12",
                    "*.local",
                ])
                .status();
            let _ = Command::new("/usr/sbin/networksetup")
                .args(["-setwebproxy", svc, host, port_str])
                .status();
            let _ = Command::new("/usr/sbin/networksetup")
                .args(["-setsecurewebproxy", svc, host, port_str])
                .status();
            let _ = Command::new("/usr/sbin/networksetup")
                .args(["-setsocksfirewallproxy", svc, host, port_str])
                .status();
        } else {
            let _ = Command::new("/usr/sbin/networksetup")
                .args(["-setwebproxystate", svc, "off"])
                .status();
            let _ = Command::new("/usr/sbin/networksetup")
                .args(["-setsecurewebproxystate", svc, "off"])
                .status();
            let _ = Command::new("/usr/sbin/networksetup")
                .args(["-setsocksfirewallproxystate", svc, "off"])
                .status();
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn query_os_proxy_state() -> (bool, String) {
    use std::process::Command;
    let Ok(out) = Command::new("/usr/sbin/networksetup")
        .args(["-getwebproxy", "Wi-Fi"])
        .output()
    else {
        return (false, String::new());
    };
    let text = String::from_utf8_lossy(&out.stdout);
    let enabled = text.contains("Enabled: Yes");
    let mut host = String::new();
    let mut port = String::new();
    for line in text.lines() {
        if let Some(v) = line.strip_prefix("Server:") {
            host = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("Port:") {
            port = v.trim().to_string();
        }
    }
    if enabled && !host.is_empty() && !port.is_empty() {
        (true, format!("{host}:{port}"))
    } else {
        (false, String::new())
    }
}

#[cfg(target_os = "windows")]
fn apply_os_proxy_server(enable: bool, server: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    use windows_sys::Win32::Networking::WinInet::{
        InternetSetOptionW, INTERNET_OPTION_REFRESH, INTERNET_OPTION_SETTINGS_CHANGED,
    };
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    if enable {
        let _ = Command::new("reg")
            .args(["add", key, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "1", "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
        let _ = Command::new("reg")
            .args(["add", key, "/v", "ProxyServer", "/t", "REG_SZ", "/d", server, "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
        let _ = Command::new("reg")
            .args(["add", key, "/v", "ProxyOverride", "/t", "REG_SZ", "/d", WIN_PROXY_BYPASS, "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    } else {
        let _ = Command::new("reg")
            .args(["add", key, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "0", "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }

    unsafe {
        InternetSetOptionW(std::ptr::null_mut(), INTERNET_OPTION_SETTINGS_CHANGED, std::ptr::null_mut(), 0);
        InternetSetOptionW(std::ptr::null_mut(), INTERNET_OPTION_REFRESH, std::ptr::null_mut(), 0);
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn query_os_proxy_state() -> (bool, String) {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    let Ok(out) = Command::new("reg")
        .args(["query", key])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    else {
        return (false, String::new());
    };
    let text = String::from_utf8_lossy(&out.stdout);
    let enabled = text
        .lines()
        .any(|l| l.contains("ProxyEnable") && (l.trim_end().ends_with("0x1") || l.trim_end().ends_with("1")));
    let server = text
        .lines()
        .find(|l| l.contains("ProxyServer") && l.contains("REG_SZ"))
        .and_then(|l| l.split("REG_SZ").nth(1))
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    (enabled, server)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn apply_os_proxy_server(_enable: bool, _server: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn query_os_proxy_state() -> (bool, String) {
    (false, String::new())
}
