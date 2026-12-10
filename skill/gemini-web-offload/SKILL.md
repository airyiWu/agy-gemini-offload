---
name: gemini-web-offload
description: >-
  Ultra-low-quota offloading from Antigravity to Gemini Web (gemini.google.com),
  where Gemini Web executes heavy local tasks (Linux/Android driver debugging,
  multi-file log/code triage, shell/adb diagnostics, or GUI/browser automation)
  via @Gemination + cua-driver and returns a concise verified report. Use when
  the user wants to save Antigravity quota, offload a heavy local investigation
  to Gemini Web, or run tasks through Antigravity -> Gemini Web -> @Gemination
  + cua-driver. Do NOT use for tiny 1-2 file reads or trivial local edits.
---

# Gemini Web Offload (Ultra-Low-Quota Mode)

Delegate heavy, multi-step local tasks to your signed-in **Gemini Web** session
(`https://gemini.google.com`), letting **@Gemination + `cua-driver`** do the
heavy lifting locally while Antigravity spends only **2–4 lightweight tool calls**
and keeps its context window lean.

```text
Antigravity (packages 1 brief)
  ──[2–3 tiny calls, 0 DOM snapshots]──► Gemini Web (gemini.google.com)
  ──[Official MCP + OAuth 2.1]─────────► @Gemination (15 local dev tools)
                                           + cua-driver (66 GUI/browser tools)
  ──[Compact Markdown + audit proof]───► Antigravity (verifies & applies edits)
```

---

## Hard Quota-Saving Rules

1. **NEVER call `take_snapshot` or `take_screenshot` on `gemini.google.com`** during offload. Full page snapshots waste tens of thousands of tokens.
2. **Check `window.__geminiOffload` before injecting**: once installed in a Gemini tab, `startNewChat()` uses SPA navigation without reloading the page, so the driver persists across all subsequent tasks in that tab!
   - Inject ONLY once per tab load: prefer `evaluate_script(sourcePath)` when the script is inside an active workspace root; otherwise pass the compact [scripts/page-driver.min.js](./scripts/page-driver.min.js) via `evaluate_script(function)` (because `chrome-devtools-mcp` restricts `sourcePath` to active workspace roots).
3. **Always pass `waitForStableDom: false`** to `evaluate_script` so `chrome-devtools` MCP does not burn extra time/tokens waiting on streaming DOM mutations.
4. **Coarse-grained delegation only**: send ONE self-contained brief (project path, exact symptoms, scope bounds, required output structure). Never micromanage Gemini Web turn-by-turn.
5. **Respect user consent boundaries**: NEVER click through Gemini Web tool-approval dialogs automatically. If `status === "needs_approval"`, pause and ask the user to approve/deny in Chrome.
6. **Avoid feedback loops**: never ask Gemini Web to use `cua-driver` to control the same Chrome Gemini tab or the Antigravity IDE window itself.

---

## Execution Protocol

### Path A: Default (`chrome-devtools` MCP — zero Chrome restart)

#### Step 1 — Find the Gemini Web tab & capture pre-task quota (0 extra turns)
In **one parallel tool round**:
1. Call `chrome-devtools:list_pages` (skip if `pageId` is already known in this session) to find:
   - The chat tab (`https://gemini.google.com/app...`, not `/usage`). If none is open, ask the user to open and sign in at `https://gemini.google.com/app` (or open it with `new_page`).
   - An optional usage tab (`https://gemini.google.com/usage`, `usagePageId`).
2. Call `swarm` with `action: "models"` and `all: true` to snapshot the current Antigravity model pool's `quota_remaining` and `quota_resets` (`agyBefore`).

*(Zero-extra-quota rule: if `usagePageId` is already open in Chrome, read it in parallel with Step 2 via a single lightweight `evaluate_script` with `waitForStableDom: false` — never call `take_snapshot`, and never navigate the chat tab away from `/app`. Reading `/usage` consumes **0 Gemini Web quota**.)*

#### Step 2 — Ensure `window.__geminiOffload` is mounted (once per tab)
First check or dispatch directly:
- If `window.__geminiOffload` might already be mounted in this tab, skip directly to Step 3 with `async () => window.__geminiOffload ? await window.__geminiOffload.offload({...}) : { status: "need_driver" }`.
- If `status === "need_driver"` (first offload in this tab):
  - Read [scripts/page-driver.min.js](./scripts/page-driver.min.js) and execute it via `chrome-devtools:evaluate_script` (`pageId`, `function: <contents of page-driver.min.js>`, `waitForStableDom: false`).
  - *(Note: `sourcePath` only works if the skill file is inside an active workspace root; passing `page-driver.min.js` via `function` works in any workspace and only runs once per tab load.)*
  - Confirm `{ editorReady: true }` in the returned JSON.

#### Step 3 — Dispatch & wait in-page (0 LLM tokens while waiting)
Draft a concise, self-contained task prompt using [references/prompt-templates.md](./references/prompt-templates.md):
- **CRITICAL — Attach real `@Gemination` mention chip**: ALWAYS pass `mentions: ["Gemination"]` (and optionally a Gemini Web Skill such as `"android-bsp-driver-debug"`). Plain text `@Gemination` does **not** bind the custom MCP connector in Gemini Web's Angular Quill editor — `mentions` triggers the real `@`-mentions menu and inserts the interactive chip!
- For **driver / code / log / `adb` / `git` / build tasks**: instruct Gemini Web to use **Gemination native tools** (`local_info`, `search_files`, `read_file`, `run_command`, `git_inspect`, `start_process`/`poll_process`) — do NOT ask for `cua-driver` unless GUI/browser interaction is actually needed.
- For **desktop GUI / browser automation**: instruct Gemini Web to use **`cua-driver` tools** (`health_report`, `get_browser_state`, `get_desktop_state`, `list_windows`, `get_accessibility_tree`, `browser_click`, `browser_type`).
- Require a **compact structured output** (root cause, exact file/line evidence, minimal patch diff or commands, ≤ 150 lines) to protect Antigravity's context budget.

