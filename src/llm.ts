import type { CommandResult } from "./types.ts";

/** Runs an external command; tests substitute a fake. */
export interface CommandRunner {
  run(
    cmd: string,
    args: string[],
    opts?: { cwd?: string; timeoutMs?: number },
  ): Promise<CommandResult>;
}

/** Spawns real processes with a hard timeout. */
export class ProcessRunner implements CommandRunner {
  async run(
    cmd: string,
    args: string[],
    opts: { cwd?: string; timeoutMs?: number } = {},
  ): Promise<CommandResult> {
    const proc = Bun.spawn([cmd, ...args], {
      cwd: opts.cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    const timer = opts.timeoutMs
      ? setTimeout(() => proc.kill(), opts.timeoutMs)
      : null;
    try {
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      const exitCode = await proc.exited;
      return { exitCode, stdout, stderr };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

/** One LLM, reached through the local `opencode run` CLI (its auth is reused). */
export interface Llm {
  model: string;
  ask(prompt: string): Promise<string>;
}

export function opencodeLlm(
  model: string,
  runner: CommandRunner,
  timeoutMs = 15 * 60_000,
): Llm {
  return {
    model,
    async ask(prompt: string): Promise<string> {
      const result = await runner.run(
        "opencode",
        ["run", "--model", model, "--auto", prompt],
        { timeoutMs },
      );
      if (result.exitCode !== 0) {
        throw new Error(
          `opencode run (${model}) exited ${result.exitCode}: ${result.stderr.slice(0, 500)}`,
        );
      }
      return result.stdout;
    },
  };
}

/** The implementing agent: an opencode session with auto-approved tools. */
export function opencodeAgent(
  model: string,
  runner: CommandRunner,
  timeoutMs: number,
): { run(prompt: string, cwd: string): Promise<CommandResult> } {
  return {
    run(prompt: string, cwd: string): Promise<CommandResult> {
      return runner.run(
        "opencode",
        ["run", "--model", model, "--auto", prompt],
        { cwd, timeoutMs },
      );
    },
  };
}
