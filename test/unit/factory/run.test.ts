import { describe, expect, test } from "bun:test";
import type { Llm } from "../../../src/agents/cli.ts";
import { Board } from "../../../src/board/board.ts";
import { defaultConfig } from "../../../src/config/defaults.ts";
import type { FactoryConfig } from "../../../src/config/types.ts";
import { seedIssues } from "../../../src/factory/queue.ts";
import { runOnce } from "../../../src/factory/run.ts";
import type { FactoryRuntime } from "../../../src/factory/runtime.ts";
import type { ResourceSnapshot } from "../../../src/host/resources.ts";
import type { CommandResult } from "../../../src/shared/process.ts";
import { FakeForgejo, MemoryBoardStore, fakeLlm, reviewJson } from "../fakes.ts";

const OK: CommandResult = { exitCode: 0, stdout: "ok", stderr: "" };
const FAIL: CommandResult = { exitCode: 1, stdout: "boom", stderr: "boom" };

function sequenceLlm(model: string, replies: string[]): Llm {
  return {
    model,
    async ask() {
      const reply = replies.shift();
      if (reply === undefined) throw new Error(`${model} asked more often than expected`);
      return reply;
    },
  };
}

function harness(configure: (config: FactoryConfig) => void = () => {}) {
  const config = defaultConfig();
  config.repos = ["demo"];
  config.agent.testCommands = { demo: "bun test" };
  configure(config);

  const forgejo = new FakeForgejo();
  forgejo.addRepo("demo");

  const agentResults: CommandResult[] = [];
  const testResults: CommandResult[] = [];
  const prompts: string[] = [];
  const logs: string[] = [];
  const testRuns: string[] = [];
  const checkouts: Array<{ branch: string; base: string }> = [];
  const gateResults: Array<{ ok: boolean; reason?: string }> = [];
  const syncCalls: Array<{ repo: string; base: string }> = [];
  let hasChangelog = false;
  let syncError: Error | null = null;
  let resources: ResourceSnapshot = {
    availableMb: 4096,
    totalMb: 13000,
    cgroupLimitMb: 12000,
    diskFreeMb: 50000,
  };
  let randomValue = 0;

  const runtime: FactoryRuntime = {
    config,
    forgejo,
    agent: {
      async run(prompt) {
        prompts.push(prompt);
        return agentResults.shift() ?? OK;
      },
    },
    council: [],
    resources: async () => resources,
    runTests: async (repo, cwd) => {
      testRuns.push(`${repo}:${cwd}`);
      return testResults.shift() ?? OK;
    },
    prepareCheckout: async (_repo, branch, base) => {
      checkouts.push({ branch, base });
      return "/work/demo";
    },
    changelog: {
      exists: async () => hasChangelog,
      check: async () => gateResults.shift() ?? { ok: true },
    },
    syncUpstream: async (repo, _cwd, base) => {
      syncCalls.push({ repo: repo.name, base });
      if (syncError) throw syncError;
      return { commits: 2, pushed: true };
    },
    skills: [{ id: "add-feature", name: "add-feature", description: "plan and implement a feature", path: "/skills/add-feature/SKILL.md" }],
    homelab: { ports: [{ project: "demo", port: 3010 }], services: ["forgejo"] },
    log: (line) => logs.push(line),
    random: () => randomValue,
  };

  return {
    config,
    forgejo,
    runtime,
    prompts,
    logs,
    testRuns,
    checkouts,
    agentResults,
    testResults,
    gateResults,
    syncCalls,
    setHasChangelog(value: boolean) {
      hasChangelog = value;
    },
    setSyncError(error: Error) {
      syncError = error;
    },
    setCouncil(models: Llm[]) {
      runtime.council = models;
    },
    setResources(snapshot: ResourceSnapshot) {
      resources = snapshot;
    },
    setRandom(value: number) {
      randomValue = value;
    },
  };
}

