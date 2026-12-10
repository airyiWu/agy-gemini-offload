#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkGeminationPatch,
  patchGemination,
  unpatchGemination,
} from "../bridge/patch-gemination.mjs";
import { analyzeAuditLog, defaultAuditPath } from "../skill/gemini-web-offload/scripts/verify-audit.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const SKILL_SRC = join(REPO_ROOT, "skill", "gemini-web-offload");
const PLUGIN_MANIFEST_SRC = join(REPO_ROOT, "plugin", "plugin.json");

function which(cmd) {
  const tool = process.platform === "win32" ? "where" : "which";
  const res = spawnSync(tool, [cmd], { encoding: "utf8" });
  if (res.status === 0) {
    return res.stdout.trim().split(/\r?\n/)[0] || null;
  }
  return null;
}

function findCuaDriver() {
  const home = homedir();
  const exe = process.platform === "win32" ? "cua-driver.exe" : "cua-driver";
  const candidates = [
    process.env.CUA_DRIVER_BIN,
    join(home, ".local", "bin", exe),
    join(home, ".cua-driver", "packages", "current", exe),
    which("cua-driver"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function findGeminationDir(explicitDir) {
  const home = homedir();
  const candidates = [
    explicitDir,
    process.env.GEMINATION_DIR,
    join(home, "gemination"),
    join(home, "projects", "gemination"),
    join(home, "src", "gemination"),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, "src", "tools.ts"))) return resolve(dir);
  }
  return null;
}

function findDevToolsActivePort() {
  const home = homedir();
  const candidates =
    process.platform === "darwin"
      ? [join(home, "Library", "Application Support", "Google", "Chrome", "DevToolsActivePort")]
      : process.platform === "win32"
        ? [join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "User Data", "DevToolsActivePort")]
        : [
            join(home, ".config", "google-chrome", "DevToolsActivePort"),
            join(home, ".config", "chromium", "DevToolsActivePort"),
          ];
  for (const p of candidates) {
    if (p && existsSync(p)) {
      const lines = readFileSync(p, "utf8").trim().split(/\r?\n/);
      return { path: p, port: lines[0] || null, wsPath: lines[1] || null };
    }
  }
  return null;
}

function checkChromeMcpConfig() {
  const mcpPath = join(homedir(), ".gemini", "config", "mcp_config.json");
  if (!existsSync(mcpPath)) return { configured: false, path: mcpPath };
  try {
    const data = JSON.parse(readFileSync(mcpPath, "utf8"));
    const servers = data?.mcpServers || {};
    const entry = servers["chrome-devtools"] || null;
    return { configured: Boolean(entry), path: mcpPath, entry };
  } catch {
    return { configured: false, path: mcpPath, parseError: true };
  }
}

function checkSkillInstalled() {
  const home = homedir();
  const skillDest = join(home, ".gemini", "config", "skills", "gemini-web-offload", "SKILL.md");
  const pluginDest = join(
    home,
    ".gemini",
    "config",
    "plugins",
    "agy-gemini-offload",
    "skills",
    "gemini-web-offload",
    "SKILL.md",
  );
  return {
    asSkill: existsSync(skillDest),
    skillPath: skillDest,
    asPlugin: existsSync(pluginDest),
    pluginPath: pluginDest,
  };
}

