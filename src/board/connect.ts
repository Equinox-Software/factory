// Opens the board that agents and people reach through the environment.

import type { FactoryConfig } from "../config/types.ts";
import { Board } from "./board.ts";
import { QdrantStore } from "./qdrant.ts";

const DEFAULT_URL = "http://localhost:6333";
const DEFAULT_COLLECTION = "factory-swarm";
const DEFAULT_CLAIM_TTL_MINUTES = 120;

export interface BoardSettings {
  url: string;
  collection: string;
  agent: string;
  claimTtlMinutes: number;
}

/** What is not in `given` comes from the BOARD_* variables. */
export function boardSettings(given: Partial<BoardSettings> = {}, env: Record<string, string | undefined> = process.env): BoardSettings {
  return {
    url: given.url ?? env.BOARD_QDRANT_URL ?? env.QDRANT_URL ?? DEFAULT_URL,
    collection: given.collection ?? env.BOARD_COLLECTION ?? DEFAULT_COLLECTION,
    agent: given.agent ?? env.BOARD_AGENT ?? env.USER ?? "agent",
    claimTtlMinutes: given.claimTtlMinutes ?? Number(env.BOARD_CLAIM_TTL_MINUTES ?? DEFAULT_CLAIM_TTL_MINUTES),
  };
}

export function openBoard({ url, collection, agent, claimTtlMinutes }: BoardSettings | NonNullable<FactoryConfig["board"]>): Board {
  return new Board({ store: new QdrantStore({ url, collection }), agent, claimTtlMs: claimTtlMinutes * 60_000 });
}
