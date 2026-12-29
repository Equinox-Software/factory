// The swarm board as MCP tools.

import type { Board } from "../board/board.ts";
import type { BoardSettings } from "../board/connect.ts";
import { formatAssignment, formatChannelCounts, formatEntries, formatEntry, parseChannel, parseSince } from "../board/format.ts";
import { BOARD_CHANNELS, type BoardFilter } from "../board/store.ts";
import type { McpTool } from "./stdio.ts";

const MAX_ENTRIES = 100;

const CHANNEL_SCHEMA = {
  type: "string",
  enum: [...BOARD_CHANNELS],
  description: "announce (broadcasts), assign (task claims), notes (findings), subtasks (split work), landed (finished).",
};

/** Empty and missing arguments both count as not given. */
function textOf(value: unknown): string | undefined {
  return value === undefined || value === null || value === "" ? undefined : String(value);
}

function limitOf(value: unknown, fallback: number): number {
  const limit = Number(value);
  return Number.isFinite(limit) && limit > 0 ? Math.min(MAX_ENTRIES, Math.floor(limit)) : fallback;
}

export function boardTools(board: Board, settings: BoardSettings): McpTool[] {
  return [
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
      async run(args) {
        const channel = parseChannel(textOf(args.channel));
        if (!channel) throw new Error("channel is required");
        const text = String(args.text ?? "").trim();
        if (!text) throw new Error("text is required");
        const entry = await board.post(channel, text, {
          task: textOf(args.task),
          parent: textOf(args.parent),
          status: textOf(args.status),
        });
        return `posted to ${channel}: ${entry.id}`;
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
      async run(args) {
        const task = String(args.task ?? "").trim();
        if (!task) throw new Error("task is required");
        const result = await board.assign(task, { text: textOf(args.text), force: args.force === true });
        return formatAssignment(result);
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
      async run(args) {
        const entries = await board.inbox(settings.agent, { sinceMs: parseSince(textOf(args.since)), limit: limitOf(args.limit, 30) });
        return formatEntries(entries);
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
      async run(args) {
        const filter: BoardFilter = {
          channel: parseChannel(textOf(args.channel)),
          agent: textOf(args.agent),
          task: textOf(args.task),
          status: textOf(args.status),
          sinceMs: parseSince(textOf(args.since)),
        };
        const entries = await board.list(filter, { limit: limitOf(args.limit, 20), order: args.asc === true ? "asc" : "desc" });
        return formatEntries(entries);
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
      async run(args) {
        const query = String(args.query ?? "").trim();
        if (!query) throw new Error("query is required");
        const entries = await board.search(query, { channel: parseChannel(textOf(args.channel)), limit: limitOf(args.limit, 10) });
        return formatEntries(entries);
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
      async run(args) {
        const task = String(args.task ?? "").trim();
        if (!task) throw new Error("task is required");
        const removed = await board.release(task, textOf(args.agent));
        return `released ${removed} claim(s) on ${task}`;
      },
    },
    {
      name: "board_status",
      description: "Show the board's Qdrant URL, collection, agent name, entry count per channel and the latest entry.",
      inputSchema: { type: "object", properties: {} },
      async run() {
        const status = await board.status();
        const lines = [`Qdrant: ${settings.url}`, `Collection: ${settings.collection}`, `Agent: ${settings.agent}`, `Entries: ${status.total}`];
        lines.push(...formatChannelCounts(status.channels));
        if (status.latest) lines.push(`Latest: ${formatEntry(status.latest)}`);
        return lines.join("\n");
      },
    },
  ];
}
