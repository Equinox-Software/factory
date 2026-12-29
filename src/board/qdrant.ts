import type { BoardFilter, BoardPoint, BoardStore } from "./store.ts";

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
