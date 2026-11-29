pub mod core;
pub mod extensions;
pub mod providers;

use crate::core::autostart::{is_autostart_enabled, set_autostart};
use crate::core::config_store::{AppConfig, ConfigStore, CustomRule, ImportStrategy};
use crate::core::contracts::{
    CoexistenceHints, InternetProvider, InternetSnapshot, IntranetProviderDescriptor, NetworkEnv,
    PasswordRetention, ProxyMode, TunnelState,
};
use crate::core::leak_guard::{
    evaluate_exit_country, should_auto_restore_system_proxy, ExitCheckDecision,
};
use crate::core::log_sanitizer::sanitize_line;
use crate::core::log_store::{LogCategory, LogStore, RuntimeLogEntry};
use crate::core::network_sense::sense_network;
use crate::core::orchestrator::CoexistenceOrchestrator;
use crate::core::secret_store::{SecretStatus, SecretStore};
use crate::core::subscription_store::{
    atomic_update_subscription, compile_enabled_subscriptions, delete_profile_yaml,
    rollback_subscription, save_profile_yaml, validate_subscription_yaml, SubscriptionKind,
    SubscriptionProfile,
};
use crate::core::system_proxy::SystemProxyManager;
use crate::providers::mihomo_internet::{ActiveRuleItem, ConnectionsSnapshot, MihomoInternetProvider};
use chrono::Utc;
use directories::ProjectDirs;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, RwLock,
};
use std::time::{Duration, Instant};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, State,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub struct AppState {
    pub data_dir: PathBuf,
    pub config_store: ConfigStore,
    pub secret_store: Arc<SecretStore>,
    pub system_proxy: Arc<SystemProxyManager>,
    pub mihomo: Arc<MihomoInternetProvider>,
    pub registry: Arc<crate::core::contracts::ProviderRegistry>,
    pub orchestrator: CoexistenceOrchestrator,
    pub logs: Arc<LogStore>,
    pub config: Arc<RwLock<AppConfig>>,
    pub sub_refresh_busy: Arc<AtomicBool>,
    pub last_shown_at: Mutex<Option<Instant>>,
}

fn resolve_app_data_dir() -> PathBuf {
    if let Some(proj) = ProjectDirs::from("com", "dualtunnel", "DualTunnel") {
        return proj.data_local_dir().to_path_buf();
    }
    std::env::temp_dir().join("DualTunnel")
}

fn resolve_downloads_dir(fallback: &PathBuf) -> PathBuf {
    #[cfg(target_os = "windows")]
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let dl = PathBuf::from(profile).join("Downloads");
        if dl.exists() {
            return dl;
        }
    }
    #[cfg(target_os = "macos")]
    if let Ok(home) = std::env::var("HOME") {
        let dl = PathBuf::from(home).join("Downloads");
        if dl.exists() {
            return dl;
        }
    }
    fallback.clone()
}

#[tauri::command]
fn get_config(state: State<'_, AppState>) -> AppConfig {
    state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh())
}

fn notify_state_changed(app: &tauri::AppHandle) {
    let _ = app.emit("state-changed", ());
}

#[tauri::command]
async fn save_config(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    config: AppConfig,
) -> Result<(), String> {
    let prev = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());

    state.config_store.save(&config)?;
    if let Ok(mut guard) = state.config.write() {
        *guard = config.clone();
    }

    let port_changed = prev.internet.mixed_port != config.internet.mixed_port;
    let guard_changed = prev.internet.leak_guard != config.internet.leak_guard
        || prev.internet.custom_rules != config.internet.custom_rules
        || prev.internet.china_direct_guard != config.internet.china_direct_guard;
    if port_changed || guard_changed {
        state.mihomo.set_mixed_port(config.internet.mixed_port);
        let sub_path = state.data_dir.join("mihomo").join("subscription.yaml");
        if sub_path.exists() {
            let _ = state.mihomo.start_with_options(
                &sub_path.to_string_lossy(),
                &CoexistenceHints::default(),
                &config.internet.leak_guard,
                &config.internet.custom_rules,
                config.internet.china_direct_guard,
            );
            state.mihomo.restore_selected_nodes(&config.internet.selected_nodes);
            let _ = state.mihomo.set_mode(config.internet.proxy_mode);
            if state.mihomo.snapshot().system_proxy_enabled {
                let _ = state.mihomo.set_system_proxy(true);
            }
        }
    }

    state
        .logs
        .push(LogCategory::Proxy, format!("设置已保存（混合端口 :{}）", config.internet.mixed_port));
    notify_state_changed(&app);
    Ok(())
}

#[tauri::command]
fn export_config_json(
    state: State<'_, AppState>,
    include_subscription_url: bool,
) -> Result<String, String> {
    let cfg = get_config(state);
    ConfigStore::export_json(&cfg, include_subscription_url)
}

