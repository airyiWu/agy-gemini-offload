# agy-gemini-offload

> Ultra-low-quota **Antigravity Skill & toolkit** that connects **Antigravity → Gemini Web → `@Gemination` + `cua-driver`**, offloading heavy local tasks (Linux/Android driver debugging, large log triage, codebase investigation, desktop/browser GUI automation) to Gemini Web while returning concise, audit-verified reports to Antigravity.

[简体中文完整教程](./README.zh-CN.md) · [Architecture & Quota Engineering](./docs/ARCHITECTURE.md) · [Skill Protocol](./skill/gemini-web-offload/SKILL.md)

---

## Architecture

```text
Antigravity (Local IDE / Agent)
  ──[2–3 tiny calls, 0 DOM snapshots]──► Gemini Web (gemini.google.com)
  ──[Official MCP + OAuth 2.1 Tunnel]──► @Gemination (15 local dev tools)
                                           + cua-bridge -> cua-driver (60+ GUI/browser tools)
  ──[Clean Markdown + audit proof]─────► Antigravity (verifies & applies edits)
```

### Measured Quota Impact (Live Benchmark)

In a real multi-file firmware & Git audit (9 local `@Gemination` tool calls reading directories, searching `bsp`/`codec`/`i2s`, inspecting `git status`/`git log`, and reading `README.md` + `Kconfig`):

| Metric | Antigravity (Orchestrator) | Gemini Web (Worker) |
| :--- | :--- | :--- |
| **Live Quota Consumed** | **0% visible drop** (`33% → 33%`) | **1 web message** (`Neon High`, independent quota pool) |
| **Tool Calls** | **2 tiny calls** (`offload` + `verify-audit`) | **9 real `@Gemination` MCP calls** (all `ok: true`) |
| **DOM Snapshots / Screenshots** | **0** (71.7s wait executed in-page at 0 LLM cost) | — |
| **Context Returned to Antigravity** | **988 chars** (~500 tokens) clean Markdown | Absorbed full search results, file reads, and git logs |
| **Anti-Hallucination Proof** | Verified via `~/.config/gemination/audit.jsonl` (`hallucinationRisk: false`) | Every tool invocation logged with timestamp & duration |

### Key Features

