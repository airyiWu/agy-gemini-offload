import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  checkGeminationPatch,
  patchGemination,
  unpatchGemination,
} from "../bridge/patch-gemination.mjs";

const SAMPLE_TOOLS_TS = `import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolContext } from "./types.ts";

export function createGeminationMcpServer(ctx: ToolContext): McpServer {
  const server = new McpServer({ name: "gemination", version: "0.3.0" });
  return server;
}
`;

test("patchGemination is idempotent and cleanly reversible", () => {
  const dir = mkdtempSync(join(tmpdir(), "gemination-patch-test-"));
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "tools.ts"), SAMPLE_TOOLS_TS, "utf8");

    const before = checkGeminationPatch(dir);
    assert.equal(before.exists, true);
    assert.equal(before.patched, false);

    const first = patchGemination(dir);
    assert.equal(first.patched, true);
    assert.equal(first.changedBridge, true);
    assert.equal(first.changedTools, true);
    assert.equal(first.alreadyUpToDate, false);
    assert.equal(existsSync(join(dir, "src", "cua-bridge.ts")), true);

    const after = checkGeminationPatch(dir);
    assert.equal(after.patched, true);

    // Second run must be a no-op
    const second = patchGemination(dir);
    assert.equal(second.alreadyUpToDate, true);
    assert.equal(second.changedBridge, false);
    assert.equal(second.changedTools, false);

    // Revert must restore original tools.ts and remove cua-bridge.ts
    const reverted = unpatchGemination(dir);
    assert.equal(reverted.reverted, true);
    assert.equal(reverted.changedTools, true);
    assert.equal(reverted.removedBridge, true);
    assert.equal(existsSync(join(dir, "src", "cua-bridge.ts")), false);

    const finalTools = readFileSync(join(dir, "src", "tools.ts"), "utf8");
    assert.equal(finalTools.includes("attachCuaDriverBridge"), false);
    assert.equal(finalTools.includes("cua-bridge.ts"), false);
    assert.equal(checkGeminationPatch(dir).patched, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
