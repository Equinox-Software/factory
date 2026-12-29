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
  /** Which agent CLI and models to use, read by agents/settings.ts. */
  ai?: unknown;
  resources: {
    /** Refuse to start heavy work below this much free memory. */
    minAvailableMb: number;
    minDiskFreeMb: number;
  };
}
