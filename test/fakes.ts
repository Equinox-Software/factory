import type { Issue, PullRequest, RepoInfo, RepoRef } from "../src/types.ts";
import type { ForgejoApi } from "../src/forgejo.ts";
import type { CommandResult } from "../src/types.ts";
import type { CommandOptions, CommandRunner } from "../src/llm.ts";
import type { Llm } from "../src/llm.ts";
import type { BoardFilter, BoardPoint, BoardStore } from "../src/board.ts";

/** In-memory Forgejo that records every write. */
export class FakeForgejo implements ForgejoApi {
  repos = new Map<string, RepoInfo>();
  issues = new Map<string, Issue[]>();
  labels = new Map<number, string[]>();
  comments = new Map<number, string[]>();
  branches: Array<{ repo: string; branch: string; from: string }> = [];
  pulls: Array<PullRequest & { repo: string; head: string; base: string; title: string }> = [];
  diffs = new Map<number, string>();
  merged: Array<{ repo: string; index: number; method: string }> = [];
  closed: number[] = [];
  private issueState = new Map<number, "open" | "closed">();
  private nextIssue = 1;
  private nextPull = 100;

  addRepo(name: string, info: Partial<RepoInfo> = {}): void {
    this.repos.set(name, { defaultBranch: "main", mirror: false, htmlUrl: `https://forge.test/${name}`, ...info });
  }

  addIssue(
    repo: string,
    title: string,
    body = "",
    labels: string[] = [],
    milestone: { id: number; title: string } | null = null,
  ): Issue {
    const owner = "acme";
    const issue: Issue = {
      number: this.nextIssue++,
      repo: { owner, name: repo },
      title,
      body,
      labels,
      url: `https://forge.test/${owner}/${repo}/issues/${issueNumber(this.nextIssue - 1)}`,
      milestone,
    };
    this.issues.set(repo, [...(this.issues.get(repo) ?? []), issue]);
    this.issueState.set(issue.number, "open");
    return issue;
  }

  async getRepo(repo: RepoRef): Promise<RepoInfo> {
    const info = this.repos.get(repo.name);
    if (!info) throw new Error(`unknown repo ${repo.name}`);
    return info;
  }

  async listOpenIssues(repo: RepoRef, label?: string): Promise<Issue[]> {
    return (this.issues.get(repo.name) ?? []).filter(
      (issue) => !label || issue.labels.includes(label),
    );
  }

  async createIssue(repo: RepoRef, title: string, body: string): Promise<Issue> {
    return this.addIssue(repo.name, title, body);
  }

  async addLabels(_repo: RepoRef, issueNumber: number, labels: string[]): Promise<void> {
    this.labels.set(issueNumber, [...(this.labels.get(issueNumber) ?? []), ...labels]);
  }

  async comment(_repo: RepoRef, issueNumber: number, body: string): Promise<void> {
    this.comments.set(issueNumber, [...(this.comments.get(issueNumber) ?? []), body]);
  }

  async closeIssue(_repo: RepoRef, issueNumber: number): Promise<void> {
    this.closed.push(issueNumber);
    this.issueState.set(issueNumber, "closed");
  }

  async listMilestoneIssues(
    repo: RepoRef,
    milestoneId: number,
  ): Promise<Array<{ number: number; state: "open" | "closed" }>> {
    return (this.issues.get(repo.name) ?? [])
      .filter((issue) => issue.milestone?.id === milestoneId)
      .map((issue) => ({ number: issue.number, state: this.issueState.get(issue.number) ?? "open" }));
  }

  async createBranch(_repo: RepoRef, branch: string, from: string): Promise<void> {
    this.branches.push({ repo: _repo.name, branch, from });
  }

  async createPull(repo: RepoRef, input: { title: string; head: string; base: string; body: string }): Promise<PullRequest> {
    const pull = { number: this.nextPull++, url: `https://forge.test/pulls/${this.nextPull - 1}`, repo: repo.name, ...input };
    this.pulls.push(pull);
    this.diffs.set(pull.number, this.diffs.get(pull.number) ?? "diff --git a/x b/x\n+change");
    return { number: pull.number, url: pull.url };
  }

  async pullDiff(_repo: RepoRef, index: number): Promise<string> {
    return this.diffs.get(index) ?? "";
  }

  async mergePull(repo: RepoRef, index: number, method: "merge" | "squash"): Promise<void> {
    this.merged.push({ repo: repo.name, index, method });
  }
}

function issueNumber(n: number): string {
  return String(n);
}

/** Records commands and answers them by a handler. */
export class FakeRunner implements CommandRunner {
  calls: Array<{ cmd: string; args: string[]; cwd?: string; timeoutMs?: number; env?: Record<string, string> }> = [];

  constructor(
    private readonly handler: (cmd: string, args: string[], cwd?: string) => CommandResult | Promise<CommandResult> = () => ({
      exitCode: 0,
      stdout: "",
      stderr: "",
    }),
  ) {}

  async run(cmd: string, args: string[], opts: CommandOptions = {}): Promise<CommandResult> {
    this.calls.push({
      cmd,
      args,
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs,
      ...(opts.env ? { env: opts.env } : {}),
    });
    return this.handler(cmd, args, opts.cwd);
  }
}

/** An LLM that answers with a canned reply (or throws). */
export function fakeLlm(model: string, reply: string | Error): Llm {
  return {
    model,
    async ask() {
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
}

export function reviewJson(score: number, verdict = "looks fine", changes: string[] = []): string {
  return `Here is my review:\n\n\`\`\`json\n${JSON.stringify({ score, verdict, required_changes: changes })}\n\`\`\``;
}

/** In-memory BoardStore (a Qdrant stand-in) for board and factory tests. */
export class MemoryBoardStore implements BoardStore {
  points = new Map<string, Record<string, unknown>>();

  async ensure(): Promise<void> {}

  async upsert(points: BoardPoint[]): Promise<void> {
    for (const point of points) this.points.set(point.id, point.payload);
  }

  async scroll(
    filter: BoardFilter = {},
    opts: { limit?: number; order?: "asc" | "desc" } = {},
  ): Promise<BoardPoint[]> {
    const tokens = filter.text
      ? filter.text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
      : [];
    const matched = [...this.points.entries()]
      .filter(([, payload]) => {
        for (const key of ["channel", "agent", "task", "parent", "status"] as const) {
          if (filter[key] !== undefined && payload[key] !== filter[key]) return false;
        }
        if (filter.sinceMs !== undefined && Number(payload.ts_ms ?? 0) < filter.sinceMs) return false;
        if (tokens.length > 0) {
          const text = String(payload.text ?? "").toLowerCase();
          if (!tokens.every((token) => text.includes(token))) return false;
        }
        return true;
      })
      .map(([id, payload]) => ({ id, payload }));
    matched.sort(
      (a, b) =>
        Number(b.payload.ts_ms ?? 0) - Number(a.payload.ts_ms ?? 0) || a.id.localeCompare(b.id),
    );
    if (opts.order === "asc") matched.reverse();
    return matched.slice(0, opts.limit ?? 100);
  }

  async delete(ids: string[]): Promise<void> {
    for (const id of ids) this.points.delete(id);
  }

  async count(filter: BoardFilter = {}): Promise<number> {
    return (await this.scroll(filter, { limit: Number.MAX_SAFE_INTEGER })).length;
  }

  describe(): { url: string; collection: string } {
    return { url: "memory://board", collection: "memory" };
  }
}
