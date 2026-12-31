import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareCheckout } from "../../../src/git/checkout.ts";
import { cloneProject } from "../../../src/git/clone.ts";
import { syncToUpstream } from "../../../src/git/sync.ts";
import { FakeRunner } from "../fakes.ts";

function workdir(): string {
  return mkdtempSync(join(tmpdir(), "factory-"));
}

function existingCheckout(root: string, name: string): string {
  const dir = join(root, name);
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  return dir;
}

function commands(runner: FakeRunner): string[] {
  return runner.calls
    .filter((call) => !(call.args[0] === "remote" && call.args.length === 1))
    .map((call) => call.args.filter((arg) => !arg.startsWith("http.extraHeader") && arg !== "-c").join(" "));
}

describe("prepareCheckout", () => {
  test("a fresh checkout is cloned from Forgejo, gets the GitHub upstream and is branched", async () => {
    const root = workdir();
    const runner = new FakeRunner();

    const dir = await prepareCheckout(runner, {
      originUrl: "https://forge.test/acme/demo.git",
      upstreamUrl: "https://github.com/PXNX/demo.git",
      workdir: root,
      repoName: "demo",
      branch: "ai/issue-1",
      baseBranch: "main",
    });

    expect(dir).toBe(join(root, "demo"));
    expect(commands(runner)).toEqual([
      "clone https://forge.test/acme/demo.git demo",
      "remote add upstream https://github.com/PXNX/demo.git",
      "fetch upstream --prune",
      "fetch origin --prune",
      "checkout main",
      "pull --ff-only origin main",
      "checkout -B ai/issue-1",
    ]);
    expect(runner.calls[0].cwd).toBe(root);
  });

  test("an existing checkout keeps origin on Forgejo and is fetched instead of cloned", async () => {
    const root = workdir();
    existingCheckout(root, "demo");
    const runner = new FakeRunner();

    await prepareCheckout(runner, {
      originUrl: "https://forge.test/acme/demo.git",
      upstreamUrl: "https://github.com/PXNX/demo.git",
      workdir: root,
      repoName: "demo",
      branch: "ai/issue-2",
      baseBranch: "trunk",
    });

    expect(commands(runner)).toEqual([
      "remote set-url origin https://forge.test/acme/demo.git",
      "remote add upstream https://github.com/PXNX/demo.git",
      "fetch upstream --prune",
      "fetch origin --prune",
      "checkout trunk",
      "pull --ff-only origin trunk",
      "checkout -B ai/issue-2",
    ]);
    expect(commands(runner).some((command) => command.startsWith("clone"))).toBe(false);
  });

  test("an existing upstream remote is updated, not added twice", async () => {
    const root = workdir();
    existingCheckout(root, "demo");
    const runner = new FakeRunner((cmd, args) =>
      args[0] === "remote" && args.length === 1
        ? { exitCode: 0, stdout: "origin\nupstream\n", stderr: "" }
        : { exitCode: 0, stdout: "", stderr: "" },
    );

    await prepareCheckout(runner, {
      originUrl: "https://forge.test/acme/demo.git",
      upstreamUrl: "https://github.com/PXNX/demo.git",
      workdir: root,
      repoName: "demo",
      branch: "b",
      baseBranch: "main",
    });

    expect(commands(runner)).toContain("remote set-url upstream https://github.com/PXNX/demo.git");
    expect(commands(runner)).not.toContain("remote add upstream https://github.com/PXNX/demo.git");
  });

  test("the Forgejo token goes in per command, never into git config", async () => {
    const root = workdir();
    const runner = new FakeRunner();

    await prepareCheckout(runner, {
      originUrl: "https://forge.test/acme/demo.git",
      workdir: root,
      repoName: "demo",
      branch: "b",
      baseBranch: "main",
      token: "s3cret",
    });

    const withHeader = runner.calls.filter((call) => call.args.some((arg) => arg.startsWith("http.extraHeader")));
    expect(withHeader.length).toBeGreaterThan(0);
    for (const call of withHeader) {
      const header = call.args.find((arg) => arg.startsWith("http.extraHeader"));
      expect(header).toBe("http.extraHeader=Authorization: token s3cret");
    }
    const checkouts = runner.calls.filter((call) => call.args[0] === "checkout");
    expect(checkouts.every((call) => call.args.every((arg) => !arg.includes("s3cret")))).toBe(true);
  });

  test("an authenticated checkout configures an env-reading askpass helper", async () => {
    const root = workdir();
    const runner = new FakeRunner();
    const helper = join(root, ".git-askpass-forgejo.sh");

    await prepareCheckout(runner, {
      originUrl: "https://forge.test/acme/demo.git",
      workdir: root,
      repoName: "demo",
      branch: "b",
      baseBranch: "main",
      token: "s3cret",
    });

    expect(await Bun.file(helper).exists()).toBe(true);
    const script = await Bun.file(helper).text();
    expect(script).toContain("${FORGEJO_TOKEN:-}");
    expect(script).not.toContain("s3cret");
    expect(runner.calls.some((call) => call.cmd === "chmod" && call.args[0] === "700" && call.args[1] === helper)).toBe(true);
    const configCalls = runner.calls
      .filter((call) => call.cmd === "git" && call.args[0] === "config")
      .map((call) => call.args);
    expect(configCalls).toContainEqual(["config", "--local", "credential.helper", ""]);
    expect(configCalls).toContainEqual(["config", "--local", "core.askPass", helper]);
  });

  test("the upstream fetch uses the GitHub token, never the Forgejo one", async () => {
    const root = workdir();
    const runner = new FakeRunner();

    await prepareCheckout(runner, {
      originUrl: "https://forge.test/acme/demo.git",
      upstreamUrl: "https://github.com/PXNX/demo.git",
      workdir: root,
      repoName: "demo",
      branch: "b",
      baseBranch: "main",
      token: "forge-token",
      upstreamToken: "github-token",
    });

    const upstreamFetch = runner.calls.find(
      (call) => call.args.includes("fetch") && call.args.includes("upstream"),
    );
    const basic = Buffer.from("x-access-token:github-token").toString("base64");
    expect(upstreamFetch?.args).toContain(`http.extraHeader=Authorization: basic ${basic}`);
    expect(upstreamFetch?.args.join(" ")).not.toContain("forge-token");
  });

  test("a failing git command is reported without the token", async () => {
    const root = workdir();
    const runner = new FakeRunner(() => ({ exitCode: 128, stdout: "", stderr: "denied" }));

    await expect(
      prepareCheckout(runner, {
        originUrl: "https://forge.test/acme/demo.git",
        workdir: root,
        repoName: "demo",
        branch: "b",
        baseBranch: "main",
        token: "s3cret",
      }),
    ).rejects.toThrow(/git clone .* failed/);
  });
});

