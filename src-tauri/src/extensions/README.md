# Extensions Directory (Zero-Intrusion Private Providers)

Any `*.rs` file you place in this directory (other than `mod.rs`) is automatically ignored by `.gitignore`, so private enterprise VPN providers (such as `cisco_cli.rs` or `wireguard.rs`) never enter the public GitHub repository.

## How to add a provider locally
1. Implement `crate::core::contracts::IntranetProvider` in `src-tauri/src/extensions/cisco_cli.rs`.
2. Add `mod cisco_cli;` and `registry.register_intranet(Arc::new(cisco_cli::CiscoCliProvider::new()));` in `src-tauri/src/extensions/mod.rs`.
3. Rebuild with `pnpm tauri build`. Zero edits to `src-tauri/src/core/` or frontend code are required.
