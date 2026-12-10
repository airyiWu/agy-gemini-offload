import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { analyzeAuditLog } from "../skill/gemini-web-offload/scripts/verify-audit.mjs";
import {
  computeQuotaDiff,
  formatQuotaMarkdown,
  recordUsageEntry,
  summarizeUsage,
} from "../skill/gemini-web-offload/scripts/usage-ledger.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DRIVER_PATH = resolve(__dirname, "../skill/gemini-web-offload/scripts/page-driver.js");
const DRIVER_MIN_PATH = resolve(__dirname, "../skill/gemini-web-offload/scripts/page-driver.min.js");

function makeNode(tag, attrs = {}, children = []) {
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    hidden: false,
    disabled: false,
    attrs: { ...attrs },
    className: attrs.class || "",
    childNodes: [],
    children: [],
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    getBoundingClientRect() {
      return { width: 100, height: 24 };
    },
    get textContent() {
      return this.childNodes.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join("");
    },
    get innerText() {
      return this.textContent;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const parts = sel.split(",").map((s) => s.trim().toLowerCase());
      const out = [];
      const visit = (el, ancestors) => {
        for (const c of el.children) {
          if (matchesAnySelector(c, ancestors, parts)) out.push(c);
          visit(c, [...ancestors, c]);
        }
      };
      visit(this, [this]);
      return out;
    },
    closest() {
      return null;
    },
  };

  for (const child of children) {
    if (typeof child === "string") {
      node.childNodes.push({ nodeType: 3, nodeValue: child });
    } else {
      node.childNodes.push(child);
      node.children.push(child);
    }
  }
  return node;
}

function matchesToken(el, token) {
  const tag = el.tagName.toLowerCase();
  const cls = (el.className || "").split(/\s+/);
  if (token === tag) return true;
  if (token.startsWith(".") && cls.includes(token.slice(1))) return true;
  if (token.startsWith("[") && token.endsWith("]")) {
    const inner = token.slice(1, -1);
    const eq = inner.indexOf("=");
    if (eq === -1) {
      return el.getAttribute(inner) !== null;
    }
    const attr = inner.slice(0, eq).trim();
    const val = inner.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
    return el.getAttribute(attr) === val;
  }
  return false;
}

function matchesAnySelector(el, ancestors, selectors) {
  for (const s of selectors) {
    const chain = s.split(/\s+/).filter(Boolean);
    if (chain.length === 1 && matchesToken(el, chain[0])) return true;
    if (
      chain.length === 2 &&
      matchesToken(el, chain[1]) &&
      ancestors.some((a) => matchesToken(a, chain[0]))
    ) {
      return true;
    }
  }
  return false;
}

function loadDriverInSandbox(rootChildren = [], driverPath = DRIVER_PATH, loc = {}) {
  const body = makeNode("body", {}, rootChildren);
  const sandbox = {
    window: {},
    location: {
      href: loc.href || "https://gemini.google.com/app/test123",
      pathname: loc.pathname || "/app/test123",
    },
    document: {
      title: "Google Gemini",
      body,
      querySelector: (sel) => body.querySelector(sel),
      querySelectorAll: (sel) => body.querySelectorAll(sel),
    },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    setTimeout,
    clearTimeout,
    Date,
    Promise,
  };
  sandbox.globalThis = sandbox;
  const src = readFileSync(driverPath, "utf8").trim();
  const initFn = vm.runInNewContext(`(${src})`, sandbox);
  const status = initFn();
  return { driver: sandbox.window.__geminiOffload, status };
}

