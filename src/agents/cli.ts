// The agent CLIs as the two things the factory needs: a council member that
// answers a prompt, and an implementer that works in a checkout.

import type { CommandResult, CommandRunner } from "../shared/process.ts";
import { backendEnv, cliInvocation } from "./invocation.ts";
import type { AiBackend } from "./settings.ts";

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

/** The implementing agent. */
export interface Agent {
  run(prompt: string, cwd: string): Promise<CommandResult>;
}

/** A headless session of the configured CLI. */
export function cliAgent(
  backend: AiBackend,
  model: string,
  runner: CommandRunner,
  timeoutMs: number,
): Agent {
  return {
    run(prompt: string, cwd: string): Promise<CommandResult> {
      const { cmd, args } = cliInvocation(backend, model, prompt, "implementer");
      const env = envFor(backend);
      return runner.run(cmd, args, env ? { cwd, timeoutMs, env } : { cwd, timeoutMs });
    },
  };
}