describe("runOnce", () => {
  test("merges a PR the council scores 9 or better", async () => {
    const h = harness();
    const issue = h.forgejo.addIssue("demo", "Add a widget", "please", ["ai-factory"]);
    h.setCouncil([fakeLlm("a", reviewJson(9)), fakeLlm("b", reviewJson(10)), fakeLlm("c", reviewJson(9))]);

    const result = await runOnce(h.runtime);

    expect(result.status).toBe("merged");
    expect(result.score).toBe(9.3);
    expect(result.iterations).toBe(1);
    expect(h.forgejo.merged).toEqual([{ repo: "demo", index: 100, method: "squash" }]);
    expect(h.forgejo.closed).toEqual([issue.number]);
    expect(h.forgejo.labels.get(issue.number)).toContain("ai-factory/done");
    expect(h.forgejo.pulls).toHaveLength(1);
    expect(h.forgejo.pulls[0].head).toBe("ai/issue-1-add-a-widget");
    expect(h.forgejo.pulls[0].base).toBe("main");
    expect(h.checkouts).toEqual([{ branch: "ai/issue-1-add-a-widget", base: "main" }]);
  });

  test("iterates with the council feedback until the score is high enough", async () => {
    const h = harness();
    h.forgejo.addIssue("demo", "Fix the bug", "", ["ai-factory"]);
    h.setCouncil([
      sequenceLlm("a", [reviewJson(6, "buggy", ["fix the null case"]), reviewJson(9)]),
      sequenceLlm("b", [reviewJson(7), reviewJson(10)]),
    ]);

    const result = await runOnce(h.runtime);

    expect(result.status).toBe("merged");
    expect(result.iterations).toBe(2);
    // one PR, reused across the rounds
    expect(h.forgejo.pulls).toHaveLength(1);
    // the second prompt carries the council's required changes
    expect(h.prompts).toHaveLength(2);
    expect(h.prompts[1]).toContain("fix the null case");
    expect(h.prompts[1]).toContain("Round 2");
    expect(h.prompts[0]).not.toContain("The previous attempt was rejected");
  });

  test("escalates to a human after the last round", async () => {
    const h = harness((config) => {
      config.agent.maxIterations = 2;
    });
    const issue = h.forgejo.addIssue("demo", "Hard one", "", ["ai-factory"]);
    h.setCouncil([fakeLlm("a", reviewJson(5)), fakeLlm("b", reviewJson(6))]);

    const result = await runOnce(h.runtime);

    expect(result.status).toBe("escalated");
    expect(result.iterations).toBe(2);
    expect(h.forgejo.merged).toHaveLength(0);
    expect(h.forgejo.labels.get(issue.number)).toContain("ai-factory/needs-human");
    expect((h.forgejo.comments.get(issue.number) ?? []).join("\n")).toContain("gave up after 2 rounds");
  });

  test("a failing test command is fed back before the council sees anything", async () => {
    const h = harness();
    h.forgejo.addIssue("demo", "Add tests", "", ["ai-factory"]);
    h.testResults.push({ exitCode: 1, stdout: "3 tests failed: expected 1 but was 2", stderr: "" });
    h.setCouncil([fakeLlm("a", reviewJson(9))]);

    const result = await runOnce(h.runtime);

    expect(result.status).toBe("merged");
    expect(h.prompts).toHaveLength(2);
    expect(h.prompts[1]).toContain("expected 1 but was 2");
    expect(h.prompts[1]).toContain("bun test");
    // two test runs, one council round
    expect(h.testRuns).toHaveLength(2);
  });

  test("a crashed agent run is fed back", async () => {
    const h = harness();
    h.forgejo.addIssue("demo", "Crashy", "", ["ai-factory"]);
    h.agentResults.push({ exitCode: 1, stdout: "", stderr: "tool exploded" });
    h.setCouncil([fakeLlm("a", reviewJson(9))]);

    const result = await runOnce(h.runtime);

    expect(result.status).toBe("merged");
    expect(h.prompts[1]).toContain("tool exploded");
    expect(h.prompts[1]).toContain("exit 1");
  });

  test("a council with no usable reviews keeps the loop going", async () => {
    const h = harness((config) => {
      config.agent.maxIterations = 2;
    });
    h.forgejo.addIssue("demo", "Unparseable", "", ["ai-factory"]);
    h.setCouncil([fakeLlm("a", "no json"), fakeLlm("b", new Error("rate limited"))]);

    const result = await runOnce(h.runtime);

    expect(result.status).toBe("escalated");
    expect(h.prompts[1]).toContain("no usable review");
  });

  test("low memory skips the run before doing anything", async () => {
    const h = harness();
    h.forgejo.addIssue("demo", "Later", "", ["ai-factory"]);
    h.setResources({ availableMb: 100, totalMb: 13000, cgroupLimitMb: 12000, diskFreeMb: 50000 });

    const result = await runOnce(h.runtime);

    expect(result.status).toBe("skipped");
    expect(result.reason).toContain("100 MB RAM");
    expect(h.prompts).toHaveLength(0);
    expect(h.forgejo.labels.size).toBe(0);
  });

  test("a pull mirror is skipped", async () => {
    const h = harness();
    h.forgejo.addRepo("demo", { mirror: true });
    h.forgejo.addIssue("demo", "Mirrored", "", ["ai-factory"]);

    const result = await runOnce(h.runtime);

    expect(result.status).toBe("skipped");
    expect(result.reason).toContain("pull mirror");
  });

  test("no ready issues means idle", async () => {
    const h = harness();
    h.forgejo.addIssue("demo", "Not ready", "", ["other-label"]);

    expect((await runOnce(h.runtime)).status).toBe("idle");
  });

  test("issues without the ready label are not picked", async () => {
    const h = harness();
    h.forgejo.addIssue("demo", "Unlabelled", "");
    expect((await runOnce(h.runtime)).status).toBe("idle");
  });

  test("the pick is random across the ready issues", async () => {
    const h = harness();
    const first = h.forgejo.addIssue("demo", "One", "", ["ai-factory"]);
    const second = h.forgejo.addIssue("demo", "Two", "", ["ai-factory"]);
    h.setCouncil([fakeLlm("a", reviewJson(9))]);

    h.setRandom(0);
    expect((await runOnce(h.runtime)).issue?.number).toBe(first.number);

    h.setRandom(0.99);
    expect((await runOnce(h.runtime)).issue?.number).toBe(second.number);
  });

  test("a dry run changes nothing", async () => {
    const h = harness();
    h.forgejo.addIssue("demo", "Preview me", "", ["ai-factory"]);

    const result = await runOnce(h.runtime, { dryRun: true });

    expect(result.status).toBe("dry-run");
    expect(result.issue?.title).toBe("Preview me");
    expect(h.prompts).toHaveLength(0);
    expect(h.forgejo.labels.size).toBe(0);
    expect(h.checkouts).toHaveLength(0);
  });

  test("--repo and --issue narrow the pick", async () => {
    const h = harness((config) => {
      config.repos = ["demo", "other"];
    });
    h.forgejo.addRepo("other");
    const wanted = h.forgejo.addIssue("demo", "Keep", "", ["ai-factory"]);
    h.forgejo.addIssue("other", "Skip", "", ["ai-factory"]);
    h.setCouncil([fakeLlm("a", reviewJson(9))]);

    const result = await runOnce(h.runtime, { repo: "demo", issueNumber: wanted.number });
    expect(result.issue?.number).toBe(wanted.number);
  });

  test("the prompt gets the skills and the host rules", async () => {
    const h = harness();
    h.forgejo.addIssue("demo", "Widget", "", ["ai-factory"]);
    h.setCouncil([fakeLlm("a", reviewJson(9))]);

    await runOnce(h.runtime);

    expect(h.prompts[0]).toContain("add-feature");
    expect(h.prompts[0]).toContain("ONE heavy job");
    expect(h.prompts[0]).toContain("demo=3010");
  });

  test("the shared board gets the run announced, assigned and landed", async () => {
    const h = harness();
    const board = new Board({ store: new MemoryBoardStore(), agent: "factory" });
    h.runtime.board = board;
    h.forgejo.addIssue("demo", "Widget", "", ["ai-factory"]);
    h.setCouncil([fakeLlm("a", reviewJson(9))]);

    const result = await runOnce(h.runtime);

    expect(result.status).toBe("merged");
    const entries = await board.list({}, { limit: 100 });
    const lines = entries.map((entry) => `${entry.channel}:${entry.text}`);
    expect(lines.some((line) => line.startsWith("announce:picked demo#1"))).toBe(true);
    expect(lines.some((line) => line.startsWith("assign:Widget"))).toBe(true);
    expect(lines.some((line) => line.startsWith("notes:round 1"))).toBe(true);
    expect(lines.some((line) => line.startsWith("landed:merged PR"))).toBe(true);
    expect(h.prompts[0]).toContain("## Shared board");
    expect(h.prompts[0]).toContain("BOARD_AGENT=implementer");
    expect(h.prompts[0]).toContain("demo#1");
  });

  test("a task another agent holds on the board is skipped", async () => {
    const h = harness();
    const store = new MemoryBoardStore();
    await new Board({ store, agent: "other", claimToken: () => "00000000" }).assign("demo#1");
    h.runtime.board = new Board({ store, agent: "factory", claimToken: () => "ffffffff" });
    h.forgejo.addIssue("demo", "Widget", "", ["ai-factory"]);

    const result = await runOnce(h.runtime);

    expect(result.status).toBe("skipped");
    expect(result.reason).toContain("other");
    expect(h.prompts).toHaveLength(0);
  });

  test("a run that crashes gives the task back", async () => {
    const h = harness();
    const store = new MemoryBoardStore();
    h.runtime.board = new Board({ store, agent: "factory" });
    h.runtime.prepareCheckout = async () => {
      throw new Error("disk full");
    };
    h.forgejo.addIssue("demo", "Widget", "", ["ai-factory"]);

    await expect(runOnce(h.runtime)).rejects.toThrow("disk full");

    const claim = await new Board({ store, agent: "other" }).assign("demo#1");
    expect(claim.won).toBe(true);
  });

  test("a broken board does not break the run", async () => {
    const h = harness();
    const store = new MemoryBoardStore();
    store.scroll = async () => {
      throw new Error("board down");
    };
    h.runtime.board = new Board({ store, agent: "factory" });
    h.forgejo.addIssue("demo", "Widget", "", ["ai-factory"]);
    h.setCouncil([fakeLlm("a", reviewJson(9))]);

    const result = await runOnce(h.runtime);

    expect(result.status).toBe("merged");
    expect(h.logs.join("\n")).toContain("board: board down");
  });

  test("a changelog violation is fed back before the council", async () => {
    const h = harness();
    h.setHasChangelog(true);
    h.forgejo.addIssue("demo", "Feature", "", ["ai-factory"]);
    h.gateResults.push({
      ok: false,
      reason: "changelog.md exists but was not updated, and these commits are features or fixes:\n  abc1234 feat: Add x",
    });
    h.setCouncil([fakeLlm("a", reviewJson(9))]);

    const result = await runOnce(h.runtime);

    expect(result.status).toBe("merged");
    expect(h.prompts).toHaveLength(2);
    expect(h.prompts[1]).toContain("changelog check failed");
    expect(h.prompts[1]).toContain("abc1234 feat: Add x");
  });

  test("the prompt asks for the changelog only when the repo has one", async () => {
    const withChangelog = harness();
    withChangelog.setHasChangelog(true);
    withChangelog.forgejo.addIssue("demo", "Feature", "", ["ai-factory"]);
    withChangelog.setCouncil([fakeLlm("a", reviewJson(9))]);
    await runOnce(withChangelog.runtime);
    expect(withChangelog.prompts[0]).toContain("changelog.md");

    const without = harness();
    without.forgejo.addIssue("demo", "Feature", "", ["ai-factory"]);
    without.setCouncil([fakeLlm("a", reviewJson(9))]);
    await runOnce(without.runtime);
    expect(without.prompts[0]).not.toContain("has a changelog.md");
  });

  test("a completed milestone syncs the Forgejo commits to GitHub", async () => {
    const h = harness();
    h.forgejo.addIssue("demo", "Last one", "", ["ai-factory"], { id: 1, title: "M1" });
    h.setCouncil([fakeLlm("a", reviewJson(9))]);

    const result = await runOnce(h.runtime);

    expect(result.status).toBe("merged");
    expect(h.syncCalls).toEqual([{ repo: "demo", base: "main" }]);
    expect(h.logs.join("\n")).toContain('milestone "M1" is complete');
    const comments = [...h.forgejo.comments.values()].flat().join("\n");
    expect(comments).toContain("2 commit(s) synced");
  });

  test("an open issue keeps the milestone from syncing", async () => {
    const h = harness();
    h.forgejo.addIssue("demo", "One", "", [], { id: 2, title: "M2" });
    h.forgejo.addIssue("demo", "Two", "", ["ai-factory"], { id: 2, title: "M2" });
    h.setCouncil([fakeLlm("a", reviewJson(9))]);

    await runOnce(h.runtime);

    expect(h.syncCalls).toHaveLength(0);
  });

  test("no milestone, no sync", async () => {
    const h = harness();
    h.forgejo.addIssue("demo", "Plain", "", ["ai-factory"]);
    h.setCouncil([fakeLlm("a", reviewJson(9))]);

    await runOnce(h.runtime);

    expect(h.syncCalls).toHaveLength(0);
  });

  test("a failing sync is reported but does not undo the merge", async () => {
    const h = harness();
    const issue = h.forgejo.addIssue("demo", "Last", "", ["ai-factory"], { id: 3, title: "M3" });
    h.setSyncError(new Error("GITHUB_TOKEN is not set"));
    h.setCouncil([fakeLlm("a", reviewJson(9))]);

    const result = await runOnce(h.runtime);

    expect(result.status).toBe("merged");
    expect(h.forgejo.merged).toHaveLength(1);
    expect((h.forgejo.comments.get(issue.number) ?? []).join("\n")).toContain("sync to GitHub failed");
  });
});

describe("seedIssues", () => {
  test("creates issues and labels them ready", async () => {
    const forgejo = new FakeForgejo();
    forgejo.addRepo("demo");

    const created = await seedIssues(
      forgejo,
      "acme",
      [
        { repo: "demo", title: "First", body: "a" },
        { repo: "demo", title: "Second" },
      ],
      "ai-factory",
    );

    expect(created.map((issue) => issue.title)).toEqual(["First", "Second"]);
    expect(forgejo.labels.get(created[0].number)).toEqual(["ai-factory"]);
  });
});