function runDoctor(args) {
  let geminationDirArg = null;
  let jsonOut = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--gemination-dir" && args[i + 1]) geminationDirArg = args[++i];
    else if (args[i] === "--json") jsonOut = true;
  }

  const checks = [];
  const add = (name, ok, detail, fix = null) => checks.push({ name, ok, detail, fix });

  const nodeMajor = Number(process.versions.node.split(".")[0]);
  add(
    "Node.js runtime",
    nodeMajor >= 22,
    `v${process.versions.node}`,
    nodeMajor < 22 ? "Install Node.js >= 22 (needed for native WebSocket in cdp-offload.mjs)" : null,
  );

  const bunBin = which("bun") || (existsSync(join(homedir(), ".bun", "bin", "bun")) ? join(homedir(), ".bun", "bin", "bun") : null);
  add(
    "Bun runtime (for Gemination)",
    Boolean(bunBin),
    bunBin || "not found",
    bunBin ? null : "Install Bun >=1.4: curl -fsSL https://bun.sh/install | bash",
  );

  const cuaBin = findCuaDriver();
  let cuaVersion = null;
  if (cuaBin) {
    const ver = spawnSync(cuaBin, ["--version"], { encoding: "utf8" });
    cuaVersion = (ver.stdout || ver.stderr || "").trim().split(/\r?\n/)[0] || "installed";
  }
  add(
    "cua-driver binary",
    Boolean(cuaBin),
    cuaBin ? `${cuaBin} (${cuaVersion})` : "not found",
    cuaBin ? null : 'Install cua-driver: /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"',
  );

  const gemDir = findGeminationDir(geminationDirArg);
  const patchInfo = gemDir ? checkGeminationPatch(gemDir) : null;
  add(
    "Gemination checkout + cua-bridge",
    Boolean(gemDir && patchInfo?.patched),
    gemDir
      ? patchInfo?.patched
        ? `${gemDir} (cua-bridge patched)`
        : `${gemDir} (cua-bridge NOT patched)`
      : "Gemination directory not found",
    !gemDir
      ? "git clone https://github.com/remorser58/gemination.git ~/gemination"
      : !patchInfo?.patched
        ? `node ${join(REPO_ROOT, "bin", "cli.mjs")} bridge --gemination-dir ${gemDir}`
        : null,
  );

  const auditPath = defaultAuditPath();
  const auditExists = existsSync(auditPath);
  add(
    "Gemination audit log",
    auditExists,
    auditExists ? auditPath : `Not yet created (${auditPath})`,
    auditExists ? null : "Start Gemination service and trigger at least one @Gemination call.",
  );

  const chromeMcp = checkChromeMcpConfig();
  const devTools = findDevToolsActivePort();
  add(
    "Chrome remote debugging / chrome-devtools MCP",
    Boolean(chromeMcp.configured || devTools),
    `chrome-devtools MCP: ${chromeMcp.configured ? "configured" : "missing"}; DevToolsActivePort: ${devTools ? `port ${devTools.port}` : "not detected"}`,
    chromeMcp.configured && devTools
      ? null
      : "Enable chrome://inspect/#remote-debugging in Chrome and configure chrome-devtools-mcp --autoConnect in ~/.gemini/config/mcp_config.json",
  );

  const skillInfo = checkSkillInstalled();
  const installed = skillInfo.asSkill || skillInfo.asPlugin;
  add(
    "Antigravity gemini-web-offload Skill",
    installed,
    skillInfo.asPlugin
      ? `Installed as plugin (${dirname(dirname(skillInfo.pluginPath))})`
      : skillInfo.asSkill
        ? `Installed as skill (${dirname(skillInfo.skillPath)})`
        : "not installed",
    installed ? null : `node ${join(REPO_ROOT, "bin", "cli.mjs")} install`,
  );

  const allOk = checks.every((c) => c.ok);
  if (jsonOut) {
    console.log(JSON.stringify({ ok: allOk, checks }, null, 2));
  } else {
    console.log("agy-gemini-offload doctor\n");
    for (const c of checks) {
      const icon = c.ok ? "[OK]" : "[FAIL]";
      console.log(`${icon} ${c.name}: ${c.detail}`);
      if (c.fix) console.log(`       Fix: ${c.fix}`);
    }
    console.log(`\nOverall: ${allOk ? "READY" : "NEEDS SETUP"}`);
  }
  process.exit(allOk ? 0 : 1);
}

function installSkill({ mode = "skill", copy = false, force = false } = {}) {
  const home = homedir();
  if (mode === "plugin") {
    const pluginDir = join(home, ".gemini", "config", "plugins", "agy-gemini-offload");
    const destSkillDir = join(pluginDir, "skills", "gemini-web-offload");
    mkdirSync(join(pluginDir, "skills"), { recursive: true });
    writeFileSync(join(pluginDir, "plugin.json"), readFileSync(PLUGIN_MANIFEST_SRC, "utf8"), "utf8");
    if (existsSync(destSkillDir) || lstatSafe(destSkillDir)) {
      rmSync(destSkillDir, { recursive: true, force: true });
    }
    if (copy) {
      cpSync(SKILL_SRC, destSkillDir, { recursive: true });
    } else {
      symlinkSync(SKILL_SRC, destSkillDir, process.platform === "win32" ? "junction" : "dir");
    }
    return { mode: "plugin", path: pluginDir, linked: !copy };
  }

  const skillsRoot = join(home, ".gemini", "config", "skills");
  mkdirSync(skillsRoot, { recursive: true });
  const dest = join(skillsRoot, "gemini-web-offload");
  if (existsSync(dest) || lstatSafe(dest)) {
    if (!force) {
      return { mode: "skill", path: dest, alreadyInstalled: true };
    }
    rmSync(dest, { recursive: true, force: true });
  }
  if (copy) {
    cpSync(SKILL_SRC, dest, { recursive: true });
  } else {
    symlinkSync(SKILL_SRC, dest, process.platform === "win32" ? "junction" : "dir");
  }
  return { mode: "skill", path: dest, linked: !copy };
}

