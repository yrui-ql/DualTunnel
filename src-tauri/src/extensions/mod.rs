use crate::core::contracts::ProviderRegistry;
use crate::core::system_proxy::SystemProxyManager;
use crate::providers::cisco_cli::CiscoCliProvider;
use crate::providers::external_plugin::load_external_plugins;
use crate::providers::mihomo_internet::MihomoInternetProvider;
use crate::providers::mock_intranet::MockIntranetProvider;
use crate::providers::openconnect::OpenConnectProvider;
use crate::providers::wireguard::WireGuardProvider;
use std::path::PathBuf;
use std::sync::Arc;

/// Registers built-in lightweight protocol adapters (lazy host-CLI detection, zero bundled bloat)
/// and dynamically loads user-local JSON plugins from `<data_dir>/providers/*.json`.
pub fn register_all(
    registry: &ProviderRegistry,
    work_dir: PathBuf,
    system_proxy: Arc<SystemProxyManager>,
) {
    let providers_dir = work_dir.join("providers");
    registry.register_internet(Arc::new(MihomoInternetProvider::new(work_dir, system_proxy)));

    // Built-in lightweight protocol adapters (zero private data, detect host CLI on demand)
    registry.register_intranet(Arc::new(CiscoCliProvider::new()));
    registry.register_intranet(Arc::new(WireGuardProvider::new()));
    registry.register_intranet(Arc::new(OpenConnectProvider::new()));
    registry.register_intranet(Arc::new(MockIntranetProvider::new()));

    // Dynamic zero-recompile user plugins (`<data_dir>/providers/*.json`)
    for plugin in load_external_plugins(&providers_dir) {
        registry.register_intranet(Arc::new(plugin));
    }
}