#[tauri::command]
async fn export_config_to_file(
    state: State<'_, AppState>,
    include_subscription_url: bool,
) -> Result<String, String> {
    let cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    let json = ConfigStore::export_json(&cfg, include_subscription_url)?;
    let dir = resolve_downloads_dir(&state.data_dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let out_path = dir.join("dualtunnel-config.json");
    std::fs::write(&out_path, json).map_err(|e| format!("导出配置文件失败: {e}"))?;
    let path_str = out_path.to_string_lossy().to_string();
    state
        .logs
        .push(LogCategory::Proxy, "已导出整机配置文件（不含密码）");
    Ok(path_str)
}

#[tauri::command]
async fn import_config_json(
    state: State<'_, AppState>,
    raw_json: String,
    strategy: ImportStrategy,
) -> Result<(AppConfig, usize), String> {
    let current = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    let (next, added) = ConfigStore::import_json(&current, &raw_json, strategy)?;
    state.config_store.save(&next)?;
    if let Ok(mut guard) = state.config.write() {
        *guard = next.clone();
    }
    state.logs.push(
        LogCategory::Proxy,
        format!("已导入配置文件（新增 {added} 项内网配置）"),
    );
    Ok((next, added))
}

#[tauri::command]
fn list_intranet_providers(state: State<'_, AppState>) -> Vec<IntranetProviderDescriptor> {
    state.registry.list_intranet_descriptors()
}

#[tauri::command]
fn save_profile_secret(
    state: State<'_, AppState>,
    profile_id: String,
    secret: String,
    retention: PasswordRetention,
) -> Result<(), String> {
    state
        .secret_store
        .save(&profile_id, &secret, retention, Utc::now())?;
    state.orchestrator.unlock_auth_circuit_breaker();
    state
        .logs
        .push(LogCategory::Intranet, "内网凭据已本地加密更新");
    Ok(())
}

#[tauri::command]
fn clear_profile_secret(state: State<'_, AppState>, profile_id: String) -> Result<(), String> {
    state.secret_store.clear(&profile_id)?;
    state
        .logs
        .push(LogCategory::Intranet, "已清除本地保存的内网密码");
    Ok(())
}

#[tauri::command]
fn get_secret_status(state: State<'_, AppState>, profile_id: String) -> SecretStatus {
    state.secret_store.load(&profile_id, Utc::now()).0
}

#[tauri::command]
async fn get_intranet_state(state: State<'_, AppState>) -> Result<TunnelState, String> {
    let cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    if let Some(active_id) = cfg.active_intranet_profile_id.as_deref() {
        if let Some(profile) = cfg.intranet_profiles.iter().find(|p| p.id == active_id) {
            let cached = state.orchestrator.current_state();
            if matches!(cached, TunnelState::Failed { .. }) {
                return Ok(cached);
            }
            if let Some(prov) = state.registry.get_intranet(&profile.provider_kind) {
                return Ok(prov.query_state());
            }
        }
    }
    Ok(state.orchestrator.current_state())
}

#[tauri::command]
async fn connect_intranet(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<TunnelState, String> {
    let cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .map_err(|_| "lock poisoned".to_string())?;
    let profile = cfg
        .intranet_profiles
        .iter()
        .find(|p| p.id == profile_id)
        .ok_or_else(|| "未找到该内网配置".to_string())?;

    state.logs.push(
        LogCategory::Intranet,
        format!("正在连接内网：{} ({})", profile.name, profile.provider_kind),
    );
    let next = state.orchestrator.connect_profile(profile, true);
    match &next {
        TunnelState::Connected { .. } => {
            state
                .logs
                .push(LogCategory::Intranet, format!("内网已连接：{}", profile.name));
        }
        TunnelState::Failed { reason, .. } => {
            state.logs.push(
                LogCategory::Intranet,
                format!("内网连接失败（{}）：{reason}", profile.name),
            );
        }
        _ => {}
    }
    Ok(next)
}

#[tauri::command]
async fn disconnect_intranet(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<TunnelState, String> {
    let cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .map_err(|_| "lock poisoned".to_string())?;
    let profile = cfg
        .intranet_profiles
        .iter()
        .find(|p| p.id == profile_id)
        .ok_or_else(|| "未找到该内网配置".to_string())?;
    let next = state.orchestrator.disconnect_profile(profile);
    state
        .logs
        .push(LogCategory::Intranet, format!("内网已断开：{}", profile.name));
    Ok(next)
}

#[tauri::command]
async fn probe_network_env(state: State<'_, AppState>) -> Result<NetworkEnv, String> {
    let cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    let active = cfg
        .active_intranet_profile_id
        .as_deref()
        .and_then(|id| cfg.intranet_profiles.iter().find(|p| p.id == id));
    let sensed = match active {
        Some(p) => sense_network(p, None, state.orchestrator.current_state().is_connected()),
        None => NetworkEnv::Unknown,
    };
    let summary = match &sensed {
        NetworkEnv::Intranet { reason, .. } => format!("网络检测：已在内网（{reason}）"),
        NetworkEnv::External => "网络检测：当前为外网环境".to_string(),
        NetworkEnv::Offline => "网络检测：当前离线".to_string(),
        NetworkEnv::Unknown => "网络检测：就绪（未配置内网探测项）".to_string(),
    };
    // Avoid spamming duplicate sense logs on focus unless empty or manual
    let existing = state.logs.list();
    if existing.last().map(|l| l.msg.as_str()) != Some(summary.as_str()) {
        state.logs.push(LogCategory::Sense, summary);
    }
    Ok(sensed)
}

#[tauri::command]
async fn get_internet_snapshot(state: State<'_, AppState>) -> Result<InternetSnapshot, String> {
    let _ = state.mihomo.refresh_from_controller();
    Ok(state.mihomo.snapshot())
}

#[tauri::command]
async fn select_proxy_node(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    group: String,
    node: String,
) -> Result<InternetSnapshot, String> {
    state.mihomo.select_node(&group, &node)?;
    if let Ok(mut guard) = state.config.write() {
        guard.internet.selected_nodes.insert(group.clone(), node.clone());
        let _ = state.config_store.save(&guard);
    }
    state
        .logs
        .push(LogCategory::Proxy, format!("外网切换节点：{group} → {node}"));
    notify_state_changed(&app);
    Ok(state.mihomo.snapshot())
}

#[tauri::command]
async fn test_proxy_group_delays(
    state: State<'_, AppState>,
    group: String,
) -> Result<InternetSnapshot, String> {
    state
        .logs
        .push(LogCategory::Proxy, format!("正在测速分组：{group}…"));
    let snap = state.mihomo.test_group_delays(&group)?;
    state
        .logs
        .push(LogCategory::Proxy, format!("分组测速完成：{group}"));
    Ok(snap)
}

#[tauri::command]
async fn set_proxy_mode(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    mode: ProxyMode,
) -> Result<(), String> {
    state
        .registry
        .get_internet("mihomo")
        .ok_or_else(|| "外网内核未注册".to_string())?
        .set_mode(mode)?;

    if let Ok(mut guard) = state.config.write() {
        guard.internet.proxy_mode = mode;
        let _ = state.config_store.save(&guard);
    }
    let label = match mode {
        ProxyMode::Rule => "规则",
        ProxyMode::Global => "全局",
        ProxyMode::Direct => "直连",
    };
    state
        .logs
        .push(LogCategory::Proxy, format!("外网分流模式切换为：{label}"));
    notify_state_changed(&app);
    Ok(())
}

#[tauri::command]
async fn set_system_proxy(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<(), String> {
    let port = state.mihomo.snapshot().mixed_port;
    if enabled && !MihomoInternetProvider::is_port_listening(port) {
        let sub_path = state.data_dir.join("mihomo").join("subscription.yaml");
        if !sub_path.exists() {
            return Err("尚未配置外网订阅，请先在「管理 → 订阅」添加订阅".to_string());
        }
        let cfg = state
            .config
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| AppConfig::fresh());
        state.mihomo.set_mixed_port(cfg.internet.mixed_port);
        state.mihomo.start_with_options(
            &sub_path.to_string_lossy(),
            &CoexistenceHints::default(),
            &cfg.internet.leak_guard,
            &cfg.internet.custom_rules,
            cfg.internet.china_direct_guard,
        )?;
        state.mihomo.restore_selected_nodes(&cfg.internet.selected_nodes);
        let _ = state.mihomo.set_mode(cfg.internet.proxy_mode);
    }

    state
        .registry
        .get_internet("mihomo")
        .ok_or_else(|| "外网内核未注册".to_string())?
        .set_system_proxy(enabled)?;

    let port = state.mihomo.snapshot().mixed_port;
    if let Ok(mut guard) = state.config.write() {
        guard.internet.system_proxy_enabled = enabled;
        let _ = state.config_store.save(&guard);
    }
    state.logs.push(
        LogCategory::Proxy,
        if enabled {
            format!("系统代理已开启 (127.0.0.1:{port})")
        } else {
            "系统代理已关闭".to_string()
        },
    );
    notify_state_changed(&app);
    Ok(())
}

#[tauri::command]
async fn set_tun_mode(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    let res = state
        .registry
        .get_internet("mihomo")
        .ok_or_else(|| "外网内核未注册".to_string())?
        .set_tun(enabled);

    match &res {
        Ok(()) => {
            if let Ok(mut guard) = state.config.write() {
                guard.internet.tun_enabled = enabled;
                let _ = state.config_store.save(&guard);
            }
            state.logs.push(
                LogCategory::Proxy,
                if enabled { "TUN 模式已开启" } else { "TUN 模式已关闭" },
            );
        }
        Err(err) => {
            state
                .logs
                .push(LogCategory::Proxy, format!("TUN 模式未开启：{err}"));
        }
    }
    res
}

#[tauri::command]
async fn reset_system_proxy(state: State<'_, AppState>) -> Result<(), String> {
    state.system_proxy.disable()?;
    if let Ok(mut guard) = state.config.write() {
        guard.internet.system_proxy_enabled = false;
        let _ = state.config_store.save(&guard);
    }
    state
        .logs
        .push(LogCategory::Proxy, "已手动重置系统代理");
    Ok(())
}

#[tauri::command]
fn get_runtime_logs(state: State<'_, AppState>) -> Vec<RuntimeLogEntry> {
    state.logs.list()
}

#[tauri::command]
fn clear_runtime_logs(state: State<'_, AppState>) {
    state.logs.clear();
}

#[tauri::command]
fn sanitize_logs_for_export(lines: Vec<String>) -> Vec<String> {
    lines.into_iter().map(|l| sanitize_line(&l, true)).collect()
}

#[tauri::command]
fn evaluate_exit_ip_country(state: State<'_, AppState>, country_code: String) -> ExitCheckDecision {
    let cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    evaluate_exit_country(&cfg.internet.leak_guard, &country_code)
}

#[tauri::command]
async fn update_subscription_yaml(
    state: State<'_, AppState>,
    raw_yaml: String,
) -> Result<(usize, InternetSnapshot), String> {
    let mihomo_dir = state.data_dir.join("mihomo");
    let count = atomic_update_subscription(&mihomo_dir, &raw_yaml)?;
    let cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    state.mihomo.set_mixed_port(cfg.internet.mixed_port);
    let sub_path = mihomo_dir.join("subscription.yaml");
    if let Err(err) = state.mihomo.start_with_guard(
        &sub_path.to_string_lossy(),
        &CoexistenceHints::default(),
        &cfg.internet.leak_guard,
    ) {
        state
            .logs
            .push(LogCategory::Proxy, format!("导入 YAML 后启动内核失败：{err}"));
    } else {
        state
            .logs
            .push(LogCategory::Proxy, format!("已导入本地 YAML 配置（共 {count} 个节点）"));
    }
    Ok((count, state.mihomo.snapshot()))
}

#[tauri::command]
async fn pull_subscription_url(
    state: State<'_, AppState>,
    url: String,
) -> Result<(usize, InternetSnapshot), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("订阅地址不能为空".to_string());
    }
    state
        .logs
        .push(LogCategory::Proxy, "正在拉取远程外网订阅…");

    let resp = ureq::get(trimmed)
        .set("User-Agent", "clash-verge/v1.7.7 mihomo/1.19")
        .timeout(std::time::Duration::from_secs(15))
        .call()
        .map_err(|e| {
            let msg = format!("拉取订阅失败: {e}");
            state.logs.push(LogCategory::Proxy, &msg);
            msg
        })?;
    let body = resp
        .into_string()
        .map_err(|e| format!("读取订阅响应失败: {e}"))?;

    let mihomo_dir = state.data_dir.join("mihomo");
    let count = atomic_update_subscription(&mihomo_dir, &body)?;

    let mut cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    cfg.internet.subscription_url = trimmed.to_string();
    state.config_store.save(&cfg)?;
    if let Ok(mut guard) = state.config.write() {
        *guard = cfg.clone();
    }

    state.mihomo.set_mixed_port(cfg.internet.mixed_port);
    let sub_path = mihomo_dir.join("subscription.yaml");
    let _ = state.mihomo.start_with_guard(
        &sub_path.to_string_lossy(),
        &CoexistenceHints::default(),
        &cfg.internet.leak_guard,
    );
    state
        .logs
        .push(LogCategory::Proxy, format!("远程订阅更新成功（共 {count} 个节点）"));
    Ok((count, state.mihomo.snapshot()))
}

#[tauri::command]
fn rollback_subscription_yaml(state: State<'_, AppState>) -> Result<String, String> {
    let path = rollback_subscription(&state.data_dir.join("mihomo"))?;
    state
        .logs
        .push(LogCategory::Proxy, "已回滚至上一版可用订阅");
    Ok(path.to_string_lossy().to_string())
}

fn fetch_remote_subscription_text(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("订阅地址不能为空".to_string());
    }
    let resp = ureq::get(trimmed)
        .set("User-Agent", "clash-verge/v2.0.0 mihomo/1.19.34")
        .timeout(std::time::Duration::from_secs(18))
        .call()
        .map_err(|e| format!("拉取订阅失败: {e}"))?;
    resp.into_string()
        .map_err(|e| format!("读取订阅响应失败: {e}"))
}

