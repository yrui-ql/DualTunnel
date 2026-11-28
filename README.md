<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="88" height="88" alt="DualTunnel Logo" />

# DualTunnel

**轻量化、隐私优先的跨平台双隧道网络助手（macOS & Windows）**

一套托盘控制中心，独立管理「可插拔内网隧道」与「独立托管外网代理」，自带 0ms 防泄漏熔断与零侵入扩展架构。

[![Platform](https://img.shields.io/badge/Platform-macOS%2013%2B%20%7C%20Windows%2010%2F11-007aff?style=flat-square)](https://github.com/yrui-ql/DualTunnel/releases)
[![Framework](https://img.shields.io/badge/Built%20with-Tauri%202%20%2B%20Rust%20%2B%20React-14b38f?style=flat-square)](#架构与扩展)
[![Privacy](https://img.shields.io/badge/Privacy-Zero%20Built--in%20Secrets-2ea043?style=flat-square)](#安全与隐私边界)
[![Crafted](https://img.shields.io/badge/Crafted-by%20AI-735cf0?style=flat-square)](#ai-协作声明)
[![License](https://img.shields.io/badge/License-MIT-6e7681?style=flat-square)](#license)

</div>

---

## 为什么做 DualTunnel？

日常在公司电脑与个人电脑之间切换，常遇到三类痛点：

| 痛点 | DualTunnel 的解法 |
| --- | --- |
| **内网 VPN 与外网代理互相打架** | 内网与外网作为两个**完全独立、按需启用**的平面；同时开启时通过 `ConfigMerger` 动态生成 `runtime.yaml`（原始订阅只读），自动分流内网 DNS / 私网网段，互不干扰。 |
| **代理闪断或节点漂移导致敏感服务封号** | 内置 **外网防泄漏熔断（LeakGuard）**：区域锁定 `fallback` 策略组末尾强制 `REJECT`（永不回落 `DIRECT`），支持 `ipv6: false` 防侧漏、链式纯净落地（`dialer-proxy`）与出口国家漂移拦截。 |
| **开源工具换机重配麻烦，又怕隐私进仓库** | 仓库内**零内置私密配置**；运行配置仅保存在系统本机私有目录并支持**一键打开目录**；支持**整机配置 JSON 导入/导出**（永不含密码，默认剔除订阅 Token）。 |

---

## 核心特性

- **双端视觉与体验一致**：基于 Tauri 2 + 统一 CSS Design Token，macOS 与 Windows 保持一致的控制中心质感，自带浅/深色自适应、单实例防多开、原生系统托盘与全局快捷键（`⌥⌘V` / `Ctrl+Alt+V`）。
- **独立双平面，按需启用**：个人电脑无需内网时默认关闭内网模块，绝不误连任何内网；需要时按 Profile 独立启用。
- **本地加密凭据，零钥匙串弹窗**：AES-256-GCM 本地加密，默认 90 天到期自动清除，支持 `sessionOnly` 仅内存模式；内网密码错误自动停重试（防锁企业 AD 账号）。
- **订阅原子更新与回滚**：自动拦截 403/502 HTML 错误页或空订阅，校验通过才原子替换并保留 `.bak` 一键回滚。
- **零侵入私有扩展**：内置确定性 `MockIntranetProvider`；企业/家庭私有 Provider（如 Cisco CLI / WireGuard）放入被 `.gitignore` 屏蔽的 `src-tauri/src/extensions/` 注册一行即可接入。

---

## 快速上手

### 方式一：直接下载安装包（推荐）

前往 [GitHub Releases](https://github.com/yrui-ql/DualTunnel/releases) 下载对应平台产物：
- **macOS (Apple Silicon)**：`DualTunnel_*.dmg`
- **Windows (x64)**：`DualTunnel_*_x64-setup.exe` 或 `.msi`

<details>
<summary><strong>首次打开提示未签名？（macOS Gatekeeper / Windows SmartScreen 说明）</strong></summary>

由于开源构建未使用付费商业代码签名证书，首次运行系统会弹出安全提示：
- **macOS**：将 `DualTunnel.app` 拖入「应用程序」后，在终端执行一次：
  ```bash
  xattr -cr /Applications/DualTunnel.app
  ```
- **Windows**：在 SmartScreen 提示框点击 **「更多信息」→「仍要运行」**。

</details>

### 方式二：从源码本地构建

前置条件：Node.js 22+、pnpm 9+、Rust stable 工具链。

```bash
# 1. 安装前端依赖
pnpm install

# 2. 检查或获取对应平台的 mihomo 内核（不入 Git）
pnpm fetch:mihomo --check

# 3. 运行隐私门禁、前后端单元测试
pnpm privacy:check
pnpm test
cd src-tauri && cargo test && cd ..

# 4. 构建当前平台生产安装包（.exe/.msi 或 .dmg/.app）
pnpm tauri build
```

---

## 架构与扩展

```mermaid
flowchart LR
  UI["React / TypeScript UI\n(总览 · 节点 · 3-Tab 设置)"] --> Bridge["Tauri IPC Commands"]
  Bridge --> Orch["CoexistenceOrchestrator\n双平面独立调度"]
  Bridge --> Guard["LeakGuard & ConfigMerger\n0ms 阻断 · 区域锁定 · 链式落地"]
  Orch --> Intra["IntranetProvider Trait\n(Mock / extensions/*)"]
  Guard --> Inter["MihomoInternetProvider\n独立托管 mihomo 内核"]
```

<details>
<summary><strong>零侵入接入私有内网 Provider（Cisco / WireGuard 等）</strong></summary>

1. 在 `src-tauri/src/extensions/` 下新增实现（如 `cisco_cli.rs`），实现 `crate::core::contracts::IntranetProvider`（该目录除 `mod.rs` 外均被 `.gitignore` 屏蔽，永不进入公开仓库）。
2. 在 `src-tauri/src/extensions/mod.rs` 中注册一行：
   ```rust
   registry.register_intranet(Arc::new(cisco_cli::CiscoCliProvider::new()));
   ```
3. 执行 `pnpm tauri build` 重新打包，零修改核心与前端代码。

</details>

---

## 安全与隐私边界

> [!IMPORTANT]
> 本仓库严格遵循**开发态与使用态物理隔离**，提交前自动运行 `pnpm privacy:check` 拦截任何私密文件、私钥、Token、本机路径与非白名单 IP。

- **本机配置存储目录**（可在应用「设置 → 通用与备份」直接查看并一键打开）：
  - **Windows**：`%LOCALAPPDATA%\dualtunnel\DualTunnel\data\`
  - **macOS**：`~/Library/Application Support/com.dualtunnel.DualTunnel/`
- **整机导入/导出**：导出的 JSON 覆盖内网 + 外网 + 防泄漏完整设置，但**永不包含密码**，且默认剔除订阅链接。
- **日志导出**：自动脱敏 IPv4 地址、订阅 Token 与 Bearer 凭据。

---

## 自动化双端发版

推送语义化版本标签（如 `git tag v0.1.0 && git push origin v0.1.0`）会自动触发 `.github/workflows/build-release.yml`：
1. 在 `macos-14` 与 `windows-latest` 并行执行隐私门禁、Vitest 单测与 `cargo test`；
2. 构建 macOS `.dmg` 与 Windows `.exe / .msi` 并自动发布到 GitHub Releases。

## AI 协作声明

> [!NOTE]
> **Built by AI** — 本项目的架构实现、前后端代码与文档主要由 AI 在人工需求定义、安全评审与交互把关下协作生成。使用前请结合自身网络与合规需求独立评估。

## License

[MIT](LICENSE)
