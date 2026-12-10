#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function defaultAuditPath() {
  if (process.env.GEMINATION_AUDIT_LOG) return process.env.GEMINATION_AUDIT_LOG;
  return join(homedir(), ".config", "gemination", "audit.jsonl");
}

export function analyzeAuditLog({
  auditPath = defaultAuditPath(),
  since = null,
  minutes = 10,
} = {}) {
  if (!existsSync(auditPath)) {
    return {
      ok: false,
      exists: false,
      auditPath,
      error: `Audit log not found: ${auditPath}`,
      totalCalls: 0,
      hallucinationRisk: true,
    };
  }

  const sinceMs = since
    ? Date.parse(since)
    : Date.now() - Math.max(1, Number(minutes)) * 60 * 1000;

  if (Number.isNaN(sinceMs)) {
    throw new Error(`Invalid --since timestamp: ${since}`);
  }

  const lines = readFileSync(auditPath, "utf8").split(/\r?\n/).filter(Boolean);
  const entries = [];

  for (const line of lines) {
    try {
      const rec = JSON.parse(line);
      const tsStr = rec.ts || rec.timestamp || rec.time || rec.at;
      const tsMs = tsStr ? Date.parse(tsStr) : 0;
      if (tsMs >= sinceMs) {
        entries.push({
          ts: tsStr,
          tool: rec.tool || "unknown",
          ok: rec.ok !== false,
          durationMs: Number(rec.durationMs ?? 0),
          summary: rec.summary || "",
          error: rec.error || null,
          isCua: typeof rec.summary === "string" && rec.summary.startsWith("cua-driver:"),
        });
      }
    } catch {
      // Skip malformed partial lines safely.
    }
  }

  const byTool = new Map();
  let okCalls = 0;
  let failedCalls = 0;
  let cuaCalls = 0;
  let nativeCalls = 0;

  for (const e of entries) {
    if (e.ok) okCalls++;
    else failedCalls++;
    if (e.isCua) cuaCalls++;
    else nativeCalls++;

    const prev = byTool.get(e.tool) || {
      tool: e.tool,
      count: 0,
      okCount: 0,
      failCount: 0,
      totalMs: 0,
      source: e.isCua ? "cua-driver" : "gemination",
    };
    prev.count++;
    if (e.ok) prev.okCount++;
    else prev.failCount++;
    prev.totalMs += e.durationMs;
    byTool.set(e.tool, prev);
  }

  return {
    ok: true,
    exists: true,
    auditPath,
    since: new Date(sinceMs).toISOString(),
    totalCalls: entries.length,
    okCalls,
    failedCalls,
    nativeCalls,
    cuaCalls,
    hallucinationRisk: entries.length === 0,
    toolsUsed: [...byTool.values()].sort((a, b) => b.count - a.count),
    recent: entries.slice(-10),
  };
}

function main() {
  const args = process.argv.slice(2);
  let auditPath = defaultAuditPath();
  let since = null;
  let minutes = 10;
  let requireTools = false;
  let compact = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--audit-file" && args[i + 1]) auditPath = args[++i];
    else if (arg === "--since" && args[i + 1]) since = args[++i];
    else if (arg === "--minutes" && args[i + 1]) minutes = Number(args[++i]);
    else if (arg === "--require-tools") requireTools = true;
    else if (arg === "--compact") compact = true;
    else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: verify-audit.mjs [--since <ISO>] [--minutes <N>] [--audit-file <path>] [--require-tools] [--compact]",
      );
      process.exit(0);
    }
  }

  const report = analyzeAuditLog({ auditPath, since, minutes });
  if (compact) {
    const summary = report.toolsUsed
      ? report.toolsUsed.map((t) => `${t.tool}x${t.count}`).join(", ")
      : "";
    console.log(
      JSON.stringify({
        ok: report.ok,
        totalCalls: report.totalCalls,
        nativeCalls: report.nativeCalls ?? 0,
        cuaCalls: report.cuaCalls ?? 0,
        failedCalls: report.failedCalls ?? 0,
        hallucinationRisk: report.hallucinationRisk,
        tools: summary,
      }),
    );
  } else {
    console.log(JSON.stringify(report, null, 2));
  }

  if (!report.ok) process.exit(1);
  if (requireTools && report.totalCalls === 0) process.exit(2);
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
