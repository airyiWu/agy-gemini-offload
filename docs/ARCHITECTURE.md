# Architecture & Quota Engineering

## 1. End-to-End Execution Chain

```text
+-------------------------------------------------------------------------+
| Antigravity (Orchestrator)                                              |
|  - Holds final coding context & applies verified edits                  |
|  - Calls `gemini-web-offload` skill (2-4 lightweight calls total)       |
+------------------------------------+------------------------------------+
                                     |
        Path A: chrome-devtools MCP  |  Path B: Direct CDP (`cdp-offload.mjs`)
        evaluate_script(sourcePath)  |  single `run_command` via ws://127.0.0.1
                                     v
+-------------------------------------------------------------------------+
| External Google Chrome (Signed-in https://gemini.google.com)            |
|  - `window.__geminiOffload` injects prompt & waits in-page (0 LLM cost) |
|  - Extracts clean Markdown from `model-response` (excludes thoughts)    |
|  - Detects tool-approval cards cleanly without bypassing user consent   |
+------------------------------------+------------------------------------+
                                     |
             Official Gemini Custom Connector (Streamable HTTP + OAuth 2.1)
             over Tailscale Funnel / Cloudflare Quick Tunnel
                                     v
+-------------------------------------------------------------------------+
| Local Gemination MCP Server (127.0.0.1:3847)                            |
|  - 15 native tools: files, search, git, bounded shell, background procs |
|  - `cua-bridge.ts`: persistent stdio MCP client to `cua-driver mcp`     |
|    exposing 60+ native desktop/browser CUA tools (X11/macOS/Win)        |
|  - Writes every invocation to `~/.config/gemination/audit.jsonl`        |
+------------------------------------+------------------------------------+
                                     |
             Anti-Hallucination Verification (`verify-audit.mjs`)
                                     v
+-------------------------------------------------------------------------+
| Antigravity verifies real tool calls occurred, then acts on report      |
+-------------------------------------------------------------------------+
```

## 2. Why Naive Browser Automation Wastes Quota (and How This Fixes It)

| Aspect | Naive Browser Agent / MCP Loop | `agy-gemini-offload` |
| :--- | :--- | :--- |
| Page inspection | Repeated `take_snapshot` / screenshots (10k–40k tokens each) | **0 snapshots**; tiny JSON return from `evaluate_script` |
| Waiting for Gemini Web | 5–20 polling LLM turns | **0 LLM turns**; async `setTimeout` + stability watcher inside browser tab |
| Driver JS payload | Pasted inline in every tool call | Loaded from local disk via `sourcePath` (**0 prompt tokens**) |
| Hallucination risk | Undetected if Gemini Web fakes a reply without calling MCP | Verified against `~/.config/gemination/audit.jsonl` (`verify-audit.mjs`) |
| Typical Antigravity cost per heavy driver triage | 80k–250k tokens (15–40 turns) | **~2k–6k tokens (3–4 calls)** |

## 3. Completion Detection State Machine

Gemini Web frequently executes multi-step `@Gemination` tool calls with brief
pauses between calls. `page-driver.js` avoids premature returns by requiring
**all four** invariants before reporting `status: "completed"`:

1. A new `model-response` node appeared (`responses.length > prevResponseCount`) with non-empty text.
2. No Stop-generating button is visible (`button.stop`, `Stop` / `停止`).
3. No progress spinner / loading animation is visible inside the response or chat window.
4. `message-actions` (`copy-button` / feedback bar) is visibly mounted **and** extracted response content remains byte-identical for `stableMs` (default `2500ms`).

If a connector confirmation prompt (`Allow`/`Deny`, `允许`/`拒绝`) appears at any
time, the watcher exits immediately with `status: "needs_approval"` and waits
for the user to decide in Chrome.

## 4. Security Boundaries

- **OAuth 2.1 + Local Tunnel Preserved**: `cua-driver` is bridged *behind* Gemination's existing OAuth 2.1 + workspace boundary rather than exposing an unauthenticated local proxy.
- **No Consent Bypass**: `page-driver.js` never auto-clicks permission dialogs.
- **Safe Prompt Injection**: Quill `<p>` nodes are populated via `textContent`, never `innerHTML`.
- **Bounded Output**: `maxChars` caps returned Markdown so oversized Gemini replies cannot blow up Antigravity's context window.
