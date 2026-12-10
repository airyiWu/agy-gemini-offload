#!/usr/bin/env node
import { copyFileSync, existsSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BRIDGE_SOURCE = join(__dirname, "cua-bridge.ts");
const IMPORT_LINE = 'import { attachCuaDriverBridge } from "./cua-bridge.ts";';
const CALL_LINE = "  attachCuaDriverBridge(server, ctx);";

export function checkGeminationPatch(geminationDir) {
  const dir = resolve(geminationDir);
  const toolsPath = join(dir, "src", "tools.ts");
  const bridgeDest = join(dir, "src", "cua-bridge.ts");

  if (!existsSync(toolsPath)) {
    return { ok: false, exists: false, patched: false, reason: `Missing ${toolsPath}` };
  }

  const toolsContent = readFileSync(toolsPath, "utf8");
  const hasImport = toolsContent.includes(IMPORT_LINE);
  const hasCall = toolsContent.includes("attachCuaDriverBridge(server, ctx)");
  const hasBridgeFile = existsSync(bridgeDest);

  return {
    ok: true,
    exists: true,
    patched: hasImport && hasCall && hasBridgeFile,
    hasImport,
    hasCall,
    hasBridgeFile,
    toolsPath,
    bridgeDest,
  };
}

export function patchGemination(geminationDir, { dryRun = false } = {}) {
  const status = checkGeminationPatch(geminationDir);
  if (!status.exists) {
    throw new Error(status.reason);
  }

  let content = readFileSync(status.toolsPath, "utf8");
  let changedTools = false;

  if (!status.hasImport) {
    const typeAnchor = 'import type { ToolContext } from "./types.ts";';
    if (content.includes(typeAnchor)) {
      content = content.replace(typeAnchor, `${IMPORT_LINE}\n${typeAnchor}`);
    } else {
      const lastImportMatch = [...content.matchAll(/^import[\s\S]*?;\s*$/gm)].pop();
      if (!lastImportMatch || lastImportMatch.index === undefined) {
        throw new Error("Could not locate import block in src/tools.ts");
      }
      const insertAt = lastImportMatch.index + lastImportMatch[0].length;
      content = `${content.slice(0, insertAt)}\n${IMPORT_LINE}${content.slice(insertAt)}`;
    }
    changedTools = true;
  }

  if (!status.hasCall) {
    const returnMatch = /\n([ \t]*)return server;\s*\n\}/.exec(content);
    if (!returnMatch || returnMatch.index === undefined) {
      throw new Error("Could not locate `return server;` inside createGeminationMcpServer in src/tools.ts");
    }
    const indent = returnMatch[1] || "  ";
    const replacement = `\n${indent}attachCuaDriverBridge(server, ctx);\n\n${indent}return server;\n}`;
    content =
      content.slice(0, returnMatch.index) +
      replacement +
      content.slice(returnMatch.index + returnMatch[0].length);
    changedTools = true;
  }

  let changedBridge = false;
  const srcBridge = readFileSync(BRIDGE_SOURCE, "utf8");
  if (!status.hasBridgeFile || readFileSync(status.bridgeDest, "utf8") !== srcBridge) {
    changedBridge = true;
  }

  if (!dryRun) {
    if (changedBridge) {
      copyFileSync(BRIDGE_SOURCE, status.bridgeDest);
    }
    if (changedTools) {
      writeFileSync(status.toolsPath, content, "utf8");
    }
  }

  return {
    patched: true,
    changedBridge,
    changedTools,
    alreadyUpToDate: !changedBridge && !changedTools,
    toolsPath: status.toolsPath,
    bridgeDest: status.bridgeDest,
  };
}

export function unpatchGemination(geminationDir, { dryRun = false } = {}) {
  const status = checkGeminationPatch(geminationDir);
  if (!status.exists) {
    throw new Error(status.reason);
  }

  let content = readFileSync(status.toolsPath, "utf8");
  const original = content;

  content = content.replace(new RegExp(`^${IMPORT_LINE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\r?\\n`, "m"), "");
  content = content.replace(/\r?\n[ \t]*attachCuaDriverBridge\(server,\s*ctx\);\r?\n/g, "\n");

  const changedTools = content !== original;
  const removedBridge = status.hasBridgeFile;

  if (!dryRun) {
    if (changedTools) {
      writeFileSync(status.toolsPath, content, "utf8");
    }
    if (removedBridge) {
      unlinkSync(status.bridgeDest);
    }
  }

  return {
    reverted: true,
    changedTools,
    removedBridge,
  };
}

function main() {
  const args = process.argv.slice(2);
  let targetDir = process.env.GEMINATION_DIR || "";
  let revert = false;
  let checkOnly = false;
  let dryRun = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--revert" || arg === "--unpatch") revert = true;
    else if (arg === "--check") checkOnly = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--gemination-dir" && args[i + 1]) targetDir = args[++i];
    else if (!arg.startsWith("-") && !targetDir) targetDir = arg;
  }

  if (!targetDir) {
    console.error("Usage: patch-gemination.mjs <gemination-dir> [--check] [--revert] [--dry-run]");
    process.exit(1);
  }

  if (checkOnly) {
    const res = checkGeminationPatch(targetDir);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.patched ? 0 : 2);
  }

  const res = revert
    ? unpatchGemination(targetDir, { dryRun })
    : patchGemination(targetDir, { dryRun });
  console.log(JSON.stringify(res, null, 2));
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