test("page-driver extracts clean Markdown from headings, code blocks, lists, and tables", () => {
  const content = makeNode("div", { class: "markdown" }, [
    makeNode("model-thoughts", {}, ["secret internal thought that must be excluded"]),
    makeNode("h2", {}, ["Root Cause"]),
    makeNode("p", {}, [
      "Fault in ",
      makeNode("code", {}, ["drivers/power/supply/qti_battery_charger.c"]),
      " line 412.",
    ]),
    makeNode("code-block", {}, [
      makeNode("div", { class: "code-block-header" }, [makeNode("span", {}, ["diff"])]),
      makeNode("button", {}, ["Copy code"]),
      makeNode("pre", {}, [makeNode("code", {}, ["- return -EINVAL;\n+ return 0;"])]),
    ]),
    makeNode("table", {}, [
      makeNode("tr", {}, [makeNode("th", {}, ["Rail"]), makeNode("th", {}, ["State"])]),
      makeNode("tr", {}, [makeNode("td", {}, ["VBUS"]), makeNode("td", {}, ["5.0V"])]),
    ]),
  ]);

  const responseEl = makeNode("model-response", {}, [
    makeNode("message-content", {}, [content]),
    makeNode("message-actions", {}, [makeNode("copy-button", {}, [])]),
  ]);

  const { driver } = loadDriverInSandbox([responseEl]);
  const extracted = driver._internal.extractResponse(responseEl, 5000);

  assert.equal(extracted.markdown.includes("secret internal thought"), false);
  assert.equal(extracted.markdown.includes("## Root Cause"), true);
  assert.equal(extracted.markdown.includes("`drivers/power/supply/qti_battery_charger.c`"), true);
  assert.equal(extracted.markdown.includes("```diff\n- return -EINVAL;\n+ return 0;\n```"), true);
  assert.equal(extracted.markdown.includes("| Rail | State |"), true);
  assert.equal(extracted.markdown.includes("| VBUS | 5.0V |"), true);
});

test("page-driver detects Chinese and English tool approval prompts without auto-clicking", () => {
  const dialogZh = makeNode("div", { role: "dialog" }, [
    makeNode("p", {}, ["Gemination 请求调用 run_command"]),
    makeNode("button", {}, ["允许"]),
    makeNode("button", {}, ["拒绝"]),
  ]);
  const { driver: d1 } = loadDriverInSandbox([dialogZh]);
  const res1 = d1._internal.detectApprovalPrompt(null);
  assert.ok(res1);
  assert.equal(res1.detected, true);
  assert.deepEqual(Array.from(res1.buttons), ["允许", "拒绝"]);

  const dialogEn = makeNode("div", { role: "dialog" }, [
    makeNode("p", {}, ["Allow Gemination to run edit_file?"]),
    makeNode("button", {}, ["Allow once"]),
    makeNode("button", {}, ["Deny"]),
  ]);
  const { driver: d2 } = loadDriverInSandbox([dialogEn]);
  const res2 = d2._internal.detectApprovalPrompt(null);
  assert.ok(res2);
  assert.equal(res2.detected, true);
  assert.deepEqual(Array.from(res2.buttons), ["Allow once", "Deny"]);
});

test("minified page-driver.min.js loads identically and exposes full API", () => {
  const { driver, status } = loadDriverInSandbox([], DRIVER_MIN_PATH);
  assert.equal(status.version, "0.1.0");
  assert.equal(typeof driver.offload, "function");
  assert.equal(typeof driver.poll, "function");
  assert.equal(typeof driver.readLatest, "function");
  assert.equal(typeof driver.startNewChat, "function");
});

