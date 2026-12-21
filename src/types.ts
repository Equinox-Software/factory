/** Shared types of the software factory. */

export interface RepoRef {
  owner: string;
  name: string;
}

export interface Issue {
  number: number;
  repo: RepoRef;
  title: string;
  body: string;
  labels: string[];
  url: string;
  /** Milestone the issue belongs to, when any. */
  milestone?: { id: number; title: string } | null;
}

export interface RepoInfo {
  defaultBranch: string;
  mirror: boolean;
  htmlUrl: string;
}

export interface PullRequest {
  number: number;
  url: string;
}

/** One council member's verdict on a PR. */
export interface Review {
  model: string;
  score: number;
  verdict: string;
  requiredChanges: string[];
}

export interface CouncilOutcome {
  score: number;
  approved: boolean;
  reviews: Review[];
  feedback: string;
}

export interface ResourceSnapshot {
  availableMb: number;
  totalMb: number;
  cgroupLimitMb: number | null;
  diskFreeMb: number | null;
}

export interface CapacityDecision {
  ok: boolean;
  reason?: string;
}

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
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
