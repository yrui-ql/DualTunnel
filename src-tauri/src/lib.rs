pub mod core;
pub mod extensions;
pub mod providers;

use crate::core::autostart::set_autostart;
use crate::core::config_store::{AppConfig, ConfigStore, ImportStrategy};
use crate::core::contracts::{
    CoexistenceHints, InternetProvider, InternetSnapshot, IntranetProviderDescriptor, NetworkEnv,
    PasswordRetention, ProxyMode, TunnelState,
};
use crate::core::leak_guard::{
    evaluate_exit_country, should_auto_restore_system_proxy, ExitCheckDecision,
};
use crate::core::log_sanitizer::sanitize_line;
use crate::core::network_sense::sense_network;
use crate::core::orchestrator::CoexistenceOrchestrator;
use crate::core::secret_store::{SecretStatus, SecretStore};
use crate::core::subscription_store::{atomic_update_subscription, rollback_subscription};
use crate::core::system_proxy::SystemProxyManager;
use crate::providers::mihomo_internet::MihomoInternetProvider;
use chrono::Utc;
use directories::ProjectDirs;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, State,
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
    pub config: RwLock<AppConfig>,
}

fn resolve_app_data_dir() -> PathBuf {
    if let Some(proj) = ProjectDirs::from("com", "dualtunnel", "DualTunnel") {
        return proj.data_local_dir().to_path_buf();
    }
    std::env::temp_dir().join("DualTunnel")
}

#[tauri::command]
fn get_config(state: State<'_, AppState>) -> AppConfig {
    state.config.read().map(|g| g.clone()).unwrap_or_else(|_| AppConfig::fresh())
}

#[tauri::command]
fn save_config(state: State<'_, AppState>, config: AppConfig) -> Result<(), String> {
    state.config_store.save(&config)?;
    if let Ok(mut guard) = state.config.write() {
        *guard = config;
    }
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
fn import_config_json(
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
    Ok(())
}

#[tauri::command]
fn clear_profile_secret(state: State<'_, AppState>, profile_id: String) -> Result<(), String> {
    state.secret_store.clear(&profile_id)
}

#[tauri::command]
fn get_secret_status(state: State<'_, AppState>, profile_id: String) -> SecretStatus {
    state.secret_store.load(&profile_id, Utc::now()).0
}

#[tauri::command]
fn connect_intranet(state: State<'_, AppState>, profile_id: String) -> Result<TunnelState, String> {
    let cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .map_err(|_| "lock poisoned".to_string())?;
    let profile = cfg
        .intranet_profiles
        .iter()
        .find(|p| p.id == profile_id)
        .ok_or_else(|| "profile not found".to_string())?;
    Ok(state.orchestrator.connect_profile(profile, true))
}

#[tauri::command]
fn disconnect_intranet(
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
        .ok_or_else(|| "profile not found".to_string())?;
    Ok(state.orchestrator.disconnect_profile(profile))
}

#[tauri::command]
fn probe_network_env(state: State<'_, AppState>) -> NetworkEnv {
    let cfg = state
        .config
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| AppConfig::fresh());
    let active = cfg.active_intranet_profile_id.as_deref().and_then(|id| {
        cfg.intranet_profiles.iter().find(|p| p.id == id)
    });
    match active {
        Some(p) => sense_network(p, None, state.orchestrator.current_state().is_connected()),
        None => NetworkEnv::Unknown,
    }
}

#[tauri::command]
fn get_internet_snapshot(state: State<'_, AppState>) -> InternetSnapshot {
    let _ = state.mihomo.refresh_from_controller();
    state.mihomo.snapshot()
}

#[tauri::command]
fn select_proxy_node(
    state: State<'_, AppState>,
    group: String,
    node: String,
) -> Result<InternetSnapshot, String> {
    state.mihomo.select_node(&group, &node)?;
    Ok(state.mihomo.snapshot())
}

#[tauri::command]
fn test_proxy_group_delays(
    state: State<'_, AppState>,
    group: String,
) -> Result<InternetSnapshot, String> {
    state.mihomo.test_group_delays(&group)
}

#[tauri::command]
fn set_proxy_mode(state: State<'_, AppState>, mode: ProxyMode) -> Result<(), String> {
    state
        .registry
        .get_internet("mihomo")
        .ok_or_else(|| "mihomo provider missing".to_string())?
        .set_mode(mode)
}

#[tauri::command]
fn set_system_proxy(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    state
        .registry
        .get_internet("mihomo")
        .ok_or_else(|| "mihomo provider missing".to_string())?
        .set_system_proxy(enabled)
}

#[tauri::command]
fn reset_system_proxy(state: State<'_, AppState>) -> Result<(), String> {
    state.system_proxy.disable()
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
fn update_subscription_yaml(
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
    let _ = state.mihomo.start_with_guard(
        &sub_path.to_string_lossy(),
        &CoexistenceHints::default(),
        &cfg.internet.leak_guard,
    );
    Ok((count, state.mihomo.snapshot()))
}

#[tauri::command]
fn pull_subscription_url(
    state: State<'_, AppState>,
    url: String,
) -> Result<(usize, InternetSnapshot), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("订阅地址不能为空".to_string());
    }
    let resp = ureq::get(trimmed)
        .set("User-Agent", "clash-verge/v1.7.7 mihomo/1.19")
        .timeout(std::time::Duration::from_secs(15))
        .call()
        .map_err(|e| format!("拉取订阅失败: {e}"))?;
    let body = resp
        .into_string()
        .map_err(|e| format!("读取订阅响应失败: {e}"))?;

    let mihomo_dir = state.data_dir.join("mihomo");
    let count = atomic_update_subscription(&mihomo_dir, &body)?;

    // Persist subscription URL locally (never in repository)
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
    Ok((count, state.mihomo.snapshot()))
}

