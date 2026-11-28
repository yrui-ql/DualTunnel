use crate::core::config_merger::merge_subscription_with_controller;
use crate::core::contracts::{
    CoexistenceHints, InternetProvider, InternetSnapshot, ProxyGroup, ProxyMode, ProxyNode,
};
use crate::core::leak_guard::LeakGuardConfig;
use crate::core::system_proxy::SystemProxyManager;
use rand::Rng;
use serde_json::Value as JsonValue;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

/// Route A managed `mihomo` (Clash Meta) InternetProvider.
/// Hosts `mihomo` directly with isolated config dir, random controller port & Bearer secret.
pub struct MihomoInternetProvider {
    work_dir: PathBuf,
    system_proxy: Arc<SystemProxyManager>,
    snapshot: RwLock<InternetSnapshot>,
    child: Mutex<Option<Child>>,
    controller_addr: RwLock<Option<String>>,
    controller_secret: RwLock<String>,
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
        }
    }

    pub fn set_mixed_port(&self, port: u16) {
        if let Ok(mut snap) = self.snapshot.write() {
            snap.mixed_port = port;
        }
    }

    fn locate_binary(&self) -> Option<PathBuf> {
        let bin_name = if cfg!(windows) { "mihomo.exe" } else { "mihomo" };
        let local = self.work_dir.join("bin").join(bin_name);
        if local.exists() {
            return Some(local);
        }
        None
    }

    fn base_url_and_secret(&self) -> Option<(String, String)> {
        let addr = self.controller_addr.read().ok()?.clone()?;
        let secret = self.controller_secret.read().ok()?.clone();
        Some((format!("http://{addr}"), secret))
    }

    pub fn start_with_guard(
        &self,
        subscription_yaml_path: &str,
        hints: &CoexistenceHints,
        leak_guard: &LeakGuardConfig,
    ) -> Result<(), String> {
        self.stop_child_only();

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
        let port = self.snapshot().mixed_port;
        merge_subscription_with_controller(
            Path::new(subscription_yaml_path),
            &runtime_path,
            hints,
            None,
            port,
            leak_guard,
            Some(&ctrl_addr),
            Some(&secret),
        )?;

        if let Some(bin) = self.locate_binary() {
            let mut cmd = Command::new(bin);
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

            let child = cmd.spawn().map_err(|e| format!("spawn mihomo failed: {e}"))?;
            if let Ok(mut guard) = self.child.lock() {
                *guard = Some(child);
            }

            // Wait briefly for controller API readiness
            for _ in 0..16 {
                std::thread::sleep(Duration::from_millis(150));
                if self.refresh_from_controller().is_ok() {
                    break;
                }
            }
        }

        if let Ok(mut snap) = self.snapshot.write() {
            snap.is_running = true;
        }
        Ok(())
    }

    pub fn refresh_from_controller(&self) -> Result<InternetSnapshot, String> {
        let Some((base, secret)) = self.base_url_and_secret() else {
            return Ok(self.snapshot());
        };
        let auth = format!("Bearer {secret}");

        let resp: JsonValue = ureq::get(&format!("{base}/proxies"))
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
            snap.is_running = true;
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
        let _ = ureq::get(&url)
            .set("Authorization", &format!("Bearer {secret}"))
            .timeout(Duration::from_secs(8))
            .call();
        self.refresh_from_controller()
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
        "mihomo (Clash Meta)"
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
            let _ = ureq::patch(&format!("{base}/configs"))
                .set("Authorization", &format!("Bearer {secret}"))
                .timeout(Duration::from_secs(3))
                .send_json(serde_json::json!({ "mode": mode_str }));
        }
        if let Ok(mut snap) = self.snapshot.write() {
            snap.mode = mode;
        }
        Ok(())
    }

    fn set_system_proxy(&self, enabled: bool) -> Result<(), String> {
        let port = self.snapshot().mixed_port;
        if enabled {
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
        ureq::patch(&format!("{base}/configs"))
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
            // Verify controller actually enabled TUN (requires elevated privileges on macOS/Windows)
            std::thread::sleep(Duration::from_millis(250));
            if let Ok(resp) = ureq::get(&format!("{base}/configs"))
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
                        return Err("开启 TUN 需要以管理员/root 权限运行（日常使用开启「系统代理」即可）".to_string());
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
            ureq::put(&format!("{base}/proxies/{encoded}"))
                .set("Authorization", &format!("Bearer {secret}"))
                .timeout(Duration::from_secs(3))
                .send_json(serde_json::json!({ "name": node }))
                .map_err(|e| format!("switch node failed: {e}"))?;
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
