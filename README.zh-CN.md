# agy-gemini-offload

> 超低额度消耗的 **Antigravity Skill 与开源工具集**，一键打通 **Antigravity → Gemini 网页版 → `@Gemination` + `cua-driver`**，把耗上下文的本地重任务（Linux/Android 驱动调试、大日志排查、源码检索、桌面/浏览器自动化）外包给 Gemini 网页版执行，仅把经过审计核验的精简结论带回 Antigravity。

[English README](./README.md) · [架构与额度优化原理](./docs/ARCHITECTURE.md) · [Skill 执行规范](./skill/gemini-web-offload/SKILL.md)

---

## 执行链路

```text
Antigravity（本地主控 Agent）
  ──[仅 2~3 次轻量调用，0 DOM 快照]──► Gemini 网页版（gemini.google.com）
  ──[官方 MCP + OAuth 2.1 隧道]──────► @Gemination（15 个本地文件/Git/终端工具）
                                         + cua-bridge → cua-driver（60+ 桌面/浏览器工具）
  ──[精简 Markdown + 审计核验]───────► Antigravity（审核结论并落地改代码）
```

### 真实实测对比（ESP32 固件与 Git 巡检任务）

在同一台 Ubuntu 主机上，让 Gemini 网页版通过 `@Gemination` 执行 9 次本地工具调用（遍历目录、搜索 `bsp`/`codec`/`i2s`、检查 `git status`/`git log`、读取 `README.md` 与 `Kconfig`）：

| 对比项 | Antigravity 侧（主控） | Gemini 网页版侧（外包执行） |
| :--- | :--- | :--- |
| **实时额度消耗** | **0% 肉眼变化**（`33% → 33%`） | **仅 1 条网页消息**（`Neon 高` 模式，独立于 Antigravity 额度池） |
| **工具调用次数** | **2 次轻量调用**（`offload` + `verify-audit`） | **9 次真实 `@Gemination` MCP 调用**（全部 `ok: true`） |
| **DOM 快照 / 截图** | **0 次**（71.7s 等待全程在 Chrome 页面内完成，0 LLM 轮询） | — |
| **进入上下文的体积** | 仅回传 **988 字符**（约 500 tokens）精简结论 | 自行消化全部源码片段、检索结果与 Git 历史 |
| **防幻觉审计核验** | 通过 `~/.config/gemination/audit.jsonl` 验证 `hallucinationRisk: false` | 每次调用均记录时间戳与耗时 |

### 核心特点

