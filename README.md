# Git Graph (提交图) for Antigravity

[![npm version](https://img.shields.io/npm/v/agy-git-graph.svg)](https://www.npmjs.com/package/agy-git-graph)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

在 **Google Antigravity 2.0** 中提供两种入口查看 Git 工作区更改、快捷提交、Diff 预览与多分支 SVG 可视化提交图（Commit Graph），运行时零外部 npm 依赖：

- **左侧主导航栏一级入口（MCP App Global View）**：一点直达全页双栏 Git Graph 视图（自适应亮/暗主题）。
- **右侧辅助侧边栏（Sidecar Aux Pane）**：在对话旁常驻窄屏紧凑 Git 面板。

A lightweight, zero-dependency Git plugin for **Google Antigravity 2.0** with both a **1-click left-sidebar full-page view** (via official MCP App `global` entrypoint) and a **right-hand sidecar panel**, providing working-tree changes, quick commits, colored diffs, branch filtering, and a multi-branch SVG commit graph.

---

## 功能特性 / Features

- **仓库自动发现**：自动从 Antigravity 会话列表与历史摘要快照中发现最近使用的 Git 仓库，也支持点击 `+` 手动添加任意本地仓库路径。
- **工作区更改 & 提交**：
  - 展示 `已暂存更改 (Staged)` 与 `更改 (Unstaged)` 列表，区分 `M` / `A` / `D` / `R` / `C` / `?` / `U` 状态；
  - 支持单文件或全部暂存（`+`）、取消暂存（`−`）、放弃更改（`↺` 两步确认）以及 `Ctrl+Enter` 快捷提交；
  - 点击文件行即可在抽屉面板查看彩色 Diff（含中文文件名、重命名与未跟踪文件预览）。
- **多分支 SVG 提交图（Commit Graph）**：
  - 左侧渲染多通道 SVG 彩色分支线与贝塞尔分叉/合并曲线，高亮 `HEAD` 与合并节点；
  - 展示 `HEAD`、本地分支、远端分支与 Tag 徽章；
  - 支持按 **所有分支 / 当前分支 / 指定分支** 筛选、提交信息搜索以及分页加载更多；
  - 点击任意提交可查看完整 Hash、作者时间、正文及逐文件增删统计与 Diff。

---

## 快速安装 / Quick Install

环境要求 / Requirements：**Node.js >= 22.5.0**（推荐 Node 26）与系统 `PATH` 中的 **Git**。

### 方式一：通过 npm 一键安装（推荐）

```bash
npx agy-git-graph@latest install
```

安装完成后，**重启 Antigravity 2.0**（或在 Customizations 页面重新开关一次插件），然后在对话中输入「打开 Git Graph」或点击插件卡片上的 `[Git Graph](sidecar://agy-git-graph/git_graph/)` 即可在右侧边栏打开。

### 方式二：通过 GitHub 手动安装

将本仓库克隆到 Antigravity 插件目录：

- **Windows (PowerShell)**:
  ```powershell
  git clone https://github.com/s17765152890-gif/agy-git-graph.git "$env:USERPROFILE\.gemini\config\plugins\agy-git-graph"
  ```
- **macOS / Linux**:
  ```bash
  git clone https://github.com/s17765152890-gif/agy-git-graph.git ~/.gemini/config/plugins/agy-git-graph
  ```

然后重启 Antigravity 2.0 即可生效。

---

## CLI 命令 / CLI Usage

```bash
npx agy-git-graph install [--dir <pluginsDir>]    # 安装插件到 Antigravity 插件目录
npx agy-git-graph status [--dir <pluginsDir>]     # 查看安装状态
npx agy-git-graph uninstall [--dir <pluginsDir>]  # 卸载插件
npx agy-git-graph standalone [--port <port>]      # 独立启动本地预览服务
```

## 独立调试与测试 / Standalone & Tests

```bash
# 运行全部单元测试与端到端集成测试
npm test

# 独立启动本地预览服务（浏览器打开 READY 后的地址）
npm run standalone
```

## 开源协议 / License

[MIT](LICENSE) © 2026 [s17765152890-gif](https://github.com/s17765152890-gif)
