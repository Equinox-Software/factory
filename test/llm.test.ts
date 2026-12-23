import { describe, expect, test } from "bun:test";
import { cliAgent, cliLlm, opencodeAgent, opencodeLlm, ProcessRunner } from "../src/llm.ts";
import { FakeRunner } from "./fakes.ts";

describe("ProcessRunner", () => {
  test("spawns a real command and reports stdout, stderr and the exit code", async () => {
    const runner = new ProcessRunner();
    const ok = await runner.run("sh", ["-c", "echo out; echo err >&2; exit 0"]);
    expect(ok).toEqual({ exitCode: 0, stdout: "out\n", stderr: "err\n" });

    const failed = await runner.run("sh", ["-c", "exit 3"]);
    expect(failed.exitCode).toBe(3);
  });

  test("a command past its timeout is killed", async () => {
    const runner = new ProcessRunner();
    const started = Date.now();
    const result = await runner.run("sleep", ["10"], { timeoutMs: 100 });
    expect(result.exitCode).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test("extra environment reaches the child process", async () => {
    const runner = new ProcessRunner();
    const result = await runner.run("sh", ["-c", "printf %s \"$FACTORY_TEST_VALUE\""], {
      env: { FACTORY_TEST_VALUE: "byok" },
    });
    expect(result).toEqual({ exitCode: 0, stdout: "byok", stderr: "" });
  });
});

describe("opencodeLlm", () => {
  test("asks through `opencode run` with the model and returns stdout", async () => {
    const runner = new FakeRunner(() => ({ exitCode: 0, stdout: "the answer", stderr: "" }));
    const llm = opencodeLlm("test/model", runner, 1234);

    expect(await llm.ask("do the thing")).toBe("the answer");
    expect(llm.model).toBe("test/model");
    expect(runner.calls).toEqual([
      { cmd: "opencode", args: ["run", "--model", "test/model", "--auto", "do the thing"], cwd: undefined, timeoutMs: 1234 },
    ]);
  });

  test("a failed run throws with the model and the stderr", async () => {
    const runner = new FakeRunner(() => ({ exitCode: 2, stdout: "", stderr: "auth expired" }));
    const llm = opencodeLlm("test/model", runner);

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

describe("opencodeAgent", () => {
  test("runs in the checkout with the given timeout and surfaces the exit code", async () => {
    const runner = new FakeRunner(() => ({ exitCode: 3, stdout: "partial", stderr: "boom" }));
    const agent = opencodeAgent("test/agent", runner, 5000);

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