fn recompile_and_reload_engine(
    data_dir: &PathBuf,
    cfg: &AppConfig,
    mihomo: &Arc<MihomoInternetProvider>,
    logs: &Arc<LogStore>,
) -> Result<usize, String> {
    let mihomo_dir = data_dir.join("mihomo");
    let total_nodes = compile_enabled_subscriptions(&mihomo_dir, &cfg.internet.subscriptions)?;
    mihomo.set_mixed_port(cfg.internet.mixed_port);
    let sub_path = mihomo_dir.join("subscription.yaml");
    mihomo.start_with_options(
        &sub_path.to_string_lossy(),
        &CoexistenceHints::default(),
        &cfg.internet.leak_guard,
        &cfg.internet.custom_rules,
        cfg.internet.china_direct_guard,
    )?;
    mihomo.restore_selected_nodes(&cfg.internet.selected_nodes);
    let _ = mihomo.set_mode(cfg.internet.proxy_mode);
    if mihomo.snapshot().system_proxy_enabled {
        let _ = mihomo.set_system_proxy(true);
    }
    logs.push(
        LogCategory::Proxy,
        format!("已合并启用订阅并重载内核（共 {total_nodes} 个节点）"),
    );
    Ok(total_nodes)
}

fn refresh_subscription_by_id_inner(
    data_dir: &PathBuf,
    config_lock: &Arc<RwLock<AppConfig>>,
    config_store: &ConfigStore,
    mihomo: &Arc<MihomoInternetProvider>,
    logs: &Arc<LogStore>,
    busy: &Arc<AtomicBool>,
    id: &str,
    trigger_label: &str,
) -> Result<(AppConfig, usize), String> {
    if busy.swap(true, Ordering::SeqCst) {
        return Err("已有订阅正在更新，请稍候".to_string());
    }
    let result = (|| {
        let mut cfg = config_lock
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| AppConfig::fresh());
        let Some(idx) = cfg.internet.subscriptions.iter().position(|s| s.id == id) else {
            return Err("未找到指定订阅".to_string());
        };
        let sub = cfg.internet.subscriptions[idx].clone();
        if sub.kind != SubscriptionKind::Remote || sub.url.trim().is_empty() {
            return Err("本地订阅不支持远程拉取更新".to_string());
        }

        logs.push(
            LogCategory::Proxy,
            format!("正在{trigger_label}更新订阅：{}…", sub.name),
        );
        let body = fetch_remote_subscription_text(&sub.url)?;
        let mihomo_dir = data_dir.join("mihomo");
        let node_count = save_profile_yaml(&mihomo_dir, &sub.id, &body)?;

        cfg.internet.subscriptions[idx].node_count = node_count;
        cfg.internet.subscriptions[idx].last_updated_unix = Some(Utc::now().timestamp());
        config_store.save(&cfg)?;
        if let Ok(mut guard) = config_lock.write() {
            *guard = cfg.clone();
        }

        let total = if cfg.internet.subscriptions[idx].enabled {
            recompile_and_reload_engine(data_dir, &cfg, mihomo, logs)?
        } else {
            node_count
        };
        Ok((cfg, total))
    })();
    busy.store(false, Ordering::SeqCst);
    result
}

