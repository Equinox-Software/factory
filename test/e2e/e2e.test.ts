import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { setupWorld } from "./harness.ts";

// FACTORY_BIN points at the compiled binary in CI; locally the source
// entrypoint runs instead, so the suite works with or without a build.
/** The stand-in for the agent CLI is a shell script, which Windows does not start by its name. */
const testOnPosix = test.skipIf(process.platform === "win32");

describe("factory CLI end to end", () => {
  testOnPosix("implements, reviews and merges an issue against Forgejo", async () => {
    const world = await setupWorld();
    try {
      const run = await world.factory(["run", "--config", world.configPath, "--issue", "1"]);

      expect(run.result).toMatchObject({ status: "merged", score: 9, iterations: 1 });
      expect(run.code).toBe(0);

      // Forgejo: the issue went working -> done and was closed, the PR merged.
      const issue = world.server.issue(1);
      expect(issue.labels).toContain("ai-factory/working");
      expect(issue.labels).toContain("ai-factory/done");
      expect(issue.state).toBe("closed");
      const pull = world.server.pulls[0];
      expect(pull.head).toStartWith("ai/issue-1-");
      expect(pull.base).toBe("main");
      expect(pull.merged).toBe(true);
      expect(pull.mergeMethod).toBe("squash");
      expect(world.server.comments.map((entry) => entry.body).join("\n")).toContain("Council score: 9/10");

      // git: the agent's branch really was pushed, and its commit is on main.
      expect(world.originGit(["branch", "--list", "ai/issue-1-*"])).toContain("ai/issue-1-");
      expect(world.originGit(["show", "main:FEATURE.md"])).toContain("implemented by the fake agent");

      // A second run finds nothing left to do.
      const second = await world.factory(["run", "--config", world.configPath]);
      expect(second.result).toMatchObject({ status: "idle" });
    } finally {
      world.stop();
    }
  }, 60_000);

  test("clones a project by URL into the workspace", async () => {
    const world = await setupWorld();
    try {
      const into = join(world.root, "cloned");
      const url = `${world.serverUrl}/e2e/demo.git`;

      const first = await world.factory(["clone", url, "--config", world.configPath, "--into", into]);
      expect(first.code).toBe(0);
      expect(first.stdout.trim()).toBe(join(into, "demo"));
      expect(first.stderr).toContain("via forgejo");
      expect(await Bun.file(join(into, "demo", "README.md")).text()).toContain("e2e project");

      // The same URL again updates the checkout instead of cloning twice.
      const second = await world.factory(["clone", url, "--config", world.configPath, "--into", into]);
      expect(second.code).toBe(0);
      expect(second.stderr).toContain("updated");
    } finally {
      world.stop();
    }
  }, 60_000);

  testOnPosix("escalates to a human when the council rejects every round", async () => {
    const world = await setupWorld();
    try {
      const run = await world.factory(["run", "--config", world.configPath, "--issue", "1"], {
        FAKE_REVIEW_SCORE: "4",
      });

      expect(run.result).toMatchObject({ status: "escalated", score: 4, iterations: 2 });
      expect(run.code).toBe(1);

      const issue = world.server.issue(1);
      expect(issue.labels).toContain("ai-factory/needs-human");
      expect(issue.state).toBe("open");
      expect(world.server.comments.map((entry) => entry.body).join("\n")).toContain("gave up after 2 rounds");
      expect(world.server.pulls[0].merged).toBe(false);
    } finally {
      world.stop();
    }
  }, 60_000);
});
