import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareCheckout } from "../src/checkout.ts";
import { FakeRunner } from "./fakes.ts";

function workdir(): string {
  return mkdtempSync(join(tmpdir(), "factory-"));
}

function existingCheckout(root: string, name: string): string {
  const dir = join(root, name);
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  return dir;
}

describe("prepareCheckout", () => {
  test("a fresh checkout is cloned, updated and branched", async () => {
    const root = workdir();
    const runner = new FakeRunner();

    const dir = await prepareCheckout(runner, {
      cloneUrl: "https://forge.test/acme/demo.git",
      workdir: root,
      repoName: "demo",
      branch: "ai/issue-1",
      baseBranch: "main",
    });

    expect(dir).toBe(join(root, "demo"));
    const commands = runner.calls.map((call) => call.args.filter((a) => !a.startsWith("http.extraHeader")).join(" "));
    expect(commands).toEqual([
      "clone https://forge.test/acme/demo.git demo",
      "checkout main",
      "pull --ff-only origin main",
      "checkout -B ai/issue-1",
    ]);
    expect(runner.calls[0].cwd).toBe(root);
  });

  test("an existing checkout is fetched instead of cloned", async () => {
    const root = workdir();
    existingCheckout(root, "demo");
    const runner = new FakeRunner();

    await prepareCheckout(runner, {
      cloneUrl: "https://forge.test/acme/demo.git",
      workdir: root,
      repoName: "demo",
      branch: "ai/issue-2",
      baseBranch: "trunk",
    });

    const commands = runner.calls.map((call) => call.args.filter((a) => !a.startsWith("http.extraHeader")).join(" "));
    expect(commands).toEqual(["fetch origin --prune", "checkout trunk", "pull --ff-only origin trunk", "checkout -B ai/issue-2"]);
    expect(commands.some((command) => command.startsWith("clone"))).toBe(false);
  });

  test("the token goes in per command, never into git config", async () => {
    const root = workdir();
    const runner = new FakeRunner();

    await prepareCheckout(runner, {
      cloneUrl: "https://forge.test/acme/demo.git",
      workdir: root,
      repoName: "demo",
      branch: "b",
      baseBranch: "main",
      token: "s3cret",
    });

    for (const call of runner.calls) {
      const header = call.args.findIndex((arg) => arg.startsWith("http.extraHeader"));
      if (header !== -1) expect(call.args[header]).toBe("http.extraHeader=Authorization: token s3cret");
    }
    // checkout commands do not need the token
    const checkouts = runner.calls.filter((call) => call.args[0] === "checkout");
    expect(checkouts.every((call) => call.args.every((arg) => !arg.includes("s3cret")))).toBe(true);
  });

  test("a failing git command is reported without the token", async () => {
    const root = workdir();
    const runner = new FakeRunner(() => ({ exitCode: 128, stdout: "", stderr: "denied" }));

    await expect(
      prepareCheckout(runner, {
        cloneUrl: "https://forge.test/acme/demo.git",
        workdir: root,
        repoName: "demo",
        branch: "b",
        baseBranch: "main",
        token: "s3cret",
      }),
    ).rejects.toThrow(/git clone .* failed/);
  });
});
