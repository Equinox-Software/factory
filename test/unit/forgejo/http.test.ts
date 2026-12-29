import { describe, expect, test } from "bun:test";
import { HttpForgejo } from "../../../src/forgejo/http.ts";

interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}

function fakeForgejo(handler: (record: Recorded) => Response | Promise<Response>) {
  const calls: Recorded[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const record: Recorded = {
      method: init?.method ?? "GET",
      url: String(input),
      headers: (init?.headers as Record<string, string>) ?? {},
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(record);
    return handler(record);
  }) as typeof fetch;
  return { calls, api: new HttpForgejo("https://forge.test/", "tok-123", fetchImpl) };
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

const repo = { owner: "acme", name: "demo" };

describe("HttpForgejo", () => {
  test("requests carry the token and hit the api path", async () => {
    const { api, calls } = fakeForgejo(() => json({ default_branch: "main", mirror: false, html_url: "u" }));
    const info = await api.getRepo(repo);

    expect(info).toEqual({ defaultBranch: "main", mirror: false, htmlUrl: "u" });
    expect(calls[0].url).toBe("https://forge.test/api/v1/repos/acme/demo");
    expect(calls[0].headers.Authorization).toBe("token tok-123");
  });

  test("open issues are listed without pull requests", async () => {
    const { api, calls } = fakeForgejo(() =>
      json([
        {
          number: 1,
          title: "real issue",
          body: "b",
          labels: [{ name: "ai-factory" }],
          html_url: "u1",
          milestone: { id: 7, title: "M1" },
          pull_request: null,
        },
        { number: 2, title: "a PR", body: "", labels: [], html_url: "u2", pull_request: {} },
      ]),
    );
    const issues = await api.listOpenIssues(repo, "ai-factory");

    expect(issues.map((issue) => issue.number)).toEqual([1]);
    expect(issues[0].labels).toEqual(["ai-factory"]);
    expect(issues[0].milestone).toEqual({ id: 7, title: "M1" });
    expect(calls[0].url).toContain("state=open");
    expect(calls[0].url).toContain("labels=ai-factory");
  });

  test("milestone issues are listed with their state", async () => {
    const { api, calls } = fakeForgejo(() =>
      json([
        { number: 1, title: "a", body: "", labels: [], html_url: "u", state: "closed" },
        { number: 2, title: "b", body: "", labels: [], html_url: "u", state: "open" },
        { number: 3, title: "pr", body: "", labels: [], html_url: "u", pull_request: {} },
      ]),
    );

    expect(await api.listMilestoneIssues(repo, 7)).toEqual([
      { number: 1, state: "closed" },
      { number: 2, state: "open" },
    ]);
    expect(calls[0].url).toContain("state=all");
    expect(calls[0].url).toContain("milestones=7");
  });

  test("labels are resolved by name and created when missing", async () => {
    const { api, calls } = fakeForgejo((record) => {
      if (record.url.includes("/labels?") && record.method === "GET") {
        return json([{ id: 5, name: "ai-factory" }]);
      }
      if (record.url.endsWith("/labels") && record.method === "POST") return json({ id: 9 });
      return json({});
    });

    await api.addLabels(repo, 3, ["ai-factory", "ai-factory/working"]);

    const created = calls.find((call) => call.method === "POST" && call.url.endsWith("/labels"));
    expect(created?.body).toEqual({ name: "ai-factory/working", color: "#ededed" });
    const attached = calls.find((call) => call.url.endsWith("/issues/3/labels"));
    expect(attached?.body).toEqual({ labels: [5, 9] });
  });

  test("branches are created from the base branch", async () => {
    const { api, calls } = fakeForgejo(() => new Response(null, { status: 201 }));
    await api.createBranch(repo, "ai/issue-1", "main");

    expect(calls[0].body).toEqual({ new_branch_name: "ai/issue-1", old_branch_name: "main" });
  });

  test("pull requests are created and their diff read as text", async () => {
    const { api } = fakeForgejo((record) => {
      if (record.method === "POST") return json({ number: 12, html_url: "https://forge.test/pr/12" }, 201);
      return new Response("diff --git a/x b/x\n+1", { status: 200 });
    });

    const pull = await api.createPull(repo, { title: "t", head: "h", base: "main", body: "b" });
    expect(pull).toEqual({ number: 12, url: "https://forge.test/pr/12" });
    expect(await api.pullDiff(repo, 12)).toBe("diff --git a/x b/x\n+1");
  });

  test("merging sends the method", async () => {
    const { api, calls } = fakeForgejo(() => new Response(null, { status: 200 }));
    await api.mergePull(repo, 12, "squash");
    expect(calls[0].url).toBe("https://forge.test/api/v1/repos/acme/demo/pulls/12/merge");
    expect(calls[0].body).toEqual({ Do: "squash" });
  });

  test("204 answers are fine", async () => {
    const { api } = fakeForgejo(() => new Response(null, { status: 204 }));
    await expect(api.comment(repo, 1, "hi")).resolves.toBeUndefined();
  });

  test("errors carry the status and the body", async () => {
    const { api } = fakeForgejo(() => new Response("mirror repository", { status: 409, statusText: "Conflict" }));
    await expect(api.createIssue(repo, "t", "b")).rejects.toThrow(/409 Conflict.*mirror repository/);
  });

  test("without a token no auth header is sent", async () => {
    const calls: Recorded[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ method: "GET", url: String(input), headers: (init?.headers as Record<string, string>) ?? {} });
      return json({ default_branch: "main", mirror: false, html_url: "u" });
    }) as typeof fetch;

    await new HttpForgejo("https://forge.test", "", fetchImpl).getRepo(repo);
    expect(calls[0].headers.Authorization).toBeUndefined();
  });

  test("closing an issue patches its state", async () => {
    const { api, calls } = fakeForgejo(() => new Response(null, { status: 200 }));
    await api.closeIssue(repo, 4);

    expect(calls[0].method).toBe("PATCH");
    expect(calls[0].url.endsWith("/issues/4")).toBe(true);
    expect(calls[0].body).toEqual({ state: "closed" });
  });
});