test("verify-audit distinguishes real tool execution from zero-tool hallucination risk", () => {
  const dir = mkdtempSync(join(tmpdir(), "gemination-audit-test-"));
  const auditFile = join(dir, "audit.jsonl");
  try {
    const t0 = "2026-12-10T07:00:00.000Z";
    const t1 = "2026-12-10T07:01:00.000Z";
    const t2 = "2026-12-10T07:02:00.000Z";
    writeFileSync(
      auditFile,
      [
        JSON.stringify({ ts: t0, tool: "local_info", ok: true, durationMs: 12, summary: "local_info" }),
        JSON.stringify({ ts: t1, tool: "health_report", ok: true, durationMs: 29, summary: "cua-driver: health_report" }),
      ].join("\n") + "\n",
      "utf8",
    );

    const hit = analyzeAuditLog({ auditPath: auditFile, since: t0 });
    assert.equal(hit.ok, true);
    assert.equal(hit.totalCalls, 2);
    assert.equal(hit.nativeCalls, 1);
    assert.equal(hit.cuaCalls, 1);
    assert.equal(hit.hallucinationRisk, false);

    const miss = analyzeAuditLog({ auditPath: auditFile, since: t2 });
    assert.equal(miss.ok, true);
    assert.equal(miss.totalCalls, 0);
    assert.equal(miss.hallucinationRisk, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("page-driver readUsage parses Chinese and English gemini.google.com/usage pages", () => {
  const zhIsland = makeNode("declared-route-island-page", {}, [
    makeNode("div", { "data-usage-island-root": "" }, [
      makeNode("header", {}, [
        makeNode("h1", {}, ["用量限额"]),
        makeNode("span", {}, ["PRO"]),
        makeNode("p", { "data-testid": "usage-updated" }, ["13 分钟前更新"]),
      ]),
      makeNode("ul", {}, [
        makeNode("li", { "data-testid": "current-usage" }, [
          "当前用量\ninfo\n已使用 16%\n重置时间：20:52",
        ]),
        makeNode("li", {}, ["每周限额\n重置时间：12月11日10:52\n已使用 5%"]),
      ]),
    ]),
  ]);

  const { driver: dZh } = loadDriverInSandbox([zhIsland], DRIVER_PATH, {
    href: "https://gemini.google.com/usage",
    pathname: "/usage",
  });
  const uZh = dZh.readUsage();
  assert.equal(uZh.ok, true);
  assert.equal(uZh.tier, "PRO");
  assert.equal(uZh.updatedText, "13 分钟前更新");
  assert.equal(uZh.current.usedPercent, 16);
  assert.equal(uZh.current.resetText, "20:52");
  assert.equal(uZh.weekly.usedPercent, 5);
  assert.equal(uZh.weekly.resetText, "12月11日10:52");

  // Off /usage page should fail cleanly without throwing.
  const { driver: dApp } = loadDriverInSandbox([], DRIVER_PATH, {
    href: "https://gemini.google.com/app/abc",
    pathname: "/app/abc",
  });
  const uApp = dApp.readUsage();
  assert.equal(uApp.ok, false);
  assert.equal(uApp.reason, "not_on_usage_page");
});

test("usage-ledger computes dual-side quota diffs, records JSONL, summarizes, and formats Markdown", () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-usage-ledger-test-"));
  const usagePath = join(dir, "usage.jsonl");
  try {
    const quota = computeQuotaDiff({
      agyBefore: { pool: "Gemini 4 Neon", remainingPercent: 98, resetText: "22:15" },
      agyAfter: { pool: "Gemini 4 Neon", remainingPercent: 98, resetText: "22:15" },
      webBefore: {
        tier: "PRO",
        updatedText: "12 分钟前更新",
        current: { usedPercent: 16, resetText: "20:52" },
        weekly: { usedPercent: 5, resetText: "12月11日10:52" },
      },
      webAfter: {
        tier: "PRO",
        updatedText: "1 分钟前更新",
        current: { usedPercent: 17, resetText: "20:52" },
        weekly: { usedPercent: 5, resetText: "12月11日10:52" },
      },
    });
    assert.equal(quota.agy.consumedPercent, 0);
    assert.equal(quota.web.currentDeltaPercent, 1);
    assert.equal(quota.web.weeklyDeltaPercent, 0);

    const rec = recordUsageEntry(
      {
        jobId: "job_test1",
        mode: "Thinking",
        turns: 1,
        promptChars: 800,
        promptTokensEst: 400,
        responseChars: 2400,
        responseTokensEst: 1100,
        agyToolCalls: 3,
        localToolCalls: 7,
        nativeToolCalls: 7,
        cuaToolCalls: 0,
        localToolMs: 4200,
        quota,
      },
      { usagePath },
    );

    const summary = summarizeUsage({ usagePath, days: 7 });
    assert.equal(summary.totalRecords, 1);
    assert.equal(summary.today.tasks, 1);
    assert.equal(summary.today.turns, 1);
    assert.equal(summary.today.byMode.Thinking, 1);
    assert.equal(summary.today.localToolCalls, 7);

    const md = formatQuotaMarkdown(rec, summary);
    assert.equal(md.includes("Gemini 4 Neon"), true);
    assert.equal(md.includes("98% → 98%"), true);
    assert.equal(md.includes("16% → 17%"), true);
    assert.equal(md.includes("Δ +1%"), true);
    assert.equal(md.includes("Gemination×7"), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