#[tauri::command]
async fn add_subscription(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    name: String,
    url: String,
    update_interval_hours: u32,
) -> Result<(AppConfig, usize), String> {
    let trimmed_url = url.trim().to_string();
    let body = fetch_remote_subscription_text(&trimmed_url)?;
    let id = format!("sub-{}", Utc::now().timestamp_millis());
    let display_name = if name.trim().is_empty() {
        format!("订阅 {}", Utc::now().format("%m-%d"))
    } else {
        name.trim().to_string()
    };

    let mihomo_dir = state.data_dir.join("mihomo");
    let node_count = save_profile_yaml(&mihomo_dir, &id, &body)?;

    let mut cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    cfg.internet.subscriptions.push(SubscriptionProfile {
        id,
        name: display_name.clone(),
        url: trimmed_url.clone(),
        kind: SubscriptionKind::Remote,
        enabled: true,
        update_interval_hours,
        last_updated_unix: Some(Utc::now().timestamp()),
        node_count,
    });
    if cfg.internet.subscription_url.is_empty() {
        cfg.internet.subscription_url = trimmed_url;
    }
    state.config_store.save(&cfg)?;
    if let Ok(mut guard) = state.config.write() {
        *guard = cfg.clone();
    }

    let total = recompile_and_reload_engine(&state.data_dir, &cfg, &state.mihomo, &state.logs)?;
    state.logs.push(
        LogCategory::Proxy,
        format!("已添加订阅「{display_name}」（{node_count} 个节点）"),
    );
    notify_state_changed(&app);
    Ok((cfg, total))
}

#[tauri::command]
async fn import_local_subscription(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    name: String,
    raw_yaml: String,
) -> Result<(AppConfig, usize), String> {
    let id = format!("local-{}", Utc::now().timestamp_millis());
    let display_name = if name.trim().is_empty() {
        "本地配置".to_string()
    } else {
        name.trim().to_string()
    };
    let mihomo_dir = state.data_dir.join("mihomo");
    let node_count = save_profile_yaml(&mihomo_dir, &id, &raw_yaml)?;

    let mut cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    cfg.internet.subscriptions.push(SubscriptionProfile {
        id,
        name: display_name.clone(),
        url: String::new(),
        kind: SubscriptionKind::Local,
        enabled: true,
        update_interval_hours: 0,
        last_updated_unix: Some(Utc::now().timestamp()),
        node_count,
    });
    state.config_store.save(&cfg)?;
    if let Ok(mut guard) = state.config.write() {
        *guard = cfg.clone();
    }

    let total = recompile_and_reload_engine(&state.data_dir, &cfg, &state.mihomo, &state.logs)?;
    state.logs.push(
        LogCategory::Proxy,
        format!("已导入本地订阅「{display_name}」（{node_count} 个节点）"),
    );
    notify_state_changed(&app);
    Ok((cfg, total))
}

