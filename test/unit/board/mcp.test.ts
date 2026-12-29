import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";

// Speaks MCP to the factory-board server over stdio, like a harness would.
// No network: Qdrant is pointed at a closed port and only protocol-level
// calls (initialize, tools/list, unknown tool) are exercised.

const script = join(import.meta.dir, "..", "..", "..", "mcp", "factory-board.ts");

interface JsonRpc {
  id?: unknown;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

describe("factory-board MCP", () => {
  let proc: ReturnType<typeof Bun.spawn>;
  let reader: { read(): Promise<{ value?: Uint8Array; done: boolean }> };
  let buffer = "";

  const send = (message: unknown): void => {
    (proc.stdin as { write: (data: string) => void }).write(JSON.stringify(message) + "\n");
  };

  const next = async (): Promise<JsonRpc> => {
    const decoder = new TextDecoder();
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        return JSON.parse(line) as JsonRpc;
      }
      const { value, done } = await reader.read();
      if (done) throw new Error("MCP server closed stdout");
      buffer += decoder.decode(value);
    }
  };

  beforeAll(() => {
    proc = Bun.spawn(["bun", script], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, BOARD_QDRANT_URL: "http://127.0.0.1:1", BOARD_AGENT: "test-agent" },
    });
    reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
  });

  afterAll(async () => {
    (proc.stdin as { end: () => void }).end();
    await proc.exited;
  });

  test("initialize reports the server identity", async () => {
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
    const response = await next();
    expect(response.id).toBe(1);
    expect(response.result?.serverInfo).toEqual({ name: "factory-board", version: "1.0.0" });
    expect(response.result?.capabilities).toEqual({ tools: {} });
  });

  test("tools/list exposes the board tools", async () => {
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const response = await next();
    const tools = response.result?.tools as Array<{ name: string; inputSchema: { required?: string[] } }>;
    const names = tools.map((tool) => tool.name);
    expect(names).toEqual(["board_post", "board_assign", "board_inbox", "board_list", "board_search", "board_release", "board_status"]);
    expect(tools.find((tool) => tool.name === "board_post")?.inputSchema.required).toEqual(["channel", "text"]);
  });

  test("an unknown tool is an error result, not a crash", async () => {
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "nope", arguments: {} } });
    const response = await next();
    expect(response.id).toBe(3);
    expect((response.result?.content as Array<{ text: string }>)[0].text).toContain("unknown tool nope");
    expect(response.result?.isError).toBe(true);
  });

  test("an unreachable board surfaces as a tool error", async () => {
    send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "board_status", arguments: {} } });
    const response = await next();
    expect(response.id).toBe(4);
    expect(response.result?.isError).toBe(true);
  });

  test("unknown methods get JSON-RPC errors", async () => {
    send({ jsonrpc: "2.0", id: 5, method: "bogus/method" });
    const response = await next();
    expect(response.error?.code).toBe(-32601);
  });

  test("ping answers", async () => {
    send({ jsonrpc: "2.0", id: 6, method: "ping" });
    const response = await next();
    expect(response.id).toBe(6);
    expect(response.result).toEqual({});
  });

  test("a letter that arrives in two pieces stays whole", async () => {
    const line = Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "für" } })}\n`);
    const middleOfLetter = line.indexOf("ü") + 1;
    const stdin = proc.stdin as { write(data: Uint8Array): void; flush(): void };
    stdin.write(line.subarray(0, middleOfLetter));
    stdin.flush();
    await Bun.sleep(100);
    stdin.write(line.subarray(middleOfLetter));
    stdin.flush();
    const response = await next();
    expect((response.result?.content as Array<{ text: string }>)[0].text).toContain("unknown tool für");
  });
});
