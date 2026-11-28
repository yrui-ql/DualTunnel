# 开发者与扩展指南（DualTunnel）

本文档面向需要**源码编译、二次开发、接入私有内网 Provider 或执行发版**的开发者。

---

## 本地开发环境

前置条件：Node.js 22+、pnpm 9+、Rust stable 工具链。

```bash
# 1. 安装前端依赖
pnpm install

# 2. 检查或拉取对应平台的 mihomo 内核（不入 Git）
pnpm fetch:mihomo --check

# 3. 运行隐私门禁与前后端全部单元测试
pnpm privacy:check
pnpm test
cd src-tauri && cargo test && cd ..

# 4. 构建当前平台生产安装包（.exe/.msi 或 .dmg/.app）
pnpm tauri build
```

---

## 核心架构

```mermaid
flowchart LR
  UI["React / TypeScript UI\n(总览 · 节点 · 3-Tab 设置)"] --> Bridge["Tauri IPC Commands"]
  Bridge --> Orch["CoexistenceOrchestrator\n双平面独立调度"]
  Bridge --> Guard["LeakGuard & ConfigMerger\n0ms 阻断 · 区域锁定 · 链式落地"]
  Orch --> Intra["IntranetProvider Trait\n(Mock / extensions/*)"]
  Guard --> Inter["MihomoInternetProvider\n独立托管 mihomo 内核"]
```

- **本机运行期数据目录**（严格物理隔离于代码仓）：
  - Windows：`%LOCALAPPDATA%\dualtunnel\DualTunnel\data\`
  - macOS：`~/Library/Application Support/com.dualtunnel.DualTunnel/`
- **订阅保护**：`subscription.yaml` 保持只读，每次由 `ConfigMerger` 动态合并 `CoexistenceHints` 与 `LeakGuard` 规则输出到 `runtime.yaml`；拉取更新前校验 YAML 合法性并保留 `.bak` 一键回滚。

---

## 零侵入接入私有内网 Provider

`src-tauri/src/extensions/` 下除 `mod.rs` 外均被 `.gitignore` 自动屏蔽，私人企业实现（如 Cisco CLI / WireGuard）不会进入公开仓库：

1. 在 `src-tauri/src/extensions/` 新增 `<provider>.rs`，实现 `crate::core::contracts::IntranetProvider`。
2. 在 `src-tauri/src/extensions/mod.rs` 注册一行：
   ```rust
   registry.register_intranet(Arc::new(cisco_cli::CiscoCliProvider::new()));
   ```
3. 运行 `pnpm tauri build` 即可打包，无需修改核心或前端代码。

---

## 自动化双端发版

推送语义化版本标签（例如 `git tag v0.1.2 && git push origin v0.1.2`）会触发 `.github/workflows/build-release.yml`：
1. 在 `macos-latest` 与 `windows-latest` 并行执行 `pnpm privacy:check`、`pnpm test`、`cargo test`；
2. 构建 macOS `.dmg` 与 Windows `.exe / .msi` 并自动发布至 GitHub Releases。
