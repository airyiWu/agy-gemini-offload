() => {
  const DRIVER_VERSION = "0.1.0";

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
    if (typeof el.getBoundingClientRect === "function") {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
    }
    if (typeof getComputedStyle === "function") {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
    }
    return true;
  }

  function findEditor() {
    const selectors = [
      'rich-textarea div.ql-editor[role="textbox"]',
      'div.ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"]',
      '[role="textbox"][contenteditable="true"]',
      "textarea",
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && isVisible(el)) return el;
    }
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function findInputRoot() {
    return (
      document.querySelector("input-area-v2") ||
      document.querySelector(".input-area-container") ||
      document.querySelector(".input-area") ||
      document.body
    );
  }

  function findSendButton() {
    const root = findInputRoot();
    const directSelectors = [
      "button.send-button:not([disabled])",
      'button[data-test-id="send-button"]:not([disabled])',
      "button.submit:not([disabled])",
      ".send-button-container button:not([disabled])",
    ];
    for (const sel of directSelectors) {
      const btn = root.querySelector(sel) || document.querySelector(sel);
      if (btn && isVisible(btn) && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") {
        const label = `${btn.getAttribute("aria-label") || ""} ${btn.innerText || ""}`;
        if (!/stop|停止|中止/i.test(label)) return btn;
      }
    }

    const sendRe = /^(send|submit|send message|发送|发送消息|提交|傳送|送信|전송)/i;
    const stopRe = /stop|停止|中止|voice|mic|语音|語音|upload|上传|上傳/i;
    const buttons = [...root.querySelectorAll("button")];
    for (const btn of buttons) {
      if (!isVisible(btn) || btn.disabled || btn.getAttribute("aria-disabled") === "true") continue;
      const aria = (btn.getAttribute("aria-label") || "").trim();
      const text = (btn.innerText || "").trim();
      if (stopRe.test(aria) || stopRe.test(text)) continue;
      if (sendRe.test(aria) || sendRe.test(text)) return btn;
    }
    return null;
  }

  function findStopButton() {
    const root = findInputRoot();
    const selectors = [
      "button.stop",
      'button[data-test-id="stop-button"]',
      'button[aria-label*="Stop"]',
      'button[aria-label*="停止"]',
      'button[aria-label*="中止"]',
      ".stop-icon",
    ];
    for (const sel of selectors) {
      const el = root.querySelector(sel) || document.querySelector(sel);
      if (el && isVisible(el)) return el;
    }
    const buttons = [...root.querySelectorAll("button")];
    for (const btn of buttons) {
      if (!isVisible(btn)) continue;
      const aria = (btn.getAttribute("aria-label") || "").trim();
      if (/stop generating|stop response|停止生成|停止回答|停止回應/i.test(aria)) {
        return btn;
      }
    }
    return null;
  }

  function getModelResponses() {
    return [...document.querySelectorAll("model-response")];
  }

  function hasActionBar(responseEl) {
    if (!responseEl) return false;
    const candidates = responseEl.querySelectorAll(
      "message-actions, copy-button, thumb-up-button, thumb-down-button, regenerate-button",
    );
    for (const el of candidates) {
      if (isVisible(el)) return true;
    }
    return false;
  }

  function hasActiveSpinner(responseEl) {
    const scopes = [responseEl, document.querySelector("chat-window")].filter(Boolean);
    const sel =
      'mat-progress-spinner, mat-progress-bar, chat-loading-animation, [aria-busy="true"], .loading-indicator, .response-loading';
    for (const scope of scopes) {
      const nodes = scope.querySelectorAll(sel);
      for (const n of nodes) {
        if (isVisible(n)) return true;
      }
    }
    return false;
  }

  function detectApprovalPrompt(latestResponseEl) {
    // Detect connector tool confirmation cards without clicking them (preserves user consent boundary).
    const allowRe =
      /^(allow|allow once|always allow|confirm|approve|continue|允许|仅允许这一次|始终允许|确认|批准|繼續|继续)$/i;
    const denyRe = /^(deny|don't allow|decline|reject|cancel|拒绝|不允许|取消|拒絕)$/i;

    const containers = [
      ...document.querySelectorAll('[role="dialog"], mat-dialog-container, .cdk-overlay-pane'),
    ];
    if (latestResponseEl) containers.unshift(latestResponseEl);

    for (const container of containers) {
      if (!isVisible(container)) continue;
      const buttons = [...container.querySelectorAll("button")].filter(
        (b) => isVisible(b) && !b.disabled,
      );
      const allowBtns = [];
      const denyBtns = [];
      for (const btn of buttons) {
        const label = ((btn.innerText || btn.getAttribute("aria-label") || "").trim()).replace(
          /\s+/g,
          " ",
        );
        if (!label || label.length > 32) continue;
        if (allowRe.test(label)) allowBtns.push(label);
        else if (denyRe.test(label)) denyBtns.push(label);
      }
      if (allowBtns.length > 0 && denyBtns.length > 0) {
        const snippet = (container.innerText || "").trim().replace(/\s+/g, " ").slice(0, 400);
        return {
          detected: true,
          buttons: [...allowBtns, ...denyBtns],
          snippet,
        };
      }
    }
    return null;
  }

  function extractCodeBlockMarkdown(node) {
    const codeEl = node.querySelector("code") || node.querySelector("pre");
    const rawCode = (codeEl ? codeEl.textContent : node.textContent) || "";
    let lang = "";
    const langClass = codeEl?.className?.toString?.().match(/language-([a-z0-9_+-]+)/i);
    if (langClass) {
      lang = langClass[1].toLowerCase();
    } else {
      const header = node.querySelector(
        ".code-block-decoration span, .code-block-header span, [data-test-id='code-block-language']",
      );
      const headerText = (header?.textContent || "").trim();
      if (headerText && headerText.length <= 24 && !/copy|download|复制|下载/i.test(headerText)) {
        lang = headerText.toLowerCase() === "plaintext" ? "" : headerText.toLowerCase();
      }
    }
    const cleanCode = rawCode.replace(/^\n+|\n+$/g, "");
    const fence = cleanCode.includes("```") ? "````" : "```";
    return `\n${fence}${lang}\n${cleanCode}\n${fence}\n`;
  }

  function tableToMarkdown(tableEl) {
    const rows = [...tableEl.querySelectorAll("tr")].map((tr) =>
      [...tr.querySelectorAll("th, td")].map((cell) =>
        (cell.innerText || cell.textContent || "").trim().replace(/\|/g, "\\|").replace(/\n+/g, " "),
      ),
    );
    if (rows.length === 0) return "";
    const cols = Math.max(...rows.map((r) => r.length));
    const pad = (r) => [...r, ...Array(Math.max(0, cols - r.length)).fill("")];
    const header = pad(rows[0]);
    const sep = Array(cols).fill("---");
    const body = rows.slice(1).map(pad);
    const lines = [
      `| ${header.join(" | ")} |`,
      `| ${sep.join(" | ")} |`,
      ...body.map((r) => `| ${r.join(" | ")} |`),
    ];
    return `\n${lines.join("\n")}\n`;
  }

  function domToMarkdown(node, depth = 0) {
    if (!node) return "";
    if (node.nodeType === 3) {
      return node.nodeValue || "";
    }
    if (node.nodeType !== 1) return "";

    const tag = node.tagName.toUpperCase();
    if (
      tag === "SCRIPT" ||
      tag === "STYLE" ||
      tag === "BUTTON" ||
      tag === "MAT-ICON" ||
      tag === "GEM-ICON" ||
      tag === "MODEL-THOUGHTS" ||
      tag === "THINKING-OVERLAY" ||
      tag === "MESSAGE-ACTIONS" ||
      tag === "SOURCES-LIST" ||
      tag === "FREEMIUM-RAG-DISCLAIMER" ||
      tag === "COPY-BUTTON"
    ) {
      return "";
    }

    if (tag === "CODE-BLOCK") {
      return extractCodeBlockMarkdown(node);
    }
    if (tag === "PRE") {
      if (node.closest && node.closest("code-block")) return "";
      return extractCodeBlockMarkdown(node);
    }
    if (tag === "TABLE") {
      return tableToMarkdown(node);
    }
    if (tag === "BR") return "\n";
    if (tag === "HR") return "\n---\n";

    const childrenMd = () => [...node.childNodes].map((c) => domToMarkdown(c, depth)).join("");

    if (/^H[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      return `\n${"#".repeat(level)} ${childrenMd().trim()}\n\n`;
    }
    if (tag === "P") {
      const t = childrenMd().trim();
      return t ? `${t}\n\n` : "";
    }
    if (tag === "STRONG" || tag === "B") {
      const t = childrenMd().trim();
      return t ? `**${t}**` : "";
    }
    if (tag === "EM" || tag === "I") {
      const t = childrenMd().trim();
      return t ? `*${t}*` : "";
    }
    if (tag === "CODE") {
      const t = (node.textContent || "").trim();
      return t ? `\`${t}\`` : "";
    }
    if (tag === "A") {
      const href = node.getAttribute("href") || "";
      const t = childrenMd().trim();
      if (!t) return "";
      return href ? `[${t}](${href})` : t;
    }
    if (tag === "BLOCKQUOTE") {
      const t = childrenMd()
        .trim()
        .split("\n")
        .map((l) => `> ${l}`)
        .join("\n");
      return t ? `\n${t}\n\n` : "";
    }
    if (tag === "UL" || tag === "OL") {
      const items = [...node.children].filter((c) => c.tagName && c.tagName.toUpperCase() === "LI");
      const indent = "  ".repeat(depth);
      const lines = items.map((li, idx) => {
        const prefix = tag === "OL" ? `${idx + 1}. ` : "- ";
        const body = [...li.childNodes]
          .map((c) => domToMarkdown(c, depth + 1))
          .join("")
          .trim()
          .replace(/\n{2,}/g, "\n" + indent + "  ");
        return `${indent}${prefix}${body}`;
      });
      return lines.length ? `\n${lines.join("\n")}\n\n` : "";
    }
    if (tag === "DIV" || tag === "SECTION" || tag === "ARTICLE") {
      const t = childrenMd();
      return t;
    }
    return childrenMd();
  }

  function extractResponse(responseEl, maxChars = 24000) {
    if (!responseEl) return { markdown: "", charCount: 0, truncated: false };
    const contentRoot =
      responseEl.querySelector("message-content .markdown") ||
      responseEl.querySelector("message-content .markdown-main-panel") ||
      responseEl.querySelector("message-content") ||
      responseEl.querySelector(".markdown") ||
      responseEl;

    let md = domToMarkdown(contentRoot)
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    if (!md) {
      md = (contentRoot.innerText || contentRoot.textContent || "").trim();
    }

    const charCount = md.length;
    let truncated = false;
    if (maxChars > 0 && md.length > maxChars) {
      md = `${md.slice(0, maxChars)}\n\n...[truncated ${charCount - maxChars} chars; full thread at ${location.href}]`;
      truncated = true;
    }
    return { markdown: md, charCount, truncated };
  }

  async function startNewChat(timeoutMs = 8000) {
    const selectors = [
      'a[href="/app"]',
      '[data-test-id="side-nav-sparkle-button"]',
      'button[aria-label*="New chat"]',
      'button[aria-label*="新对话"]',
      'a[aria-label*="新对话"]',
    ];
    let target = null;
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) {
        target = el;
        break;
      }
    }
    if (!target) {
      return { ok: false, reason: "new_chat_button_not_found" };
    }
    target.click();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(200);
      const editor = findEditor();
      if (editor && getModelResponses().length === 0) {
        return { ok: true, url: location.href };
      }
    }
    return {
      ok: Boolean(findEditor()),
      url: location.href,
      warning: "responses_not_cleared_within_timeout",
    };
  }

  function clearEditor(editor) {
    editor.focus();
    if (editor.tagName === "TEXTAREA") {
      editor.value = "";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    try {
      document.execCommand("selectAll", false);
      document.execCommand("delete", false);
    } catch {
      while (editor.firstChild) editor.removeChild(editor.firstChild);
    }
  }

  function findMentionMenuItem(name) {
    const target = String(name).replace(/^@+/, "").trim().toLowerCase();
    if (!target) return null;
    const candidates = [
      ...document.querySelectorAll(
        '.cdk-overlay-pane button.at-mentions-v2-item, .cdk-overlay-pane [role="menuitem"], at-mentions-menu-v2 button, at-mentions-menu-v2 [role="option"]',
      ),
    ];
    let partial = null;
    for (const btn of candidates) {
      if (!isVisible(btn) || btn.disabled) continue;
      const fullText = (btn.innerText || btn.textContent || "").trim();
      const firstLine = fullText.split(/\r?\n/)[0].trim().toLowerCase();
      if (firstLine === target) return btn;
      if (!partial && firstLine.startsWith(target)) partial = btn;
    }
    return partial;
  }

  async function insertMentionChip(editor, name, timeoutMs = 3000) {
    const cleanName = String(name).replace(/^@+/, "").trim();
    if (!cleanName || editor.tagName === "TEXTAREA") {
      return { ok: false, name: cleanName, reason: "unsupported_editor" };
    }

    editor.focus();
    editor.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "@",
        code: "Digit2",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    document.execCommand("insertText", false, "@");
    editor.dispatchEvent(
      new KeyboardEvent("keyup", {
        key: "@",
        code: "Digit2",
        shiftKey: true,
        bubbles: true,
      }),
    );

    const deadline = Date.now() + timeoutMs;
    let item = null;
    while (Date.now() < deadline) {
      await sleep(150);
      item = findMentionMenuItem(cleanName);
      if (item) break;
    }

    if (!item) {
      return { ok: false, name: cleanName, reason: "mention_item_not_found" };
    }

    item.click();
    await sleep(250);
    return { ok: true, name: cleanName };
  }

  function appendPromptText(editor, prompt) {
    editor.focus();
    const text = String(prompt).replace(/\r\n/g, "\n");
    if (editor.tagName === "TEXTAREA") {
      editor.value = (editor.value ? `${editor.value} ` : "") + text;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }

    // Prefer execCommand('insertText') so Quill preserves any previously inserted @-mention chips.
    let inserted = false;
    try {
      if (typeof document.execCommand === "function") {
        inserted = document.execCommand("insertText", false, text);
      }
    } catch {
      inserted = false;
    }

    if (!inserted) {
      const lines = text.split("\n");
      for (const line of lines) {
        const p = document.createElement("p");
        if (line.length === 0) {
          p.appendChild(document.createElement("br"));
        } else {
          p.textContent = line;
        }
        editor.appendChild(p);
      }
    }

    editor.classList.remove("ql-blank");
    try {
      editor.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: text.slice(0, 64),
        }),
      );
    } catch {
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    }
    editor.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function setPromptText(editor, prompt, mentions = []) {
    clearEditor(editor);
    const attachedMentions = [];
    for (const m of mentions) {
      const res = await insertMentionChip(editor, m);
      attachedMentions.push(res);
    }
    const prefix = attachedMentions.some((m) => m.ok) ? " " : "";
    appendPromptText(editor, prefix + prompt);
    return attachedMentions;
  }

  function getModeInfo() {
    const modeBtn = document.querySelector('[data-test-id="bard-mode-menu-button"]');
    return modeBtn
      ? (modeBtn.innerText || modeBtn.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim()
      : null;
  }

  function estimateTokens(text) {
    if (!text) return 0;
    const str = String(text);
    const cjk = (str.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
    const other = str.length - cjk;
    return Math.ceil(cjk * 0.7 + other * 0.25);
  }

  function detectLimitBanner() {
    const selectors = ["bot-banner", "chat-app-banners", "chat-app-announcement-banners", '[role="alert"]'];
    const limitRe = /reached your limit|usage limit|quota|rate limit|用量限额|已达.*上限|额度已用完|配额/i;
    for (const sel of selectors) {
      const nodes = [...document.querySelectorAll(sel)];
      for (const node of nodes) {
        if (!isVisible(node)) continue;
        const text = (node.innerText || "").replace(/\s+/g, " ").trim();
        if (text && limitRe.test(text)) {
          return { detected: true, text: text.slice(0, 220) };
        }
      }
    }
    return null;
  }

  function parseUsageCard(text) {
    if (!text) return null;
    const lines = String(text)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && l !== "info");
    const joined = lines.join("\n");
    const pctMatch = joined.match(/(\d+(?:\.\d+)?)\s*%/);
    const resetMatch =
      joined.match(/(?:重置时间|resets?(?:\s+at|\s+on)?)\s*[:：]?\s*([^\n]+)/i) || null;
    return {
      label: lines[0] || null,
      usedPercent: pctMatch ? Number(pctMatch[1]) : null,
      resetText: resetMatch ? resetMatch[1].trim() : null,
      raw: joined.slice(0, 200),
    };
  }

  function readUsage() {
    const island =
      document.querySelector("[data-usage-island-root]") ||
      document.querySelector("declared-route-island-page");
    const isUsageUrl = /\/usage(?:[/?#]|$)/i.test(location.pathname || location.href || "");
    if (!island && !isUsageUrl) {
      return {
        ok: false,
        reason: "not_on_usage_page",
        url: location.href,
        capturedAt: new Date().toISOString(),
      };
    }

    const scope = island || document.body;
    const updatedEl = scope.querySelector('[data-testid="usage-updated"]');
    const currentEl = scope.querySelector('[data-testid="current-usage"]');
    const listItems = [...scope.querySelectorAll("li")];

    const header = scope.querySelector("header");
    let tier = null;
    if (header) {
      for (const el of header.querySelectorAll("span")) {
        const t = (el.innerText || "").trim();
        if (/^(ULTRA|PRO|PLUS|ADVANCED|FREE)$/.test(t)) {
          tier = t;
          break;
        }
      }
      if (!tier) {
        const headerText = (header.innerText || "").trim();
        const tierMatch = headerText.match(/\b(ULTRA|PRO|PLUS|ADVANCED|FREE)\b/);
        if (tierMatch) tier = tierMatch[1];
      }
    }

    let current = currentEl ? parseUsageCard(currentEl.innerText) : null;
    let weekly = null;

    for (const li of listItems) {
      const txt = (li.innerText || "").trim();
      if (!txt) continue;
      if (!current && /当前用量|current usage/i.test(txt)) {
        current = parseUsageCard(txt);
      } else if (!weekly && /每周限额|weekly limit|weekly usage/i.test(txt)) {
        weekly = parseUsageCard(txt);
      }
    }

    if (!weekly && listItems.length >= 2) {
      const candidate = listItems.find((li) => li !== currentEl && /%/.test(li.innerText || ""));
      if (candidate) weekly = parseUsageCard(candidate.innerText);
    }

    const updatedText = updatedEl
      ? (updatedEl.innerText || "").trim()
      : ((scope.innerText || "").match(/[^\n]*(?:前更新|updated\s+[^\n]*ago|just updated)[^\n]*/i)?.[0] || "").trim() || null;

    const ok = Boolean(current?.usedPercent !== null && current?.usedPercent !== undefined) ||
      Boolean(weekly?.usedPercent !== null && weekly?.usedPercent !== undefined);

    return {
      ok,
      reason: ok ? null : "usage_cards_not_ready",
      url: location.href,
      capturedAt: new Date().toISOString(),
      tier,
      updatedText,
      current,
      weekly,
    };
  }

  async function waitForCompletion(state, opts = {}) {
    const maxWaitMs = Math.max(3, Number(opts.maxWaitSec ?? 110)) * 1000;
    const pollMs = Math.max(250, Number(opts.pollMs ?? 800));
    const stableMs = Math.max(1000, Number(opts.stableMs ?? 2500));
    const maxChars = Number(opts.maxChars ?? 24000);

    const waitStart = Date.now();
    const deadline = waitStart + maxWaitMs;
    let lastSig = "";
    let stableSince = 0;

    while (Date.now() < deadline) {
      const responses = getModelResponses();
      const hasNewResponse = responses.length > state.prevResponseCount;
      const latest = hasNewResponse ? responses[responses.length - 1] : null;

      const approval = detectApprovalPrompt(latest);
      if (approval) {
        state.lastStatus = "needs_approval";
        state.chatUrl = location.href;
        return {
          status: "needs_approval",
          jobId: state.jobId,
          startedAt: state.startedAt,
          checkedAt: new Date().toISOString(),
          elapsedMs: Date.now() - state.startedAtMs,
          chatUrl: location.href,
          mode: getModeInfo(),
          pendingApproval: approval,
          message:
            "Gemini Web paused for user tool approval. Approve/deny in Chrome, then call poll() to resume.",
        };
      }

      const stopBtn = findStopButton();
      const spinner = hasActiveSpinner(latest);
      const actionsReady = hasActionBar(latest);
      const extracted = latest ? extractResponse(latest, maxChars) : { markdown: "", charCount: 0 };

      const sig = `${responses.length}:${extracted.charCount}:${extracted.markdown.slice(-120)}`;
      if (hasNewResponse && extracted.charCount > 0 && !stopBtn && !spinner && actionsReady) {
        if (sig === lastSig) {
          if (!stableSince) stableSince = Date.now();
          if (Date.now() - stableSince >= stableMs) {
            state.lastStatus = "completed";
            state.chatUrl = location.href;
            return {
              status: "completed",
              jobId: state.jobId,
              startedAt: state.startedAt,
              finishedAt: new Date().toISOString(),
              elapsedMs: Date.now() - state.startedAtMs,
              chatUrl: location.href,
              mode: getModeInfo(),
              responseCount: responses.length,
              promptChars: state.promptChars ?? 0,
              promptTokensEst: state.promptTokensEst ?? 0,
              charCount: extracted.charCount,
              responseTokensEst: estimateTokens(extracted.markdown),
              truncated: extracted.truncated,
              limitBanner: detectLimitBanner(),
              markdown: extracted.markdown,
            };
          }
        } else {
          lastSig = sig;
          stableSince = Date.now();
        }
      } else {
        lastSig = sig;
        stableSince = 0;
      }

      await sleep(pollMs);
    }

    const responses = getModelResponses();
    const latest = responses.length > state.prevResponseCount ? responses[responses.length - 1] : null;
    const partial = latest ? extractResponse(latest, 1200) : { markdown: "", charCount: 0 };
    state.lastStatus = "running";
    state.chatUrl = location.href;

    return {
      status: "running",
      jobId: state.jobId,
      startedAt: state.startedAt,
      checkedAt: new Date().toISOString(),
      elapsedMs: Date.now() - state.startedAtMs,
      chatUrl: location.href,
      mode: getModeInfo(),
      stopVisible: Boolean(findStopButton()),
      spinnerVisible: hasActiveSpinner(latest),
      actionsReady: hasActionBar(latest),
      partialChars: partial.charCount,
      partialPreview: partial.markdown.slice(-300),
      message: "Gemini Web is still generating or executing tools. Call window.__geminiOffload.poll() to continue waiting.",
    };
  }

  async function offload(opts = {}) {
    const prompt = typeof opts.prompt === "string" ? opts.prompt.trim() : "";
    if (!prompt) {
      return { status: "error", error: "prompt is required and must be a non-empty string" };
    }

    if (opts.newChat) {
      await startNewChat();
    }

    const editor = findEditor();
    if (!editor) {
      return {
        status: "error",
        error: "Gemini prompt editor not found. Ensure https://gemini.google.com/app is loaded and signed in.",
        url: location.href,
      };
    }

    if (findStopButton()) {
      return {
        status: "busy",
        error: "Gemini Web is currently generating a response. Wait or pass newChat: true.",
        url: location.href,
      };
    }

    const prevResponseCount = getModelResponses().length;
    const startedAtMs = Date.now();
    const mentions = Array.isArray(opts.mentions)
      ? opts.mentions.filter((x) => typeof x === "string" && x.trim())
      : opts.connector
        ? [String(opts.connector)]
        : [];
    const state = {
      jobId: `job_${startedAtMs.toString(36)}`,
      startedAt: new Date(startedAtMs).toISOString(),
      startedAtMs,
      prevResponseCount,
      chatUrl: location.href,
      lastStatus: "sending",
      attachedMentions: [],
      promptChars: prompt.length,
      promptTokensEst: estimateTokens(prompt),
    };
    window.__geminiOffloadState = state;

    state.attachedMentions = await setPromptText(editor, prompt, mentions);

    // Abort before sending if a requested @-mention chip failed to attach: without it the
    // connector is not mounted, Gemini would only hallucinate and burn quota.
    const failedMentions = state.attachedMentions.filter((m) => !m.ok);
    if (failedMentions.length && opts.requireMentions !== false) {
      clearEditor(editor);
      window.__geminiOffloadState = null;
      return {
        ok: false,
        status: "mention_not_attached",
        error:
          "Requested @-mention chip not attached (" +
          failedMentions.map((m) => `${m.name}: ${m.reason || "unknown"}`).join("; ") +
          "). Nothing was sent. Check the connector at gemini.google.com/customize/connectors.",
        failedMentions,
        url: location.href,
      };
    }

    let sendBtn = null;
    for (let i = 0; i < 15; i++) {
      await sleep(150);
      sendBtn = findSendButton();
      if (sendBtn) break;
    }

    if (sendBtn) {
      sendBtn.click();
    } else {
      editor.focus();
      editor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        }),
      );
    }

    // Give UI a moment to accept submission before polling.
    await sleep(600);

    if (opts.fireAndForget) {
      return {
        status: "dispatched",
        jobId: state.jobId,
        startedAt: state.startedAt,
        chatUrl: location.href,
        mode: getModeInfo(),
        attachedMentions: state.attachedMentions,
      };
    }

    const waitRes = await waitForCompletion(state, opts);
    waitRes.attachedMentions = state.attachedMentions;
    return waitRes;
  }

  async function poll(opts = {}) {
    const state = window.__geminiOffloadState;
    if (!state) {
      return {
        status: "error",
        error: "No active offload job found in window.__geminiOffloadState.",
        url: location.href,
      };
    }
    return waitForCompletion(state, opts);
  }

  function readLatest(opts = {}) {
    const responses = getModelResponses();
    if (responses.length === 0) {
      return { status: "empty", responseCount: 0, chatUrl: location.href };
    }
    const latest = responses[responses.length - 1];
    const extracted = extractResponse(latest, Number(opts.maxChars ?? 24000));
    return {
      status: findStopButton() ? "running" : "completed",
      chatUrl: location.href,
      mode: getModeInfo(),
      responseCount: responses.length,
      charCount: extracted.charCount,
      truncated: extracted.truncated,
      markdown: extracted.markdown,
    };
  }

  function status() {
    const responses = getModelResponses();
    const latest = responses[responses.length - 1] || null;
    return {
      version: DRIVER_VERSION,
      url: location.href,
      title: document.title,
      mode: getModeInfo(),
      editorReady: Boolean(findEditor()),
      generating: Boolean(findStopButton()),
      responseCount: responses.length,
      pendingApproval: detectApprovalPrompt(latest),
      activeJob: window.__geminiOffloadState
        ? {
            jobId: window.__geminiOffloadState.jobId,
            startedAt: window.__geminiOffloadState.startedAt,
            lastStatus: window.__geminiOffloadState.lastStatus,
          }
        : null,
    };
  }

  window.__geminiOffload = {
    version: DRIVER_VERSION,
    offload,
    poll,
    readLatest,
    readUsage,
    startNewChat,
    status,
    _internal: {
      domToMarkdown,
      extractResponse,
      detectApprovalPrompt,
      detectLimitBanner,
      estimateTokens,
      parseUsageCard,
      findEditor,
      findSendButton,
      findStopButton,
    },
  };

  return status();
}
