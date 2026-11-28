/// Cross-platform login autostart manager (macOS LaunchAgent / Windows HKCU Run).
pub fn set_autostart(enabled: bool) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("resolve exe path failed: {e}"))?;
    let exe_str = exe.to_string_lossy().to_string();
    apply_autostart(enabled, &exe_str)
}

pub fn is_autostart_enabled() -> bool {
    query_autostart()
}

#[cfg(target_os = "windows")]
fn apply_autostart(enabled: bool, exe_path: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    if enabled {
        let quoted = format!("\"{exe_path}\"");
        let status = Command::new("reg")
            .args(["add", key, "/v", "DualTunnel", "/t", "REG_SZ", "/d", &quoted, "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| format!("enable autostart failed: {e}"))?;
        if !status.success() {
            return Err("写入开机自启注册表项失败".to_string());
        }
    } else {
        let _ = Command::new("reg")
            .args(["delete", key, "/v", "DualTunnel", "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn query_autostart() -> bool {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    Command::new("reg")
        .args(["query", key, "/v", "DualTunnel"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
fn apply_autostart(enabled: bool, exe_path: &str) -> Result<(), String> {
    use std::fs;
    use std::path::PathBuf;

    let home = std::env::var("HOME").map_err(|_| "HOME not set".to_string())?;
    let plist_dir = PathBuf::from(home).join("Library/LaunchAgents");
    let plist_path = plist_dir.join("com.dualtunnel.desktop.plist");

    if !enabled {
        if plist_path.exists() {
            let _ = fs::remove_file(plist_path);
        }
        return Ok(());
    }

    fs::create_dir_all(&plist_dir).map_err(|e| e.to_string())?;
    let plist = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.dualtunnel.desktop</string>
  <key>ProgramArguments</key><array><string>{exe_path}</string></array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
"#
    );
    fs::write(&plist_path, plist).map_err(|e| format!("write LaunchAgent failed: {e}"))
}

#[cfg(target_os = "macos")]
fn query_autostart() -> bool {
    use std::path::PathBuf;
    let Ok(home) = std::env::var("HOME") else {
        return false;
    };
    PathBuf::from(home)
        .join("Library/LaunchAgents/com.dualtunnel.desktop.plist")
        .exists()
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn apply_autostart(_enabled: bool, _exe_path: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn query_autostart() -> bool {
    false
}
