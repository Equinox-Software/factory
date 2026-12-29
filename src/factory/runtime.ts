import type { Agent, Llm } from "../agents/cli.ts";
import type { Board } from "../board/board.ts";
import type { FactoryConfig } from "../config/types.ts";
import type { ForgejoApi, Issue, PullRequest, RepoRef } from "../forgejo/api.ts";
import type { GateResult } from "../git/changelog.ts";
import type { SyncResult } from "../git/sync.ts";
import type { HomelabContext } from "../host/homelab.ts";
import type { ResourceSnapshot } from "../host/resources.ts";
import type { CommandResult } from "../shared/process.ts";
import type { Skill } from "../skills/skills.ts";

/** Everything the loop touches, injectable so tests run without network or LLMs. */
export interface FactoryRuntime {
  config: FactoryConfig;
  forgejo: ForgejoApi;
  agent: Agent;
  council: Llm[];
  resources: () => Promise<ResourceSnapshot>;
  runTests: (repoName: string, cwd: string) => Promise<CommandResult>;
  prepareCheckout: (repo: RepoRef, branch: string, base: string) => Promise<string>;
  /** Changelog policy of the checkout (absent: no changelog handling). */
  changelog?: {
    exists: (cwd: string) => Promise<boolean>;
    check: (cwd: string, baseRef: string) => Promise<GateResult>;
  };
  /** Merges Forgejo's commits into GitHub once a milestone is done (absent: never). */
  syncUpstream?: (repo: RepoRef, cwd: string, baseBranch: string) => Promise<SyncResult>;
  skills: Skill[];
  homelab: HomelabContext | null;
  /** Shared coordination board (absent: the factory runs without one). */
  board?: Board;
  log: (line: string) => void;
  random: () => number;
}

export interface RunOptions {
  dryRun?: boolean;
  /** Only this repo / issue, instead of a random one from the queue. */
  repo?: string;
  issueNumber?: number;
}

export type FactoryRunStatus = "idle" | "merged" | "escalated" | "skipped" | "dry-run";

export interface FactoryRunResult {
  status: FactoryRunStatus;
  issue?: Issue;
  pull?: PullRequest;
  score?: number;
  iterations?: number;
  reason?: string;
}
