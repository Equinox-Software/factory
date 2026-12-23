// A small but real Forgejo: the REST API the factory uses, plus git smart
// HTTP for clone/fetch/push, backed by a bare repo on disk. Enough for an
// end-to-end run of the CLI against a compiled binary.

import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export interface FakeIssue {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  labels: string[];
  milestone: { id: number; title: string } | null;
}

export interface FakePull {
  number: number;
  title: string;
  head: string;
  base: string;
  body: string;
  merged: boolean;
  mergeMethod?: string;
}

interface Label {
  id: number;
  name: string;
}

function git(cwd: string, args: string[]): { code: number; out: string; err: string } {
  const proc = Bun.spawnSync(["git", ...args], { cwd });
  return { code: proc.exitCode ?? 1, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

/** Splits git http-backend's CGI output into headers and body, byte exact. */
function splitCgi(out: Uint8Array): { headers: Uint8Array; body: Uint8Array } {
  for (let i = 0; i + 3 < out.length; i++) {
    if (out[i] === 13 && out[i + 1] === 10 && out[i + 2] === 13 && out[i + 3] === 10) {
      return { headers: out.subarray(0, i), body: out.subarray(i + 4) };
    }
  }
  return { headers: out, body: new Uint8Array() };
}

function parseCgiHeaders(raw: Uint8Array): { status: number; headers: Headers } {
  const text = new TextDecoder("latin1").decode(raw);
  const headers = new Headers();
  let status = 200;
  for (const line of text.split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "status") status = Number(value.split(" ")[0]) || 200;
    else if (key) headers.set(key, value);
  }
  return { status, headers };
}

export class FakeForgejoServer {
  readonly owner = "e2e";
  readonly repo = "demo";
  issues: FakeIssue[] = [];
  labels: Label[] = [];
  comments: Array<{ issue: number; body: string }> = [];
  pulls: FakePull[] = [];
  branches: Array<{ branch: string; from: string }> = [];
  /** Every request path the factory hit, in order. */
  requests: string[] = [];
  /** Resolves to the URL once listening. */
  url = "";
  private server: ReturnType<typeof Bun.serve> | null = null;
  private nextIssue = 1;
  private nextPull = 1;
  private nextLabel = 1;

  constructor(private readonly gitRoot: string) {}

  get originGitDir(): string {
    return join(this.gitRoot, this.owner, `${this.repo}.git`);
  }

  async start(): Promise<string> {
    await mkdir(this.gitRoot, { recursive: true });
    this.server = Bun.serve({
      port: 0,
      fetch: (request) => this.handle(request),
    });
    this.url = `http://127.0.0.1:${this.server.port}`;
    return this.url;
  }

  stop(): void {
    this.server?.stop(true);
    this.server = null;
  }

  addIssue(title: string, body = "", labels: string[] = []): FakeIssue {
    for (const name of labels) this.ensureLabel(name);
    const issue: FakeIssue = { number: this.nextIssue++, title, body, state: "open", labels: [...labels], milestone: null };
    this.issues.push(issue);
    return issue;
  }

  issue(number: number): FakeIssue {
    const issue = this.issues.find((entry) => entry.number === number);
    if (!issue) throw new Error(`no issue #${number}`);
    return issue;
  }

  /** Labels of an issue, as names. */
  private ensureLabel(name: string): Label {
    let label = this.labels.find((entry) => entry.name === name);
    if (!label) {
      label = { id: this.nextLabel++, name };
      this.labels.push(label);
    }
    return label;
  }

  private async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    this.requests.push(`${request.method} ${url.pathname}${url.search}`);
    if (url.pathname.startsWith(`/api/v1/`)) return this.api(request, url, await request.text());
    return this.git(request, url);
  }

  // ------------------------------------------------------------- REST API

  private api(request: Request, url: URL, bodyText: string): Response {
    const json = (value: unknown, status = 200): Response =>
      new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
    const repoPath = `/api/v1/repos/${this.owner}/${this.repo}`;
    const path = url.pathname;
    const method = request.method;

    if (!path.startsWith(repoPath)) return json({ message: "not found" }, 404);
    const rest = path.slice(repoPath.length);

    if (rest === "" && method === "GET") {
      return json({ default_branch: "main", mirror: false, html_url: `${this.url}/${this.owner}/${this.repo}` });
    }

    if (rest === "/labels" && method === "GET") {
      return json(this.labels.map((label) => ({ id: label.id, name: label.name })));
    }

    if (rest === "/labels" && method === "POST") {
      const body = JSON.parse(bodyText) as { name: string };
      const label = this.ensureLabel(body.name);
      return json({ id: label.id, name: label.name }, 201);
    }

    if (rest === "/issues" && method === "GET") {
      const labels = (url.searchParams.get("labels") ?? "").split(",").filter(Boolean);
      const state = url.searchParams.get("state") ?? "open";
      const milestone = url.searchParams.get("milestones");
      const listed = this.issues.filter(
        (issue) =>
          (state === "all" || issue.state === state) &&
          labels.every((label) => issue.labels.includes(label)) &&
          (milestone === null || String(issue.milestone?.id ?? "") === milestone),
      );
      return json(listed.map((issue) => this.issueJson(issue)));
    }

    if (rest === "/issues" && method === "POST") {
      const body = JSON.parse(bodyText) as { title: string; body?: string };
      const issue = this.addIssue(body.title, body.body ?? "");
      return json(this.issueJson(issue), 201);
    }

    const issueMatch = rest.match(/^\/issues\/(\d+)(\/labels|\/comments)?$/);
    if (issueMatch) {
      const issue = this.issues.find((entry) => entry.number === Number(issueMatch[1]));
      if (!issue) return json({ message: "issue not found" }, 404);
      const sub = issueMatch[2];

      if (sub === "/labels" && method === "POST") {
        const body = JSON.parse(bodyText) as { labels: number[] };
        for (const id of body.labels) {
          const label = this.labels.find((entry) => entry.id === id);
          if (label && !issue.labels.includes(label.name)) issue.labels.push(label.name);
        }
        return json(issue.labels.map((name) => ({ name })));
      }
      if (sub === "/comments" && method === "POST") {
        const body = JSON.parse(bodyText) as { body: string };
        this.comments.push({ issue: issue.number, body: body.body });
        return json({ id: this.comments.length, body: body.body }, 201);
      }
      if (!sub && method === "PATCH") {
        const body = JSON.parse(bodyText) as { state?: string };
        if (body.state === "closed" || body.state === "open") issue.state = body.state;
        return json(this.issueJson(issue));
      }
    }

    if (rest === "/branches" && method === "POST") {
      const body = JSON.parse(bodyText) as { new_branch_name: string; old_branch_name: string };
      this.branches.push({ branch: body.new_branch_name, from: body.old_branch_name });
      return new Response(null, { status: 204 });
    }

    if (rest === "/pulls" && method === "POST") {
      const body = JSON.parse(bodyText) as { title: string; head: string; base: string; body: string };
      const pull: FakePull = { number: this.nextPull++, ...body, merged: false };
      this.pulls.push(pull);
      return json({ number: pull.number, html_url: `${this.url}/${this.owner}/${this.repo}/pulls/${pull.number}` }, 201);
    }

    const pullMatch = rest.match(/^\/pulls\/(\d+)(\.diff|\/merge)?$/);
    if (pullMatch) {
      const pull = this.pulls.find((entry) => entry.number === Number(pullMatch[1]));
      if (!pull) return json({ message: "pull not found" }, 404);

      if (pullMatch[2] === ".diff" && method === "GET") {
        const diff = git(this.originGitDir, ["diff", `${pull.base}...${pull.head}`]);
        return new Response(diff.out, { headers: { "Content-Type": "text/plain" } });
      }
      if (pullMatch[2] === "/merge" && method === "POST") {
        const body = JSON.parse(bodyText) as { Do?: string };
        const head = git(this.originGitDir, ["rev-parse", `refs/heads/${pull.head}`]);
        if (head.code !== 0) return json({ message: `no branch ${pull.head}` }, 409);
        git(this.originGitDir, ["update-ref", `refs/heads/${pull.base}`, head.out.trim()]);
        pull.merged = true;
        pull.mergeMethod = body.Do;
        return new Response(null, { status: 204 });
      }
    }

    return json({ message: `unhandled ${method} ${path}` }, 404);
  }

  private issueJson(issue: FakeIssue): unknown {
    return {
      number: issue.number,
      title: issue.title,
      body: issue.body,
      state: issue.state,
      labels: issue.labels.map((name) => ({ name })),
      html_url: `${this.url}/${this.owner}/${this.repo}/issues/${issue.number}`,
      milestone: issue.milestone,
    };
  }

  // ------------------------------------------------------ git smart HTTP

  private async git(request: Request, url: URL): Promise<Response> {
    const body = request.body ? new Uint8Array(await new Response(request.body).arrayBuffer()) : "ignore";
    const proc = Bun.spawn(["git", "http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: this.gitRoot,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.length > 1 ? url.search.slice(1) : "",
        REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers.get("content-type") ?? "",
        REMOTE_USER: "e2e",
        REMOTE_ADDR: "127.0.0.1",
      },
      stdin: body,
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
    const stderr = await new Response(proc.stderr).text();
    await proc.exited;
    if (proc.exitCode !== 0) return new Response(`git http-backend failed: ${stderr}`, { status: 500 });
    const split = splitCgi(out);
    const parsed = parseCgiHeaders(split.headers);
    return new Response(split.body, { status: parsed.status, headers: parsed.headers });
  }
}