#[tauri::command]
async fn refresh_subscription(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(AppConfig, usize), String> {
    let res = refresh_subscription_by_id_inner(
        &state.data_dir,
        &state.config,
        &state.config_store,
        &state.mihomo,
        &state.logs,
        &state.sub_refresh_busy,
        &id,
        "手动",
    );
    if res.is_ok() {
        notify_state_changed(&app);
    }
    res
}

#[tauri::command]
async fn refresh_all_subscriptions(
    state: State<'_, AppState>,
) -> Result<(AppConfig, usize), String> {
    let remote_ids: Vec<String> = state
        .config
        .read()
        .map(|g| {
            g.internet
                .subscriptions
                .iter()
                .filter(|s| s.enabled && s.kind == SubscriptionKind::Remote && !s.url.trim().is_empty())
                .map(|s| s.id.clone())
                .collect()
        })
        .unwrap_or_default();

    if remote_ids.is_empty() {
        return Err("没有可更新的远程订阅".to_string());
    }

    let mut updated_ok = 0usize;
    let mut last_err: Option<String> = None;
    for id in remote_ids {
        match refresh_subscription_by_id_inner(
            &state.data_dir,
            &state.config,
            &state.config_store,
            &state.mihomo,
            &state.logs,
            &state.sub_refresh_busy,
            &id,
            "批量",
        ) {
            Ok(_) => updated_ok += 1,
            Err(err) => last_err = Some(err),
        }
    }

    let cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    if updated_ok == 0 {
        return Err(last_err.unwrap_or_else(|| "全部订阅更新失败".to_string()));
    }
    Ok((cfg, updated_ok))
}

#[tauri::command]
async fn toggle_subscription(
    state: State<'_, AppState>,
    id: String,
    enabled: bool,
) -> Result<AppConfig, String> {
    let mut cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    if let Some(sub) = cfg.internet.subscriptions.iter_mut().find(|s| s.id == id) {
        sub.enabled = enabled;
    } else {
        return Err("未找到指定订阅".to_string());
    }
    state.config_store.save(&cfg)?;
    if let Ok(mut guard) = state.config.write() {
        *guard = cfg.clone();
    }
    if cfg.internet.subscriptions.iter().any(|s| s.enabled) {
        let _ = recompile_and_reload_engine(&state.data_dir, &cfg, &state.mihomo, &state.logs);
    }
    Ok(cfg)
}

#[tauri::command]
async fn update_subscription_schedule(
    state: State<'_, AppState>,
    id: String,
    update_interval_hours: u32,
) -> Result<AppConfig, String> {
    let mut cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    if let Some(sub) = cfg.internet.subscriptions.iter_mut().find(|s| s.id == id) {
        sub.update_interval_hours = update_interval_hours;
    } else {
        return Err("未找到指定订阅".to_string());
    }
    state.config_store.save(&cfg)?;
    if let Ok(mut guard) = state.config.write() {
        *guard = cfg.clone();
    }
    Ok(cfg)
}

#[tauri::command]
async fn delete_subscription(state: State<'_, AppState>, id: String) -> Result<AppConfig, String> {
    let mut cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    cfg.internet.subscriptions.retain(|s| s.id != id);
    delete_profile_yaml(&state.data_dir.join("mihomo"), &id);
    state.config_store.save(&cfg)?;
    if let Ok(mut guard) = state.config.write() {
        *guard = cfg.clone();
    }
    if cfg.internet.subscriptions.iter().any(|s| s.enabled) {
        let _ = recompile_and_reload_engine(&state.data_dir, &cfg, &state.mihomo, &state.logs);
    }
    Ok(cfg)
}

#[tauri::command]
async fn get_connections(state: State<'_, AppState>) -> Result<ConnectionsSnapshot, String> {
    state.mihomo.get_connections()
}

#[tauri::command]
async fn close_all_connections(state: State<'_, AppState>) -> Result<(), String> {
    state.mihomo.close_all_connections()?;
    state.logs.push(LogCategory::Proxy, "已断开全部活跃外网连接");
    Ok(())
}

fn reload_engine_for_rules(state: &State<'_, AppState>, cfg: &AppConfig) {
    let sub_path = state.data_dir.join("mihomo").join("subscription.yaml");
    if sub_path.exists() {
        let _ = state.mihomo.start_with_options(
            &sub_path.to_string_lossy(),
            &CoexistenceHints::default(),
            &cfg.internet.leak_guard,
            &cfg.internet.custom_rules,
            cfg.internet.china_direct_guard,
        );
        state.mihomo.restore_selected_nodes(&cfg.internet.selected_nodes);
        let _ = state.mihomo.set_mode(cfg.internet.proxy_mode);
    }
}

#[tauri::command]
async fn get_active_rules(state: State<'_, AppState>) -> Result<Vec<ActiveRuleItem>, String> {
    let custom = state
        .config
        .read()
        .map(|g| g.internet.custom_rules.clone())
        .unwrap_or_default();
    state.mihomo.get_rules(&custom)
}

#[tauri::command]
async fn add_custom_rule(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    rule_type: String,
    payload: String,
    action: String,
) -> Result<AppConfig, String> {
    let rtype = rule_type.trim().to_ascii_uppercase();
    let trimmed_payload = payload.trim().to_string();
    let act = action.trim().to_ascii_uppercase();
    if trimmed_payload.is_empty() {
        return Err("规则匹配内容不能为空".to_string());
    }
    let mut cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    cfg.internet.custom_rules.insert(
        0,
        CustomRule {
            id: format!("rule-{}", Utc::now().timestamp_millis()),
            rule_type: rtype.clone(),
            payload: trimmed_payload.clone(),
            action: act.clone(),
            enabled: true,
        },
    );
    state.config_store.save(&cfg)?;
    if let Ok(mut guard) = state.config.write() {
        *guard = cfg.clone();
    }
    reload_engine_for_rules(&state, &cfg);
    state.logs.push(
        LogCategory::Proxy,
        format!("已添加自定义规则：{rtype},{trimmed_payload},{act}"),
    );
    notify_state_changed(&app);
    Ok(cfg)
}

#[tauri::command]
async fn toggle_custom_rule(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
    enabled: bool,
) -> Result<AppConfig, String> {
    let mut cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    if let Some(r) = cfg.internet.custom_rules.iter_mut().find(|r| r.id == id) {
        r.enabled = enabled;
    } else {
        return Err("未找到该自定义规则".to_string());
    }
    state.config_store.save(&cfg)?;
    if let Ok(mut guard) = state.config.write() {
        *guard = cfg.clone();
    }
    reload_engine_for_rules(&state, &cfg);
    notify_state_changed(&app);
    Ok(cfg)
}

#[tauri::command]
async fn delete_custom_rule(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<AppConfig, String> {
    let mut cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    cfg.internet.custom_rules.retain(|r| r.id != id);
    state.config_store.save(&cfg)?;
    if let Ok(mut guard) = state.config.write() {
        *guard = cfg.clone();
    }
    reload_engine_for_rules(&state, &cfg);
    state.logs.push(LogCategory::Proxy, "已删除自定义分流规则");
    notify_state_changed(&app);
    Ok(cfg)
}

#[tauri::command]
async fn set_china_direct_guard(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<AppConfig, String> {
    let mut cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    cfg.internet.china_direct_guard = enabled;
    state.config_store.save(&cfg)?;
    if let Ok(mut guard) = state.config.write() {
        *guard = cfg.clone();
    }
    reload_engine_for_rules(&state, &cfg);
    state.logs.push(
        LogCategory::Proxy,
        if enabled {
            "已开启国内常用站点直连兜底"
        } else {
            "已关闭国内常用站点直连兜底"
        },
    );
    notify_state_changed(&app);
    Ok(cfg)
}

#[tauri::command]
fn get_login_autostart() -> bool {
    is_autostart_enabled()
}

#[tauri::command]
fn set_login_autostart(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    set_autostart(enabled)?;
    state.logs.push(
        LogCategory::Proxy,
        if enabled { "已开启开机自启动" } else { "已关闭开机自启动" },
    );
    Ok(())
}

#[tauri::command]
fn get_data_dir(state: State<'_, AppState>) -> String {
    state.data_dir.to_string_lossy().to_string()
}

#[tauri::command]
fn open_data_dir(state: State<'_, AppState>) -> Result<(), String> {
    std::fs::create_dir_all(&state.data_dir).map_err(|e| e.to_string())?;
    let path_str = state.data_dir.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&path_str)
            .spawn()
            .map_err(|e| format!("open explorer failed: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path_str)
            .spawn()
            .map_err(|e| format!("open Finder failed: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
async fn minimize_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
async fn hide_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|e| e.to_string())
}

#[tauri::command]
async fn close_window(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        window.hide().map_err(|e| e.to_string())
    } else {
        window.close().map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle, state: State<'_, AppState>) {
    state.system_proxy.restore_if_owned();
    state.mihomo.stop();
    app.exit(0);
}

fn apply_platform_window_chrome<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
) -> tauri::WebviewWindowBuilder<'a, R, M> {
    #[cfg(target_os = "macos")]
    {
        builder
            .decorations(true)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(14.0, 17.0))
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder.decorations(false).transparent(true)
    }
}

fn build_main_window(app: &tauri::AppHandle) -> Result<(), String> {
    let builder = tauri::WebviewWindowBuilder::new(
        app,
        "main",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("DualTunnel")
    .inner_size(380.0, 412.0)
    .min_inner_size(364.0, 396.0)
    .skip_taskbar(true)
    .resizable(true)
    .center()
    .visible(true);

    apply_platform_window_chrome(builder)
        .build()
        .map_err(|e| format!("open main window failed: {e}"))?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn promote_windows_tray_icon() {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let script = r#"Get-ChildItem 'HKCU:\Control Panel\NotifyIconSettings' -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue; if ($p.ExecutablePath -like '*dualtunnel.exe') { Set-ItemProperty -Path $_.PSPath -Name IsPromoted -Value 1 -Type DWord -ErrorAction SilentlyContinue } }"#;
    let _ = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
}

// CRITICAL: Must be `async fn` so Windows WebView2 never deadlocks on the main UI thread (wry#583)
#[tauri::command]
async fn open_manage_window(app: tauri::AppHandle, tab: Option<String>) -> Result<(), String> {
    let target_tab = tab.unwrap_or_else(|| "subs".to_string());
    if let Some(win) = app.get_webview_window("manage") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_always_on_top(true);
        let _ = win.set_focus();
        let _ = win.set_always_on_top(false);
        let _ = app.emit("manage-tab", target_tab);
        return Ok(());
    }
    let url = format!("index.html?window=manage&tab={target_tab}");
    let builder = tauri::WebviewWindowBuilder::new(
        &app,
        "manage",
        tauri::WebviewUrl::App(url.into()),
    )
    .title("DualTunnel 管理")
    .inner_size(760.0, 520.0)
    .min_inner_size(680.0, 480.0)
    .resizable(true)
    .center();

    apply_platform_window_chrome(builder)
        .build()
        .map_err(|e| format!("open manage window failed: {e}"))?;
    Ok(())
}

#[tauri::command]
async fn open_settings_window(app: tauri::AppHandle) -> Result<(), String> {
    open_manage_window(app, Some("subs".to_string())).await
}

#[tauri::command]
async fn open_logs_window(app: tauri::AppHandle) -> Result<(), String> {
    open_manage_window(app, Some("conns".to_string())).await
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(st) = app.try_state::<AppState>() {
        if let Ok(mut guard) = st.last_shown_at.lock() {
            *guard = Some(Instant::now());
        }
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        // Temporarily toggle always-on-top so Windows never blocks bringing the window to foreground
        let _ = win.set_always_on_top(true);
        let _ = win.set_focus();
        let _ = win.set_always_on_top(false);
    }
}

fn toggle_main_window(app: &tauri::AppHandle) {
    let recently_shown = app
        .try_state::<AppState>()
        .and_then(|st| st.last_shown_at.lock().ok().and_then(|g| *g))
        .map(|t| t.elapsed() < Duration::from_millis(650))
        .unwrap_or(false);

    if recently_shown {
        // Absorb the 2nd click of a tray double-click so the window never flashes and disappears
        show_main_window(app);
        return;
    }

    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        let minimized = win.is_minimized().unwrap_or(false);
        let focused = win.is_focused().unwrap_or(false);
        if visible && !minimized && focused {
            let _ = win.hide();
        } else {
            show_main_window(app);
        }
    }
}

/// Extracts bundled `mihomo(.exe)` and GeoIP/GeoSite databases from the installer's
/// `resources` folder into `<data_dir>/` on startup so macOS & Windows work 100% standalone.
fn bootstrap_bundled_engine(app: &tauri::AppHandle, data_dir: &PathBuf) {
    let Ok(res_root) = app.path().resource_dir() else {
        return;
    };
    let candidates = [res_root.join("resources"), res_root];
    let bin_name = if cfg!(windows) { "mihomo.exe" } else { "mihomo" };
    let bin_dir = data_dir.join("bin");
    let mihomo_dir = data_dir.join("mihomo");
    let _ = std::fs::create_dir_all(&bin_dir);
    let _ = std::fs::create_dir_all(&mihomo_dir);

    for src_dir in &candidates {
        let src_bin = src_dir.join(bin_name);
        if src_bin.exists() {
            let dst_bin = bin_dir.join(bin_name);
            let should_copy = match (std::fs::metadata(&src_bin), std::fs::metadata(&dst_bin)) {
                (Ok(sm), Ok(dm)) => sm.len() != dm.len(),
                (Ok(_), Err(_)) => true,
                _ => false,
            };
            if should_copy {
                let _ = std::fs::copy(&src_bin, &dst_bin);
            }
            #[cfg(unix)]
            if dst_bin.exists() {
                use std::os::unix::fs::PermissionsExt;
                if let Ok(meta) = std::fs::metadata(&dst_bin) {
                    let mut perms = meta.permissions();
                    perms.set_mode(0o755);
                    let _ = std::fs::set_permissions(&dst_bin, perms);
                }
            }
        }

        for geo in ["Country.mmdb", "geoip.dat", "geosite.dat"] {
            let src_geo = src_dir.join(geo);
            let dst_geo = mihomo_dir.join(geo);
            if src_geo.exists() && !dst_geo.exists() {
                let _ = std::fs::copy(&src_geo, &dst_geo);
            }
        }
    }
}

fn migrate_legacy_subscription_if_needed(
    cfg: &mut AppConfig,
    data_dir: &PathBuf,
    config_store: &ConfigStore,
) {
    if !cfg.internet.subscriptions.is_empty() {
        return;
    }
    let mihomo_dir = data_dir.join("mihomo");
    let sub_path = mihomo_dir.join("subscription.yaml");
    if !sub_path.exists() {
        return;
    }
    if let Ok(raw) = std::fs::read_to_string(&sub_path) {
        if let Ok(node_count) = validate_subscription_yaml(&raw) {
            let id = "sub-default".to_string();
            if save_profile_yaml(&mihomo_dir, &id, &raw).is_ok() {
                let is_remote = !cfg.internet.subscription_url.trim().is_empty();
                cfg.internet.subscriptions.push(SubscriptionProfile {
                    id,
                    name: "默认订阅".to_string(),
                    url: cfg.internet.subscription_url.clone(),
                    kind: if is_remote {
                        SubscriptionKind::Remote
                    } else {
                        SubscriptionKind::Local
                    },
                    enabled: true,
                    update_interval_hours: if is_remote { 24 } else { 0 },
                    last_updated_unix: Some(Utc::now().timestamp()),
                    node_count,
                });
                let _ = config_store.save(cfg);
            }
        }
    }
}

pub fn run() {
    let data_dir = resolve_app_data_dir();
    let config_store = ConfigStore::new(data_dir.clone()).expect("init config store");
    let secret_store = Arc::new(SecretStore::new(data_dir.clone()).expect("init secret store"));
    let system_proxy =
        Arc::new(SystemProxyManager::new(data_dir.clone()).expect("init system proxy"));
    let logs = Arc::new(LogStore::new());

    let mut initial_config = config_store.load();
    migrate_legacy_subscription_if_needed(&mut initial_config, &data_dir, &config_store);
    logs.push(
        LogCategory::Proxy,
        format!("DualTunnel 已启动（本机端口 :{}）", initial_config.internet.mixed_port),
    );

    if should_auto_restore_system_proxy(initial_config.internet.leak_guard.mode) {
        let _ = system_proxy.recover_if_dirty();
    }

    let mihomo = Arc::new(MihomoInternetProvider::new(
        data_dir.clone(),
        system_proxy.clone(),
    ));
    mihomo.set_mixed_port(initial_config.internet.mixed_port);

    let registry = Arc::new(crate::core::contracts::ProviderRegistry::default());
    extensions::register_all(&registry, data_dir.clone(), mihomo.clone());

    let orchestrator = CoexistenceOrchestrator::new(registry.clone(), secret_store.clone());

    let app_state = AppState {
        data_dir,
        config_store,
        secret_store,
        system_proxy: system_proxy.clone(),
        mihomo,
        registry: registry.clone(),
        orchestrator,
        logs,
        config: Arc::new(RwLock::new(initial_config)),
        sub_refresh_busy: Arc::new(AtomicBool::new(false)),
        last_shown_at: Mutex::new(None),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_main_window(app);
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        toggle_main_window(app);
                    }
                })
                .build(),
        )
        .manage(app_state)
        .setup(|app| {
            // 1. Extract bundled mihomo & Geo databases first so fresh installs work immediately
            let st = app.state::<AppState>();
            bootstrap_bundled_engine(app.handle(), &st.data_dir);

            // 2. Start managed mihomo in background if subscription.yaml exists
            let init_cfg = st
                .config
                .read()
                .map(|g| g.clone())
                .unwrap_or_else(|_| AppConfig::fresh());
            let sub_path = st.data_dir.join("mihomo").join("subscription.yaml");
            if init_cfg.internet.enabled && sub_path.exists() {
                let app_bg = app.handle().clone();
                let mihomo_bg = st.mihomo.clone();
                let sys_proxy_bg = st.system_proxy.clone();
                let logs_bg = st.logs.clone();
                let sub_str = sub_path.to_string_lossy().to_string();
                std::thread::spawn(move || {
                    match mihomo_bg.start_with_options(
                        &sub_str,
                        &CoexistenceHints::default(),
                        &init_cfg.internet.leak_guard,
                        &init_cfg.internet.custom_rules,
                        init_cfg.internet.china_direct_guard,
                    ) {
                        Ok(()) => {
                            mihomo_bg.restore_selected_nodes(&init_cfg.internet.selected_nodes);
                            let _ = mihomo_bg.set_mode(init_cfg.internet.proxy_mode);
                            if init_cfg.internet.system_proxy_enabled {
                                if let Some(other) = sys_proxy_bg.is_another_proxy_active(init_cfg.internet.mixed_port) {
                                    logs_bg.push(
                                        LogCategory::Proxy,
                                        format!("检测到系统代理正由其他客户端使用 ({other})，启动时不自动抢占"),
                                    );
                                } else {
                                    let _ = mihomo_bg.set_system_proxy(true);
                                }
                            }
                            let snap = mihomo_bg.snapshot();
                            let primary = snap.primary_group_name.clone();
                            logs_bg.push(
                                LogCategory::Proxy,
                                format!("外网内核已就绪（监听 :{}，共 {} 个分组）", snap.mixed_port, snap.groups.len()),
                            );
                            notify_state_changed(&app_bg);
                            if !primary.is_empty() {
                                let _ = mihomo_bg.test_group_delays(&primary);
                                notify_state_changed(&app_bg);
                            }
                        }
                        Err(err) => {
                            logs_bg.push(LogCategory::Proxy, format!("外网内核启动异常：{err}"));
                            notify_state_changed(&app_bg);
                        }
                    }
                });
            } else {
                st.logs.push(
                    LogCategory::Proxy,
                    "尚未导入外网订阅配置，可在「设置 → 外网」中添加",
                );
            }

            // 3. Background periodic subscription auto-update scheduler (60s tick, concurrency-guarded)
            {
                let data_dir_s = st.data_dir.clone();
                let cfg_s = st.config.clone();
                let mihomo_s = st.mihomo.clone();
                let logs_s = st.logs.clone();
                let busy_s = st.sub_refresh_busy.clone();
                std::thread::spawn(move || {
                    let Ok(store_s) = ConfigStore::new(data_dir_s.clone()) else {
                        return;
                    };
                    loop {
                        std::thread::sleep(std::time::Duration::from_secs(60));
                        let now = Utc::now().timestamp();
                        let due_ids: Vec<String> = cfg_s
                            .read()
                            .map(|g| {
                                g.internet
                                    .subscriptions
                                    .iter()
                                    .filter(|s| {
                                        s.enabled
                                            && s.kind == SubscriptionKind::Remote
                                            && s.update_interval_hours > 0
                                            && !s.url.trim().is_empty()
                                            && now - s.last_updated_unix.unwrap_or(0)
                                                >= (s.update_interval_hours as i64) * 3600
                                    })
                                    .map(|s| s.id.clone())
                                    .collect()
                            })
                            .unwrap_or_default();

                        for id in due_ids {
                            let _ = refresh_subscription_by_id_inner(
                                &data_dir_s,
                                &cfg_s,
                                &store_s,
                                &mihomo_s,
                                &logs_s,
                                &busy_s,
                                &id,
                                "定时",
                            );
                        }
                    }
                });
            }

            build_main_window(app.handle())?;

            #[cfg(target_os = "macos")]
            {
                let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }

            #[cfg(target_os = "macos")]
            let hotkey = "Alt+Super+V";
            #[cfg(not(target_os = "macos"))]
            let hotkey = "Ctrl+Alt+V";
            let _ = app.global_shortcut().register(hotkey);

            let show_item =
                MenuItem::with_id(app, "show", "显示 / 隐藏主窗口", true, None::<&str>)?;
            let manage_item =
                MenuItem::with_id(app, "manage", "打开管理窗口", true, None::<&str>)?;
            let reset_item =
                MenuItem::with_id(app, "reset_proxy", "重置系统代理", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &manage_item, &reset_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .tooltip("DualTunnel · 内外网分流助手")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => toggle_main_window(app),
                    "manage" => {
                        let handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = open_manage_window(handle, Some("subs".to_string())).await;
                        });
                    }
                    "reset_proxy" => {
                        let st = app.state::<AppState>();
                        let _ = st.system_proxy.disable();
                        st.logs
                            .push(LogCategory::Proxy, "已从系统托盘重置系统代理");
                    }
                    "quit" => {
                        let st = app.state::<AppState>();
                        st.system_proxy.restore_if_owned();
                        st.mihomo.stop();
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| match event {
                    TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } => {
                        show_main_window(tray.app_handle());
                    }
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } => {
                        toggle_main_window(tray.app_handle());
                    }
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _tray = tray_builder.build(app)?;

            #[cfg(target_os = "windows")]
            promote_windows_tray_icon();

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            export_config_json,
            export_config_to_file,
            import_config_json,
            list_intranet_providers,
            save_profile_secret,
            clear_profile_secret,
            get_secret_status,
            get_intranet_state,
            connect_intranet,
            disconnect_intranet,
            probe_network_env,
            get_internet_snapshot,
            select_proxy_node,
            test_proxy_group_delays,
            set_proxy_mode,
            set_system_proxy,
            set_tun_mode,
            reset_system_proxy,
            get_runtime_logs,
            clear_runtime_logs,
            sanitize_logs_for_export,
            evaluate_exit_ip_country,
            update_subscription_yaml,
            pull_subscription_url,
            rollback_subscription_yaml,
            add_subscription,
            import_local_subscription,
            refresh_subscription,
            refresh_all_subscriptions,
            toggle_subscription,
            update_subscription_schedule,
            delete_subscription,
            get_connections,
            close_all_connections,
            get_active_rules,
            add_custom_rule,
            toggle_custom_rule,
            delete_custom_rule,
            set_china_direct_guard,
            get_login_autostart,
            set_login_autostart,
            get_data_dir,
            open_data_dir,
            minimize_window,
            hide_window,
            close_window,
            quit_app,
            open_manage_window,
            open_settings_window,
            open_logs_window,
        ])
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            tauri::WindowEvent::Destroyed => {
                if window.label() == "main" {
                    let state = window.state::<AppState>();
                    state.system_proxy.restore_if_owned();
                    state.mihomo.stop();
                }
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building DualTunnel")
        .run(|_app, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                if code.is_none() {
                    api.prevent_exit();
                }
            }
        });
}
