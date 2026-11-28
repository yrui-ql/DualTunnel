use crate::core::contracts::ProviderRegistry;
use crate::core::system_proxy::SystemProxyManager;
use crate::providers::mihomo_internet::MihomoInternetProvider;
use crate::providers::mock_intranet::MockIntranetProvider;
use std::path::PathBuf;
use std::sync::Arc;

/// Single extension registration point.
/// To add a private provider (e.g. CiscoCLIProvider or WireGuardProvider) on your
/// corporate or home machine without touching any core code:
/// 1. Place `<provider>.rs` inside `src-tauri/src/extensions/` (gitignored by default).
/// 2. Register it below via `registry.register_intranet(Arc::new(...))`.
pub fn register_all(
    registry: &ProviderRegistry,
    work_dir: PathBuf,
    system_proxy: Arc<SystemProxyManager>,
) {
    registry.register_internet(Arc::new(MihomoInternetProvider::new(work_dir, system_proxy)));
    registry.register_intranet(Arc::new(MockIntranetProvider::new()));
}
