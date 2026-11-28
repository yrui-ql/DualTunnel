use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

const WIN_PROXY_BYPASS: &str = "localhost;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.20.*;172.21.*;172.22.*;172.23.*;172.24.*;172.25.*;172.26.*;172.27.*;172.28.*;172.29.*;172.30.*;172.31.*;192.168.*;<local>";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProxyRuntimeState {
    owned_by_app: bool,
    mixed_port: u16,
}

/// Cross-platform system proxy manager with crash-recovery marker & live OS state readback.
pub struct SystemProxyManager {
    state_path: PathBuf,
}

impl SystemProxyManager {
    pub fn new(base_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&base_dir).map_err(|e| e.to_string())?;
        Ok(Self {
            state_path: base_dir.join("runtime-state.json"),
        })
    }

    pub fn recover_if_dirty(&self) -> Result<bool, String> {
        let state = self.load_state();
        if state.owned_by_app {
            self.disable()?;
            return Ok(true);
        }
        Ok(false)
    }

    pub fn enable(&self, mixed_port: u16) -> Result<(), String> {
        apply_os_proxy(true, mixed_port)?;
        self.save_state(&ProxyRuntimeState {
            owned_by_app: true,
            mixed_port,
        })
    }

    pub fn disable(&self) -> Result<(), String> {
        apply_os_proxy(false, 0)?;
        self.save_state(&ProxyRuntimeState {
            owned_by_app: false,
            mixed_port: 0,
        })
    }

    pub fn restore_if_owned(&self) {
        if self.load_state().owned_by_app {
            let _ = self.disable();
        }
    }

    /// Reads the live OS proxy settings to confirm whether OS traffic currently points to `127.0.0.1:<port>`.
    pub fn is_os_proxy_pointing_to(&self, port: u16) -> bool {
        query_os_proxy_pointing_to(port)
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
fn apply_os_proxy(enable: bool, port: u16) -> Result<(), String> {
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

    let port_str = port.to_string();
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
                .args(["-setwebproxy", svc, "127.0.0.1", &port_str])
                .status();
            let _ = Command::new("/usr/sbin/networksetup")
                .args(["-setsecurewebproxy", svc, "127.0.0.1", &port_str])
                .status();
            let _ = Command::new("/usr/sbin/networksetup")
                .args(["-setsocksfirewallproxy", svc, "127.0.0.1", &port_str])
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
fn query_os_proxy_pointing_to(port: u16) -> bool {
    use std::process::Command;
    let Ok(out) = Command::new("/usr/sbin/networksetup")
        .args(["-getwebproxy", "Wi-Fi"])
        .output()
    else {
        return false;
    };
    let text = String::from_utf8_lossy(&out.stdout);
    text.contains("Enabled: Yes") && text.contains(&format!("Port: {port}"))
}

#[cfg(target_os = "windows")]
fn apply_os_proxy(enable: bool, port: u16) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    use windows_sys::Win32::Networking::WinInet::{
        InternetSetOptionW, INTERNET_OPTION_REFRESH, INTERNET_OPTION_SETTINGS_CHANGED,
    };
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    if enable {
        let server = format!("127.0.0.1:{port}");
        let _ = Command::new("reg")
            .args(["add", key, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "1", "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
        let _ = Command::new("reg")
            .args(["add", key, "/v", "ProxyServer", "/t", "REG_SZ", "/d", &server, "/f"])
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
fn query_os_proxy_pointing_to(port: u16) -> bool {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    let Ok(out) = Command::new("reg")
        .args(["query", key])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    else {
        return false;
    };
    let text = String::from_utf8_lossy(&out.stdout);
    let enabled = text
        .lines()
        .any(|l| l.contains("ProxyEnable") && (l.trim_end().ends_with("0x1") || l.trim_end().ends_with("1")));
    let matches_port = text
        .lines()
        .any(|l| l.contains("ProxyServer") && l.contains(&format!(":{port}")));
    enabled && matches_port
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn apply_os_proxy(_enable: bool, _port: u16) -> Result<(), String> {
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn query_os_proxy_pointing_to(_port: u16) -> bool {
    false
}
