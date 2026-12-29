import { expandHome } from "../shared/paths.ts";
import { defaultConfig } from "./defaults.ts";
import { PROVIDER_KINDS, type FactoryConfig, type GitProvider, type ProviderKind } from "./types.ts";

function merge<T>(base: T, override: unknown): T {
  if (override === null || override === undefined) return base;
  if (
    base === null ||
    Array.isArray(base) ||
    typeof base !== "object" ||
    Array.isArray(override) ||
    typeof override !== "object"
  ) {
    return override as T;
  }
  const result: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(override as Record<string, unknown>)) {
    result[key] = merge((base as Record<string, unknown>)[key], value);
  }
  return result as T;
}

/** Parses and validates a config document; throws with every problem listed. */
export function parseConfig(text: string): FactoryConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`config is not valid JSON: ${(error as Error).message}`);
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    // Backward compatibility: the old single `skillsDir` becomes a one-entry list.
    if (record.skillsDir !== undefined && record.skillsDirs === undefined) {
      record.skillsDirs = [record.skillsDir];
    }
    delete record.skillsDir;
    if (typeof record.skillsDirs === "string") record.skillsDirs = [record.skillsDirs];
  }
  const config = merge(defaultConfig(), raw);
  // Provider entries fill their optional fields; the kind defaults to
  // "generic" (an https host that takes basic auth).
  for (const [name, provider] of Object.entries(config.providers ?? {})) {
    if (provider === null || typeof provider !== "object" || Array.isArray(provider)) continue;
    const entry = provider as Partial<GitProvider>;
    config.providers[name] = {
      kind: entry.kind ?? "generic",
      url: entry.url ?? "",
      owner: entry.owner ?? "",
      tokenEnv: entry.tokenEnv ?? "",
      user: entry.user ?? "",
    };
  }
  const errors = validateConfig(config);
  if (errors.length > 0) {
    throw new Error(`invalid config:\n  - ${errors.join("\n  - ")}`);
  }
  return config;
}

export function validateConfig(config: FactoryConfig): string[] {
  const errors: string[] = [];
  if (!config.forgejo.url.startsWith("http")) errors.push("forgejo.url must be an http(s) URL");
  if (!config.forgejo.owner) errors.push("forgejo.owner is required");
  if (!config.github.owner) errors.push("github.owner is required");
  for (const [name, provider] of Object.entries(config.providers as Record<string, unknown>)) {
    if (provider === null || typeof provider !== "object" || Array.isArray(provider)) {
      errors.push(`providers.${name} must be an object`);
      continue;
    }
    const entry = provider as Partial<GitProvider>;
    if (!PROVIDER_KINDS.includes(entry.kind as ProviderKind)) {
      errors.push(`providers.${name}.kind must be one of ${PROVIDER_KINDS.join(", ")}`);
    }
    if (typeof entry.url !== "string" || !entry.url.startsWith("http")) {
      errors.push(`providers.${name}.url must be an http(s) URL`);
    }
  }
  if (config.repos.length === 0) errors.push("repos must name at least one repository");
  if (!config.council.models || config.council.models.length === 0) errors.push("council.models must name at least one model");
  if (config.council.threshold < 1 || config.council.threshold > 10) {
    errors.push("council.threshold must be between 1 and 10");
  }
  if (!["average", "min"].includes(config.council.aggregate)) {
    errors.push('council.aggregate must be "average" or "min"');
  }
  if (config.agent.maxIterations < 1) errors.push("agent.maxIterations must be at least 1");
  if (config.agent.timeoutMinutes < 1) errors.push("agent.timeoutMinutes must be at least 1");
  if (config.board) {
    if (!config.board.url.startsWith("http")) errors.push("board.url must be an http(s) URL");
    if (!config.board.collection) errors.push("board.collection is required");
    if (!config.board.agent) errors.push("board.agent is required");
    if (config.board.claimTtlMinutes < 1) errors.push("board.claimTtlMinutes must be at least 1");
  }
  if (config.resources.minAvailableMb < 0) errors.push("resources.minAvailableMb must not be negative");
  return errors;
}

/** Reads the token from the environment; the config never stores it. */
export function forgejoToken(config: FactoryConfig, env: Record<string, string | undefined> = process.env): string {
  const token = env[config.forgejo.tokenEnv];
  if (!token) {
    throw new Error(`${config.forgejo.tokenEnv} is not set - put a Forgejo API token there (it is never stored in the config)`);
  }
  return token;
}

export async function loadConfigFile(path: string): Promise<FactoryConfig> {
  const text = await Bun.file(expandHome(path)).text();
  return parseConfig(text);
}