- **Zero-Snapshot, In-Page Waiting**: Injects compact `page-driver.min.js` once per Chrome tab (SPA new-chat navigation preserves the driver across tasks), waits asynchronously inside the browser tab at **0 LLM token cost**, and returns clean Markdown only.
- **Real `@Gemination` Chip Binding**: Automatically triggers Gemini Web's Quill `@`-mentions menu to insert genuine inline mention chips (`mentions: ["Gemination"]`, plus optional Gemini Web skills) so Gemini Web reliably binds MCP tools.
- **Anti-Hallucination Audit Guard**: `verify-audit.mjs` checks `~/.config/gemination/audit.jsonl` since task start and flags `hallucinationRisk: true` if Gemini Web answers without invoking any local tools.
- **Cross-Platform `cua-driver` Bridge for Gemination**: `bridge/cua-bridge.ts` + idempotent `patch-gemination.mjs` merges `cua-driver mcp` (Linux X11/AT-SPI2, macOS, Windows) directly behind [Gemination](https://github.com/remorser58/gemination)'s OAuth 2.1 Streamable HTTP endpoint.
- **Consent-Preserving by Design**: Never auto-clicks Gemini Web permission popups; returns `status: "needs_approval"` when an "Always ask" tool needs human review.
- **Zero Runtime Dependencies**: Pure Node.js `>=22` (or Bun `>=1.4`) ESM — works immediately after `git clone`.

---

## Complete Installation Guide (From Scratch)

### Prerequisites

- **Node.js >= 22** (check with `node -v`)
- **Bun >= 1.4** (required by Gemination: `curl -fsSL https://bun.sh/install | bash`)
- **Google Chrome** signed into [https://gemini.google.com/app](https://gemini.google.com/app)
- **Antigravity** installed locally

---

### Step 1 — Install `cua-driver` (Desktop & Browser Control)

**Linux / macOS:**

```bash
/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"
cua-driver doctor
```

**Windows (PowerShell):**

```powershell
irm https://cua.ai/driver/install.ps1 | iex
cua-driver doctor
```

*(Optional: if you only need local code/git/shell debugging and don't need GUI/browser control, you can skip `cua-driver` — Gemination's 15 native tools still work standalone.)*

---

### Step 2 — Install & Connect Gemination to Gemini Web

```bash
git clone https://github.com/remorser58/gemination.git ~/gemination
cd ~/gemination
bun install --frozen-lockfile
```

Start Gemination with an HTTPS tunnel (Tailscale Funnel for a permanent URL, or Cloudflare Quick Tunnel for instant setup):

```bash
# Recommended: permanent free HTTPS via Tailscale Funnel
bun run start:tailscale
# Or install as a background service:
bun run service:install
```

In Chrome, connect Gemination to Gemini Web:

1. Open [https://gemini.google.com/customize/connectors](https://gemini.google.com/customize/connectors) → **Add Custom Connector**.
2. Enter your Gemination MCP URL (e.g. `https://<your-host>.ts.net/mcp`), leave Client ID/Secret empty, and complete the one-time OAuth approval using the local PIN shown by Gemination.
3. Open Gemination Studio (`http://127.0.0.1:3848/`) to add the local project folders you want Gemini Web to access (`roots`).

---

### Step 3 — Clone & Install `agy-gemini-offload`

```bash
git clone https://github.com/airyiWu/agy-gemini-offload.git
cd agy-gemini-offload

# Installs the Antigravity Skill (~/.gemini/config/skills/gemini-web-offload)
# and idempotently patches ~/gemination with cross-platform cua-bridge.ts
node bin/cli.mjs install --gemination-dir ~/gemination
```

Optional installer flags:

```bash
# Install as an Antigravity Plugin instead of a standalone Skill
node bin/cli.mjs install --plugin --gemination-dir ~/gemination

# Auto-install cua-driver + clone Gemination if not already present
node bin/cli.mjs install --install-cua --clone-gemination --gemination-dir ~/gemination
```

Then **restart Gemination** so it loads `cua-bridge.ts`:

```bash
# Linux (systemd user service) — import desktop session vars first so cua-driver sees X11/AT-SPI2
systemctl --user import-environment DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS
systemctl --user restart gemination.service
```

---

### Step 4 — Enable Chrome Remote Debugging & `chrome-devtools` MCP

1. In Google Chrome, open **`chrome://inspect/#remote-debugging`** and enable remote debugging (leave Chrome running and signed into `https://gemini.google.com/app`).
2. Add `chrome-devtools` MCP to `~/.gemini/config/mcp_config.json` (if not already present):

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

### Step 5 — Sync Tools & Set Safe Connector Permissions

1. Open [https://gemini.google.com/customize/connectors](https://gemini.google.com/customize/connectors) → **Gemination** to sync all 15 Gemination + 60+ `cua-driver` tools.
2. *(Recommended)* Set read-only tools (`local_info`, `list_directory`, `read_file`, `search_files`, `git_inspect`, `health_report`, `get_browser_state`, `list_windows`, `get_accessibility_tree`) to **Always allow**. Keep write/shell/GUI-input tools (`write_file`, `edit_file`, `run_command`, `click`, `type_text`) on **Always ask**. See [permissions-guide.md](./skill/gemini-web-offload/references/permissions-guide.md).

---

### Step 6 — Run the 7-Point Health Check

```bash
node bin/cli.mjs doctor --gemination-dir ~/gemination
```

Expected output:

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

## Daily Usage in Antigravity

Once installed, simply ask Antigravity to offload heavy tasks:

- **Driver / BSP debugging**:
  > "Use `gemini-web-offload` to have Gemini Web + `@Gemination` inspect `drivers/power/supply` and `dmesg` for the charging regression, verify real tool execution, and bring back root cause + minimal patch plan."
- **Large log triage**:
  > "Offload analyzing `/path/to/build.log` to Gemini Web via `@Gemination` and return only the first failing target, timeline, and culprit files."
- **Desktop GUI / Browser inspection**:
  > "Use `gemini-web-offload` with `@Gemination` + `cua-driver` to inspect the active test window state and report UI status."

### Best Practices

- **Code/driver/git/log/adb tasks** → let Gemini Web use **Gemination native tools** (`search_files`, `read_file`, `git_inspect`, `run_command`).
- **Desktop GUI / browser control** → use **`cua-driver` tools** (`health_report`, `list_windows`, `get_browser_state`, `get_accessibility_tree`).
- **Avoid loops** → never tell Gemini Web to use `cua-driver` on the Chrome tab running Gemini Web or on the Antigravity window itself.

---

## CLI Reference

```bash
# Full 7-hop health diagnostics
node bin/cli.mjs doctor [--gemination-dir <path>] [--json]

# Install Skill or Plugin + patch Gemination
node bin/cli.mjs install [--skill|--plugin] [--copy] [--gemination-dir <path>] [--install-cua] [--clone-gemination] [--skip-bridge]

# Manage the cua-bridge patch inside Gemination
node bin/cli.mjs bridge --gemination-dir ~/gemination --check
node bin/cli.mjs bridge --gemination-dir ~/gemination
node bin/cli.mjs bridge --gemination-dir ~/gemination --revert

# Verify real @Gemination / cua-driver calls from audit.jsonl
node bin/cli.mjs audit --minutes 10 --compact

# Optional: single-command standalone CDP offload (when Chrome runs with --remote-debugging-port=9222)
node bin/cli.mjs cdp-run --prompt-file /tmp/task.txt --out /tmp/result.json --timeout 300 --markdown

# Rebuild minified page-driver & run unit tests
npm run build:driver
npm test
```

## Troubleshooting

| Symptom | Cause | Fix |
| :--- | :--- | :--- |
| `hallucinationRisk: true` (`totalCalls: 0`) | Gemini Web replied from memory without invoking MCP | Ensure `mentions: ["Gemination"]` was passed (so the real mention chip attaches), then retry once with `newChat: false`. |
| `status: "needs_approval"` | A tool marked **Always ask** paused for confirmation | Click Allow/Deny in Chrome, then resume with `window.__geminiOffload.poll()`. Switch trusted read-only tools to **Always allow**. |
| `cua-driver` fails under Linux `systemd --user` | Missing `DISPLAY` / `XAUTHORITY` / D-Bus env vars | Run `systemctl --user import-environment DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS && systemctl --user restart gemination.service`. |
| `cdp-run` says `Cannot query http://127.0.0.1:9222/json/list` | Chrome 136+ `chrome://inspect/#remote-debugging` only exposes `DevToolsActivePort` for `--autoConnect` | Use the default `chrome-devtools` MCP mode in Antigravity, or launch Chrome with `--remote-debugging-port=9222` if you specifically want `cdp-run`. |

## Credits & License

- Built on top of [Gemination](https://github.com/remorser58/gemination) (MIT) and [cua-driver](https://cua.ai).
- Released under the [MIT License](./LICENSE).
