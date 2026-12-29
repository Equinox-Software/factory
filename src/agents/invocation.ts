// Turns a backend into a command: its argv, and the environment that carries
// credentials (BYOK) or a local server URL. The CLI does the model calls.

import type { AiBackend, AiCli, AiRoleName, AiSettings } from "./settings.ts";

/** The env var a CLI expects a custom base URL in. */
export function defaultBaseUrlEnv(cli: AiCli): string {
  if (cli === "claude") return "ANTHROPIC_BASE_URL";
  if (cli === "agy") return "AGY_LLM_GATEWAY_URL";
  return "OPENAI_BASE_URL";
}

/** Expands $VAR / ${VAR} from the environment; $$ is a literal dollar. */
export function expandEnv(value: string, env: Record<string, string | undefined> = process.env, where = "env"): string {
  return value.replace(
    /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (match, braced?: string, bare?: string) => {
      if (match === "$$") return "$";
      const name = braced ?? bare ?? "";
      const found = env[name];
      if (found === undefined) throw new Error(`${where} references $${name}, which is not set`);
      return found;
    },
  );
}

/**
 * The child environment for a backend: the base URL (if any) plus the
 * configured `env`, with $VAR references resolved. Secrets stay in the parent
 * env - the config only names them.
 */
export function backendEnv(
  backend: AiBackend,
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (backend.baseUrl) out[backend.baseUrlEnv ?? defaultBaseUrlEnv(backend.cli)] = backend.baseUrl;
  for (const [key, value] of Object.entries(backend.env)) {
    out[key] = expandEnv(value, env, `ai.env.${key}`);
  }
  return out;
}

export interface CliInvocation {
  cmd: string;
  args: string[];
}

/** Builds the CLI command for one prompt, honoring the role's autonomy. */
export function cliInvocation(
  backend: AiBackend,
  model: string,
  prompt: string,
  role: AiRoleName,
): CliInvocation {
  const extra = backend.extraArgs;
  const autonomous = backend.autonomy;
  switch (backend.cli) {
    case "opencode":
      return {
        cmd: "opencode",
        args: ["run", "--model", model, ...(autonomous ? ["--auto"] : []), ...extra, prompt],
      };
    case "claude":
      return {
        cmd: "claude",
        args: [
          "-p",
          "--model",
          model,
          "--output-format",
          "text",
          ...extra,
          ...(autonomous ? ["--dangerously-skip-permissions"] : []),
          prompt,
        ],
      };
    case "codex":
      return {
        cmd: "codex",
        args: ["exec", "--model", model, ...(autonomous ? ["--full-auto"] : []), ...extra, prompt],
      };
    case "agy":
      return {
        cmd: "agy",
        args: [
          "--model",
          model,
          "--output-format",
          "text",
          ...(autonomous ? ["--dangerously-skip-permissions"] : []),
          ...extra,
          "--print",
          prompt,
        ],
      };
    case "custom": {
      const template = backend.command ?? [];
      const args = template.map((token) =>
        token.replaceAll("{model}", model).replaceAll("{prompt}", prompt),
      );
      if (!template.some((token) => token.includes("{prompt}"))) args.push(prompt);
      return { cmd: args[0], args: args.slice(1) };
    }
  }
}

/** One line per role for `factory doctor`. */
export function describeAi(settings: AiSettings): string[] {
  const lines: string[] = [];
  for (const [name, role] of [["implementer", settings.implementer], ["reviewers", settings.reviewers]] as const) {
    let envNames = "-";
    try {
      envNames = Object.keys(backendEnv(role)).join(", ") || "-";
    } catch (error) {
      envNames = `(${(error as Error).message})`;
    }
    const args = role.cli === "custom" ? (role.command ?? []).join(" ") : role.cli;
    lines.push(
      `${name.padEnd(11)} cli=${role.cli}${role.autonomy ? " (autonomous)" : ""} cmd=${args} models=${role.models.join(", ")} env=${envNames}`,
    );
  }
  return lines;
}
