#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeAuditLog } from "./verify-audit.mjs";

export function defaultUsagePath() {
  if (process.env.AGY_OFFLOAD_USAGE_LOG) return process.env.AGY_OFFLOAD_USAGE_LOG;
  return join(homedir(), ".config", "agy-gemini-offload", "usage.jsonl");
}

function toNum(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function computeQuotaDiff({ agyBefore, agyAfter, webBefore, webAfter } = {}) {
  const agyBeforePct = toNum(agyBefore?.remainingPercent ?? agyBefore);
  const agyAfterPct = toNum(agyAfter?.remainingPercent ?? agyAfter);
  const agyConsumedPct =
    agyBeforePct !== null && agyAfterPct !== null
      ? Number((agyBeforePct - agyAfterPct).toFixed(2))
      : null;

  const webCurBefore = toNum(webBefore?.current?.usedPercent ?? webBefore?.currentUsedPercent);
  const webCurAfter = toNum(webAfter?.current?.usedPercent ?? webAfter?.currentUsedPercent);
  const webCurDelta =
    webCurBefore !== null && webCurAfter !== null
      ? Number((webCurAfter - webCurBefore).toFixed(2))
      : null;

  const webWkBefore = toNum(webBefore?.weekly?.usedPercent ?? webBefore?.weeklyUsedPercent);
  const webWkAfter = toNum(webAfter?.weekly?.usedPercent ?? webAfter?.weeklyUsedPercent);
  const webWkDelta =
    webWkBefore !== null && webWkAfter !== null
      ? Number((webWkAfter - webWkBefore).toFixed(2))
      : null;

  return {
    agy: {
      pool: agyAfter?.pool || agyBefore?.pool || null,
      beforeRemainingPercent: agyBeforePct,
      afterRemainingPercent: agyAfterPct,
      consumedPercent: agyConsumedPct,
      resetText: agyAfter?.resetText || agyBefore?.resetText || null,
    },
    web: {
      tier: webAfter?.tier || webBefore?.tier || null,
      updatedText: webAfter?.updatedText || webBefore?.updatedText || null,
      currentBeforePercent: webCurBefore,
      currentAfterPercent: webCurAfter,
      currentDeltaPercent: webCurDelta,
      currentResetText: webAfter?.current?.resetText || webBefore?.current?.resetText || null,
      weeklyBeforePercent: webWkBefore,
      weeklyAfterPercent: webWkAfter,
      weeklyDeltaPercent: webWkDelta,
      weeklyResetText: webAfter?.weekly?.resetText || webBefore?.weekly?.resetText || null,
    },
  };
}

export function recordUsageEntry(entry, { usagePath = defaultUsagePath() } = {}) {
  const record = {
    ts: entry.ts || new Date().toISOString(),
    jobId: entry.jobId || null,
    chatUrl: entry.chatUrl || null,
    mode: entry.mode || null,
    turns: Number(entry.turns ?? 1),
    elapsedMs: Number(entry.elapsedMs ?? 0),
    promptChars: Number(entry.promptChars ?? 0),
    promptTokensEst: Number(entry.promptTokensEst ?? 0),
    responseChars: Number(entry.responseChars ?? 0),
    responseTokensEst: Number(entry.responseTokensEst ?? 0),
    agyToolCalls: toNum(entry.agyToolCalls),
    localToolCalls: Number(entry.localToolCalls ?? 0),
    nativeToolCalls: Number(entry.nativeToolCalls ?? 0),
    cuaToolCalls: Number(entry.cuaToolCalls ?? 0),
    localToolMs: Number(entry.localToolMs ?? 0),
    limitBanner: entry.limitBanner || null,
    quota: entry.quota || computeQuotaDiff(entry),
  };

  mkdirSync(dirname(usagePath), { recursive: true });
  appendFileSync(usagePath, JSON.stringify(record) + "\n", "utf8");
  return record;
}

export function readUsageEntries({ usagePath = defaultUsagePath() } = {}) {
  if (!existsSync(usagePath)) return [];
  const lines = readFileSync(usagePath, "utf8").split(/\r?\n/).filter(Boolean);
  const entries = [];
  for (const line of lines) {
    try {
      entries.push(JSON.parse(line));
    } catch {
      // Skip malformed line safely.
    }
  }
  return entries;
}

function aggregate(entries) {
  const byMode = {};
  let tasks = 0;
  let turns = 0;
  let localToolCalls = 0;
  let agyToolCalls = 0;
  let agyConsumedPercent = 0;
  let webCurrentDeltaPercent = 0;
  let promptTokensEst = 0;
  let responseTokensEst = 0;

  for (const e of entries) {
    tasks++;
    const t = Number(e.turns ?? 1);
    turns += t;
    const mode = e.mode || "unknown";
    byMode[mode] = (byMode[mode] || 0) + t;
    localToolCalls += Number(e.localToolCalls ?? 0);
    agyToolCalls += Number(e.agyToolCalls ?? 0);
    promptTokensEst += Number(e.promptTokensEst ?? 0);
    responseTokensEst += Number(e.responseTokensEst ?? 0);
    const agyDelta = toNum(e.quota?.agy?.consumedPercent);
    if (agyDelta !== null && agyDelta > 0) agyConsumedPercent += agyDelta;
    const webDelta = toNum(e.quota?.web?.currentDeltaPercent);
    if (webDelta !== null && webDelta > 0) webCurrentDeltaPercent += webDelta;
  }

  return {
    tasks,
    turns,
    byMode,
    localToolCalls,
    agyToolCalls,
    agyConsumedPercent: Number(agyConsumedPercent.toFixed(2)),
    webCurrentDeltaPercent: Number(webCurrentDeltaPercent.toFixed(2)),
    promptTokensEst,
    responseTokensEst,
  };
}

export function summarizeUsage({ usagePath = defaultUsagePath(), days = 7, now = new Date() } = {}) {
  const entries = readUsageEntries({ usagePath });
  const nowDate = now instanceof Date ? now : new Date(now);
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const windowMs = nowDate.getTime() - Math.max(1, Number(days)) * 24 * 60 * 60 * 1000;

  const todayEntries = entries.filter((e) => Date.parse(e.ts || 0) >= startOfToday);
  const windowEntries = entries.filter((e) => Date.parse(e.ts || 0) >= windowMs);
  const latest = entries.length > 0 ? entries[entries.length - 1] : null;

  return {
    ok: true,
    usagePath,
    totalRecords: entries.length,
    days: Number(days),
    today: aggregate(todayEntries),
    window: aggregate(windowEntries),
    latest,
    recent: entries.slice(-10),
  };
}

function fmtTokens(n) {
  const num = Number(n ?? 0);
  if (num >= 1000) return `~${(num / 1000).toFixed(1)}k`;
  return `~${num}`;
}

export function formatQuotaMarkdown(record, summary = null) {
  const lines = ["### 额度消耗统计"];
  const agy = record.quota?.agy || {};
  const web = record.quota?.web || {};

  // Antigravity line
  const agyParts = [];
  if (agy.beforeRemainingPercent !== null && agy.afterRemainingPercent !== null) {
    const consumed = agy.consumedPercent ?? 0;
    const note = consumed === 0 ? "Δ 0%，<1%" : `Δ -${consumed}%`;
    const resetPart = agy.resetText ? `，重置 ${agy.resetText}` : "";
    const poolLabel = agy.pool ? `\`${agy.pool}\` 池 ` : "";
    agyParts.push(`${poolLabel}\`${agy.beforeRemainingPercent}% → ${agy.afterRemainingPercent}%\`（${note}${resetPart}）`);
  } else if (agy.afterRemainingPercent !== null) {
    const poolLabel = agy.pool ? `\`${agy.pool}\` 池 ` : "";
    agyParts.push(`${poolLabel}当前剩余 \`${agy.afterRemainingPercent}%\``);
  } else {
    agyParts.push("未采样官方百分比");
  }
  if (record.agyToolCalls !== null && record.agyToolCalls !== undefined) {
    agyParts.push(`${record.agyToolCalls} 次工具调用`);
  }
  const roundtripTok = (record.promptTokensEst || 0) + (record.responseTokensEst || 0);
  if (roundtripTok > 0) {
    agyParts.push(`${fmtTokens(roundtripTok)} tokens 往返`);
  }
  lines.push(`- **Antigravity**：${agyParts.join("｜")}`);

  // Gemini Web line
  const tierSuffix = web.tier ? `（${web.tier}）` : "";
  const webParts = [];
  if (web.currentBeforePercent !== null && web.currentAfterPercent !== null) {
    const d = web.currentDeltaPercent ?? 0;
    const dStr = d === 0 ? "Δ 0%" : `Δ ${d > 0 ? "+" : ""}${d}%`;
    const reset = web.currentResetText ? `，重置 ${web.currentResetText}` : "";
    webParts.push(`当前用量 \`${web.currentBeforePercent}% → ${web.currentAfterPercent}%\`（${dStr}${reset}）`);
  } else if (web.currentAfterPercent !== null) {
    const reset = web.currentResetText ? `，重置 ${web.currentResetText}` : "";
    webParts.push(`当前用量 \`${web.currentAfterPercent}%\`${reset ? `（${reset.slice(1)}）` : ""}`);
  }
  if (web.weeklyBeforePercent !== null && web.weeklyAfterPercent !== null) {
    const d = web.weeklyDeltaPercent ?? 0;
    const dStr = d === 0 ? "" : `，Δ ${d > 0 ? "+" : ""}${d}%`;
    const reset = web.weeklyResetText ? `重置 ${web.weeklyResetText}` : "";
    const meta = [reset, dStr.replace(/^，/, "")].filter(Boolean).join("，");
    webParts.push(`每周限额 \`${web.weeklyBeforePercent}% → ${web.weeklyAfterPercent}%\`${meta ? `（${meta}）` : ""}`);
  } else if (web.weeklyAfterPercent !== null) {
    const reset = web.weeklyResetText ? `（重置 ${web.weeklyResetText}）` : "";
    webParts.push(`每周限额 \`${web.weeklyAfterPercent}%\`${reset}`);
  }
  if (web.updatedText) {
    webParts.push(web.updatedText);
  }
  if (webParts.length === 0) {
    webParts.push("未打开 `/usage` 页采样百分比");
  }
  lines.push(`- **Gemini 网页版${tierSuffix}**：${webParts.join("｜")}`);

  // Workload sub-bullet
  const modeLabel = record.mode ? `\`${record.mode}\` 模式 ` : "";
  const todayTurns = summary?.today?.turns ? `（今日累计 ${summary.today.turns} 轮）` : "";
  const loadParts = [`${modeLabel}**${record.turns ?? 1} 轮**${todayTurns}`];
  if (record.promptTokensEst || record.responseTokensEst) {
    loadParts.push(
      `Prompt ${fmtTokens(record.promptTokensEst)} / 回复 ${fmtTokens(record.responseTokensEst)} tokens`,
    );
  }
  if (record.localToolCalls > 0) {
    const breakdown = [];
    if (record.nativeToolCalls > 0) breakdown.push(`Gemination×${record.nativeToolCalls}`);
    if (record.cuaToolCalls > 0) breakdown.push(`cua×${record.cuaToolCalls}`);
    const sec = record.localToolMs ? `，${(record.localToolMs / 1000).toFixed(1)}s` : "";
    loadParts.push(`本地工具 ${record.localToolCalls} 次（${breakdown.join(" + ")}${sec}）`);
  }
  if (record.limitBanner?.text) {
    loadParts.push(`⚠️ 限额提示：${record.limitBanner.text}`);
  }
  lines.push(`  - 本次负载：${loadParts.join("｜")}`);

  return lines.join("\n");
}

function main() {
  const [subcmd, ...args] = process.argv.slice(2);
  if (!subcmd || subcmd === "-h" || subcmd === "--help") {
    console.log(`Usage: usage-ledger.mjs <record|summary> [options]

Commands:
  record [options]
      Record one offload task (optionally verifying Gemination audit log in the same call).
      --usage-file <path>      Override usage.jsonl path
      --since <ISO>            Also run verify-audit.mjs since ISO timestamp
      --audit-file <path>      Override Gemination audit.jsonl path
      --json '<payload>'       JSON object with task & before/after quota fields
      --markdown               Print formatted Markdown quota summary
      --compact                Print compact JSON summary
  summary [--days <N>] [--usage-file <path>] [--json]
      Show today & rolling window usage totals.`);
    process.exit(0);
  }

  let usagePath = defaultUsagePath();
  let days = 7;
  let jsonOut = false;
  let markdownOut = false;
  let compact = false;
  let since = null;
  let auditFile = null;
  let payloadStr = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--usage-file" && args[i + 1]) usagePath = args[++i];
    else if (a === "--days" && args[i + 1]) days = Number(args[++i]);
    else if (a === "--json" && subcmd === "record" && args[i + 1] && !args[i + 1].startsWith("--")) {
      payloadStr = args[++i];
    } else if (a === "--json") jsonOut = true;
    else if (a === "--markdown") markdownOut = true;
    else if (a === "--compact") compact = true;
    else if (a === "--since" && args[i + 1]) since = args[++i];
    else if (a === "--audit-file" && args[i + 1]) auditFile = args[++i];
  }

  if (subcmd === "summary") {
    const summary = summarizeUsage({ usagePath, days });
    if (jsonOut) {
      console.log(JSON.stringify(summary, null, 2));
      return;
    }
    console.log(`Usage Ledger: ${summary.usagePath} (${summary.totalRecords} records)`);
    console.log(
      `Today:    ${summary.today.tasks} tasks, ${summary.today.turns} Gemini Web turns, ${summary.today.localToolCalls} local tool calls, AGY consumed ~${summary.today.agyConsumedPercent}%`,
    );
    if (Object.keys(summary.today.byMode).length > 0) {
      console.log(
        `  Modes:  ${Object.entries(summary.today.byMode)
          .map(([m, c]) => `${m}×${c}`)
          .join(", ")}`,
      );
    }
    console.log(
      `Last ${summary.days}d:  ${summary.window.tasks} tasks, ${summary.window.turns} Gemini Web turns, ${summary.window.localToolCalls} local tool calls, AGY consumed ~${summary.window.agyConsumedPercent}%`,
    );
    if (summary.latest) {
      console.log("\nLatest task:");
      console.log(formatQuotaMarkdown(summary.latest, summary));
    }
    return;
  }

  if (subcmd === "record") {
    const payload = payloadStr ? JSON.parse(payloadStr) : {};
    let audit = null;
    if (since) {
      audit = analyzeAuditLog({ ...(auditFile ? { auditPath: auditFile } : {}), since });
      payload.localToolCalls = audit.totalCalls ?? 0;
      payload.nativeToolCalls = audit.nativeCalls ?? 0;
      payload.cuaToolCalls = audit.cuaCalls ?? 0;
      payload.localToolMs = (audit.toolsUsed || []).reduce((acc, t) => acc + (t.totalMs || 0), 0);
    }

    const record = recordUsageEntry(payload, { usagePath });
    const summary = summarizeUsage({ usagePath, days });
    const markdown = formatQuotaMarkdown(record, summary);

    if (markdownOut) {
      console.log(markdown);
    } else if (compact) {
      console.log(
        JSON.stringify({
          ok: true,
          audit: audit
            ? {
                ok: audit.ok,
                totalCalls: audit.totalCalls,
                nativeCalls: audit.nativeCalls ?? 0,
                cuaCalls: audit.cuaCalls ?? 0,
                failedCalls: audit.failedCalls ?? 0,
                hallucinationRisk: audit.hallucinationRisk,
                tools: (audit.toolsUsed || []).map((t) => `${t.tool}x${t.count}`).join(", "),
              }
            : null,
          quota: record.quota,
          todayTurns: summary.today.turns,
          markdown,
        }),
      );
    } else {
      console.log(JSON.stringify({ record, audit, summary, markdown }, null, 2));
    }
    return;
  }

  console.error(`Unknown subcommand: ${subcmd}`);
  process.exit(1);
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
  main();
}
