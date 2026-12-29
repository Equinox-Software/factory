import { describe, expect, test } from "bun:test";
import { implementerPrompt } from "../../../src/factory/implementer-prompt.ts";
import type { Issue } from "../../../src/forgejo/api.ts";

const issue: Issue = {
  number: 42,
  repo: { owner: "acme", name: "demo" },
  title: "Add a search box",
  body: "Filter the table by name.",
  labels: ["ai-factory"],
  url: "",
};

const base = {
  issue,
  repo: {
    owner: "acme",
    name: "demo",
    defaultBranch: "main",
    checkoutDir: "/work/demo",
    branch: "ai/issue-42-add-a-search-box",
  },
  skills: [],
  homelab: null,
  testCommand: "bun test",
  maxIterations: 3,
};

describe("implementerPrompt", () => {
  test("describes the issue and the workspace", () => {
    const prompt = implementerPrompt({ ...base, iteration: 1, previousFeedback: "" });

    expect(prompt).toContain("#42");
    expect(prompt).toContain("Add a search box");
    expect(prompt).toContain("Filter the table by name.");
    expect(prompt).toContain("/work/demo");
    expect(prompt).toContain("ai/issue-42-add-a-search-box");
    expect(prompt).toContain("never to main");
    expect(prompt).toContain("bun test");
    expect(prompt).toContain("Round 1 of 3");
  });

  test("a later round carries the council's feedback", () => {
    const prompt = implementerPrompt({
      ...base,
      iteration: 2,
      previousFeedback: "### a - 6/10\n- fix the null case",
    });

    expect(prompt).toContain("Round 2 of 3");
    expect(prompt).toContain("fix the null case");
    expect(prompt).toContain("rejected");
  });

  test("without a test command the agent runs the checks itself", () => {
    const prompt = implementerPrompt({ ...base, testCommand: null, iteration: 1, previousFeedback: "" });
    expect(prompt).toContain("formatter and type check yourself");
  });

  test("skills and host rules are included", () => {
    const prompt = implementerPrompt({
      ...base,
      skills: [{ id: "s", name: "my-skill", description: "helps with search boxes", path: "/skills/s/SKILL.md" }],
      homelab: { ports: [{ project: "demo", port: 3010 }], services: ["forgejo"] },
      iteration: 1,
      previousFeedback: "",
    });

    expect(prompt).toContain("my-skill");
    expect(prompt).toContain("/skills/s/SKILL.md");
    expect(prompt).toContain("devserve");
    expect(prompt).toContain("demo=3010");
  });

  test("the shared board becomes ready-to-run commands", () => {
    const prompt = implementerPrompt({
      ...base,
      board: {
        url: "http://qdrant:6333",
        collection: "swarm",
        agent: "implementer",
        task: "demo#42",
        command: "BOARD_COLLECTION=swarm BOARD_AGENT=implementer bun /factory/bin/board.ts",
      },
      iteration: 1,
      previousFeedback: "",
    });

    expect(prompt).toContain("## Shared board");
    expect(prompt).toContain("http://qdrant:6333");
    expect(prompt).toContain("bun /factory/bin/board.ts inbox");
    expect(prompt).toContain("--parent demo#42");
    expect(prompt).toContain("--task demo#42");
  });
});