#[tauri::command]
fn rollback_subscription_yaml(state: State<'_, AppState>) -> Result<String, String> {
    let path = rollback_subscription(&state.data_dir.join("mihomo"))?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn set_login_autostart(enabled: bool) -> Result<(), String> {
    set_autostart(enabled)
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
    .inner_size(420.0, 490.0)
    .min_inner_size(380.0, 450.0)
    .resizable(true)
    .center()
    .visible(true);

    apply_platform_window_chrome(builder)
        .build()
        .map_err(|e| format!("open main window failed: {e}"))?;
    Ok(())
}

#[tauri::command]
fn open_settings_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }
    let builder = tauri::WebviewWindowBuilder::new(
        &app,
        "settings",
        tauri::WebviewUrl::App("index.html?window=settings".into()),
    )
    .title("DualTunnel 设置")
    .inner_size(540.0, 660.0)
    .min_inner_size(480.0, 560.0)
    .resizable(true)
    .center();

    apply_platform_window_chrome(builder)
        .build()
        .map_err(|e| format!("open settings window failed: {e}"))?;
    Ok(())
}

#[tauri::command]
fn open_logs_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("logs") {
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }
    let builder = tauri::WebviewWindowBuilder::new(
        &app,
        "logs",
        tauri::WebviewUrl::App("index.html?window=logs".into()),
    )
    .title("DualTunnel 运行日志")
    .inner_size(740.0, 460.0)
    .min_inner_size(560.0, 360.0)
    .resizable(true)
    .center();

    apply_platform_window_chrome(builder)
        .build()
        .map_err(|e| format!("open logs window failed: {e}"))?;
    Ok(())
}

fn toggle_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        if visible {
            let _ = win.hide();
        } else {
            let _ = win.show();
            let _ = win.set_focus();
        }
    }
}

pub fn run() {
    let data_dir = resolve_app_data_dir();
    let config_store = ConfigStore::new(data_dir.clone()).expect("init config store");
    let secret_store = Arc::new(SecretStore::new(data_dir.clone()).expect("init secret store"));
    let system_proxy =
        Arc::new(SystemProxyManager::new(data_dir.clone()).expect("init system proxy"));

    let initial_config = config_store.load();
    // Respect Fail-Closed invariant: only auto-restore system proxy on crash if LeakGuard is Off.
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

    // Auto-start managed mihomo when internet plane is enabled and subscription.yaml exists
    let sub_path = data_dir.join("mihomo").join("subscription.yaml");
    if initial_config.internet.enabled && sub_path.exists() {
        let mihomo_bg = mihomo.clone();
        let sub_str = sub_path.to_string_lossy().to_string();
        let guard_cfg = initial_config.internet.leak_guard.clone();
        let mode_init = initial_config.internet.proxy_mode;
        let enable_sys_proxy = initial_config.internet.system_proxy_enabled;
        std::thread::spawn(move || {
            if mihomo_bg
                .start_with_guard(&sub_str, &CoexistenceHints::default(), &guard_cfg)
                .is_ok()
            {
                let _ = mihomo_bg.set_mode(mode_init);
                if enable_sys_proxy {
                    let _ = mihomo_bg.set_system_proxy(true);
                }
            }
        });
    }

    let orchestrator = CoexistenceOrchestrator::new(registry.clone(), secret_store.clone());

    let app_state = AppState {
        data_dir,
        config_store,
        secret_store,
        system_proxy: system_proxy.clone(),
        mihomo,
        registry: registry.clone(),
        orchestrator,
        config: RwLock::new(initial_config),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.set_focus();
            }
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
            build_main_window(app.handle())?;

            // Register cross-platform global hotkey (macOS: Alt+Super+V, Windows: Ctrl+Alt+V)
            #[cfg(target_os = "macos")]
            let hotkey = "Alt+Super+V";
            #[cfg(not(target_os = "macos"))]
            let hotkey = "Ctrl+Alt+V";
            let _ = app.global_shortcut().register(hotkey);

            // Native system tray with quick-toggle left click and context menu right click
            let show_item = MenuItem::with_id(app, "show", "打开/隐藏控制中心", true, None::<&str>)?;
            let reset_item = MenuItem::with_id(app, "reset_proxy", "紧急重置系统代理", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出 DualTunnel", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &reset_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::new()
                .tooltip("DualTunnel · 双隧道网络助手")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => toggle_main_window(app),
                    "reset_proxy" => {
                        let st = app.state::<AppState>();
                        let _ = st.system_proxy.disable();
                    }
                    "quit" => {
                        let st = app.state::<AppState>();
                        st.system_proxy.restore_if_owned();
                        st.mihomo.stop();
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_main_window(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _tray = tray_builder.build(app)?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            export_config_json,
            import_config_json,
            list_intranet_providers,
            save_profile_secret,
            clear_profile_secret,
            get_secret_status,
            connect_intranet,
            disconnect_intranet,
            probe_network_env,
            get_internet_snapshot,
            select_proxy_node,
            test_proxy_group_delays,
            set_proxy_mode,
            set_system_proxy,
            reset_system_proxy,
            sanitize_logs_for_export,
            evaluate_exit_ip_country,
            update_subscription_yaml,
            pull_subscription_url,
            rollback_subscription_yaml,
            set_login_autostart,
            get_data_dir,
            open_data_dir,
            quit_app,
            open_settings_window,
            open_logs_window,
        ])
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if window.label() == "main" {
                    // Hide main control center to tray instead of killing active proxy tunnels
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
        .run(tauri::generate_context!())
        .expect("error while running DualTunnel");
}
