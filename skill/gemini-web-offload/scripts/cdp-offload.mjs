#!/usr/bin/env node
/**
 * Standalone ultra-low-quota CDP runner for Gemini Web offload.
 * Requires Chrome started with `--remote-debugging-port=9222` (or an accessible CDP endpoint).
 * Zero npm dependencies: uses Node >=22 / Bun native WebSocket + fetch.
 */
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeAuditLog } from "./verify-audit.mjs";
import { computeQuotaDiff, formatQuotaMarkdown, recordUsageEntry, summarizeUsage } from "./usage-ledger.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PAGE_DRIVER_PATH = join(__dirname, "page-driver.js");

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.ws = null;
  }

  async connect(timeoutMs = 10000) {
    if (typeof WebSocket !== "function") {
      throw new Error("Global WebSocket unavailable. Requires Node >=22 or Bun >=1.2.");
    }
    await new Promise((resolveConn, rejectConn) => {
      const timer = setTimeout(() => {
        rejectConn(new Error(`Timed out connecting to CDP WebSocket: ${this.wsUrl}`));
      }, timeoutMs);

      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolveConn();
      });
      ws.addEventListener("error", (err) => {
        clearTimeout(timer);
        rejectConn(new Error(`CDP WebSocket error: ${err?.message || "connection failed"}`));
      });
      ws.addEventListener("message", (event) => {
        try {
          const msg = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
            else res(msg.result);
          }
        } catch {
          // Ignore non-JSON frames.
        }
      });
      ws.addEventListener("close", () => {
        for (const [, { reject: rej }] of this.pending) {
          rej(new Error("CDP WebSocket closed unexpectedly"));
        }
        this.pending.clear();
      });
    });
  }

  send(method, params = {}, timeoutMs = 150000) {
    const id = this.nextId++;
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectReq(new Error(`CDP call timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolveReq(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          rejectReq(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, { awaitPromise = true, timeoutMs = 150000 } = {}) {
    const res = await this.send(
      "Runtime.evaluate",
      {
        expression,
        awaitPromise,
        returnByValue: true,
      },
      timeoutMs,
    );
    if (res?.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          "Uncaught exception in page script",
      );
    }
    return res?.result?.value;
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function discoverGeminiTarget(cdpUrl) {
  const base = cdpUrl.replace(/\/+$/, "");
  let targets;
  try {
    const resp = await fetch(`${base}/json/list`, { signal: AbortSignal.timeout(4000) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    targets = await resp.json();
  } catch (err) {
    throw new Error(
      `Cannot query Chrome CDP HTTP endpoint ${base}/json/list (${err.message}).\n` +
        `Note: Chrome 136+ chrome://inspect/#remote-debugging only exposes DevToolsActivePort for chrome-devtools-mcp (--autoConnect).\n` +
        `Either use the Skill's chrome-devtools MCP mode, or launch Chrome with --remote-debugging-port=9222.`,
    );
  }

  const pages = targets.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
  const geminiPage = pages.find(
    (t) =>
      typeof t.url === "string" &&
      t.url.includes("gemini.google.com") &&
      !/\/usage(?:[/?#]|$)/i.test(t.url),
  );
  if (geminiPage) return geminiPage;

  // Try creating a new Gemini tab via /json/new.
  const created = await fetch(
    `${base}/json/new?${encodeURIComponent("https://gemini.google.com/app")}`,
    { method: "PUT", signal: AbortSignal.timeout(5000) },
  ).catch(() => null);
  if (created && created.ok) {
    const page = await created.json();
    if (page?.webSocketDebuggerUrl) return page;
  }

  throw new Error(
    "No open https://gemini.google.com tab found in Chrome. Open https://gemini.google.com/app in Chrome first.",
  );
}

async function readUsageTabViaCdp(cdpUrl, driverSrc, { reload = false } = {}) {
  try {
    const base = cdpUrl.replace(/\/+$/, "");
    const resp = await fetch(`${base}/json/list`, { signal: AbortSignal.timeout(3000) });
    if (!resp.ok) return null;
    const targets = await resp.json();
    const usagePage = targets.find(
      (t) =>
        t.type === "page" &&
        t.webSocketDebuggerUrl &&
        typeof t.url === "string" &&
        /gemini\.google\.com\/usage(?:[/?#]|$)/i.test(t.url),
    );
    if (!usagePage) return null;

    const session = new CdpSession(usagePage.webSocketDebuggerUrl);
    await session.connect(5000);
    try {
      if (reload) {
        await session.send("Page.reload", { ignoreCache: false }, 10000).catch(() => {});
        await new Promise((r) => setTimeout(r, 1500));
      }
      await session.evaluate(
        `window.__geminiOffload ? true : ((${driverSrc})(), true)`,
        { awaitPromise: false, timeoutMs: 10000 },
      );
      return await session.evaluate(`window.__geminiOffload.readUsage()`, {
        awaitPromise: false,
        timeoutMs: 10000,
      });
    } finally {
      session.close();
    }
  } catch {
    return null;
  }
}

async function runCdpOffload(opts) {
  const target = opts.wsUrl
    ? { webSocketDebuggerUrl: opts.wsUrl, url: "direct-ws" }
    : await discoverGeminiTarget(opts.cdpUrl);

  const driverSrc = readFileSync(PAGE_DRIVER_PATH, "utf8").trim();
  const webUsageBefore =
    opts.trackUsage && !opts.wsUrl ? await readUsageTabViaCdp(opts.cdpUrl, driverSrc) : null;

  const session = new CdpSession(target.webSocketDebuggerUrl);
  await session.connect();

  try {
    await session.evaluate(`(${driverSrc})()`, { awaitPromise: false, timeoutMs: 15000 });

    const deadline = Date.now() + opts.timeoutSec * 1000;
    const chunkSec = Math.min(90, opts.timeoutSec);

    let result = await session.evaluate(
      `window.__geminiOffload.offload(${JSON.stringify({
        prompt: opts.prompt,
        mentions: opts.mentions,
        requireMentions: opts.requireMentions,
        newChat: opts.newChat,
        maxWaitSec: chunkSec,
        maxChars: opts.maxChars,
      })})`,
      { awaitPromise: true, timeoutMs: (chunkSec + 30) * 1000 },
    );

    while (result?.status === "running" && Date.now() < deadline) {
      const remainingSec = Math.max(5, Math.min(90, Math.ceil((deadline - Date.now()) / 1000)));
      result = await session.evaluate(
        `window.__geminiOffload.poll(${JSON.stringify({
          maxWaitSec: remainingSec,
          maxChars: opts.maxChars,
        })})`,
        { awaitPromise: true, timeoutMs: (remainingSec + 30) * 1000 },
      );
    }

    if (opts.verifyAudit && result?.startedAt) {
      result.audit = analyzeAuditLog({ since: result.startedAt });
    }

    if (opts.trackUsage && result?.status !== "mention_not_attached") {
      const webUsageAfter = !opts.wsUrl
        ? await readUsageTabViaCdp(opts.cdpUrl, driverSrc, { reload: true })
        : null;
      const quota = computeQuotaDiff({ webBefore: webUsageBefore, webAfter: webUsageAfter });
      const localToolMs = (result?.audit?.toolsUsed || []).reduce(
        (acc, t) => acc + (t.totalMs || 0),
        0,
      );
      const record = recordUsageEntry({
        jobId: result?.jobId,
        chatUrl: result?.chatUrl,
        mode: result?.mode,
        turns: 1,
        elapsedMs: result?.elapsedMs ?? 0,
        promptChars: result?.promptChars ?? opts.prompt.length,
        promptTokensEst: result?.promptTokensEst ?? 0,
        responseChars: result?.charCount ?? 0,
        responseTokensEst: result?.responseTokensEst ?? 0,
        localToolCalls: result?.audit?.totalCalls ?? 0,
        nativeToolCalls: result?.audit?.nativeCalls ?? 0,
        cuaToolCalls: result?.audit?.cuaCalls ?? 0,
        localToolMs,
        limitBanner: result?.limitBanner ?? null,
        quota,
      });
      const summary = summarizeUsage();
      result.quota = quota;
      result.usageMarkdown = formatQuotaMarkdown(record, summary);
    }

    return result;
  } finally {
    session.close();
  }
}

function parseArgs(argv) {
  const opts = {
    cdpUrl: process.env.CHROME_CDP_URL || "http://127.0.0.1:9222",
    wsUrl: null,
    prompt: "",
    promptFile: null,
    outFile: null,
    mentions: ["Gemination"],
    newChat: true,
    timeoutSec: 300,
    maxChars: 24000,
    verifyAudit: true,
    trackUsage: true,
    format: "json",
  };
  let customMentions = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--cdp-url" && argv[i + 1]) opts.cdpUrl = argv[++i];
    else if (arg === "--ws-url" && argv[i + 1]) opts.wsUrl = argv[++i];
    else if ((arg === "-p" || arg === "--prompt") && argv[i + 1]) opts.prompt = argv[++i];
    else if ((arg === "-f" || arg === "--prompt-file") && argv[i + 1]) opts.promptFile = argv[++i];
    else if ((arg === "-o" || arg === "--out") && argv[i + 1]) opts.outFile = argv[++i];
    else if (arg === "--mention" && argv[i + 1]) {
      if (!customMentions) {
        opts.mentions = [];
        customMentions = true;
      }
      opts.mentions.push(argv[++i]);
    } else if (arg === "--no-mention") {
      opts.mentions = [];
      customMentions = true;
    } else if (arg === "--reuse-chat") opts.newChat = false;
    else if (arg === "--new-chat") opts.newChat = true;
    else if (arg === "--timeout" && argv[i + 1]) opts.timeoutSec = Number(argv[++i]);
    else if (arg === "--max-chars" && argv[i + 1]) opts.maxChars = Number(argv[++i]);
    else if (arg === "--no-audit") opts.verifyAudit = false;
    else if (arg === "--no-usage") opts.trackUsage = false;
    else if (arg === "--allow-no-chip") opts.requireMentions = false;
    else if (arg === "--markdown") opts.format = "markdown";
    else if (arg === "-h" || arg === "--help") {
      console.log(`Usage: cdp-offload.mjs [options]
Options:
  -p, --prompt <text>       Prompt text to send to Gemini Web
  -f, --prompt-file <path>  Read prompt text from UTF-8 file
  -o, --out <path>          Write full output to file
  --mention <name>          Attach Gemini Web @-mention chip (repeatable; default: Gemination)
  --no-mention              Send without attaching any @-mention chip
  --allow-no-chip           Send even if a requested @-mention chip fails to attach (default: abort)
  --cdp-url <url>           Chrome CDP HTTP URL (default: http://127.0.0.1:9222)
  --ws-url <url>            Direct page WebSocket debugger URL
  --new-chat | --reuse-chat Start new chat (default) or reuse active chat
  --timeout <sec>           Total wait timeout in seconds (default: 300)
  --max-chars <N>           Truncate response after N chars (default: 24000)
  --no-audit                Skip ~/.config/gemination/audit.jsonl verification
  --no-usage                Skip /usage sampling and ~/.config/agy-gemini-offload/usage.jsonl logging
  --markdown                Print markdown body instead of JSON`);
      process.exit(0);
    }
  }

  if (opts.promptFile) {
    if (!existsSync(opts.promptFile)) {
      throw new Error(`Prompt file not found: ${opts.promptFile}`);
    }
    opts.prompt = readFileSync(opts.promptFile, "utf8");
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.prompt.trim()) {
    console.error("Error: provide --prompt <text> or --prompt-file <path>.");
    process.exit(1);
  }

  const result = await runCdpOffload(opts);
  const output =
    opts.format === "markdown" && result?.markdown
      ? result.markdown
      : JSON.stringify(result, null, 2);

  if (opts.outFile) {
    writeFileSync(opts.outFile, output, "utf8");
    console.log(
      JSON.stringify({
        status: result?.status,
        outFile: resolve(opts.outFile),
        chatUrl: result?.chatUrl,
        charCount: result?.charCount ?? 0,
        auditCalls: result?.audit?.totalCalls ?? null,
        hallucinationRisk: result?.audit?.hallucinationRisk ?? null,
      }),
    );
  } else {
    console.log(output);
  }

  if (result?.status === "needs_approval") process.exit(3);
  if (result?.status !== "completed") process.exit(2);
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule()) {
  main().catch((err) => {
    console.error(`[cdp-offload] ${err.message}`);
    process.exit(1);
  });
}
