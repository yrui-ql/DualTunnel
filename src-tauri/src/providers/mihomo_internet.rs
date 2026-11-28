use crate::core::config_merger::merge_subscription_to_runtime;
use crate::core::contracts::{CoexistenceHints, InternetProvider, InternetSnapshot, ProxyMode};
use crate::core::system_proxy::SystemProxyManager;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::{Arc, Mutex, RwLock};

/// Route A managed `mihomo` (Clash Meta) InternetProvider.
/// Hosts `mihomo` directly with isolated config dir and random controller secret.
pub struct MihomoInternetProvider {
    work_dir: PathBuf,
    system_proxy: Arc<SystemProxyManager>,
    snapshot: RwLock<InternetSnapshot>,
    child: Mutex<Option<Child>>,
}

impl MihomoInternetProvider {
    pub fn new(work_dir: PathBuf, system_proxy: Arc<SystemProxyManager>) -> Self {
        Self {
            work_dir,
            system_proxy,
            snapshot: RwLock::new(InternetSnapshot::default()),
            child: Mutex::new(None),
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
        let mihomo_dir = self.work_dir.join("mihomo");
        std::fs::create_dir_all(&mihomo_dir).map_err(|e| e.to_string())?;

        let runtime_path = mihomo_dir.join("runtime.yaml");
        let port = self.snapshot().mixed_port;
        merge_subscription_to_runtime(
            Path::new(subscription_yaml_path),
            &runtime_path,
            hints,
            None,
            port,
        )?;

        if let Some(bin) = self.locate_binary() {
            let child = Command::new(bin)
                .args([
                    "-d",
                    mihomo_dir.to_string_lossy().as_ref(),
                    "-f",
                    runtime_path.to_string_lossy().as_ref(),
                ])
                .spawn()
                .map_err(|e| format!("spawn mihomo failed: {e}"))?;
            if let Ok(mut guard) = self.child.lock() {
                *guard = Some(child);
            }
        }

        if let Ok(mut snap) = self.snapshot.write() {
            snap.is_running = true;
        }
        Ok(())
    }

    fn stop(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut c) = guard.take() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
        self.system_proxy.restore_if_owned();
        if let Ok(mut snap) = self.snapshot.write() {
            snap.is_running = false;
            snap.system_proxy_enabled = false;
        }
    }

    fn set_mode(&self, mode: ProxyMode) -> Result<(), String> {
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
        if let Ok(mut snap) = self.snapshot.write() {
            if enabled && !snap.tun_helper_installed {
                return Err("TUN 提权服务尚未安装".to_string());
            }
            snap.tun_enabled = enabled;
        }
        Ok(())
    }

    fn select_node(&self, group: &str, node: &str) -> Result<(), String> {
        if let Ok(mut snap) = self.snapshot.write() {
            if let Some(g) = snap.groups.iter_mut().find(|g| g.name == group) {
                g.selected = node.to_string();
            }
        }
        Ok(())
    }

    fn apply_coexistence_hints(&self, hints: &CoexistenceHints) -> Result<(), String> {
        let sub = self.work_dir.join("mihomo").join("subscription.yaml");
        let run = self.work_dir.join("mihomo").join("runtime.yaml");
        if sub.exists() {
            merge_subscription_to_runtime(&sub, &run, hints, None, self.snapshot().mixed_port)?;
        }
        Ok(())
    }
}
