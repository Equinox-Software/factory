import type { Issue, PullRequest, RepoInfo, RepoRef } from "./types.ts";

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

interface ForgejoIssue {
  number: number;
  title: string;
  body: string;
  labels: Array<{ name: string }>;
  html_url: string;
  milestone?: { id: number; title: string } | null;
  state?: string;
  /** Forgejo sets this to null on plain issues and to an object on pull requests. */
  pull_request?: unknown;
}

/** Thin Forgejo (Gitea-compatible) REST client. */
export class HttpForgejo implements ForgejoApi {
  private readonly api: string;

  constructor(
    baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.api = `${baseUrl.replace(/\/+$/, "")}/api/v1`;
  }

  private async request<T>(method: string, path: string, body?: unknown, raw = false): Promise<T> {
    const response = await this.fetchImpl(`${this.api}${path}`, {
      method,
      headers: {
        ...(this.token ? { Authorization: `token ${this.token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`Forgejo ${method} ${path} failed: ${response.status} ${response.statusText}${text ? ` - ${text.slice(0, 300)}` : ""}`);
    }
    if (raw) return (await response.text()) as T;
    const text = await response.text();
    if (!text) return undefined as T; // 204, or 200 with an empty body
    return JSON.parse(text) as T;
  }

  private repoPath(repo: RepoRef): string {
    return `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
  }

  async getRepo(repo: RepoRef): Promise<RepoInfo> {
    const data = await this.request<{ default_branch: string; mirror: boolean; html_url: string }>(
      "GET",
      this.repoPath(repo),
    );
    return { defaultBranch: data.default_branch, mirror: data.mirror, htmlUrl: data.html_url };
  }

  async listOpenIssues(repo: RepoRef, label?: string): Promise<Issue[]> {
    const query = new URLSearchParams({ state: "open", type: "issues", limit: "50" });
    if (label) query.set("labels", label);
    const data = await this.request<ForgejoIssue[]>("GET", `${this.repoPath(repo)}/issues?${query}`);
    return data
      .filter((issue) => !issue.pull_request)
      .map((issue) => ({
        number: issue.number,
        repo,
        title: issue.title,
        body: issue.body ?? "",
        labels: (issue.labels ?? []).map((entry) => entry.name),
        url: issue.html_url,
        milestone: issue.milestone ?? null,
      }));
  }

  async createIssue(repo: RepoRef, title: string, body: string): Promise<Issue> {
    const data = await this.request<ForgejoIssue>("POST", `${this.repoPath(repo)}/issues`, { title, body });
    return {
      number: data.number,
      repo,
      title: data.title,
      body: data.body ?? "",
      labels: [],
      url: data.html_url,
    };
  }

  /** Forgejo takes label IDs, so names are resolved (and created) first. */
  async addLabels(repo: RepoRef, issueNumber: number, labels: string[]): Promise<void> {
    if (labels.length === 0) return;
    const existing = await this.request<Array<{ id: number; name: string }>>(
      "GET",
      `${this.repoPath(repo)}/labels?limit=50`,
    );
    const ids: number[] = [];
    for (const label of labels) {
      const found = existing.find((entry) => entry.name === label);
      if (found) {
        ids.push(found.id);
      } else {
        const created = await this.request<{ id: number }>("POST", `${this.repoPath(repo)}/labels`, {
          name: label,
          color: "#ededed",
        });
        ids.push(created.id);
      }
    }
    await this.request("POST", `${this.repoPath(repo)}/issues/${issueNumber}/labels`, { labels: ids });
  }

  async comment(repo: RepoRef, issueNumber: number, body: string): Promise<void> {
    await this.request("POST", `${this.repoPath(repo)}/issues/${issueNumber}/comments`, { body });
  }

  async closeIssue(repo: RepoRef, issueNumber: number): Promise<void> {
    await this.request("PATCH", `${this.repoPath(repo)}/issues/${issueNumber}`, { state: "closed" });
  }

  async listMilestoneIssues(
    repo: RepoRef,
    milestoneId: number,
  ): Promise<Array<{ number: number; state: "open" | "closed" }>> {
    const query = new URLSearchParams({
      state: "all",
      type: "issues",
      milestones: String(milestoneId),
      limit: "50",
    });
    const data = await this.request<ForgejoIssue[]>("GET", `${this.repoPath(repo)}/issues?${query}`);
    return data
      .filter((issue) => !issue.pull_request)
      .map((issue) => ({ number: issue.number, state: issue.state === "closed" ? "closed" : "open" }));
  }

  async createBranch(repo: RepoRef, branch: string, from: string): Promise<void> {
    await this.request("POST", `${this.repoPath(repo)}/branches`, {
      new_branch_name: branch,
      old_branch_name: from,
    });
  }

  async createPull(
    repo: RepoRef,
    input: { title: string; head: string; base: string; body: string },
  ): Promise<PullRequest> {
    const data = await this.request<{ number: number; html_url: string }>(
      "POST",
      `${this.repoPath(repo)}/pulls`,
      input,
    );
    return { number: data.number, url: data.html_url };
  }

  async pullDiff(repo: RepoRef, index: number): Promise<string> {
    return this.request<string>("GET", `${this.repoPath(repo)}/pulls/${index}.diff`, undefined, true);
  }

  async mergePull(repo: RepoRef, index: number, method: "merge" | "squash"): Promise<void> {
    await this.request("POST", `${this.repoPath(repo)}/pulls/${index}/merge`, { Do: method });
  }
}