function lstatSafe(p) {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

function runInstall(args) {
  let mode = "skill";
  let copy = false;
  let force = true;
  let geminationDir = null;
  let skipBridge = false;
  let installCua = false;
  let cloneGemination = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--plugin") mode = "plugin";
    else if (arg === "--skill") mode = "skill";
    else if (arg === "--copy") copy = true;
    else if (arg === "--no-force") force = false;
    else if (arg === "--gemination-dir" && args[i + 1]) geminationDir = args[++i];
    else if (arg === "--skip-bridge") skipBridge = true;
    else if (arg === "--install-cua") installCua = true;
    else if (arg === "--clone-gemination") cloneGemination = true;
  }

  const actions = [];

  if (installCua && !findCuaDriver()) {
    if (process.platform === "win32") {
      console.log("Please install cua-driver on Windows via PowerShell:");
      console.log("  irm https://cua.ai/driver/install.ps1 | iex");
    } else {
      execFileSync("/bin/bash", ["-c", "curl -fsSL https://cua.ai/driver/install.sh | bash"], {
        stdio: "inherit",
      });
      actions.push("Installed cua-driver");
    }
  }

  let resolvedGemDir = findGeminationDir(geminationDir);
  if (!resolvedGemDir && cloneGemination) {
    const target = geminationDir || join(homedir(), "gemination");
    execFileSync("git", ["clone", "https://github.com/remorser58/gemination.git", target], {
      stdio: "inherit",
    });
    resolvedGemDir = target;
    actions.push(`Cloned Gemination into ${target}`);
  }

  if (!skipBridge && resolvedGemDir) {
    const res = patchGemination(resolvedGemDir);
    actions.push(
      res.alreadyUpToDate
        ? `Gemination cua-bridge already up-to-date (${resolvedGemDir})`
        : `Patched Gemination cua-bridge (${resolvedGemDir})`,
    );
  } else if (!skipBridge) {
    actions.push(
      "Skipped Gemination bridge patch (Gemination checkout not found; pass --gemination-dir <path> or --clone-gemination).",
    );
  }

  const skillRes = installSkill({ mode, copy, force });
  actions.push(
    skillRes.alreadyInstalled
      ? `Skill already installed at ${skillRes.path}`
      : `Installed gemini-web-offload (${skillRes.mode}) at ${skillRes.path}`,
  );

  console.log("Install summary:");
  for (const a of actions) console.log(`- ${a}`);
  console.log("\nNext steps:");
  console.log("1. Ensure Chrome remote debugging is enabled (chrome://inspect/#remote-debugging) and https://gemini.google.com/app is signed in.");
  console.log("2. Ensure Gemination is running and connected as @Gemination in https://gemini.google.com/customize/connectors.");
  console.log("3. Run `node bin/cli.mjs doctor` to verify all 5 hops.");
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log(`agy-gemini-offload v0.1.0
Ultra-low-quota Antigravity -> Gemini Web -> @Gemination + cua-driver toolkit

Commands:
  doctor [--gemination-dir <path>] [--json]
      Check all 5 hops of the offload chain.
  install [--skill|--plugin] [--copy] [--gemination-dir <path>] [--install-cua] [--clone-gemination] [--skip-bridge]
      Install Antigravity Skill/Plugin and patch Gemination with cua-bridge.
  bridge --gemination-dir <path> [--check|--revert|--dry-run]
      Apply, check, or revert the cross-platform cua-driver bridge inside Gemination.
  audit [--since <ISO>] [--minutes <N>] [--require-tools] [--compact]
      Inspect ~/.config/gemination/audit.jsonl to verify real @Gemination tool calls.
  usage [summary|record] [options...]
      Inspect or record dual-side quota usage (Antigravity + Gemini Web /usage).
  cdp-run [cdp-offload options...]
      Run a standalone single-command offload via Chrome CDP (--remote-debugging-port).`);
    process.exit(0);
  }

  if (cmd === "doctor") return runDoctor(rest);
  if (cmd === "install") return runInstall(rest);
  if (cmd === "bridge") {
    const res = spawnSync(process.execPath, [join(REPO_ROOT, "bridge", "patch-gemination.mjs"), ...rest], {
      stdio: "inherit",
    });
    process.exit(res.status ?? 1);
  }
  if (cmd === "audit") {
    const res = spawnSync(
      process.execPath,
      [join(SKILL_SRC, "scripts", "verify-audit.mjs"), ...rest],
      { stdio: "inherit" },
    );
    process.exit(res.status ?? 1);
  }
  if (cmd === "usage") {
    const usageArgs = rest.length === 0 || rest[0].startsWith("-") ? ["summary", ...rest] : rest;
    const res = spawnSync(
      process.execPath,
      [join(SKILL_SRC, "scripts", "usage-ledger.mjs"), ...usageArgs],
      { stdio: "inherit" },
    );
    process.exit(res.status ?? 1);
  }
  if (cmd === "cdp-run") {
    const res = spawnSync(
      process.execPath,
      [join(SKILL_SRC, "scripts", "cdp-offload.mjs"), ...rest],
      { stdio: "inherit" },
    );
    process.exit(res.status ?? 1);
  }

  console.error(`Unknown command: ${cmd}. Run with --help for usage.`);
  process.exit(1);
}

main();
