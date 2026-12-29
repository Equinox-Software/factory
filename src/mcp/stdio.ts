// A minimal MCP server over stdio: newline-delimited JSON-RPC 2.0.

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** The text the tool answers with; throwing answers with an error. */
  run(args: Record<string, unknown>): Promise<string>;
}

export interface McpServer {
  name: string;
  version: string;
  tools: McpTool[];
}

interface Request {
  id?: unknown;
  method?: string;
  params?: Record<string, unknown>;
}

type Send = (message: Record<string, unknown>) => void;

const DEFAULT_PROTOCOL = "2025-06-18";
const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function callTool(server: McpServer, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const name = String(params.name ?? "");
  try {
    const tool = server.tools.find((entry) => entry.name === name);
    if (!tool) throw new Error(`unknown tool ${name}`);
    const text = await tool.run((params.arguments ?? {}) as Record<string, unknown>);
    return { content: [{ type: "text", text }] };
  } catch (error) {
    return { content: [{ type: "text", text: `Error: ${messageOf(error)}` }], isError: true };
  }
}

async function answer(server: McpServer, { id, method, params }: Request, send: Send): Promise<void> {
  const reply = (result: unknown): void => send({ id, result });
  switch (method) {
    case "initialize":
      return reply({
        protocolVersion: String(params?.protocolVersion ?? DEFAULT_PROTOCOL),
        capabilities: { tools: {} },
        serverInfo: { name: server.name, version: server.version },
      });
    case "tools/list":
      return reply({ tools: server.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call":
      return reply(await callTool(server, params));
    case "ping":
      return reply({});
    default:
      if (id != null && method && !method.startsWith("notifications/")) {
        send({ id, error: { code: METHOD_NOT_FOUND, message: `Unknown method ${method}` } });
      }
  }
}

/** Answers requests until the input ends. */
export async function serveStdio(server: McpServer): Promise<void> {
  const send: Send = (message) => void process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const piece of Bun.stdin.stream()) {
    buffer += decoder.decode(piece, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let request: Request;
      try {
        request = JSON.parse(line);
      } catch {
        continue;
      }
      try {
        await answer(server, request, send);
      } catch (error) {
        if (request.id != null) send({ id: request.id, error: { code: INTERNAL_ERROR, message: messageOf(error) } });
      }
    }
  }
}
