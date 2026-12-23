#!/usr/bin/env bun
/**
 * factory-board MCP server: the swarm board exposed as MCP tools.
 *
 * Same minimal stdio protocol loop as the other local MCP servers
 * (newline-delimited JSON-RPC 2.0), backed by the same Board/QdrantStore code
 * as the `board` CLI (bin/board.ts).
 *
 * Env:
 *   BOARD_QDRANT_URL   default $QDRANT_URL or http://100.116.152.38:6333
 *   BOARD_COLLECTION   default factory-swarm
 *   BOARD_AGENT        default $USER
 *   BOARD_CLAIM_TTL_MINUTES  default 120
 */
import {
  Board,
  BOARD_CHANNELS,
  QdrantStore,
  type BoardChannel,
  type BoardEntry,
  type BoardFilter,
} from "../src/board.ts";

const url = process.env.BOARD_QDRANT_URL ?? process.env.QDRANT_URL ?? "http://100.116.152.38:6333";
const collection = process.env.BOARD_COLLECTION ?? "factory-swarm";
const agent = process.env.BOARD_AGENT ?? process.env.USER ?? "agent";

const board = new Board({
  store: new QdrantStore({ url, collection }),
  agent,
  claimTtlMs: Number(process.env.BOARD_CLAIM_TTL_MINUTES ?? 120) * 60_000,
});

const CHANNEL_SCHEMA = {
  type: "string",
  enum: [...BOARD_CHANNELS],
  description: "announce (broadcasts), assign (task claims), notes (findings), subtasks (split work), landed (finished).",
};

const TOOLS = [
  {
    name: "board_post",
    description: "Post a message to the shared swarm board. Use announce for broadcasts, notes for findings other agents should not rediscover, subtasks to split work, landed when work is done.",
    inputSchema: {
      type: "object",
      properties: {
        channel: CHANNEL_SCHEMA,
        text: { type: "string", description: "Message text." },
        task: { type: "string", description: "Task the entry belongs to (issue, PR, subtask id)." },
        parent: { type: "string", description: "Parent task, for subtask entries." },
        status: { type: "string", description: "Optional status label." },
      },
      required: ["channel", "text"],
    },
  },
  {
    name: "board_assign",
    description: "Claim a task on the board. A lock-free election guarantees exactly one agent wins; the result says whether you won.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "Task id to claim." },
        text: { type: "string", description: "What you are about to do." },
        force: { type: "boolean", description: "Take over an existing claim." },
      },
      required: ["task"],
    },
  },
  {
    name: "board_inbox",
    description: "Read what concerns you: recent broadcasts, your claims, open subtasks and notes.",
    inputSchema: {
      type: "object",
      properties: {
        since: { type: "string", description: "ISO date or epoch ms; only newer entries." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum entries (default 30)." },
      },
    },
  },
  {
    name: "board_list",
    description: "List board entries, newest first, filtered by channel, agent, task or status.",
    inputSchema: {
      type: "object",
      properties: {
        channel: CHANNEL_SCHEMA,
        agent: { type: "string", description: "Only entries by this agent." },
        task: { type: "string", description: "Only entries for this task." },
        status: { type: "string", description: "Only entries with this status." },
        since: { type: "string", description: "ISO date or epoch ms; only newer entries." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum entries (default 20)." },
        asc: { type: "boolean", description: "Oldest first instead of newest first." },
      },
    },
  },
  {
    name: "board_search",
    description: "Full-text search over the board (all words must match), optionally within one channel.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search words." },
        channel: CHANNEL_SCHEMA,
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum entries (default 10)." },
      },
      required: ["query"],
    },
  },
  {
    name: "board_release",
    description: "Release claims on a task so another agent can take it.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "Task id." },
        agent: { type: "string", description: "Release only this agent's claims." },
      },
      required: ["task"],
    },
  },
  {
    name: "board_status",
    description: "Show the board's Qdrant URL, collection, agent name, entry count per channel and the latest entry.",
    inputSchema: { type: "object", properties: {} },
  },
];

function formatEntry(entry: BoardEntry): string {
  const meta = [entry.ts, entry.channel.padEnd(8), entry.agent.padEnd(12)];
  if (entry.task) meta.push(`task=${entry.task}`);
  if (entry.status) meta.push(`status=${entry.status}`);
  return `${meta.join(" ")}  ${entry.text.replace(/\n/g, "\n  ")}`;
}

function formatEntries(entries: BoardEntry[]): string {
  if (entries.length === 0) return "(empty)";
  return entries.map(formatEntry).join("\n");
}

function parseSince(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const text = String(value);
  if (/^\d+$/.test(text)) {
    const n = Number(text);
    return text.length <= 10 ? n * 1000 : n;
  }
  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) throw new Error(`cannot parse since "${text}" (ISO date or epoch ms)`);
  return parsed;
}

