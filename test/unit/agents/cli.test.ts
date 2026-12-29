import { describe, expect, test } from "bun:test";
import { cliAgent, cliLlm } from "../../../src/agents/cli.ts";
import type { AiBackend } from "../../../src/agents/settings.ts";
import { FakeRunner } from "../fakes.ts";

const opencode: AiBackend = { cli: "opencode", extraArgs: [], env: {}, autonomy: true };

describe("cliLlm with opencode", () => {
  test("asks through `opencode run` with the model and returns stdout", async () => {
    const runner = new FakeRunner(() => ({ exitCode: 0, stdout: "the answer", stderr: "" }));
    const llm = cliLlm(opencode, "test/model", runner, 1234);

    expect(await llm.ask("do the thing")).toBe("the answer");
    expect(llm.model).toBe("test/model");
    expect(runner.calls).toEqual([
      { cmd: "opencode", args: ["run", "--model", "test/model", "--auto", "do the thing"], cwd: undefined, timeoutMs: 1234 },
    ]);
  });

  test("a failed run throws with the model and the stderr", async () => {
    const runner = new FakeRunner(() => ({ exitCode: 2, stdout: "", stderr: "auth expired" }));
    const llm = cliLlm(opencode, "test/model", runner);

    await expect(llm.ask("x")).rejects.toThrow(/opencode \(test\/model\) exited 2: auth expired/);
  });
});

describe("cliLlm / cliAgent", () => {
  const backend = {
    cli: "claude" as const,
    extraArgs: [],
    env: { ANTHROPIC_API_KEY: "$TEST_ANTHROPIC_KEY" },
    autonomy: false,
  };

  test("uses the backend CLI and passes its environment", async () => {
    const previous = process.env.TEST_ANTHROPIC_KEY;
    process.env.TEST_ANTHROPIC_KEY = "sk-test";
    try {
      const runner = new FakeRunner(() => ({ exitCode: 0, stdout: "review", stderr: "" }));
      const llm = cliLlm(backend, "claude-sonnet", runner, 999);
      expect(await llm.ask("review this")).toBe("review");
      expect(runner.calls[0].cmd).toBe("claude");
      expect(runner.calls[0].args).toEqual([
        "-p",
        "--model",
        "claude-sonnet",
        "--output-format",
        "text",
        "review this",
      ]);
      expect(runner.calls[0].env).toEqual({ ANTHROPIC_API_KEY: "sk-test" });
      expect(runner.calls[0].timeoutMs).toBe(999);
    } finally {
      if (previous === undefined) delete process.env.TEST_ANTHROPIC_KEY;
      else process.env.TEST_ANTHROPIC_KEY = previous;
    }
  });

  test("the implementer runs in the checkout with autonomy", async () => {
    const runner = new FakeRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
    const agent = cliAgent({ ...backend, autonomy: true, env: { ANTHROPIC_API_KEY: "sk-test" } }, "claude-sonnet", runner, 5000);
    await agent.run("implement", "/tmp/checkout");
    expect(runner.calls[0]).toMatchObject({
      cmd: "claude",
      cwd: "/tmp/checkout",
      timeoutMs: 5000,
      env: { ANTHROPIC_API_KEY: "sk-test" },
    });
    expect(runner.calls[0].args).toContain("--dangerously-skip-permissions");
  });
});

describe("cliAgent with opencode", () => {
  test("runs in the checkout with the given timeout and surfaces the exit code", async () => {
    const runner = new FakeRunner(() => ({ exitCode: 3, stdout: "partial", stderr: "boom" }));
    const agent = cliAgent(opencode, "test/agent", runner, 5000);

    const result = await agent.run("implement it", "/tmp/checkout");
    expect(result).toEqual({ exitCode: 3, stdout: "partial", stderr: "boom" });
    expect(runner.calls[0]).toEqual({
      cmd: "opencode",
      args: ["run", "--model", "test/agent", "--auto", "implement it"],
      cwd: "/tmp/checkout",
      timeoutMs: 5000,
    });
  });
});