Call `chrome-devtools:evaluate_script`:
- `pageId`: `<geminiPageId>`
- `waitForStableDom`: `false`
- `function`:
  ```javascript
  async () => await window.__geminiOffload.offload({
    mentions: ["Gemination"],
    prompt: "<PACKED_PROMPT>",
    newChat: true,
    maxWaitSec: 110,
    maxChars: 16000
  })
  ```
Verify `attachedMentions: [{ ok: true, name: "Gemination" }]` in the returned JSON!
*(Optional: pass `filePath: "/tmp/gemini-offload-result.json"` if you expect a large output and want to inspect sections selectively.)*

Handle the returned `status`:
- **`"completed"`**: proceed to Step 4.
- **`"running"`**: Gemini Web is still thinking or executing tools. Call `evaluate_script` once more with:
  ```javascript
  async () => await window.__geminiOffload.poll({ maxWaitSec: 110, maxChars: 16000 })
  ```
- **`"needs_approval"`**: Gemini Web paused on a tool confirmation card (`pendingApproval.snippet`). Tell the user which tool needs approval in Chrome (and optionally link [references/permissions-guide.md](./references/permissions-guide.md) so they can switch trusted read-only tools to "Always allow"). After the user approves, resume with `poll()`.
- **`"mention_not_attached"`**: The `@Gemination` chip could not be attached, so the connector is not mounted. Nothing was sent (no quota spent). Ask the user to check `gemini.google.com/customize/connectors` and re-run; pass `allowNoChip`/`requireMentions:false` (CLI `--allow-no-chip`) only to force sending anyway.
- **`"busy"` / `"error"`**: check `error` field; retry with `newChat: true` or verify the Gemini tab is signed in.

#### Step 4 — Verify Real Tool Execution & Report Dual-Side Quota (1 parallel round)
**MANDATORY** whenever the task required inspecting local files, commands, or GUI state. In **one parallel tool round** (0 extra turns):
1. Call `swarm` with `action: "models"` and `all: true` to capture `agyAfter` (`quota_remaining` & `quota_resets`).
2. If `usagePageId` (`https://gemini.google.com/usage`) is open, read `webAfter` via `chrome-devtools:evaluate_script` (`waitForStableDom: false`, calling `window.__geminiOffload?.readUsage()` or inline parser on `[data-usage-island-root]`).
3. Run ONE lightweight command using `startedAt` from Step 3 (which verifies `audit.jsonl`, logs to `~/.config/agy-gemini-offload/usage.jsonl`, and formats the quota summary in one shot):

```bash
node "<SKILL_DIR>/scripts/usage-ledger.mjs" record \
  --since "<startedAt>" \
  --compact \
  --json '{"jobId":"<jobId>","mode":"<mode>","turns":1,"promptChars":<N>,"promptTokensEst":<N>,"responseChars":<N>,"responseTokensEst":<N>,"agyToolCalls":<N>,"agyBefore":{"pool":"<pool>","remainingPercent":<N>,"resetText":"<localTime>"},"agyAfter":{"pool":"<pool>","remainingPercent":<N>,"resetText":"<localTime>"},"webBefore":<webBeforeOrNull>,"webAfter":<webAfterOrNull>}'
```

*(If you don't have `agyAfter`/`webAfter` yet during this parallel round, pass `--since "<startedAt>" --compact` to `verify-audit.mjs` first, or compute the diff directly from `agyBefore`/`agyAfter` and `webBefore`/`webAfter` in the final response.)*

- If `totalCalls > 0`: real `@Gemination` / `cua-driver` calls executed; report the verified findings + exact tool summary + the **额度消耗统计** block (Antigravity pool `before% → after%` + tool calls/tokens, and Gemini Web `/usage` current & weekly `%` + mode/turns/local tool calls).
- If `hallucinationRisk: true` (`totalCalls === 0`): **DO NOT trust unverified local claims**. Either retry once in the same chat (`newChat: false`) explicitly instructing Gemini Web to call `@Gemination` tools first, or tell the user Gemini Web replied without calling local tools.
- Users can also run `agy-gemini-offload usage` (or `npm run usage`) anytime to view today's and 7-day cumulative consumption across both sides.

---

### Path B: Standalone Single-Command CDP Runner (optional)

If the user launched Chrome with `--remote-debugging-port=9222` (instead of Chrome 136+ `chrome://inspect/#remote-debugging`), the entire send + wait + audit verification can execute in **1 single `run_command` call**:

```bash
node "<SKILL_DIR>/scripts/cdp-offload.mjs" \
  --prompt-file /tmp/gemini-task.txt \
  --out /tmp/gemini-result.json \
  --timeout 300 \
  --max-chars 16000
```

Exit codes: `0` = completed, `2` = timeout/error, `3` = `needs_approval` (ask user to approve in Chrome).

---

## Reference Docs (Load Only When Needed)

- Prompt templates (Linux/Android driver debug, log triage, GUI/browser CUA): [references/prompt-templates.md](./references/prompt-templates.md)
- Safe `@Gemination` + `cua-driver` connector permission matrix: [references/permissions-guide.md](./references/permissions-guide.md)
