use crate::core::config_merger::merge_subscription_full;
use crate::core::config_store::CustomRule;
use crate::core::contracts::{
    CoexistenceHints, InternetProvider, InternetSnapshot, ProxyGroup, ProxyMode, ProxyNode,
};
use crate::core::leak_guard::LeakGuardConfig;
use crate::core::system_proxy::SystemProxyManager;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRuleItem {
    pub rule_type: String,
    pub payload: String,
    pub proxy: String,
    pub is_custom: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveConnectionItem {
    pub id: String,
    pub host: String,
    pub network: String,
    pub rule: String,
    pub chain: String,
    pub upload: u64,
    pub download: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionsSnapshot {
    pub download_total: u64,
    pub upload_total: u64,
    pub connections: Vec<ActiveConnectionItem>,
}
use std::collections::HashMap;
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

#[cfg(target_os = "windows")]
use std::os::windows::io::AsRawHandle;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
struct WinJobGuard(isize);

#[cfg(target_os = "windows")]
unsafe impl Send for WinJobGuard {}
#[cfg(target_os = "windows")]
unsafe impl Sync for WinJobGuard {}

#[cfg(target_os = "windows")]
impl WinJobGuard {
    fn create_kill_on_close() -> Option<Self> {
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok == 0 {
                windows_sys::Win32::Foundation::CloseHandle(job);
                return None;
            }
            Some(Self(job as isize))
        }
    }

    fn assign(&self, child: &Child) {
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
        unsafe {
            let proc_handle = child.as_raw_handle();
            let _ = AssignProcessToJobObject(self.0 as *mut _, proc_handle as *mut _);
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for WinJobGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = windows_sys::Win32::Foundation::CloseHandle(self.0 as *mut _);
        }
    }
}

/// Managed `mihomo` (Clash Meta) InternetProvider with anti-zombie Job Object lifecycle,
/// port-bind verification, live OS proxy readback, and saved node restoration.
pub struct MihomoInternetProvider {
    work_dir: PathBuf,
    system_proxy: Arc<SystemProxyManager>,
    snapshot: RwLock<InternetSnapshot>,
    child: Mutex<Option<Child>>,
    controller_addr: RwLock<Option<String>>,
    controller_secret: RwLock<String>,
    #[cfg(target_os = "windows")]
    job_guard: Option<WinJobGuard>,
}

impl MihomoInternetProvider {
    pub fn new(work_dir: PathBuf, system_proxy: Arc<SystemProxyManager>) -> Self {
        Self {
            work_dir,
            system_proxy,
            snapshot: RwLock::new(InternetSnapshot::default()),
            child: Mutex::new(None),
            controller_addr: RwLock::new(None),
            controller_secret: RwLock::new(generate_secret()),
            #[cfg(target_os = "windows")]
            job_guard: WinJobGuard::create_kill_on_close(),
        }
    }

    pub fn set_mixed_port(&self, port: u16) {
        if let Ok(mut snap) = self.snapshot.write() {
            snap.mixed_port = port;
        }
    }

    pub fn is_port_listening(port: u16) -> bool {
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        TcpStream::connect_timeout(&addr, Duration::from_millis(180)).is_ok()
    }

    fn locate_binary(&self) -> Option<PathBuf> {
        let bin_name = if cfg!(windows) { "mihomo.exe" } else { "mihomo" };
        let local = self.work_dir.join("bin").join(bin_name);
        if local.exists() {
            return Some(local);
        }
        None
    }

    /// Terminates any stale `mihomo` processes spawned from our own `work_dir/bin/` by earlier runs
    /// so we NEVER suffer split-brain port conflicts on `mixed_port`.
    fn reap_stale_same_path_processes(&self, bin_path: &Path) {
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            let escaped = bin_path.to_string_lossy().replace('\'', "''");
            let script = format!(
                "Get-CimInstance Win32_Process -Filter \"Name='mihomo.exe'\" -ErrorAction SilentlyContinue | Where-Object {{ $_.ExecutablePath -eq '{escaped}' }} | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}"
            );
            let _ = Command::new("powershell")
                .args(["-NoProfile", "-NonInteractive", "-Command", &script])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
        #[cfg(target_os = "macos")]
        {
            let target = bin_path.to_string_lossy().to_string();
            let _ = Command::new("/usr/bin/pkill")
                .args(["-f", &target])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }

    fn base_url_and_secret(&self) -> Option<(String, String)> {
        let addr = self.controller_addr.read().ok()?.clone()?;
        let secret = self.controller_secret.read().ok()?.clone();
        Some((format!("http://{addr}"), secret))
    }

    fn local_agent() -> ureq::Agent {
        ureq::AgentBuilder::new()
            .try_proxy_from_env(false)
            .build()
    }

    pub fn start_with_guard(
        &self,
        subscription_yaml_path: &str,
        hints: &CoexistenceHints,
        leak_guard: &LeakGuardConfig,
    ) -> Result<(), String> {
        self.start_with_options(subscription_yaml_path, hints, leak_guard, &[], true)
    }

    pub fn start_with_options(
        &self,
        subscription_yaml_path: &str,
        hints: &CoexistenceHints,
        leak_guard: &LeakGuardConfig,
        custom_rules: &[CustomRule],
        china_direct_guard: bool,
    ) -> Result<(), String> {
        self.stop_child_only();

        let Some(bin) = self.locate_binary() else {
            if let Ok(mut snap) = self.snapshot.write() {
                snap.is_running = false;
            }
            return Err("未找到内置外网代理内核 mihomo，请重新安装完整安装包".to_string());
        };

        let port = self.snapshot().mixed_port;
        // Only run stale-process reaper when `port` is actually occupied (0ms fast path on normal startup)
        if Self::is_port_listening(port) {
            self.reap_stale_same_path_processes(&bin);
            std::thread::sleep(Duration::from_millis(150));
            if Self::is_port_listening(port) {
                let err_msg = format!("端口 :{port} 已被其他软件占用");
                if let Ok(mut snap) = self.snapshot.write() {
                    snap.is_running = false;
                    snap.last_error = Some(err_msg.clone());
                }
                return Err(format!(
                    "{err_msg}（如 Clash Verge），请先关闭原代理软件或在「管理 → 通用」中更换端口"
                ));
            }
        }

        let mihomo_dir = self.work_dir.join("mihomo");
        std::fs::create_dir_all(&mihomo_dir).map_err(|e| e.to_string())?;

        let ctrl_port = pick_free_port().unwrap_or(19090);
        let ctrl_addr = format!("127.0.0.1:{ctrl_port}");
        let secret = generate_secret();
        if let Ok(mut a) = self.controller_addr.write() {
            *a = Some(ctrl_addr.clone());
        }
        if let Ok(mut s) = self.controller_secret.write() {
            *s = secret.clone();
        }

        let runtime_path = mihomo_dir.join("runtime.yaml");
        merge_subscription_full(
            Path::new(subscription_yaml_path),
            &runtime_path,
            hints,
            None,
            port,
            leak_guard,
            Some(&ctrl_addr),
            Some(&secret),
            custom_rules,
            china_direct_guard,
        )?;

        let mut cmd = Command::new(&bin);
        cmd.args([
            "-d",
            mihomo_dir.to_string_lossy().as_ref(),
            "-f",
            runtime_path.to_string_lossy().as_ref(),
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null());

        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let child = cmd.spawn().map_err(|e| format!("启动外网内核失败: {e}"))?;
        #[cfg(target_os = "windows")]
        if let Some(job) = &self.job_guard {
            job.assign(&child);
        }

        if let Ok(mut guard) = self.child.lock() {
            *guard = Some(child);
        }

        // Wait for BOTH controller API AND actual `mixed_port` TCP listener readiness
        let mut ready = false;
        for _ in 0..24 {
            std::thread::sleep(Duration::from_millis(150));
            if self.refresh_from_controller().is_ok() && Self::is_port_listening(port) {
                ready = true;
                break;
            }
        }

        if !ready {
            self.stop_child_only();
            if let Ok(mut snap) = self.snapshot.write() {
                snap.is_running = false;
                snap.last_error = Some(format!("外网内核未能监听端口 :{port}"));
            }
            return Err(format!("外网内核启动超时或未能监听端口 :{port}，请检查订阅格式或端口冲突"));
        }

        if let Ok(mut snap) = self.snapshot.write() {
            snap.is_running = true;
            snap.last_error = None;
            snap.system_proxy_enabled = self.system_proxy.is_os_proxy_pointing_to(port);
        }
        Ok(())
    }

    pub fn restore_selected_nodes(&self, saved: &HashMap<String, String>) {
        for (group, node) in saved {
            let _ = self.select_node(group, node);
        }
    }

    pub fn refresh_from_controller(&self) -> Result<InternetSnapshot, String> {
        let port = self.snapshot().mixed_port;
        let os_proxy_on = self.system_proxy.is_os_proxy_pointing_to(port);

        let Some((base, secret)) = self.base_url_and_secret() else {
            if let Ok(mut snap) = self.snapshot.write() {
                snap.system_proxy_enabled = os_proxy_on;
            }
            return Ok(self.snapshot());
        };
        let auth = format!("Bearer {secret}");

        let resp: JsonValue = Self::local_agent()
            .get(&format!("{base}/proxies"))
            .set("Authorization", &auth)
            .timeout(Duration::from_secs(3))
            .call()
            .map_err(|e| format!("query /proxies failed: {e}"))?
            .into_json()
            .map_err(|e| format!("parse /proxies json failed: {e}"))?;

        let Some(proxies_obj) = resp.get("proxies").and_then(|v| v.as_object()) else {
            return Ok(self.snapshot());
        };

        let mut groups = Vec::new();
        for (name, val) in proxies_obj {
            let gtype = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if !matches!(gtype, "Selector" | "URLTest" | "Fallback") {
                continue;
            }
            if name == "GLOBAL" {
                continue;
            }
            let selected = val
                .get("now")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let all_names: Vec<String> = val
                .get("all")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(ToString::to_string))
                        .collect()
                })
                .unwrap_or_default();

            let mut nodes = Vec::new();
            for node_name in all_names {
                let node_val = proxies_obj.get(&node_name);
                let ptype = node_val
                    .and_then(|v| v.get("type"))
                    .and_then(|v| v.as_str())
                    .map(normalize_protocol)
                    .unwrap_or_else(|| "PROXY".to_string());
                let delay = node_val
                    .and_then(|v| v.get("history"))
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.last())
                    .and_then(|h| h.get("delay"))
                    .and_then(|d| d.as_u64())
                    .filter(|&d| d > 0)
                    .map(|d| d as u32);
                nodes.push(ProxyNode {
                    name: node_name,
                    protocol_type: ptype,
                    delay_ms: delay,
                });
            }

            groups.push(ProxyGroup {
                name: name.clone(),
                group_type: gtype.to_string(),
                selected,
                nodes,
            });
        }

        groups.sort_by(|a, b| {
            let a_sel = a.group_type == "Selector";
            let b_sel = b.group_type == "Selector";
            b_sel.cmp(&a_sel).then_with(|| a.name.cmp(&b.name))
        });

        if let Ok(mut snap) = self.snapshot.write() {
            snap.is_running = Self::is_port_listening(port);
            snap.system_proxy_enabled = os_proxy_on;
            if let Some(first) = groups.first() {
                snap.primary_group_name = first.name.clone();
            }
            snap.groups = groups;
        }
        Ok(self.snapshot())
    }

    pub fn test_group_delays(&self, group: &str) -> Result<InternetSnapshot, String> {
        let Some((base, secret)) = self.base_url_and_secret() else {
            return Ok(self.snapshot());
        };
        let encoded = urlencoding::encode(group);
        let url = format!(
            "{base}/group/{encoded}/delay?timeout=5000&url=https://www.gstatic.com/generate_204"
        );
        let _ = Self::local_agent()
            .get(&url)
            .set("Authorization", &format!("Bearer {secret}"))
            .timeout(Duration::from_secs(8))
            .call();
        self.refresh_from_controller()
    }

    pub fn get_connections(&self) -> Result<ConnectionsSnapshot, String> {
        let Some((base, secret)) = self.base_url_and_secret() else {
            return Ok(ConnectionsSnapshot::default());
        };
        let resp: JsonValue = Self::local_agent()
            .get(&format!("{base}/connections"))
            .set("Authorization", &format!("Bearer {secret}"))
            .timeout(Duration::from_secs(3))
            .call()
            .map_err(|e| format!("查询连接列表失败: {e}"))?
            .into_json()
            .map_err(|e| format!("解析连接列表失败: {e}"))?;

        let download_total = resp
            .get("downloadTotal")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let upload_total = resp
            .get("uploadTotal")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);

        let mut items = Vec::new();
        if let Some(arr) = resp.get("connections").and_then(|v| v.as_array()) {
            for c in arr.iter().take(120) {
                let id = c.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let meta = c.get("metadata");
                let host_raw = meta
                    .and_then(|m| m.get("host"))
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .or_else(|| meta.and_then(|m| m.get("destinationIP")).and_then(|v| v.as_str()))
                    .unwrap_or("-");
                let port = meta
                    .and_then(|m| m.get("destinationPort"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let host = if port.is_empty() {
                    host_raw.to_string()
                } else {
                    format!("{host_raw}:{port}")
                };
                let network = meta
                    .and_then(|m| m.get("network"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("tcp")
                    .to_ascii_uppercase();
                let rule_type = c.get("rule").and_then(|v| v.as_str()).unwrap_or("");
                let rule_payload = c.get("rulePayload").and_then(|v| v.as_str()).unwrap_or("");
                let rule = if rule_payload.is_empty() {
                    rule_type.to_string()
                } else {
                    format!("{rule_type}({rule_payload})")
                };
                let chain = c
                    .get("chains")
                    .and_then(|v| v.as_array())
                    .map(|ch| {
                        ch.iter()
                            .rev()
                            .filter_map(|x| x.as_str())
                            .collect::<Vec<_>>()
                            .join(" → ")
                    })
                    .unwrap_or_default();
                let upload = c.get("upload").and_then(|v| v.as_u64()).unwrap_or(0);
                let download = c.get("download").and_then(|v| v.as_u64()).unwrap_or(0);
                items.push(ActiveConnectionItem {
                    id,
                    host,
                    network,
                    rule,
                    chain,
                    upload,
                    download,
                });
            }
        }

        Ok(ConnectionsSnapshot {
            download_total,
            upload_total,
            connections: items,
        })
    }

    pub fn close_all_connections(&self) -> Result<(), String> {
        let Some((base, secret)) = self.base_url_and_secret() else {
            return Ok(());
        };
        Self::local_agent()
            .delete(&format!("{base}/connections"))
            .set("Authorization", &format!("Bearer {secret}"))
            .timeout(Duration::from_secs(3))
            .call()
            .map_err(|e| format!("断开连接失败: {e}"))?;
        Ok(())
    }

    pub fn get_rules(&self, custom_rules: &[CustomRule]) -> Result<Vec<ActiveRuleItem>, String> {
        let is_custom_match = |rtype: &str, payload: &str| -> bool {
            custom_rules.iter().any(|c| {
                c.enabled
                    && c.rule_type.eq_ignore_ascii_case(rtype)
                    && c.payload.trim().eq_ignore_ascii_case(payload.trim())
            })
        };

        if let Some((base, secret)) = self.base_url_and_secret() {
            if let Ok(resp) = Self::local_agent()
                .get(&format!("{base}/rules"))
                .set("Authorization", &format!("Bearer {secret}"))
                .timeout(Duration::from_secs(3))
                .call()
            {
                if let Ok(json) = resp.into_json::<JsonValue>() {
                    if let Some(arr) = json.get("rules").and_then(|v| v.as_array()) {
                        let items = arr
                            .iter()
                            .map(|r| {
                                let rule_type = r
                                    .get("type")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                let payload = r
                                    .get("payload")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                let proxy = r
                                    .get("proxy")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                let is_custom = is_custom_match(&rule_type, &payload);
                                ActiveRuleItem {
                                    rule_type,
                                    payload,
                                    proxy,
                                    is_custom,
                                }
                            })
                            .collect();
                        return Ok(items);
                    }
                }
            }
        }

        // Fallback: parse `runtime.yaml` directly if controller is offline
        let runtime_path = self.work_dir.join("mihomo").join("runtime.yaml");
        let Ok(raw) = std::fs::read_to_string(&runtime_path) else {
            return Ok(Vec::new());
        };
        let Ok(doc) = serde_yaml::from_str::<serde_yaml::Value>(&raw) else {
            return Ok(Vec::new());
        };
        let mut out = Vec::new();
        if let Some(seq) = doc.get("rules").and_then(|v| v.as_sequence()) {
            for item in seq {
                if let Some(line) = item.as_str() {
                    let parts: Vec<&str> = line.split(',').map(str::trim).collect();
                    if parts.len() >= 2 {
                        let rule_type = parts[0].to_string();
                        let (payload, proxy) = if parts.len() == 2 {
                            (String::new(), parts[1].to_string())
                        } else {
                            (parts[1].to_string(), parts[2].to_string())
                        };
                        let is_custom = is_custom_match(&rule_type, &payload);
                        out.push(ActiveRuleItem {
                            rule_type,
                            payload,
                            proxy,
                            is_custom,
                        });
                    }
                }
            }
        }
        Ok(out)
    }

    fn stop_child_only(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut c) = guard.take() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }
}

impl InternetProvider for MihomoInternetProvider {
    fn kind(&self) -> &'static str {
        "mihomo"
    }

    fn display_name(&self) -> &'static str {
        "mihomo"
    }

    fn snapshot(&self) -> InternetSnapshot {
        self.snapshot
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    fn start(&self, subscription_yaml_path: &str, hints: &CoexistenceHints) -> Result<(), String> {
        self.start_with_guard(subscription_yaml_path, hints, &LeakGuardConfig::default())
    }

    fn stop(&self) {
        self.stop_child_only();
        self.system_proxy.restore_if_owned();
        if let Ok(mut snap) = self.snapshot.write() {
            snap.is_running = false;
            snap.system_proxy_enabled = false;
        }
    }

    fn set_mode(&self, mode: ProxyMode) -> Result<(), String> {
        if let Some((base, secret)) = self.base_url_and_secret() {
            let mode_str = match mode {
                ProxyMode::Rule => "rule",
                ProxyMode::Global => "global",
                ProxyMode::Direct => "direct",
            };
            Self::local_agent()
                .patch(&format!("{base}/configs"))
                .set("Authorization", &format!("Bearer {secret}"))
                .timeout(Duration::from_secs(3))
                .send_json(serde_json::json!({ "mode": mode_str }))
                .map_err(|e| format!("切换分流模式失败: {e}"))?;
        }
        if let Ok(mut snap) = self.snapshot.write() {
            snap.mode = mode;
        }
        Ok(())
    }

    fn set_system_proxy(&self, enabled: bool) -> Result<(), String> {
        let port = self.snapshot().mixed_port;
        if enabled {
            if !Self::is_port_listening(port) {
                return Err(format!("外网内核尚未监听端口 :{port}，请先在「设置 → 外网」导入或更新订阅"));
            }
            self.system_proxy.enable(port)?;
        } else {
            self.system_proxy.disable()?;
        }
        if let Ok(mut snap) = self.snapshot.write() {
            snap.system_proxy_enabled = enabled;
        }
        Ok(())
    }

    fn set_tun(&self, enabled: bool) -> Result<(), String> {
        let Some((base, secret)) = self.base_url_and_secret() else {
            return Err("外网内核尚未运行，请先在「设置 → 外网」导入订阅".to_string());
        };
        let auth = format!("Bearer {secret}");
        Self::local_agent()
            .patch(&format!("{base}/configs"))
            .set("Authorization", &auth)
            .timeout(Duration::from_secs(4))
            .send_json(serde_json::json!({
                "tun": {
                    "enable": enabled,
                    "stack": "system",
                    "auto-route": true,
                    "auto-detect-interface": true,
                    "dns-hijack": ["any:53"]
                }
            }))
            .map_err(|e| format!("切换 TUN 失败（可能需要管理员权限）: {e}"))?;

        if enabled {
            std::thread::sleep(Duration::from_millis(250));
            if let Ok(resp) = Self::local_agent()
                .get(&format!("{base}/configs"))
                .set("Authorization", &auth)
                .timeout(Duration::from_secs(3))
                .call()
            {
                if let Ok(cfg_json) = resp.into_json::<JsonValue>() {
                    let actual = cfg_json
                        .get("tun")
                        .and_then(|t| t.get("enable"))
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    if !actual {
                        return Err(
                            "开启 TUN 需要以管理员/root 权限运行（日常使用开启「系统代理」即可）"
                                .to_string(),
                        );
                    }
                }
            }
        }

        if let Ok(mut snap) = self.snapshot.write() {
            snap.tun_enabled = enabled;
        }
        Ok(())
    }

    fn select_node(&self, group: &str, node: &str) -> Result<(), String> {
        if let Some((base, secret)) = self.base_url_and_secret() {
            let encoded = urlencoding::encode(group);
            Self::local_agent()
                .put(&format!("{base}/proxies/{encoded}"))
                .set("Authorization", &format!("Bearer {secret}"))
                .timeout(Duration::from_secs(3))
                .send_json(serde_json::json!({ "name": node }))
                .map_err(|e| format!("切换节点失败: {e}"))?;
        }
        if let Ok(mut snap) = self.snapshot.write() {
            if let Some(g) = snap.groups.iter_mut().find(|g| g.name == group) {
                g.selected = node.to_string();
            }
        }
        Ok(())
    }

    fn apply_coexistence_hints(&self, hints: &CoexistenceHints) -> Result<(), String> {
        let sub = self.work_dir.join("mihomo").join("subscription.yaml");
        if sub.exists() {
            self.start(&sub.to_string_lossy(), hints)?;
        }
        Ok(())
    }
}

fn pick_free_port() -> Option<u16> {
    let listener = TcpListener::bind("127.0.0.1:0").ok()?;
    Some(listener.local_addr().ok()?.port())
}

fn generate_secret() -> String {
    const CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let mut rng = rand::thread_rng();
    (0..32)
        .map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char)
        .collect()
}

fn normalize_protocol(raw: &str) -> String {
    match raw.to_ascii_lowercase().as_str() {
        "shadowsocks" | "ss" => "SS".to_string(),
        "hysteria2" | "hy2" => "HY2".to_string(),
        "wireguard" | "wg" => "WG".to_string(),
        "urltest" => "AUTO".to_string(),
        other => other.to_ascii_uppercase(),
    }
}
