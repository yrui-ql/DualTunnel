<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="88" height="88" alt="DualTunnel Logo" />

# DualTunnel

**macOS & Windows 双隧道托盘网络助手**

一个轻量托盘工具，同时管好「内网 VPN」和「外网代理」——互不打架，掉线防泄 IP。

[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-007aff?style=flat-square)](https://github.com/yrui-ql/DualTunnel/releases)
[![Crafted](https://img.shields.io/badge/Crafted-by%20AI-735cf0?style=flat-square)](#声明)
[![License](https://img.shields.io/badge/License-MIT-6e7681?style=flat-square)](#license)

<br />

<p align="center">
  <img src="docs/assets/overview.png" width="340" alt="DualTunnel 控制中心总览" />
  &nbsp;&nbsp;
  <img src="docs/assets/settings.png" width="420" alt="DualTunnel 设置窗口" />
</p>

</div>

---

## 能帮你解决什么

- **双隧道共存，按需启用**：个人电脑可只用外网代理，绝不误连公司内网；内网原生支持 **Cisco Secure Client / WireGuard / OpenConnect**（仅按需探测本机客户端，不预装多余软件），并开放本机 JSON 插件目录自由接入其他 VPN。
- **外网防泄漏熔断**：代理失效、断网或出口地区漂移时，自动阻断敏感流量、绝不回落直连暴露真实 IP，网络恢复后自动重连。
- **换机免重配，隐私只留本机**：所有配置与加密密码只存在你的本机目录；支持整机配置一键导入/导出（导出文件永不含密码）。
- **无打扰体验**：纯系统托盘运行，支持全局快捷键（macOS `⌥⌘V` / Windows `Ctrl+Alt+V`）与浅/深色自适应。

---

## 下载与安装

前往 **[Releases 页面](https://github.com/yrui-ql/DualTunnel/releases)** 下载对应安装包：

| 系统 | 安装包 |
| --- | --- |
| **macOS (Apple Silicon)** | `DualTunnel_*.dmg` |
| **Windows (x64)** | `DualTunnel_*_x64-setup.exe` 或 `.msi` |

<details>
<summary>首次打开提示「未验证开发者」怎么办？</summary>

本软件为免费开源构建，未使用付费签名证书：
- **macOS**：拖入「应用程序」后，在终端运行一次：
  ```bash
  xattr -cr /Applications/DualTunnel.app
  ```
- **Windows**：在蓝色提示框点击 **「更多信息」→「仍要运行」**。

</details>

---

## 配置与隐私

- 本机配置目录可在应用内 **「设置 → 通用与备份 → 打开目录」** 直接查看和打开。
- 密码仅在本地加密保存，默认 90 天自动清除，也可选择「仅本次有效」。
- 软件不内置任何服务器地址、账号或订阅，也不收集任何使用数据。

---

## 声明

> [!NOTE]
> **Built by AI** — 本项目由 AI 在人工需求定义与审查把关下完成，使用前请结合自身网络环境独立评估。

想从源码构建、了解内部架构或编写自定义内网扩展？请查看 **[开发者指南](docs/DEVELOPMENT.md)**。

## License

[MIT](LICENSE)
