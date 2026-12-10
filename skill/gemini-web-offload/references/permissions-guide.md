# Safe Connector Permission Guide (`@Gemination` + `cua-driver`)

Open `https://gemini.google.com/customize/connectors` -> **Gemination** to
configure per-tool approval policies.

Setting **read-only inspection tools** to **Always allow (始终允许)** removes
unnecessary confirmation popups during low-quota offload runs while keeping
write/exec/GUI-input actions protected by **Always ask (始终询问)**.

## Recommended Policy Matrix

| Category | Tools | Recommended Setting | Why |
| :--- | :--- | :--- | :--- |
| **Gemination Read-Only** | `local_info`, `list_directory`, `read_file`, `search_files`, `git_inspect`, `list_processes`, `poll_process`, `accounts_status` | **Always allow** | Zero side effects; eliminates 80%+ of approval pauses during driver/code triage |
| **cua-driver Read-Only** | `health_report`, `list_windows`, `get_desktop_state`, `get_browser_state`, `get_accessibility_tree`, `get_focused_element` | **Always allow** | Safe observation for GUI/browser inspection |
| **Gemination Write / Shell** | `write_file`, `edit_file`, `run_command`, `start_process`, `stop_process` | **Always ask** (or selectively allow `run_command` only if you rely heavily on automated `adb`/`dmesg` reads and accept the risk) | Protects local repo and shell execution with explicit human consent |
| **cua-driver Mutating Input** | `click`, `type_text`, `press_key`, `browser_click`, `browser_type`, `browser_set_input_files`, etc. | **Always ask** | Prevents unintended clicks/typing in desktop apps |

## Why `gemini-web-offload` Never Auto-Clicks "Allow"

By design, `page-driver.js` **never** clicks tool approval buttons on your
behalf. When Gemini Web requests a tool marked **Always ask**, `page-driver.js`
immediately returns `{ status: "needs_approval", pendingApproval }` so
Antigravity can prompt you to review and approve in Chrome, then seamlessly
resume waiting with `poll()`.