function channelOf(value: unknown): BoardChannel | undefined {
  if (value === undefined || value === null) return undefined;
  const channel = String(value) as BoardChannel;
  if (!BOARD_CHANNELS.includes(channel)) {
    throw new Error(`unknown channel "${channel}" - use one of ${BOARD_CHANNELS.join(", ")}`);
  }
  return channel;
}

function limitOf(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(100, Math.floor(n)) : fallback;
}

async function call(name: string, args: Record<string, unknown>): Promise<string> {
  switch (name) {
    case "board_post": {
      const channel = channelOf(args.channel);
      if (!channel) throw new Error("channel is required");
      const text = String(args.text ?? "").trim();
      if (!text) throw new Error("text is required");
      const entry = await board.post(channel, text, {
        task: args.task ? String(args.task) : undefined,
        parent: args.parent ? String(args.parent) : undefined,
        status: args.status ? String(args.status) : undefined,
      });
      return `posted to ${channel}: ${entry.id}`;
    }
    case "board_assign": {
      const task = String(args.task ?? "").trim();
      if (!task) throw new Error("task is required");
      const result = await board.assign(task, { text: args.text ? String(args.text) : undefined, force: args.force === true });
      if (result.won) return `won ${task} as ${agent} (claim ${result.claimId})`;
      return `${task} not claimed: ${result.reason === "landed" ? "already landed" : `held by ${result.winner ?? "another agent"}`}`;
    }
    case "board_inbox": {
      const entries = await board.inbox(agent, { sinceMs: parseSince(args.since), limit: limitOf(args.limit, 30) });
      return formatEntries(entries);
    }
    case "board_list": {
      const filter: BoardFilter = {
        ...(channelOf(args.channel) ? { channel: channelOf(args.channel) } : {}),
        ...(args.agent ? { agent: String(args.agent) } : {}),
        ...(args.task ? { task: String(args.task) } : {}),
        ...(args.status ? { status: String(args.status) } : {}),
        ...(parseSince(args.since) !== undefined ? { sinceMs: parseSince(args.since) } : {}),
      };
      const entries = await board.list(filter, { limit: limitOf(args.limit, 20), order: args.asc === true ? "asc" : "desc" });
      return formatEntries(entries);
    }
    case "board_search": {
      const query = String(args.query ?? "").trim();
      if (!query) throw new Error("query is required");
      const entries = await board.search(query, { channel: channelOf(args.channel), limit: limitOf(args.limit, 10) });
      return formatEntries(entries);
    }
    case "board_release": {
      const task = String(args.task ?? "").trim();
      if (!task) throw new Error("task is required");
      const removed = await board.release(task, args.agent ? String(args.agent) : undefined);
      return `released ${removed} claim(s) on ${task}`;
    }
    case "board_status": {
      const status = await board.status();
      const lines = [`Qdrant: ${url}`, `Collection: ${collection}`, `Agent: ${agent}`, `Entries: ${status.total}`];
      for (const channel of BOARD_CHANNELS) lines.push(`  ${channel.padEnd(8)} ${status.channels[channel]}`);
      if (status.latest) lines.push(`Latest: ${formatEntry(status.latest)}`);
      return lines.join("\n");
    }
    default:
      throw new Error(`unknown tool ${name}`);
  }
}

function send(message: unknown): void {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function result(id: unknown, value: unknown): void {
  send({ jsonrpc: "2.0", id, result: value });
}

function fail(id: unknown, code: number, message: string): void {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

if (import.meta.main) {
  let buffer = "";
  for await (const piece of Bun.stdin.stream()) {
    buffer += new TextDecoder().decode(piece);
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message: { id?: unknown; method?: string; params?: Record<string, unknown> };
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const { id, method, params } = message;
      try {
        if (method === "initialize") {
          result(id, {
            protocolVersion: String(params?.protocolVersion ?? "2025-06-18"),
            capabilities: { tools: {} },
            serverInfo: { name: "factory-board", version: "1.0.0" },
          });
        } else if (method === "tools/list") {
          result(id, { tools: TOOLS });
        } else if (method === "tools/call") {
          const callParams = (params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
          try {
            const text = await call(String(callParams.name ?? ""), callParams.arguments ?? {});
            result(id, { content: [{ type: "text", text }] });
          } catch (error) {
            result(id, { content: [{ type: "text", text: `Error: ${error instanceof Error ? error.message : String(error)}` }], isError: true });
          }
        } else if (method === "ping") {
          result(id, {});
        } else if (id != null && method && !method.startsWith("notifications/")) {
          fail(id, -32601, `Unknown method ${method}`);
        }
      } catch (error) {
        if (id != null) fail(id, -32603, error instanceof Error ? error.message : String(error));
      }
    }
  }
}
