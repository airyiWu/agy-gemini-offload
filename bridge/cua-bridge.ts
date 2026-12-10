import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import type { ToolContext } from "./types.ts";

interface CuaBridgeState {
  client: Client;
  transport: StdioClientTransport;
  tools: Tool[];
  toolNames: Set<string>;
}

let bridgeState: CuaBridgeState | null = null;
let connectingPromise: Promise<CuaBridgeState | null> | null = null;

function resolveCuaDriverBin(): string | null {
  if (process.env.GEMINATION_DISABLE_CUA === "1") return null;

  const home = homedir();
  const isWin = process.platform === "win32";
  const exe = isWin ? "cua-driver.exe" : "cua-driver";
  const candidates: string[] = [];

  if (process.env.CUA_DRIVER_BIN) {
    candidates.push(process.env.CUA_DRIVER_BIN);
  }

  candidates.push(
    join(home, ".local", "bin", exe),
    join(home, ".cua-driver", "packages", "current", exe),
  );

  if (isWin) {
    if (process.env.LOCALAPPDATA) {
      candidates.push(join(process.env.LOCALAPPDATA, "cua-driver", exe));
    }
  } else if (process.platform === "darwin") {
    candidates.push("/opt/homebrew/bin/cua-driver", "/usr/local/bin/cua-driver");
  } else {
    candidates.push("/usr/local/bin/cua-driver");
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function buildCuaEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string") env[k] = v;
  }

  const home = homedir();
  const localBin = join(home, ".local", "bin");
  const pathKey = process.platform === "win32" && !env.PATH && env.Path ? "Path" : "PATH";
  const currentPath = env[pathKey] ?? "";
  if (!currentPath.split(delimiter).includes(localBin)) {
    env[pathKey] = currentPath ? `${localBin}${delimiter}${currentPath}` : localBin;
  }

  // On Linux systemd user services, desktop session variables may be omitted
  // unless explicitly imported. Fill sensible defaults if available.
  if (process.platform === "linux") {
    const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
    if (!env.DISPLAY && !env.WAYLAND_DISPLAY) {
      env.DISPLAY = existsSync("/tmp/.X11-unix/X0") ? ":0" : ":1";
    }
    if (!env.XAUTHORITY) {
      const xauth = join(home, ".Xauthority");
      if (existsSync(xauth)) env.XAUTHORITY = xauth;
    }
    if (!env.DBUS_SESSION_BUS_ADDRESS) {
      const busPath = `/run/user/${uid}/bus`;
      if (existsSync(busPath)) env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${busPath}`;
    }
    if (!env.XDG_RUNTIME_DIR) {
      const runtimeDir = `/run/user/${uid}`;
      if (existsSync(runtimeDir)) env.XDG_RUNTIME_DIR = runtimeDir;
    }
  }

  return env;
}

function resetBridge(): void {
  const prev = bridgeState;
  bridgeState = null;
  if (prev) {
    void Promise.allSettled([prev.client.close(), prev.transport.close()]);
  }
}

async function getCuaBridge(): Promise<CuaBridgeState | null> {
  if (bridgeState) return bridgeState;
  if (connectingPromise) return connectingPromise;

  const bin = resolveCuaDriverBin();
  if (!bin) return null;

  connectingPromise = (async () => {
    try {
      const transport = new StdioClientTransport({
        command: bin,
        args: ["mcp"],
        env: buildCuaEnv(),
        stderr: "pipe",
      });
      const client = new Client(
        { name: "gemination-cua-bridge", version: "1.0.0" },
        { capabilities: {} },
      );
      transport.onclose = () => {
        if (bridgeState?.transport === transport) {
          bridgeState = null;
        }
      };
      transport.onerror = () => {
        if (bridgeState?.transport === transport) {
          bridgeState = null;
        }
      };

      await client.connect(transport);
      const listed = await client.listTools();
      const tools = listed.tools ?? [];
      const state: CuaBridgeState = {
        client,
        transport,
        tools,
        toolNames: new Set(tools.map((t) => t.name)),
      };
      bridgeState = state;
      return state;
    } catch (err) {
      console.error("[gemination:cua-bridge] failed to start cua-driver mcp:", err);
      resetBridge();
      return null;
    } finally {
      connectingPromise = null;
    }
  })();

  return connectingPromise;
}

type RawHandler = (request: unknown, extra: unknown) => Promise<unknown>;

export function attachCuaDriverBridge(mcpServer: McpServer, ctx: ToolContext): void {
  const lowLevel = mcpServer.server as unknown as {
    _requestHandlers: Map<string, RawHandler>;
  };
  const origListHandler = lowLevel._requestHandlers.get("tools/list");
  const origCallHandler = lowLevel._requestHandlers.get("tools/call");
  if (!origListHandler || !origCallHandler) return;

  mcpServer.server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
    const base = (await origListHandler(request, extra)) as { tools?: Tool[] };
    const nativeTools = base?.tools ?? [];
    const nativeNames = new Set(nativeTools.map((t) => t.name));

    const cua = await getCuaBridge();
    if (!cua) return { tools: nativeTools };

    const extraTools = cua.tools.filter((t) => !nativeNames.has(t.name));
    return { tools: [...nativeTools, ...extraTools] };
  });

  mcpServer.server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const toolName = request.params.name;
    const cua = await getCuaBridge();
    if (!cua || !cua.toolNames.has(toolName)) {
      return (await origCallHandler(request, extra)) as CallToolResult;
    }

    const started = Date.now();
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    try {
      const result = (await cua.client.callTool({
        name: toolName,
        arguments: args,
      })) as CallToolResult;
      ctx.audit.log({
        tool: toolName,
        clientId: ctx.authInfo?.clientId,
        ok: result.isError !== true,
        durationMs: Date.now() - started,
        summary: `cua-driver: ${toolName}`,
      });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      resetBridge();
      ctx.audit.log({
        tool: toolName,
        clientId: ctx.authInfo?.clientId,
        ok: false,
        durationMs: Date.now() - started,
        summary: `cua-driver: ${toolName}`,
        error: message,
      });
      return {
        isError: true,
        content: [{ type: "text", text: `cua-driver tool '${toolName}' failed: ${message}` }],
      };
    }
  });
}
