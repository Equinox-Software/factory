// What the board stores, and what it needs from its storage.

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
