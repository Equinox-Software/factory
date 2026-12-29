import { createHash, randomUUID } from "node:crypto";
import { BOARD_CHANNELS, type BoardChannel, type BoardEntry, type BoardFilter, type BoardPoint, type BoardStore } from "./store.ts";

/**
 * A shared coordination board for agent swarms, backed by Qdrant.
 *
 * The channels mirror the SQL tables a multi-agent team tends to invent when
 * it only has a shared database:
 *
 * - `announce` - one-to-many broadcasts ("I picked issue 42", "council starts")
 * - `assign`   - task claims; a lock-free election makes sure one agent wins
 * - `notes`    - findings other agents should not have to rediscover
 * - `subtasks` - a big task split into smaller, independently claimable pieces
 * - `landed`   - finished work, so nobody starts it again
 *
 * Qdrant stores the entries as payload-only points (no embedding model). Text
 * is searchable through a full-text payload index, and every query is a plain
 * payload filter, so any process on the machine can read and write the board.
 */

/** A stable UUID for a key, so repeated writes update the same point. */
export function stableId(key: string): string {
  const h = createHash("sha256").update(key).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export interface AssignResult {
  won: boolean;
  task: string;
  agent: string;
  claimId: string;
  winner?: string;
  reason: "won" | "taken" | "landed";
}

export interface BoardOptions {
  store: BoardStore;
  agent: string;
  now?: () => number;
  /** A claim older than this is ignored, so a crashed agent cannot hold a task forever. */
  claimTtlMs?: number;
  idFactory?: () => string;
  claimToken?: () => string;
}

interface EntryExtra {
  agent?: string;
  task?: string;
  parent?: string;
  status?: string;
  claim?: string;
}

function toEntry(point: BoardPoint): BoardEntry {
  const payload = point.payload;
  const optional = (key: string): string | undefined =>
    payload[key] === undefined || payload[key] === null ? undefined : String(payload[key]);
  return {
    id: point.id,
    channel: payload.channel as BoardChannel,
    agent: String(payload.agent ?? ""),
    text: String(payload.text ?? ""),
    task: optional("task"),
    parent: optional("parent"),
    status: optional("status"),
    claim: optional("claim"),
    ts: String(payload.ts ?? ""),
    tsMs: Number(payload.ts_ms ?? 0),
  };
}

export class Board {
  readonly agent: string;
  private readonly store: BoardStore;
  private readonly now: () => number;
  private readonly claimTtlMs: number;
  private readonly idFactory: () => string;
  private readonly claimToken: () => string;

  constructor(options: BoardOptions) {
    this.store = options.store;
    this.agent = options.agent;
    this.now = options.now ?? Date.now;
    this.claimTtlMs = options.claimTtlMs ?? 2 * 60 * 60 * 1000;
    this.idFactory = options.idFactory ?? randomUUID;
    this.claimToken = options.claimToken ?? randomUUID;
  }

  describe(): { agent: string; url?: string; collection?: string } {
    return { agent: this.agent, ...(this.store.describe?.() ?? {}) };
  }

  ensure(): Promise<void> {
    return this.store.ensure();
  }

  private payload(channel: BoardChannel, agent: string, text: string, extra: EntryExtra = {}): Record<string, unknown> {
    const tsMs = this.now();
    return {
      channel,
      agent,
      text,
      ts: new Date(tsMs).toISOString(),
      ts_ms: tsMs,
      ...(extra.task ? { task: extra.task } : {}),
      ...(extra.parent ? { parent: extra.parent } : {}),
      ...(extra.status ? { status: extra.status } : {}),
      ...(extra.claim ? { claim: extra.claim } : {}),
    };
  }

  private entry(channel: BoardChannel, text: string, extra: EntryExtra = {}): BoardPoint {
    return {
      id: this.idFactory(),
      payload: this.payload(channel, extra.agent ?? this.agent, text, extra),
    };
  }

  /** Writes one entry to any channel. */
  async post(channel: BoardChannel, text: string, extra: EntryExtra = {}): Promise<BoardEntry> {
    const status =
      extra.status ?? (channel === "subtasks" ? "open" : channel === "landed" ? "done" : undefined);
    const point = this.entry(channel, text, { ...extra, ...(status ? { status } : {}) });
    await this.store.upsert([point]);
    return toEntry(point);
  }

  announce(text: string): Promise<BoardEntry> {
    return this.post("announce", text);
  }

  note(text: string, extra: Omit<EntryExtra, "claim"> = {}): Promise<BoardEntry> {
    return this.post("notes", text, extra);
  }

  subtask(parent: string, text: string, extra: Omit<EntryExtra, "parent"> = {}): Promise<BoardEntry> {
    return this.post("subtasks", text, { ...extra, parent, status: extra.status ?? "open" });
  }

  /** Marks a task done and retires its claims (they stay as history). */
  async landed(task: string, summary: string): Promise<BoardEntry> {
    const entry = await this.post("landed", summary, { task, status: "done" });
    const claims = await this.store.scroll({ channel: "assign", task }, { limit: 100 });
    if (claims.length > 0) {
      await this.store.upsert(
        claims.map((claim) => ({
          id: claim.id,
          payload: { ...claim.payload, status: "landed" },
        })),
      );
    }
    return entry;
  }

  /**
   * Claims a task. Every claimant writes a token and then reads all live
   * claims; the smallest token wins, so exactly one agent wins no matter how
   * the writes interleave. A loser removes its own claim again.
   */
  async assign(
    task: string,
    options: { agent?: string; text?: string; force?: boolean } = {},
  ): Promise<AssignResult> {
    const agent = options.agent ?? this.agent;
    const landed = await this.store.scroll({ channel: "landed", task }, { limit: 1 });
    if (landed.length > 0 && !options.force) {
      return {
        won: false,
        task,
        agent,
        claimId: "",
        winner: String(landed[0].payload.agent ?? ""),
        reason: "landed",
      };
    }

    const token = this.claimToken();
    const id = stableId(`assign:${task}:${agent}`);
    await this.store.upsert([
      {
        id,
        payload: this.payload("assign", agent, options.text ?? `claiming ${task}`, {
          task,
          status: "claimed",
          claim: token,
        }),
      },
    ]);

    const claims = await this.store.scroll(
      { channel: "assign", task, status: "claimed" },
      { limit: 100 },
    );
    const cutoff = this.now() - this.claimTtlMs;
    const live = claims
      .filter((claim) => Number(claim.payload.ts_ms ?? 0) >= cutoff)
      .sort((a, b) => String(a.payload.claim).localeCompare(String(b.payload.claim)));
    const winner = live[0];

    if (winner && winner.payload.agent === agent) {
      return { won: true, task, agent, claimId: token, winner: agent, reason: "won" };
    }
    await this.store.delete([id]);
    return {
      won: false,
      task,
      agent,
      claimId: token,
      winner: winner ? String(winner.payload.agent) : undefined,
      reason: "taken",
    };
  }

  /** Gives a task up (all claims, or only one agent's). Returns the number of removed claims. */
  async release(task: string, agent?: string): Promise<number> {
    const filter: BoardFilter = { channel: "assign", task };
    if (agent) filter.agent = agent;
    const claims = await this.store.scroll(filter, { limit: 100 });
    if (claims.length > 0) await this.store.delete(claims.map((claim) => claim.id));
    return claims.length;
  }

  /** Recent board traffic relevant to one agent: broadcasts, its claims, open subtasks, notes and landings. */
  async inbox(
    agent: string = this.agent,
    options: { sinceMs?: number; limit?: number } = {},
  ): Promise<BoardEntry[]> {
    const limit = options.limit ?? 50;
    const sinceMs = options.sinceMs;
    const pages = await Promise.all([
      this.store.scroll({ channel: "announce", sinceMs }, { limit, order: "desc" }),
      this.store.scroll({ channel: "notes", sinceMs }, { limit, order: "desc" }),
      this.store.scroll({ channel: "subtasks", status: "open", sinceMs }, { limit, order: "desc" }),
      this.store.scroll({ channel: "landed", sinceMs }, { limit, order: "desc" }),
      this.store.scroll({ channel: "assign", agent, status: "claimed", sinceMs }, { limit, order: "desc" }),
    ]);
    const seen = new Set<string>();
    const entries: BoardEntry[] = [];
    for (const point of pages.flat()) {
      if (seen.has(point.id)) continue;
      seen.add(point.id);
      entries.push(toEntry(point));
    }
    entries.sort((a, b) => a.tsMs - b.tsMs || a.id.localeCompare(b.id));
    return entries.slice(-limit);
  }

  /** Entries matching a filter, newest first by default. */
  async list(
    filter: BoardFilter = {},
    options: { limit?: number; order?: "asc" | "desc" } = {},
  ): Promise<BoardEntry[]> {
    const points = await this.store.scroll(filter, {
      limit: options.limit ?? 50,
      order: options.order ?? "desc",
    });
    return points.map(toEntry);
  }

  /** Full-text search over every entry (or one channel). */
  async search(
    text: string,
    options: { channel?: BoardChannel; limit?: number } = {},
  ): Promise<BoardEntry[]> {
    const points = await this.store.scroll(
      { text, ...(options.channel ? { channel: options.channel } : {}) },
      { limit: options.limit ?? 20, order: "desc" },
    );
    return points.map(toEntry);
  }

  async status(): Promise<{
    total: number;
    channels: Record<BoardChannel, number>;
    latest?: BoardEntry;
  }> {
    const counts = await Promise.all(
      BOARD_CHANNELS.map((channel) => this.store.count({ channel })),
    );
    const channels = Object.fromEntries(
      BOARD_CHANNELS.map((channel, index) => [channel, counts[index]]),
    ) as Record<BoardChannel, number>;
    const latest = await this.store.scroll({}, { limit: 1, order: "desc" });
    return {
      total: counts.reduce((sum, count) => sum + count, 0),
      channels,
      latest: latest.length > 0 ? toEntry(latest[0]) : undefined,
    };
  }
}
