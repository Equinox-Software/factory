import { describe, expect, test } from "bun:test";
import { ProcessRunner } from "../../../src/shared/process.ts";

/** Starting a real process can take seconds on a busy Windows machine. */
const SPAWN_TIMEOUT_MS = 30_000;

describe("ProcessRunner", () => {
  test("spawns a real command and reports stdout, stderr and the exit code", async () => {
    const runner = new ProcessRunner();
    const ok = await runner.run("sh", ["-c", "echo out; echo err >&2; exit 0"]);
    expect(ok).toEqual({ exitCode: 0, stdout: "out\n", stderr: "err\n" });

    const failed = await runner.run("sh", ["-c", "exit 3"]);
    expect(failed.exitCode).toBe(3);
  }, SPAWN_TIMEOUT_MS);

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
  }, SPAWN_TIMEOUT_MS);
});
