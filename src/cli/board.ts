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
 *   BOARD_QDRANT_URL   default $QDRANT_URL or http://localhost:6333
 *   BOARD_COLLECTION   default factory-swarm
 *   BOARD_AGENT        default $USER
 *   BOARD_CLAIM_TTL_MINUTES  default 120
 */
import { openBoard, boardSettings } from "../board/connect.ts";
import { formatAssignment, formatChannelCounts, formatEntries, formatEntry, parseChannel, parseSince } from "../board/format.ts";
import { BOARD_CHANNELS, type BoardChannel, type BoardEntry, type BoardFilter } from "../board/store.ts";

const USAGE = [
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
].join("\n");

/** Every flag is accepted; one without a value is true. */
function parseArgs(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const next = args[i + 1];
    const hasValue = next !== undefined && !next.startsWith("--");
    flags[arg.slice(2)] = hasValue ? next : true;
    if (hasValue) i++;
  }
  return { positional, flags };
}

function requiredChannel(value: string | undefined): BoardChannel {
  const channel = parseChannel(value);
  if (!channel) throw new Error(`channel required: one of ${BOARD_CHANNELS.join(", ")}`);
  return channel;
}

/** Runs one command and returns the exit code. */
export async function boardCli([command, ...args]: string[]): Promise<number> {
  const { positional, flags } = parseArgs(args);
  const stringFlag = (name: string): string | undefined => {
    const value = flags[name];
    return typeof value === "string" ? value : undefined;
  };
  const limitFlag = (): number | undefined => {
    const value = stringFlag("limit");
    return value === undefined ? undefined : Number(value);
  };
  const json = flags.json === true;
  const printEntries = (entries: BoardEntry[]): void => console.log(json ? JSON.stringify(entries, null, 2) : formatEntries(entries));

  const settings = boardSettings({ url: stringFlag("url"), collection: stringFlag("collection"), agent: stringFlag("agent") });
  const { url, collection, agent } = settings;
  const board = openBoard(settings);

  switch (command) {
    case "post": {
      const channel = requiredChannel(positional[0]);
      const text = positional.slice(1).join(" ");
      if (!text) throw new Error("post needs a text");
      const entry = await board.post(channel, text, {
        task: stringFlag("task"),
        parent: stringFlag("parent"),
        status: stringFlag("status"),
      });
      if (json) console.log(JSON.stringify(entry, null, 2));
      else console.log(`posted to ${channel}: ${entry.id}`);
      return 0;
    }

    case "assign": {
      const task = positional[0];
      if (!task) throw new Error("assign needs a task id");
      const result = await board.assign(task, {
        text: stringFlag("text"),
        force: flags.force === true,
      });
      console.log(json ? JSON.stringify(result, null, 2) : formatAssignment(result));
      return 0;
    }

    case "inbox": {
      const entries = await board.inbox(agent, {
        sinceMs: parseSince(stringFlag("since")),
        limit: limitFlag(),
      });
      printEntries(entries);
      return 0;
    }

    case "list": {
      const channel = parseChannel(stringFlag("channel"));
      const filter: BoardFilter = {
        channel,
        agent: stringFlag("agent"),
        task: stringFlag("task"),
        parent: stringFlag("parent"),
        status: stringFlag("status"),
        sinceMs: parseSince(stringFlag("since")),
      };
      const entries = await board.list(filter, {
        limit: limitFlag(),
        order: flags.asc === true ? "asc" : "desc",
      });
      printEntries(entries);
      return 0;
    }

    case "search": {
      const text = positional.join(" ");
      if (!text) throw new Error("search needs a text");
      const channel = parseChannel(stringFlag("channel"));
      const entries = await board.search(text, { channel, limit: limitFlag() });
      printEntries(entries);
      return 0;
    }

    case "release": {
      const task = positional[0];
      if (!task) throw new Error("release needs a task id");
      const removed = await board.release(task, stringFlag("agent"));
      console.log(`released ${removed} claim(s) on ${task}`);
      return 0;
    }

    case "status": {
      const status = await board.status();
      if (json) {
        console.log(JSON.stringify({ url, collection, agent, ...status }, null, 2));
        return 0;
      }
      console.log(`Qdrant:     ${url}`);
      console.log(`Collection: ${collection}`);
      console.log(`Agent:      ${agent}`);
      console.log(`Entries:    ${status.total}`);
      console.log(formatChannelCounts(status.channels).join("\n"));
      if (status.latest) console.log(`Latest:     ${formatEntry(status.latest)}`);
      return 0;
    }

    default:
      console.log(USAGE);
      return 2;
  }
}
