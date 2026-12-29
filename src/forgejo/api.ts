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

/** What the factory needs from Forgejo; tests use an in-memory fake. */
export interface ForgejoApi {
  getRepo(repo: RepoRef): Promise<RepoInfo>;
  listOpenIssues(repo: RepoRef, label?: string): Promise<Issue[]>;
  createIssue(repo: RepoRef, title: string, body: string): Promise<Issue>;
  addLabels(repo: RepoRef, issueNumber: number, labels: string[]): Promise<void>;
  comment(repo: RepoRef, issueNumber: number, body: string): Promise<void>;
  closeIssue(repo: RepoRef, issueNumber: number): Promise<void>;
  /** Every issue (open and closed) of a milestone - the factory syncs GitHub once none is open. */
  listMilestoneIssues(repo: RepoRef, milestoneId: number): Promise<Array<{ number: number; state: "open" | "closed" }>>;
  createBranch(repo: RepoRef, branch: string, from: string): Promise<void>;
  createPull(repo: RepoRef, input: { title: string; head: string; base: string; body: string }): Promise<PullRequest>;
  pullDiff(repo: RepoRef, index: number): Promise<string>;
  mergePull(repo: RepoRef, index: number, method: "merge" | "squash"): Promise<void>;
}
