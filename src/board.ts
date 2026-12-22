import { createHash, randomUUID } from "node:crypto";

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

export const BOARD_CHANNELS = ["announce", "assign", "notes", "subtasks", "landed"] as const;
export type BoardChannel = (typeof BOARD_CHANNELS)[number];

export interface BoardEntry {
  id: string;
  channel: BoardChannel;
  agent: string;
  text: string;
  /** Task the entry belongs to (an issue, a PR, a subtask id, ...). */
  task?: string;
  /** Parent task of a subtask entry. */
  parent?: string;
  status?: string;
  /** Election token of an assignment claim. */
  claim?: string;
  ts: string;
  tsMs: number;
}

export interface BoardFilter {
  channel?: BoardChannel;
  agent?: string;
  task?: string;
  parent?: string;
  status?: string;
  /** Text search: Qdrant matches all tokens through the full-text index. */
  text?: string;
  /** Only entries at or after this epoch-ms timestamp. */
  sinceMs?: number;
}

export interface BoardPoint {
  id: string;
  payload: Record<string, unknown>;
}

/** The minimal storage the board needs. `QdrantStore` is the real one. */
export interface BoardStore {
  ensure(): Promise<void>;
  upsert(points: BoardPoint[]): Promise<void>;
  scroll(filter: BoardFilter, opts?: { limit?: number; order?: "asc" | "desc" }): Promise<BoardPoint[]>;
  delete(ids: string[]): Promise<void>;
  count(filter?: BoardFilter): Promise<number>;
  describe?(): { url?: string; collection?: string };
}

// ---------------------------------------------------------------------------
// ids
// ---------------------------------------------------------------------------

/** A stable UUID for a key, so repeated writes update the same point. */
export function stableId(key: string): string {
  const h = createHash("sha256").update(key).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

// ---------------------------------------------------------------------------
// Qdrant
// ---------------------------------------------------------------------------

export class QdrantError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "QdrantError";
  }
}

/** The payload index the board relies on (created on first use). */
const BOARD_INDEXES: Record<string, unknown> = {
  text: { type: "text", tokenizer: "word", min_token_len: 2, lowercase: true },
  channel: "keyword",
  agent: "keyword",
  task: "keyword",
  parent: "keyword",
  status: "keyword",
  ts_ms: "integer",
};

/** Maps a board filter onto Qdrant's filter language. */
export function qdrantFilter(filter: BoardFilter = {}): Record<string, unknown> | undefined {
  const must: unknown[] = [];
  for (const key of ["channel", "agent", "task", "parent", "status"] as const) {
    const value = filter[key];
    if (value !== undefined) must.push({ key, match: { value } });
  }
  if (filter.text) must.push({ key: "text", match: { text: filter.text } });
  if (filter.sinceMs !== undefined) must.push({ key: "ts_ms", range: { gte: filter.sinceMs } });
  return must.length > 0 ? { must } : undefined;
}

/** The board as Qdrant points, reached over its REST API. */
export class QdrantStore implements BoardStore {
  private ready: Promise<void> | null = null;
  private readonly url: string;
  private readonly collection: string;
  private readonly apiKey?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    url: string;
    collection: string;
    apiKey?: string;
    fetch?: typeof fetch;
  }) {
    this.url = options.url.replace(/\/+$/, "");
    this.collection = options.collection;
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetch ?? fetch;
  }

  private async request(method: string, path: string, body?: unknown): Promise<any> {
    const response = await this.fetchImpl(`${this.url}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(this.apiKey ? { "api-key": this.apiKey } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new QdrantError(
        `Qdrant ${method} ${path} -> ${response.status}: ${text.slice(0, 300)}`,
        response.status,
      );
    }
    return text ? JSON.parse(text) : {};
  }

  async ensure(): Promise<void> {
    if (!this.ready) this.ready = this.createCollection();
    return this.ready;
  }

  private async createCollection(): Promise<void> {
    let info: any = null;
    try {
      info = await this.request("GET", `/collections/${this.collection}`);
    } catch (error) {
      if (!(error instanceof QdrantError) || error.status !== 404) throw error;
    }
    if (!info) {
      await this.request("PUT", `/collections/${this.collection}`, { vectors: {} });
      info = { result: { payload_schema: {} } };
    }
    const schema = info.result?.payload_schema ?? {};
    for (const [field, fieldSchema] of Object.entries(BOARD_INDEXES)) {
      if (schema[field]) continue;
      // A concurrent agent may create it between the check and the call; the
      // index creation is idempotent, so an error here is not fatal.
      await this.request("PUT", `/collections/${this.collection}/index?wait=true`, {
        field_name: field,
        field_schema: fieldSchema,
      }).catch(() => {});
    }
  }

  async upsert(points: BoardPoint[]): Promise<void> {
    await this.ensure();
    if (points.length === 0) return;
    await this.request("PUT", `/collections/${this.collection}/points?wait=true`, {
      points: points.map((point) => ({ id: point.id, vector: {}, payload: point.payload })),
    });
  }

  async scroll(
    filter: BoardFilter,
    opts: { limit?: number; order?: "asc" | "desc" } = {},
  ): Promise<BoardPoint[]> {
    await this.ensure();
    const body: Record<string, unknown> = {
      limit: opts.limit ?? 100,
      with_payload: true,
    };
    const qdrant = qdrantFilter(filter);
    if (qdrant) body.filter = qdrant;
    if (opts.order) body.order_by = { key: "ts_ms", direction: opts.order };
    const response = await this.request("POST", `/collections/${this.collection}/points/scroll`, body);
    return (response.result?.points ?? []).map((point: any) => ({
      id: String(point.id),
      payload: point.payload ?? {},
    }));
  }

  async delete(ids: string[]): Promise<void> {
    await this.ensure();
    if (ids.length === 0) return;
    await this.request("POST", `/collections/${this.collection}/points/delete?wait=true`, {
      points: ids,
    });
  }

  async count(filter: BoardFilter = {}): Promise<number> {
    await this.ensure();
    const qdrant = qdrantFilter(filter);
    const response = await this.request("POST", `/collections/${this.collection}/points/count`, {
      exact: true,
      ...(qdrant ? { filter: qdrant } : {}),
    });
    return Number(response.result?.count ?? 0);
  }

  describe(): { url: string; collection: string } {
    return { url: this.url, collection: this.collection };
  }
}

// ---------------------------------------------------------------------------
// board operations
// ---------------------------------------------------------------------------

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