describe("syncToUpstream", () => {
  const upstreamUrl = "https://github.com/PXNX/demo.git";
  const runnerFor = (answers: Record<string, string>, remoteUrl = upstreamUrl) =>
    new FakeRunner((cmd, args) => {
      if (args[0] === "remote" && args[1] === "get-url") {
        return { exitCode: 0, stdout: `${remoteUrl}\n`, stderr: "" };
      }
      if (args[0] === "rev-list") {
        return { exitCode: 0, stdout: `${answers.commits ?? "0"}\n`, stderr: "" };
      }
      if (args[0] === "merge" && answers.mergeFails) {
        return { exitCode: 1, stdout: "", stderr: "CONFLICT (content): merge conflict in x" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    });

  test("nothing new means nothing is pushed", async () => {
    const runner = runnerFor({ commits: "0" });

    const result = await syncToUpstream(runner, {
      dir: "/work/demo",
      baseBranch: "main",
      githubToken: "gh",
    });

    expect(result).toEqual({ commits: 0, pushed: false });
    expect(commands(runner)).toEqual([
      "remote get-url upstream",
      "fetch origin",
      "fetch upstream",
      "rev-list --count upstream/main..origin/main",
    ]);
  });

  test("new Forgejo commits are merged into upstream main and pushed", async () => {
    const runner = runnerFor({ commits: "3" });

    const result = await syncToUpstream(runner, {
      dir: "/work/demo",
      baseBranch: "main",
      githubToken: "gh",
    });

    expect(result).toEqual({ commits: 3, pushed: true });
    expect(commands(runner)).toEqual([
      "remote get-url upstream",
      "fetch origin",
      "fetch upstream",
      "rev-list --count upstream/main..origin/main",
      "checkout -B sync/main upstream/main",
      "merge --no-edit origin/main",
      "push upstream sync/main:main",
      "checkout -",
    ]);
    const push = runner.calls.find((call) => call.args.includes("push"));
    expect(push?.args.some((arg) => arg.startsWith("http.extraHeader=Authorization: basic "))).toBe(true);
    expect(push?.args.join(" ")).not.toContain("gh");
  });

  test("an https upstream without a GitHub token is refused clearly", async () => {
    const runner = runnerFor({ commits: "1" });

    await expect(
      syncToUpstream(runner, { dir: "/work/demo", baseBranch: "main" }),
    ).rejects.toThrow(/GitHub token/);
    // it fails before touching any branch
    expect(commands(runner)).not.toContain("checkout -B sync/main upstream/main");
  });

  test("a local upstream mirror needs no token", async () => {
    const runner = runnerFor({ commits: "2" }, "/tmp/opencode/upstream/PXNX/demo.git");

    const result = await syncToUpstream(runner, { dir: "/work/demo", baseBranch: "main" });

    expect(result).toEqual({ commits: 2, pushed: true });
    const push = runner.calls.find((call) => call.args.includes("push"));
    expect(push?.args.some((arg) => arg.startsWith("http.extraHeader"))).toBe(false);
  });

  test("a merge conflict is reported", async () => {
    const runner = runnerFor({ commits: "2", mergeFails: "yes" });

    await expect(
      syncToUpstream(runner, { dir: "/work/demo", baseBranch: "main", githubToken: "gh" }),
    ).rejects.toThrow(/CONFLICT/);
  });
});

describe("cloneProject", () => {
  test("clones into the workspace with the provider auth", async () => {
    const root = workdir();
    const runner = new FakeRunner();

    const result = await cloneProject(runner, {
      url: "https://github.com/acme/demo.git",
      workdir: root,
      name: "demo",
      auth: ["-c", "http.extraHeader=Authorization: token t"],
    });

    expect(result).toEqual({ dir: join(root, "demo"), reused: false });
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0].args).toEqual([
      "-c",
      "http.extraHeader=Authorization: token t",
      "clone",
      "https://github.com/acme/demo.git",
      "demo",
    ]);
    expect(runner.calls[0].cwd).toBe(root);
  });

  test("an existing checkout with the same origin is fetched, not cloned again", async () => {
    const root = workdir();
    existingCheckout(root, "demo");
    const runner = new FakeRunner((cmd, args) =>
      args[0] === "remote" && args[1] === "get-url"
        ? { exitCode: 0, stdout: "https://github.com/acme/demo.git\n", stderr: "" }
        : { exitCode: 0, stdout: "", stderr: "" },
    );

    const result = await cloneProject(runner, { url: "https://github.com/acme/demo", workdir: root, name: "demo" });

    expect(result.reused).toBe(true);
    expect(commands(runner)).toEqual(["remote get-url origin", "fetch origin --prune"]);
  });

  test("a different origin is refused instead of overwritten", async () => {
    const root = workdir();
    existingCheckout(root, "demo");
    const runner = new FakeRunner(() => ({ exitCode: 0, stdout: "https://elsewhere.test/x/demo.git\n", stderr: "" }));

    await expect(cloneProject(runner, { url: "https://github.com/acme/demo.git", workdir: root, name: "demo" })).rejects.toThrow(
      /already exists with origin/,
    );
    expect(commands(runner).some((command) => command.startsWith("clone"))).toBe(false);
    expect(commands(runner).some((command) => command.startsWith("fetch"))).toBe(false);
  });
});