- **极致省额度**：每个 Gemini 网页标签页仅首轮注入一次 12 KB 压缩版 `page-driver.min.js`（SPA 切新对话不刷新页面，后续任务零注入开销）；严禁 `take_snapshot` / 截图；等待 Gemini 网页版跑多轮工具全部在浏览器页面内异步完成（**0 LLM token 轮询**）。
- **真 `@Gemination` Mention Chip 绑定**：实测发现 Gemini 网页版里纯文本 `@Gemination` 不会挂载自定义 MCP 工具。驱动内建 Quill `@`-mentions 菜单自动触发与点击（`mentions: ["Gemination"]`，也支持同时挂载自定义网页版 Skill），稳定绑定全部本地工具。
- **防幻觉审计核验**：内置 `verify-audit.mjs` 自动核对 `~/.config/gemination/audit.jsonl`，若该任务时间窗内真实本地工具调用为 `0`，立即标记 `hallucinationRisk: true`，防止模型不调工具胡编乱造。
- **跨平台 `cua-driver` 桥接补丁**：`bridge/cua-bridge.ts` + 幂等补丁脚本 `patch-gemination.mjs` 支持 Linux（X11/AT-SPI2）、macOS、Windows，直接把 `cua-driver mcp` 合并到 [Gemination](https://github.com/remorser58/gemination) 的官方 Streamable HTTP + OAuth 2.1 接口，无需不安全的无鉴权本地代理或第三方扩展。
- **严守用户授权边界**：绝不静默代点“允许”按钮；遇到“始终询问”的工具弹窗时立即返回 `needs_approval`，提醒用户在 Chrome 确认后无缝 `poll()` 续等。
- **零第三方依赖**：纯 Node.js `>=22`（或 Bun `>=1.4`）原生 ESM，克隆即用，无需 `npm install`。

---

## 新用户从零开始完整安装指南

### 前置环境

- **Node.js >= 22**（`node -v` 检查）
- **Bun >= 1.4**（Gemination 运行所需：`curl -fsSL https://bun.sh/install | bash`）
- **外部 Google Chrome**，并已登录 [https://gemini.google.com/app](https://gemini.google.com/app)
- 已安装 **Antigravity**

---

### 第 1 步：安装 `cua-driver`（桌面与浏览器控制能力）

**Linux / macOS：**

```bash
/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"
cua-driver doctor
```

**Windows (PowerShell)：**

```powershell
irm https://cua.ai/driver/install.ps1 | iex
cua-driver doctor
```

> 提示：如果你只需要本地代码、驱动、`git`、`adb`、日志排查，不打算操作桌面 GUI/浏览器，可跳过此步——Gemination 原生 15 个工具仍可独立工作。

---

### 第 2 步：安装并连接 Gemination 到 Gemini 网页版

```bash
git clone https://github.com/remorser58/gemination.git ~/gemination
cd ~/gemination
bun install --frozen-lockfile
```

启动 Gemination（推荐使用 Tailscale Funnel 获得免费固定 HTTPS 地址，或用 Cloudflare Quick Tunnel）：

```bash
# 推荐：Tailscale Funnel 固定域名
bun run start:tailscale
# 安装为开机后台服务
bun run service:install
```

在 Chrome 中绑定自定义连接器：

1. 打开 [https://gemini.google.com/customize/connectors](https://gemini.google.com/customize/connectors) → 点击添加自定义连接器（Custom Connector）。
2. 填入 Gemination 给出的 MCP 地址（例如 `https://<你的主机>.ts.net/mcp`），Client ID / Secret 留空，点击连接后用 Gemination 终端/界面显示的本地 PIN 完成一次性 OAuth 授权。
3. 打开本地管理界面 `http://127.0.0.1:3848/`（Gemination Studio），把需要给 Gemini 网页版访问的本地项目目录添加到 **Allowed Roots**。

---

### 第 3 步：克隆并一键安装 `agy-gemini-offload`

```bash
git clone https://github.com/airyiWu/agy-gemini-offload.git
cd agy-gemini-offload

# 安装 Antigravity 全局 Skill（~/.gemini/config/skills/gemini-web-offload）
# 并幂等地为 ~/gemination 打上跨平台 cua-bridge.ts 补丁
node bin/cli.mjs install --gemination-dir ~/gemination
```

常用可选参数：

```bash
# 以 Antigravity Plugin 形式安装（替代独立 Skill）
node bin/cli.mjs install --plugin --gemination-dir ~/gemination

# 若尚未安装 cua-driver 或尚未克隆 Gemination，可一条命令自动补齐
node bin/cli.mjs install --install-cua --clone-gemination --gemination-dir ~/gemination
```

随后**重启 Gemination 服务**使 `cua-bridge.ts` 生效：

```bash
# Linux（systemd 用户服务）需先导入桌面会话变量，确保 cua-driver 可访问 X11 / AT-SPI2
systemctl --user import-environment DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS
systemctl --user restart gemination.service
```

---

### 第 4 步：开启 Chrome 远程调试并配置 `chrome-devtools` MCP

1. 在外部 Google Chrome 地址栏打开 **`chrome://inspect/#remote-debugging`**，开启远程调试，并保持一个已登录 `https://gemini.google.com/app` 的标签页。
2. 确认 Antigravity 的 `~/.gemini/config/mcp_config.json` 中已配置 `chrome-devtools` MCP（若没有则添加）：

```json
{
  "mcpServers": {
    "chrome-devtools": {
      "command": "npx",
      "args": ["-y", "chrome-devtools-mcp@latest", "--autoConnect"]
    }
  }
}
```

---

### 第 5 步：在 Gemini 网页版同步工具并设置权限（关键）

1. 在 Chrome 打开 [https://gemini.google.com/customize/connectors](https://gemini.google.com/customize/connectors) → 点击 **Gemination**，让网页版拉取全部 15 个 Gemination 原生工具 + 60+ `cua-driver` 工具。
2. **强烈建议的权限分层**（详见 [permissions-guide.md](./skill/gemini-web-offload/references/permissions-guide.md)）：
   - **改为“始终允许”**：只读排查工具（`local_info`、`list_directory`、`read_file`、`search_files`、`git_inspect`、`list_processes`、`poll_process`、`health_report`、`list_windows`、`get_browser_state`、`get_accessibility_tree`）。可消除 80%+ 中途弹窗打断。
   - **保持“始终询问”**：写文件、执行命令、模拟键鼠输入工具（`write_file`、`edit_file`、`run_command`、`click`、`type_text` 等），保留人工确认安全边界。

---

### 第 6 步：运行 7 项全链路体检

```bash
node bin/cli.mjs doctor --gemination-dir ~/gemination
```

全部显示 `[OK]` 且 `Overall: READY` 即可正式使用：

```text
[OK] Node.js runtime
[OK] Bun runtime (for Gemination)
[OK] cua-driver binary
[OK] Gemination checkout + cua-bridge
[OK] Gemination audit log
[OK] Chrome remote debugging / chrome-devtools MCP
[OK] Antigravity gemini-web-offload Skill

Overall: READY
```

---

## 日常在 Antigravity 中怎么用

安装完成后，在 Antigravity 对话里直接给**粗粒度外包指令**即可触发 `gemini-web-offload` Skill：

- **Android BSP / Linux 驱动排查**：
  > “用 `gemini-web-offload` 让 Gemini 网页版通过 `@Gemination` 排查 `/path/to/kernel/drivers/power/supply` 的充电异常，结合 `git_inspect` 和 `dmesg` 给出根因与最小补丁方案，核验真实工具调用后把结论带回给我。”
- **超大编译/崩溃日志分析**：
  > “用 `gemini-web-offload` 外包给 Gemini 网页版分析 `/path/to/build.log`，只带回首次报错时间线、失败目标和相关源码行号。”
- **桌面 GUI / 浏览器自动化**：
  > “用 `gemini-web-offload` 让 Gemini 网页版调用 `@Gemination` 桥接的 `cua-driver` 检查目标窗口控件树并汇总状态。”

### 使用建议

- **代码 / 驱动 / 日志 / `adb` / `git` / 编译**：优先让 Gemini 网页版用 **Gemination 原生工具**，速度极快且稳定。
- **桌面 GUI / 浏览器页面交互**：再调用 **`cua-driver` 工具**。
- **禁止自指循环**：不要让 Gemini 网页版用 `cua-driver` 去操控正在运行 Gemini 网页版的那个 Chrome 标签页或 Antigravity 窗口本身。

---

## 常用 CLI 命令

```bash
# 全链路 7 项体检
node bin/cli.mjs doctor [--gemination-dir <path>] [--json]

# 单独管理 Gemination 的 cua-bridge 补丁（检查 / 打补丁 / 回滚）
node bin/cli.mjs bridge --gemination-dir ~/gemination --check
node bin/cli.mjs bridge --gemination-dir ~/gemination
node bin/cli.mjs bridge --gemination-dir ~/gemination --revert

# 核验最近 10 分钟内 @Gemination 与 cua-driver 的真实调用记录
node bin/cli.mjs audit --minutes 10 --compact

# （可选）当 Chrome 以 --remote-debugging-port=9222 启动时，单命令直连跑完外包任务
node bin/cli.mjs cdp-run --prompt-file /tmp/task.txt --out /tmp/result.json --timeout 300 --markdown

# 重新生成压缩驱动并运行单元测试
npm run build:driver
npm test
```

## 常见问题排查（FAQ）

| 现象 | 原因 | 解决方法 |
| :--- | :--- | :--- |
| 审计提示 `hallucinationRisk: true`（`totalCalls: 0`） | Gemini 网页版未真正调用工具就直接回答 | 确认调用参数包含 `mentions: ["Gemination"]`（绑定真 `@Gemination` chip），并在同对话用 `newChat: false` 要求其先调工具再回答。 |
| 返回 `status: "needs_approval"` | 触发了设为“始终询问”的工具 | 在 Chrome 点击允许/拒绝，随后调用 `poll()` 续等；常用只读工具建议改为“始终允许”。 |
| Linux 下 `cua-driver` 在后台服务中报错 | `systemd --user` 缺少桌面会话环境变量 | 执行 `systemctl --user import-environment DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS && systemctl --user restart gemination.service`。 |
| `cdp-run` 提示无法访问 `127.0.0.1:9222/json/list` | Chrome 136+ 的 `chrome://inspect/#remote-debugging` 仅向 `--autoConnect` 开放 WebSocket | Antigravity 内默认直接用 `chrome-devtools` MCP 路径即可；若想用命令行 `cdp-run`，需带 `--remote-debugging-port=9222` 启动 Chrome。 |

## 致谢与协议

- 上游生态：[Gemination](https://github.com/remorser58/gemination) (MIT) · [cua-driver](https://cua.ai)
- 本项目基于 [MIT License](./LICENSE) 开源。
