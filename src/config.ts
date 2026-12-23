import { homedir } from "node:os";
import { join } from "node:path";
import { expandHome } from "./util.ts";

export const PROVIDER_KINDS = ["forgejo", "gitea", "github", "bitbucket", "gitlab", "generic"] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

/** A git host the factory can clone from or push to. */
export interface GitProvider {
  /** Host family - decides how a token is sent to git. */
  kind: ProviderKind;
  /** Base URL of the host, e.g. https://github.com */
  url: string;
  /** Default owner/namespace for repository URLs. */
  owner: string;
  /** Env var holding the token (never the token itself). Empty: anonymous. */
  tokenEnv: string;
  /** Username for basic auth (Bitbucket app passwords, self-hosted forges). */
  user: string;
}

/** Everything the factory needs to know, loaded from one JSON file. */
export interface FactoryConfig {
  forgejo: {
    url: string;
    /** Where git clones come from when it differs from the API URL (e.g. SSH). Defaults to url. */
    gitUrl?: string;
    /** Name of the env var holding the API token (never the token itself). */
    tokenEnv: string;
    owner: string;
  };
  /** Repos (under forgejo.owner) the factory works on. */
  repos: string[];
  /** Where the upstream (GitHub) side lives; origin is always Forgejo. */
  github: {
    /** Base URL for upstream remotes (GitHub Enterprise, or a local mirror). */
    url?: string;
    owner: string;
    /** Env var with a GitHub token for the milestone sync pushes. */
    tokenEnv: string;
    /** Per-repo override ("owner/name") when the GitHub repo is not <owner>/<repo>. */
    repos: Record<string, string>;
  };
  labels: {
    ready: string;
    working: string;
    needsHuman: string;
    done: string;
  };
  /** Where checkouts live - the workspace. */
  workdir: string;
  /**
   * Extra git hosts for cloning and pushing, on top of the forgejo and github
   * roles above. A key named "forgejo" or "github" overrides that role.
   */
  providers: Record<string, GitProvider>;
  /** Skill roots to read, in priority order. The default is the vendored catalog in this repo. */
  skillsDirs: string[];
  homelab: {
    dir: string;
    portsFile: string;
  } | null;
  /** Shared coordination board for the agents (null: no board). */
  board: {
    /** Qdrant REST URL. */
    url: string;
    collection: string;
    /** Name the orchestrator writes under. */
    agent: string;
    /** A claim older than this may be taken over. */
    claimTtlMinutes: number;
  } | null;
  agent: {
    /** opencode model reference, e.g. "opencode/subq-savant-1.4-free". */
    model: string;
    /** How many implement -> review rounds a PR gets. */
    maxIterations: number;
    /** Hard cap per agent run. */
    timeoutMinutes: number;
    /** Per-repo command that must pass before the council sees a PR. */
    testCommands: Record<string, string>;
  };
  council: {
    /** Three different models by default; any number >= 1 works. */
    models: string[];
    /** A PR merges only at or above this aggregate score (1-10). */
    threshold: number;
    aggregate: "average" | "min";
  };
  resources: {
    /** Refuse to start heavy work below this much free memory. */
    minAvailableMb: number;
    minDiskFreeMb: number;
  };
}

export function defaultConfig(): FactoryConfig {
  return {
    forgejo: {
      url: "https://git.tail865185.ts.net",
      tokenEnv: "FORGEJO_TOKEN",
      owner: "nyx",
    },
    repos: [],
    github: {
      owner: "PXNX",
      tokenEnv: "GITHUB_TOKEN",
      repos: {},
    },
    labels: {
      ready: "ai-factory",
      working: "ai-factory/working",
      needsHuman: "ai-factory/needs-human",
      done: "ai-factory/done",
    },
    workdir: "~/factory-work",
    providers: {},
    // Vendored in the repo (skills/), so every machine and run sees the same
    // skill set; .opencode/skills holds this project's own OpenCode skills.
    skillsDirs: [join(import.meta.dir, "../skills"), join(import.meta.dir, "../.opencode/skills")],
    homelab: {
      dir: "~/homelab-quadlets",
      portsFile: "scripts/dev-ports.tsv",
    },
    board: null,
    agent: {
      model: "opencode/subq-savant-1.4-free",
      maxIterations: 3,
      timeoutMinutes: 45,
      testCommands: {},
    },
    council: {
      models: [
        "console-openrouter/anthropic/claude-sonnet-latest",
        "console-openrouter/openai/gpt-latest",
        "console-openrouter/google/gemini-pro-latest",
      ],
      threshold: 9,
      aggregate: "average",
    },
    resources: {
      minAvailableMb: 1536,
      minDiskFreeMb: 2048,
    },
  };
}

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

/**
 * The GitHub URL of a repo: origin is always Forgejo, upstream always GitHub.
 * A per-repo override wins over the default owner.
 */
export function upstreamUrl(config: FactoryConfig, repoName: string): string {
  const path = config.github.repos[repoName] ?? `${config.github.owner}/${repoName}`;
  return `${(config.github.url ?? "https://github.com").replace(/\/+$/, "")}/${path}.git`;
}

/** The Forgejo clone URL of a repo (the origin remote). */
export function originUrl(config: FactoryConfig, repo: { owner: string; name: string }): string {
  const base = (config.forgejo.gitUrl ?? config.forgejo.url).replace(/\/+$/, "");
  return `${base}/${repo.owner}/${repo.name}.git`;
}

export async function loadConfigFile(path: string): Promise<FactoryConfig> {
  const text = await Bun.file(expandHome(path)).text();
  return parseConfig(text);
}

export const home = homedir;
