import type { CommandResult } from "./types.ts";
import type { AiBackend } from "./ai-backends.ts";
import { backendEnv, cliInvocation } from "./ai-backends.ts";

export interface CommandOptions {
  cwd?: string;
  timeoutMs?: number;
  /** Extra environment on top of process.env (BYOK keys, local base URLs). */
  env?: Record<string, string>;
}

/** Runs an external command; tests substitute a fake. */
export interface CommandRunner {
  run(cmd: string, args: string[], opts?: CommandOptions): Promise<CommandResult>;
}

/** Spawns real processes with a hard timeout. */
export class ProcessRunner implements CommandRunner {
  async run(
    cmd: string,
    args: string[],
    opts: CommandOptions = {},
  ): Promise<CommandResult> {
    const proc = Bun.spawn([cmd, ...args], {
      cwd: opts.cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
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

/** One LLM, reached through a configured agent CLI (its auth or the env's keys). */
export interface Llm {
  model: string;
  ask(prompt: string): Promise<string>;
}

/** The env to hand a CLI, or undefined when there is nothing to add. */
function envFor(backend: AiBackend): Record<string, string> | undefined {
  const env = backendEnv(backend);
  return Object.keys(env).length > 0 ? env : undefined;
}

/** An LLM backed by any agent CLI: opencode, Claude Code, Codex or a custom one. */
export function cliLlm(
  backend: AiBackend,
  model: string,
  runner: CommandRunner,
  timeoutMs = 15 * 60_000,
): Llm {
  return {
    model,
    async ask(prompt: string): Promise<string> {
      const { cmd, args } = cliInvocation(backend, model, prompt, "reviewers");
      const env = envFor(backend);
      const result = await runner.run(cmd, args, env ? { timeoutMs, env } : { timeoutMs });
      if (result.exitCode !== 0) {
        throw new Error(
          `${cmd} (${model}) exited ${result.exitCode}: ${result.stderr.slice(0, 500)}`,
        );
      }
      return result.stdout;
    },
  };
}

/** The implementing agent: a headless session of the configured CLI. */
export function cliAgent(
  backend: AiBackend,
  model: string,
  runner: CommandRunner,
  timeoutMs: number,
): { run(prompt: string, cwd: string): Promise<CommandResult> } {
  return {
    run(prompt: string, cwd: string): Promise<CommandResult> {
      const { cmd, args } = cliInvocation(backend, model, prompt, "implementer");
      const env = envFor(backend);
      return runner.run(cmd, args, env ? { cwd, timeoutMs, env } : { cwd, timeoutMs });
    },
  };
}

function opencodeBackend(autonomy: boolean): AiBackend {
  return { cli: "opencode", extraArgs: [], env: {}, autonomy };
}

/** opencode-only shorthand kept for callers that do not need a backend config. */
export function opencodeLlm(
  model: string,
  runner: CommandRunner,
  timeoutMs = 15 * 60_000,
): Llm {
  return cliLlm(opencodeBackend(true), model, runner, timeoutMs);
}

/** opencode-only shorthand kept for callers that do not need a backend config. */
export function opencodeAgent(
  model: string,
  runner: CommandRunner,
  timeoutMs: number,
): { run(prompt: string, cwd: string): Promise<CommandResult> } {
  return cliAgent(opencodeBackend(true), model, runner, timeoutMs);
}
