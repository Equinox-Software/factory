#!/usr/bin/env bun
/**
 * Swarm board CLI - a shared coordination board for agents, backed by Qdrant.
 *
 *   board post <announce|notes|subtasks|landed> "<text>" [--task T] [--parent P]
 *   board assign <task> [--text "..."] [--force]
 *   board inbox [--since <iso|ms>] [--limit N]
 *   board list [--channel C] [--agent A] [--task T] [--status S] [--since ...] [--limit N]
 *   board search "<text>" [--channel C] [--limit N]
 *   board release <task> [--agent A]
 *   board status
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

const positional: string[] = [];
const flags: Record<string, string | boolean> = {};
const args = process.argv.slice(3);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg.startsWith("--")) {
    const key = arg.slice(2);
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = true;
    }
  } else {
    positional.push(arg);
  }
}

const command = process.argv[2];
const url =
  stringFlag("url") ?? process.env.BOARD_QDRANT_URL ?? process.env.QDRANT_URL ?? "http://100.116.152.38:6333";
const collection = stringFlag("collection") ?? process.env.BOARD_COLLECTION ?? "factory-swarm";
const agent = stringFlag("agent") ?? process.env.BOARD_AGENT ?? process.env.USER ?? "agent";
const json = flags.json === true;

const board = new Board({
  store: new QdrantStore({ url, collection }),
  agent,
  claimTtlMs: Number(process.env.BOARD_CLAIM_TTL_MINUTES ?? 120) * 60_000,
});

function stringFlag(name: string): string | undefined {
  const value = flags[name];
  return typeof value === "string" ? value : undefined;
}

function parseSince(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (/^\d+$/.test(value)) {
    const n = Number(value);
    return value.length <= 10 ? n * 1000 : n;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) throw new Error(`cannot parse --since "${value}" (ISO date or epoch ms)`);
  return parsed;
}

function channelFlag(required: boolean): BoardChannel | undefined {
  const value = positional[0] as BoardChannel | undefined;
  if (value === undefined) {
    if (required) throw new Error(`channel required: one of ${BOARD_CHANNELS.join(", ")}`);
    return undefined;
  }
  if (!BOARD_CHANNELS.includes(value)) {
    throw new Error(`unknown channel "${value}" - use one of ${BOARD_CHANNELS.join(", ")}`);
  }
  return value;
}

function formatEntry(entry: BoardEntry): string {
  const meta = [entry.ts, entry.channel.padEnd(8), entry.agent.padEnd(12)];
  if (entry.task) meta.push(`task=${entry.task}`);
  if (entry.status) meta.push(`status=${entry.status}`);
  return `${meta.join(" ")}  ${entry.text.replace(/\n/g, "\n  ")}`;
}

function printEntries(entries: BoardEntry[]): void {
  if (json) {
    console.log(JSON.stringify(entries, null, 2));
    return;
  }
  if (entries.length === 0) {
    console.log("(empty)");
    return;
  }
  for (const entry of entries) console.log(formatEntry(entry));
}

function limitFlag(): number | undefined {
  const value = stringFlag("limit");
  return value === undefined ? undefined : Number(value);
}

async function main(): Promise<void> {
  switch (command) {
    case "post": {
      const channel = channelFlag(true)!;
      const text = positional.slice(1).join(" ");
      if (!text) throw new Error("post needs a text");
      const entry = await board.post(channel, text, {
        task: stringFlag("task"),
        parent: stringFlag("parent"),
        status: stringFlag("status"),
      });
      if (json) console.log(JSON.stringify(entry, null, 2));
      else console.log(`posted to ${channel}: ${entry.id}`);
      return;
    }

    case "assign": {
      const task = positional[0];
      if (!task) throw new Error("assign needs a task id");
      const result = await board.assign(task, {
        text: stringFlag("text"),
        force: flags.force === true,
      });
      if (json) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.won) {
        console.log(`won ${task} as ${agent} (claim ${result.claimId})`);
      } else {
        console.log(
          `${task} not claimed: ${result.reason === "landed" ? "already landed" : `held by ${result.winner ?? "another agent"}`}`,
        );
      }
      return;
    }

    case "inbox": {
      const entries = await board.inbox(agent, {
        sinceMs: parseSince(stringFlag("since")),
        limit: limitFlag(),
      });
      printEntries(entries);
      return;
    }

    case "list": {
      const channel = stringFlag("channel") as BoardChannel | undefined;
      if (channel !== undefined && !BOARD_CHANNELS.includes(channel)) {
        throw new Error(`unknown channel "${channel}" - use one of ${BOARD_CHANNELS.join(", ")}`);
      }
      const sinceMs = parseSince(stringFlag("since"));
      const filter: BoardFilter = {
        ...(channel ? { channel } : {}),
        ...(stringFlag("agent") ? { agent: stringFlag("agent") } : {}),
        ...(stringFlag("task") ? { task: stringFlag("task") } : {}),
        ...(stringFlag("parent") ? { parent: stringFlag("parent") } : {}),
        ...(stringFlag("status") ? { status: stringFlag("status") } : {}),
        ...(sinceMs !== undefined ? { sinceMs } : {}),
      };
      const entries = await board.list(filter, {
        limit: limitFlag(),
        order: flags.asc === true ? "asc" : "desc",
      });
      printEntries(entries);
      return;
    }

    case "search": {
      const text = positional.join(" ");
      if (!text) throw new Error("search needs a text");
      const channel = stringFlag("channel") as BoardChannel | undefined;
      if (channel !== undefined && !BOARD_CHANNELS.includes(channel)) {
        throw new Error(`unknown channel "${channel}" - use one of ${BOARD_CHANNELS.join(", ")}`);
      }
      const entries = await board.search(text, { channel, limit: limitFlag() });
      printEntries(entries);
      return;
    }

    case "release": {
      const task = positional[0];
      if (!task) throw new Error("release needs a task id");
      const removed = await board.release(task, stringFlag("agent"));
      console.log(`released ${removed} claim(s) on ${task}`);
      return;
    }

    case "status": {
      const status = await board.status();
      if (json) {
        console.log(JSON.stringify({ url, collection, agent, ...status }, null, 2));
        return;
      }
      console.log(`Qdrant:     ${url}`);
      console.log(`Collection: ${collection}`);
      console.log(`Agent:      ${agent}`);
      console.log(`Entries:    ${status.total}`);
      for (const channel of BOARD_CHANNELS) console.log(`  ${channel.padEnd(8)} ${status.channels[channel]}`);
      if (status.latest) console.log(`Latest:     ${formatEntry(status.latest)}`);
      return;
    }

    default:
      console.log(
        [
          "usage: board <post|assign|inbox|list|search|release|status> [...]",
          "",
          '  post <announce|notes|subtasks|landed> "<text>" [--task T] [--parent P]',
          '  assign <task> [--text "..."] [--force]',
          "  inbox [--since <iso|ms>] [--limit N]",
          "  list [--channel C] [--agent A] [--task T] [--status S] [--since ...] [--limit N] [--asc]",
          '  search "<text>" [--channel C] [--limit N]',
          "  release <task> [--agent A]",
          "  status",
          "",
          "Flags: --url URL --collection NAME --agent NAME --json",
        ].join("\n"),
      );
      process.exitCode = 2;
  }
}

main().catch((error) => {
  console.error(`board: ${(error as Error).message}`);
  process.exit(2);
});
