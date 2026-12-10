#!/usr/bin/env node
/**
 * Generates a compact `page-driver.min.js` from `page-driver.js`.
 * Uses Bun's built-in JS minifier when available (~6 KB output), falling back
 * to a zero-dependency line compactor so the script always works on pure Node.js.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(__dirname, "../skill/gemini-web-offload/scripts/page-driver.js");
const DEST = resolve(__dirname, "../skill/gemini-web-offload/scripts/page-driver.min.js");

function findBun() {
  const candidates = [
    process.env.BUN_BIN,
    join(homedir(), ".bun", "bin", "bun"),
    "bun",
  ].filter(Boolean);
  for (const c of candidates) {
    const res = spawnSync(c, ["--version"], { encoding: "utf8" });
    if (res.status === 0) return c;
  }
  return null;
}

function minifyWithBun(bunBin, source) {
  const dir = mkdtempSync(join(tmpdir(), "agy-build-driver-"));
  const inFile = join(dir, "in.js");
  const outFile = join(dir, "out.js");
  try {
    writeFileSync(inFile, `globalThis.__geminiOffloadInit=(${source.trim()});`, "utf8");
    const res = spawnSync(
      bunBin,
      ["build", inFile, "--minify", "--target=browser", `--outfile=${outFile}`],
      { encoding: "utf8" },
    );
    if (res.status !== 0 || !existsSync(outFile)) return null;
    const minBody = readFileSync(outFile, "utf8").trim();
    return `()=>{${minBody}return globalThis.__geminiOffloadInit();}\n`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function compactJsFallback(source) {
  const lines = source.split(/\r?\n/);
  const kept = [];
  let inBlockComment = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (inBlockComment) {
      if (trimmed.includes("*/")) inBlockComment = false;
      continue;
    }
    if (trimmed.startsWith("/*")) {
      if (!trimmed.includes("*/")) inBlockComment = true;
      continue;
    }
    if (trimmed.startsWith("//")) continue;
    kept.push(trimmed);
  }
  return kept.join("\n") + "\n";
}

const raw = readFileSync(SRC, "utf8");
const bunBin = findBun();
const output = (bunBin ? minifyWithBun(bunBin, raw) : null) ?? compactJsFallback(raw);

// Strict syntax validation before writing.
// eslint-disable-next-line no-new-func
new Function(`return (${output});`);

writeFileSync(DEST, output, "utf8");
const rawBytes = Buffer.byteLength(raw);
const outBytes = Buffer.byteLength(output);
console.log(
  `Built ${DEST} (${bunBin ? "bun minify" : "fallback"}): ${rawBytes}B -> ${outBytes}B (${Math.round((outBytes / rawBytes) * 100)}%)`,
);
