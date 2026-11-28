use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProxyRuntimeState {
    owned_by_app: bool,
    mixed_port: u16,
}

/// Cross-platform system proxy manager with crash-recovery marker.
/// - Windows: updates HKCU Internet Settings + triggers WinINet live refresh.
/// - macOS: updates active non-Thunderbolt network services via `/usr/sbin/networksetup`.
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

    /// On startup, if previous process crashed while owning the system proxy, restore it cleanly.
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

#[cfg(target_os = "windows")]
fn apply_os_proxy(enable: bool, port: u16) -> Result<(), String> {
    use std::process::Command;
    use windows_sys::Win32::Networking::WinInet::{
        InternetSetOptionW, INTERNET_OPTION_REFRESH, INTERNET_OPTION_SETTINGS_CHANGED,
    };

    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    if enable {
        let server = format!("127.0.0.1:{port}");
        let _ = Command::new("reg")
            .args(["add", key, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "1", "/f"])
            .status();
        let _ = Command::new("reg")
            .args(["add", key, "/v", "ProxyServer", "/t", "REG_SZ", "/d", &server, "/f"])
            .status();
    } else {
        let _ = Command::new("reg")
            .args(["add", key, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "0", "/f"])
            .status();
    }

    // Notify Chrome/Edge/WinINet immediately so proxy changes take effect without restart.
    unsafe {
        InternetSetOptionW(std::ptr::null_mut(), INTERNET_OPTION_SETTINGS_CHANGED, std::ptr::null_mut(), 0);
        InternetSetOptionW(std::ptr::null_mut(), INTERNET_OPTION_REFRESH, std::ptr::null_mut(), 0);
    }
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn apply_os_proxy(_enable: bool, _port: u16) -> Result<(), String> {
    Ok(())
}
