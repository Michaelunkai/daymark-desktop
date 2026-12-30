// Model Context Protocol over Streamable HTTP, without dependencies.
// Serves both eras on one endpoint: 2026-07-28 (stateless, version in every
// request) and the older initialize handshake (2025-11-25 and before).
import { ToolError } from "./tools.mjs";

const MODERN = ["2026-07-28"];
const LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const INSTRUCTIONS = "Daymark is the user's personal task manager. Call get_overview first to see projects, today's work and the Order lanes. Items can be named by id or, for projects and sections, by name. Every change syncs to the user's phone and PC at once and returns an undo_id. Ask the user before deleting anything they did not ask you to delete. To change the Daymark app itself (not its tasks), follow AGENTS.md in https://github.com/Michaelunkai/daymark-desktop: one command, npm run ship, tests, publishes and updates the PC and the phone, and finds every key by itself.";

export function createMcp(tools, version) {
  const serverInfo = { name: "daymark", title: "Daymark", version };
  const capabilities = { tools: { listChanged: false } };

  const callTool = (params) => {
    try {
      const value = tools.call(String(params?.name ?? ""), params?.arguments ?? {});
      return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError: false };
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      return { content: [{ type: "text", text: error.message }], isError: true };
    }
  };

  /** @returns {{ status: number, body?: object }} */
  function handle(message, headerVersion) {
    if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0") return error(400, null, -32600, "Send one JSON-RPC 2.0 message.");
    const { id, method, params } = message;
    if (typeof method !== "string") return "result" in message || "error" in message ? { status: 202 } : error(400, id ?? null, -32600, "The method is missing.");
    if (id === undefined) return { status: 202 };

    const bodyVersion = params?._meta?.[VERSION_KEY];
    const modern = bodyVersion !== undefined || MODERN.includes(headerVersion);
    if (modern) {
      const requested = bodyVersion ?? headerVersion;
      if (headerVersion && bodyVersion && headerVersion !== bodyVersion) return error(400, id, -32020, "The MCP-Protocol-Version header does not match the request body.");
      if (!MODERN.includes(requested)) return error(400, id, -32022, "Unsupported protocol version", { supported: [...MODERN, ...LEGACY], requested });
      const complete = (result) => ({ status: 200, body: { jsonrpc: "2.0", id, result: { resultType: "complete", ...result, _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } } } });
      if (method === "server/discover") return complete({ supportedVersions: MODERN, capabilities, instructions: INSTRUCTIONS, ttlMs: 3_600_000, cacheScope: "private" });
      if (method === "tools/list") return complete({ tools: tools.list(), ttlMs: 3_600_000, cacheScope: "private" });
      if (method === "tools/call") return tools.has(params?.name) ? complete(callTool(params)) : error(400, id, -32602, `Unknown tool: ${params?.name}`);
      return error(404, id, -32601, `Method not found: ${method}`);
    }

    const reply = (result) => ({ status: 200, body: { jsonrpc: "2.0", id, result } });
    if (method === "initialize") {
      const wanted = params?.protocolVersion;
      return reply({ protocolVersion: LEGACY.includes(wanted) ? wanted : LEGACY[0], capabilities, serverInfo, instructions: INSTRUCTIONS });
    }
    if (method === "ping") return reply({});
    if (method === "tools/list") return reply({ tools: tools.list() });
    if (method === "tools/call") return tools.has(params?.name) ? reply(callTool(params)) : error(200, id, -32602, `Unknown tool: ${params?.name}`);
    if (method === "server/discover") return error(400, id, -32022, "Unsupported protocol version", { supported: [...MODERN, ...LEGACY], requested: headerVersion ?? null });
    return error(200, id, -32601, `Method not found: ${method}`);
  }

  function error(status, id, code, message, data) {
    return { status, body: { jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } } };
  }

  return { handle };
}
