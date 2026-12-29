// Reads and writes board values as text, for the CLI and the MCP tools.

import type { AssignResult } from "./board.ts";
import { BOARD_CHANNELS, type BoardChannel, type BoardEntry } from "./store.ts";

export function formatEntry(entry: BoardEntry): string {
  const meta = [entry.ts, entry.channel.padEnd(8), entry.agent.padEnd(12)];
  if (entry.task) meta.push(`task=${entry.task}`);
  if (entry.status) meta.push(`status=${entry.status}`);
  return `${meta.join(" ")}  ${entry.text.replace(/\n/g, "\n  ")}`;
}

export function formatEntries(entries: BoardEntry[]): string {
  return entries.length === 0 ? "(empty)" : entries.map(formatEntry).join("\n");
}

export function formatAssignment(result: AssignResult): string {
  if (result.won) return `won ${result.task} as ${result.agent} (claim ${result.claimId})`;
  return `${result.task} not claimed: ${result.reason === "landed" ? "already landed" : `held by ${result.winner ?? "another agent"}`}`;
}

export function formatChannelCounts(channels: Record<BoardChannel, number>): string[] {
  return BOARD_CHANNELS.map((channel) => `  ${channel.padEnd(8)} ${channels[channel]}`);
}

/** An ISO date, or an epoch in seconds or milliseconds. */
export function parseSince(value: string | undefined): number | undefined {
  if (value === undefined || value === "") return undefined;
  if (/^\d+$/.test(value)) {
    const epoch = Number(value);
    return value.length <= 10 ? epoch * 1000 : epoch;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) throw new Error(`cannot parse since "${value}" (ISO date or epoch ms)`);
  return parsed;
}

export function parseChannel(value: string | undefined): BoardChannel | undefined {
  if (value === undefined) return undefined;
  if (!(BOARD_CHANNELS as readonly string[]).includes(value)) {
    throw new Error(`unknown channel "${value}" - use one of ${BOARD_CHANNELS.join(", ")}`);
  }
  return value as BoardChannel;
}
